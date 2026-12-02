-- Preserve league history when an account is deleted.
--
-- The previous flow removed the auth user, whose profile cascade deleted the
-- member's team and every match, result, roster row, draft pick, and ledger row
-- tied to it. That history is shared data, so deletion is now a soft delete:
-- this function releases the leagues the member owns and deactivates their
-- memberships; the API route then anonymizes the profile and bans the auth user.
-- The team and all historical rows stay in place.
--
-- This also closes the browser grant on the function. It takes an arbitrary
-- user id and has no auth.uid() check (the API route verifies the caller first),
-- so only the service role may execute it.

CREATE OR REPLACE FUNCTION public.prepare_account_deletion(p_user_id UUID)
RETURNS TABLE (leagues_transferred INTEGER, leagues_deleted INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_league_ids UUID[];
  v_league_id UUID;
  v_successor UUID;
  v_transferred INTEGER := 0;
  v_deleted INTEGER := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'A user id is required.';
  END IF;

  -- Materialized so deleting a league inside the loop cannot disturb the rows
  -- the loop is still reading.
  SELECT COALESCE(array_agg(l.id), ARRAY[]::UUID[])
  INTO v_league_ids
  FROM public.leagues l
  WHERE l.owner_id = p_user_id;

  FOREACH v_league_id IN ARRAY v_league_ids LOOP
    -- Re-check under lock: a concurrent handover may have moved ownership away.
    PERFORM 1
    FROM public.leagues l
    WHERE l.id = v_league_id
      AND l.owner_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    SELECT lm.user_id
    INTO v_successor
    FROM public.league_members lm
    WHERE lm.league_id = v_league_id
      AND lm.user_id <> p_user_id
      AND lm.is_active
    ORDER BY
      CASE lm.role
        WHEN 'owner' THEN 0
        WHEN 'admin' THEN 1
        ELSE 2
      END,
      random()
    LIMIT 1
    FOR UPDATE;

    IF v_successor IS NULL THEN
      -- Nobody else is left to run the league, so it goes with the account.
      DELETE FROM public.leagues WHERE id = v_league_id;
      v_deleted := v_deleted + 1;
    ELSE
      UPDATE public.leagues
      SET owner_id = v_successor
      WHERE id = v_league_id;

      -- leagues.owner_id is the real permission check; the membership role is
      -- kept in step because the UI and several role checks read it directly.
      UPDATE public.league_members
      SET role = 'owner'
      WHERE league_id = v_league_id
        AND user_id = v_successor;

      -- The membership is deactivated below and the profile is anonymized by
      -- the route. Demote the role now so a later failure cannot leave a stale
      -- owner badge on the departing member.
      UPDATE public.league_members
      SET role = 'member'
      WHERE league_id = v_league_id
        AND user_id = p_user_id;

      v_transferred := v_transferred + 1;
    END IF;
  END LOOP;

  -- Keep the profile and team rows for history, but leave every league. The
  -- rejoin flow treats a team whose owner has no active membership as vacant,
  -- so a replacement can claim it later without losing the team's records.
  UPDATE public.league_members
  SET is_active = FALSE
  WHERE user_id = p_user_id;

  -- Notification history belongs to the recipient; only the actor link is
  -- cleared so the departing profile is not pinned by it.
  UPDATE public.notifications
  SET actor_user_id = NULL
  WHERE actor_user_id = p_user_id;

  RETURN QUERY SELECT v_transferred, v_deleted;
END;
$$;

-- Server-only: the API route verifies the caller's token and then calls this
-- with the verified id. Removing the default authenticated grant prevents a
-- signed-in user from passing another member's id through PostgREST.
REVOKE ALL ON FUNCTION public.prepare_account_deletion(UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_account_deletion(UUID)
  TO service_role;

-- Force PostgREST to pick up the replaced function and grants immediately.
NOTIFY pgrst, 'reload schema';
