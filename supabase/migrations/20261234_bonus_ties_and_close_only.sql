-- Settles bonus ties on record and awards only when a week actually closes.
--
-- Two corrections to 20261233:
--
--   1. Ties are settled by WINS, LOSSES, and KO DIFF instead of a team-name
--      tiebreaker. Both slices are cut at the fifth relevant record, and every
--      team sharing that record is awarded, so a five-team slice can widen to
--      six or more. A league with five or fewer teams awards all of them.
--
--   2. The weekly allowance and both systems are only granted when the week
--      closes, which happens when the deadline advances the pointer or the owner
--      closes/progresses the week by hand. Settling the last match of a week no
--      longer pays out by itself, and enabling a setting mid-week does not
--      retroactively award the open week.
--
-- The match-settlement trigger is dropped entirely; the league_settings trigger
-- is the single close path.

-- -------- close only --------

DROP TRIGGER IF EXISTS matches_award_week_allowance ON public.matches;

DROP FUNCTION IF EXISTS public.award_allowance_on_week_complete();

-- Re-issues the allowance toggle without the immediate award. Enabling it now
-- only stores the preference; the next close credits the week.
CREATE OR REPLACE FUNCTION public.set_weekly_allowance(
  p_league_id UUID,
  p_enabled BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_season_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to change the weekly allowance.';
  END IF;

  IF NOT public.is_league_owner(p_league_id) THEN
    RAISE EXCEPTION 'Only the league owner can change the weekly allowance.';
  END IF;

  SELECT s.id INTO v_season_id
  FROM public.seasons s
  WHERE s.league_id = p_league_id
  ORDER BY s.season_number DESC
  LIMIT 1;

  IF v_season_id IS NULL THEN
    RAISE EXCEPTION 'This league has no seasons yet.';
  END IF;

  INSERT INTO public.league_settings (league_id, season_id, updated_at)
  VALUES (p_league_id, v_season_id, NOW())
  ON CONFLICT (league_id, season_id) DO NOTHING;

  UPDATE public.league_settings
  SET weekly_allowance_enabled = COALESCE(p_enabled, FALSE),
      updated_at = NOW()
  WHERE league_id = p_league_id
    AND season_id = v_season_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_weekly_allowance(UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_weekly_allowance(UUID, BOOLEAN) TO authenticated;

-- -------- wider tie slices --------

-- Awards the Pity and Future Sight systems for one closing regular-season week.
--
-- Pity takes the bottom five by wins (lowest), losses (highest), and KO diff
-- (lowest); Future Sight takes the top five by prediction points, then the same
-- record order. The fifth row's rank is the cut-off, and every team sharing that
-- rank is included, so ties can widen a slice beyond five. With five or fewer
-- teams the whole league qualifies.
--
-- @param p_league_id - League whose settings gate the awards.
-- @param p_season_id - Season the closing week belongs to.
-- @param p_week_number - The week that closed.
-- @returns How many awards were written on this call.
CREATE OR REPLACE FUNCTION public.award_week_bonus_tokens(
  p_league_id UUID,
  p_season_id UUID,
  p_week_number INTEGER
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pity BOOLEAN;
  v_future_sight BOOLEAN;
  v_team RECORD;
  v_awarded INTEGER := 0;
BEGIN
  SELECT
    COALESCE(ls.pity_system_enabled, FALSE),
    COALESCE(ls.future_sight_enabled, FALSE)
  INTO v_pity, v_future_sight
  FROM public.league_settings ls
  WHERE ls.league_id = p_league_id
    AND ls.season_id = p_season_id;

  IF NOT COALESCE(v_pity, FALSE)
     AND NOT COALESCE(v_future_sight, FALSE) THEN
    RETURN 0;
  END IF;

  IF COALESCE(p_week_number, 0) < 1 THEN
    RETURN 0;
  END IF;

  FOR v_team IN
    WITH ranked AS (
      SELECT
        st.team_id,
        st.owner_user_id,
        RANK() OVER (
          ORDER BY st.wins DESC, st.losses ASC, st.ko_diff DESC
        ) AS standing_rank,
        ROW_NUMBER() OVER (
          ORDER BY st.wins DESC, st.losses ASC, st.ko_diff DESC
        ) AS standing_position,
        RANK() OVER (
          ORDER BY st.prediction_points DESC, st.wins DESC, st.losses ASC,
            st.ko_diff DESC
        ) AS pp_rank,
        ROW_NUMBER() OVER (
          ORDER BY st.prediction_points DESC, st.wins DESC, st.losses ASC,
            st.ko_diff DESC
        ) AS pp_position,
        COUNT(*) OVER () AS team_count
      FROM public.season_team_totals(p_league_id, p_season_id) st
    ),
    bounds AS (
      SELECT MAX(team_count) AS team_count FROM ranked
    ),
    cutoffs AS (
      SELECT
        CASE
          WHEN (SELECT team_count FROM bounds) <= 5 THEN 1
          ELSE (
            SELECT standing_rank
            FROM ranked
            WHERE standing_position = (SELECT team_count FROM bounds) - 4
          )
        END AS pity_cutoff,
        CASE
          WHEN (SELECT team_count FROM bounds) <= 5
            THEN (SELECT team_count FROM bounds)
          ELSE (
            SELECT pp_rank
            FROM ranked
            WHERE pp_position = 5
          )
        END AS pp_cutoff
    )
    SELECT ranked.*, cutoffs.pity_cutoff, cutoffs.pp_cutoff
    FROM ranked
    CROSS JOIN cutoffs
  LOOP
    IF v_pity
       AND v_team.pity_cutoff IS NOT NULL
       AND v_team.standing_rank >= v_team.pity_cutoff THEN
      v_awarded := v_awarded + public.award_bonus_token(
        p_league_id,
        p_season_id,
        p_week_number,
        v_team.team_id,
        v_team.owner_user_id,
        'pity'
      );
    END IF;

    IF v_future_sight
       AND v_team.pp_cutoff IS NOT NULL
       AND v_team.pp_rank <= v_team.pp_cutoff THEN
      v_awarded := v_awarded + public.award_bonus_token(
        p_league_id,
        p_season_id,
        p_week_number,
        v_team.team_id,
        v_team.owner_user_id,
        'future_sight'
      );
    END IF;
  END LOOP;

  RETURN v_awarded;
END;
$$;

REVOKE ALL ON FUNCTION public.award_week_bonus_tokens(UUID, UUID, INTEGER) FROM PUBLIC;

NOTIFY pgrst, 'reload schema';
