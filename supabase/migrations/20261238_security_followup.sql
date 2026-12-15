-- Closes the launch-review follow-ups on function grants.
--
-- `award_week_bonus_tokens` is an internal helper called by the week-completion
-- triggers. Exposing it let any signed-in member run the bonus calculation
-- before a week's matches had finished, and the award's unique key then stopped
-- the real trigger from recomputing it once the week closed.
--
-- `season_team_totals` is an internal read helper used by the standings
-- functions. It had no membership check of its own, so any signed-in user who
-- knew a league and season id could read another league's totals.
--
-- Finally, stop granting EXECUTE on new functions to authenticated by default.
-- Every member-facing RPC already grants EXECUTE explicitly; this makes a
-- forgotten grant a visible permission error instead of a silent exposure.

REVOKE EXECUTE ON FUNCTION public.award_week_bonus_tokens(UUID, UUID, INTEGER)
  FROM authenticated;

REVOKE EXECUTE ON FUNCTION public.season_team_totals(UUID, UUID)
  FROM authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM authenticated;
