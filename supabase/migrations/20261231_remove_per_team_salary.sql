-- Removes the per-team salary option.
--
-- "Players Can Have Different Total Salary" let the owner give one team a larger
-- or smaller starting budget than the rest of the league. That made a member's
-- balance depend on a setting nobody could see from the draft, teams, or Pokémon
-- pages, and it had to be frozen separately once the draft started. The league's
-- total token salary is now the only starting budget.
--
-- The column stays for the RPCs that still read it (the draft engine, pickups,
-- trades, and the salary history writer) so they do not need to be rewritten, but
-- it is forced off here and the check keeps it off. Every `CASE WHEN
-- allow_per_team_salary THEN total_salary_override ...` read therefore falls
-- through to the league default. teams.total_salary_override is left in place as
-- historical data that nothing consults.

-- Existing seasons that still have the option enabled fall back to the uniform
-- budget immediately.
UPDATE public.league_settings
SET allow_per_team_salary = FALSE
WHERE allow_per_team_salary;

ALTER TABLE public.league_settings
  ALTER COLUMN allow_per_team_salary SET DEFAULT FALSE;

-- Reject any future write that tries to turn it back on, including a stale tab
-- still holding the old checkbox state.
ALTER TABLE public.league_settings
  DROP CONSTRAINT IF EXISTS league_settings_no_per_team_salary;

ALTER TABLE public.league_settings
  ADD CONSTRAINT league_settings_no_per_team_salary
  CHECK (allow_per_team_salary = FALSE);

NOTIFY pgrst, 'reload schema';
