-- Future Sight ranks the week's prediction points, not the season total.
--
-- 20261233 ranked Future Sight from season_team_totals.prediction_points, which
-- is the cumulative PP shown in the standings. That made a strong early week
-- keep winning the award after later weeks had their own picks. The award now
-- counts only correct predictions on that closing week's matches, with the
-- usual wins/losses/KO-diff order breaking ties.
--
-- The award row also records how much PP the team gained that week and the
-- ledger transaction it produced, so the Members token history can label the
-- entry "Future Sight System (+6)" without re-deriving it.

ALTER TABLE public.weekly_bonus_awards
  ADD COLUMN IF NOT EXISTS pp_gained INTEGER;

ALTER TABLE public.weekly_bonus_awards
  ADD COLUMN IF NOT EXISTS transaction_id UUID
    REFERENCES public.transactions(id) ON DELETE SET NULL;

-- Link the rows already awarded to their ledger transactions. Both were written
-- in the same transaction, so the timestamps match exactly.
UPDATE public.weekly_bonus_awards wba
SET transaction_id = tx.id
FROM public.transactions tx
WHERE wba.transaction_id IS NULL
  AND tx.season_id = wba.season_id
  AND tx.team_id = wba.team_id
  AND tx.source = CASE
    WHEN wba.kind = 'pity' THEN 'pity_bonus'
    ELSE 'future_sight_bonus'
  END
  AND tx.created_at = wba.created_at;

-- Backfill the weekly PP for Future Sight awards already granted, so their
-- history labels show the figure that week actually earned.
UPDATE public.weekly_bonus_awards wba
SET pp_gained = (
  SELECT COUNT(*)::INTEGER
  FROM public.match_predictions mp
  JOIN public.matches m ON m.id = mp.match_id
  WHERE m.season_id = wba.season_id
    AND m.week_number = wba.week_number
    AND NOT m.is_playoff
    AND m.status IN ('completed', 'forfeit')
    AND m.winner_team_id IS NOT NULL
    AND mp.user_id = wba.user_id
    AND mp.predicted_team_id = m.winner_team_id
)
WHERE wba.kind = 'future_sight'
  AND wba.pp_gained IS NULL;

-- -------- ledger writer --------

DROP FUNCTION IF EXISTS public.award_bonus_token(UUID, UUID, INTEGER, UUID, UUID, TEXT);

-- Credits one team one token for a closing week, once.
--
-- @param p_league_id - League the team belongs to.
-- @param p_season_id - Season the closing week belongs to.
-- @param p_week_number - The week that closed.
-- @param p_team_id - The team being credited.
-- @param p_user_id - That team's owner.
-- @param p_kind - 'pity' or 'future_sight'.
-- @param p_pp_gained - Future Sight's weekly PP for the team, else null.
-- @returns 1 when the award was written, 0 when it already existed.
CREATE OR REPLACE FUNCTION public.award_bonus_token(
  p_league_id UUID,
  p_season_id UUID,
  p_week_number INTEGER,
  p_team_id UUID,
  p_user_id UUID,
  p_kind TEXT,
  p_pp_gained INTEGER DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inserted INTEGER;
  v_action TEXT;
  v_note TEXT;
  v_transaction_id UUID;
BEGIN
  INSERT INTO public.weekly_bonus_awards (
    league_id, season_id, team_id, user_id, week_number, kind, amount, pp_gained
  )
  VALUES (
    p_league_id, p_season_id, p_team_id, p_user_id, p_week_number, p_kind, 1,
    p_pp_gained
  )
  ON CONFLICT (season_id, week_number, team_id, kind) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted = 0 THEN
    RETURN 0;
  END IF;

  v_action := CASE
    WHEN p_kind = 'pity' THEN 'pity_bonus'
    ELSE 'future_sight_bonus'
  END;
  v_note := CASE
    WHEN p_kind = 'pity' THEN 'Pity System bonus for week '
    ELSE 'Future Sight System bonus for week '
  END || p_week_number;

  INSERT INTO public.transactions (
    league_id,
    season_id,
    user_id,
    team_id,
    pokemon_id,
    action,
    quantity,
    cost_delta,
    note,
    source
  )
  VALUES (
    p_league_id,
    p_season_id,
    p_user_id,
    p_team_id,
    NULL,
    v_action,
    1,
    -1,
    v_note,
    v_action
  )
  RETURNING id INTO v_transaction_id;

  UPDATE public.weekly_bonus_awards
  SET transaction_id = v_transaction_id
  WHERE season_id = p_season_id
    AND week_number = p_week_number
    AND team_id = p_team_id
    AND kind = p_kind;

  RETURN 1;
END;
$$;

REVOKE ALL ON FUNCTION public.award_bonus_token(UUID, UUID, INTEGER, UUID, UUID, TEXT, INTEGER) FROM PUBLIC;

-- -------- weekly Future Sight ranking --------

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
        v_team.weekly_pp
      );
    END IF;
  END LOOP;

  RETURN v_awarded;
END;
$$;

REVOKE ALL ON FUNCTION public.award_week_bonus_tokens(UUID, UUID, INTEGER) FROM PUBLIC;

-- -------- standings support --------

-- Prediction points earned on one week's matches, per team. Used by the
-- standings panel to show the gain beside the season total.
CREATE OR REPLACE FUNCTION public.week_prediction_points_for(
  p_league_id UUID,
  p_season_id UUID,
  p_week_number INTEGER
)
RETURNS TABLE (team_id UUID, prediction_points BIGINT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to view standings.';
  END IF;

  IF NOT public.is_active_league_member(p_league_id) THEN
    RAISE EXCEPTION 'You are not an active member of this league.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.seasons s
    WHERE s.id = p_season_id AND s.league_id = p_league_id
  ) THEN
    RAISE EXCEPTION 'That season does not belong to this league.';
  END IF;

  RETURN QUERY
  SELECT
    t.id AS team_id,
    (
      SELECT COUNT(*)::BIGINT
      FROM public.match_predictions mp
      JOIN public.matches m ON m.id = mp.match_id
      WHERE m.league_id = p_league_id
        AND m.season_id = p_season_id
        AND m.week_number = p_week_number
        AND NOT m.is_playoff
        AND m.status IN ('completed', 'forfeit')
        AND m.winner_team_id IS NOT NULL
        AND mp.user_id = t.owner_user_id
        AND mp.predicted_team_id = m.winner_team_id
    ) AS prediction_points
  FROM public.teams t
  WHERE t.league_id = p_league_id
    AND t.season_id = p_season_id;
END;
$$;

REVOKE ALL ON FUNCTION public.week_prediction_points_for(UUID, UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.week_prediction_points_for(UUID, UUID, INTEGER) TO authenticated;

NOTIFY pgrst, 'reload schema';
