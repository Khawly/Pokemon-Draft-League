-- Makes generating an invite link rotate the league's existing one.
--
-- `create_league_invite` used to insert an additional token on every call, so
-- "Generate new link" left every earlier link valid until its own 30-day expiry.
-- The function now deletes the league's previous invites first, so only the
-- newest token can be redeemed and an old link stops working immediately.

CREATE OR REPLACE FUNCTION public.create_league_invite(
  p_league_id UUID
)
RETURNS TABLE (token TEXT, league_id UUID, expires_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_token TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to create an invite link.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.leagues l
    WHERE l.id = p_league_id AND l.owner_id = v_user_id
  ) THEN
    RAISE EXCEPTION 'Only the league owner can create invite links.';
  END IF;

  /*
   * Table-qualified: the function's league_id OUT parameter makes an
   * unqualified reference in this statement ambiguous.
   */
  DELETE FROM public.league_invites
  WHERE public.league_invites.league_id = p_league_id;

  v_token := replace(gen_random_uuid()::text, '-', '')
    || replace(gen_random_uuid()::text, '-', '');

  INSERT INTO public.league_invites (league_id, token, created_by, expires_at)
  VALUES (p_league_id, v_token, v_user_id, NOW() + INTERVAL '30 days');

  RETURN QUERY
  SELECT i.token, i.league_id, i.expires_at
  FROM public.league_invites i
  WHERE i.token = v_token;
END;
$$;

REVOKE ALL ON FUNCTION public.create_league_invite(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_league_invite(UUID) TO authenticated;

-- Force PostgREST to pick up the new function immediately.
NOTIFY pgrst, 'reload schema';
