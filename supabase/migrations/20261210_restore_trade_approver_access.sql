-- Restore browser access to the trade approver list.
--
-- 20261207 revoked execute on trade_approver_ids as an internal helper, but the
-- Trades page calls it directly to show how many approvals a pending trade needs
-- ("1 of 3 approvals"). The page therefore failed with "Trade approvers could not
-- be loaded."
--
-- The function is re-issued with a membership guard and granted back to
-- authenticated users. Its output is the owner plus any voting admins, which is
-- already visible to active league members through league_members; the guard
-- keeps a signed-in non-member from reading another league's staff ids.
--
-- SECURITY DEFINER is retained because the function reads league_members and
-- league_settings on behalf of the caller.

CREATE OR REPLACE FUNCTION public.trade_approver_ids(
  p_league_id UUID,
  p_season_id UUID
)
RETURNS UUID[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  /*
   * Service-role and definer work has no end-user uid; only enforce the guard
   * when a user is actually calling through PostgREST.
   */
  IF auth.uid() IS NOT NULL AND NOT public.is_active_league_member(p_league_id) THEN
    RAISE EXCEPTION 'You are not an active member of this league.';
  END IF;

  RETURN COALESCE(
    ARRAY(
      SELECT lm.user_id
      FROM public.league_members lm
      WHERE lm.league_id = p_league_id
        AND lm.is_active = TRUE
        AND lm.role = 'owner'
      UNION
      SELECT lm.user_id
      FROM public.league_members lm
      WHERE lm.league_id = p_league_id
        AND lm.is_active = TRUE
        AND lm.role = 'admin'
        AND COALESCE((
          SELECT ls.owners_admins_vote_on_trades
          FROM public.league_settings ls
          WHERE ls.season_id = p_season_id
        ), FALSE)
    ),
    ARRAY[]::UUID[]
  );
END;
$$;

REVOKE ALL ON FUNCTION public.trade_approver_ids(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trade_approver_ids(UUID, UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
