-- Casts the weekly PP total to the ledger writer's integer parameter.
--
-- 20261235 computed Future Sight's weekly PP as BIGINT (the aggregate type of
-- COUNT) and passed it to award_bonus_token, whose p_pp_gained is INTEGER. PL/pgSQL
-- resolves that call at runtime, so the function deployed but failed on the first
-- Future Sight award. The ranking and weekly totals are unchanged.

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
    WITH weekly_pp AS (
      SELECT
        t.id AS team_id,
        COUNT(mp.id)::BIGINT AS pp
      FROM public.teams t
      LEFT JOIN public.matches m
        ON m.league_id = t.league_id
       AND m.season_id = t.season_id
       AND m.week_number = p_week_number
       AND NOT m.is_playoff
       AND m.status IN ('completed', 'forfeit')
       AND m.winner_team_id IS NOT NULL
      LEFT JOIN public.match_predictions mp
        ON mp.match_id = m.id
       AND mp.user_id = t.owner_user_id
       AND mp.predicted_team_id = m.winner_team_id
      WHERE t.league_id = p_league_id
        AND t.season_id = p_season_id
      GROUP BY t.id
    ),
    ranked AS (
      SELECT
        st.team_id,
        st.owner_user_id,
        COALESCE(w.pp, 0) AS weekly_pp,
        RANK() OVER (
          ORDER BY st.wins DESC, st.losses ASC, st.ko_diff DESC
        ) AS standing_rank,
        ROW_NUMBER() OVER (
          ORDER BY st.wins DESC, st.losses ASC, st.ko_diff DESC
        ) AS standing_position,
        RANK() OVER (
          ORDER BY COALESCE(w.pp, 0) DESC, st.wins DESC, st.losses ASC,
            st.ko_diff DESC
        ) AS pp_rank,
        ROW_NUMBER() OVER (
          ORDER BY COALESCE(w.pp, 0) DESC, st.wins DESC, st.losses ASC,
            st.ko_diff DESC
        ) AS pp_position,
        COUNT(*) OVER () AS team_count
      FROM public.season_team_totals(p_league_id, p_season_id) st
      LEFT JOIN weekly_pp w ON w.team_id = st.team_id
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
        'future_sight',
        v_team.weekly_pp::INTEGER
      );
    END IF;
  END LOOP;

  RETURN v_awarded;
END;
$$;

REVOKE ALL ON FUNCTION public.award_week_bonus_tokens(UUID, UUID, INTEGER) FROM PUBLIC;

NOTIFY pgrst, 'reload schema';
