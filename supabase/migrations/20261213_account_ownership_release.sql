-- Prepares a departing account for deletion without taking its leagues with it.
--
-- `leagues.owner_id` references `profiles` with ON DELETE CASCADE, so deleting
-- the profile of an owner used to delete the whole league for everyone else in
-- it. Before the auth user is removed, this function hands each owned league to
-- another member instead:
--
--   * an existing owner first, then an admin, then a plain member, chosen at
--     random among the eligible role;
--   * only active members are eligible, matching the guard in
--     transfer_league_ownership;
--   * a league with no other active member is deleted, since nobody would be
--     left to run it.
--
-- It also clears notification actor references, so notification history does not
-- pin the departing profile even on a database that has not applied the
-- notifications foreign-key change.
--
-- Server-only: the API route verifies the caller's token before invoking it, and
-- the function itself has no auth.uid() to check against.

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

      -- The row is removed by the profile cascade. Demoting it now means a
      -- later auth-delete failure cannot leave a stale owner badge behind.
      UPDATE public.league_members
      SET role = 'member'
      WHERE league_id = v_league_id
        AND user_id = p_user_id;

      v_transferred := v_transferred + 1;
    END IF;
  END LOOP;

  UPDATE public.notifications
  SET actor_user_id = NULL
  WHERE actor_user_id = p_user_id;

  RETURN QUERY SELECT v_transferred, v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.prepare_account_deletion(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.prepare_account_deletion(UUID) TO service_role;

-- Force PostgREST to pick up the new function immediately.
NOTIFY pgrst, 'reload schema';
