-- Pity and Future Sight weekly token systems.
--
-- Two optional league settings that credit one token per qualifying team when a
-- regular-season week closes. Both are evaluated after the week's matches are
-- settled, so the table and the prediction points already include that week.
--
--   Pity System        - the bottom five teams in the standings.
--   Future Sight System - the top five teams in prediction points.
--
-- The same close paths that award the weekly allowance call the new function, so
-- a week closes exactly once whether it ends at the deadline, when its last match
-- is settled, or when the owner progresses it by hand. Playoff weeks never reach
-- it: the week pointer only advances through the regular season, and the final
-- regular week is recognised by regular_season_completed_at.
--
-- The rankings come from season_team_totals, a private helper that also backs
-- season_standings_for. Sharing it means the panel the owner reads and the awards
-- the teams receive can never sort differently.

-- -------- settings --------

-- Opt-in per season. Off by default so existing leagues keep their current economy.
ALTER TABLE public.league_settings
  ADD COLUMN IF NOT EXISTS pity_system_enabled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.league_settings
  ADD COLUMN IF NOT EXISTS future_sight_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- -------- award ledger --------

-- One row per team, week, and system, so a week that closes through several paths
-- credits no team twice. The token movement itself is written to `transactions`,
-- which is what every balance read sums.
CREATE TABLE IF NOT EXISTS public.weekly_bonus_awards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id UUID NOT NULL REFERENCES public.leagues(id) ON DELETE CASCADE,
  season_id UUID NOT NULL REFERENCES public.seasons(id) ON DELETE CASCADE,
  team_id UUID NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  week_number INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pity', 'future_sight')),
  amount INTEGER NOT NULL DEFAULT 1 CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (season_id, week_number, team_id, kind)
);

-- The Members Settings token history reads one season's awards newest first.
CREATE INDEX IF NOT EXISTS weekly_bonus_awards_season_created_idx
  ON public.weekly_bonus_awards (season_id, created_at DESC);

ALTER TABLE public.weekly_bonus_awards ENABLE ROW LEVEL SECURITY;

-- Members can see the awards granted in their league; writes are trigger-only.
DROP POLICY IF EXISTS "League members can view weekly bonus awards"
  ON public.weekly_bonus_awards;
CREATE POLICY "League members can view weekly bonus awards"
ON public.weekly_bonus_awards
FOR SELECT
TO authenticated
USING (public.is_active_league_member(league_id));

GRANT SELECT ON public.weekly_bonus_awards TO authenticated;

-- Widens the ledger vocabulary with the two pure token credits.
ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS transactions_action_check;

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_action_check
  CHECK (action IN (
    'added',
    'dropped',
    'trade_in',
    'trade_out',
    'token_transfer',
    'weekly_allowance',
    'token_adjustment',
    'pity_bonus',
    'future_sight_bonus'
  ));

ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS transactions_source_check;

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_source_check
  CHECK (source IN (
    'draft_pick',
    'free_agent_pickup',
    'trade',
    'release',
    'weekly_allowance',
    'token_adjustment',
    'pity_bonus',
    'future_sight_bonus'
  ));

-- -------- shared rankings --------

-- Per-team regular-season totals, without the viewer checks season_standings_for
-- applies. Internal only: the standings RPC is the public entry point.
CREATE OR REPLACE FUNCTION public.season_team_totals(
  p_league_id UUID,
  p_season_id UUID
)
RETURNS TABLE (
  team_id UUID,
  owner_user_id UUID,
  team_name TEXT,
  wins BIGINT,
  losses BIGINT,
  ko_diff BIGINT,
  prediction_points BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_match_format TEXT := 'best_of_3';
  v_league_format TEXT := '6v6';
  v_games_to_win INTEGER := 2;
  v_team_size INTEGER := 6;
  v_double_forfeit_diff BIGINT := -12;
BEGIN
  SELECT COALESCE(ls.match_format, 'best_of_3'), COALESCE(ls.league_format, '6v6')
  INTO v_match_format, v_league_format
  FROM public.league_settings ls
  WHERE ls.season_id = p_season_id;

  v_games_to_win := CASE WHEN v_match_format = 'single' THEN 1 ELSE 2 END;
  v_team_size := CASE WHEN v_league_format = '4v4' THEN 4 ELSE 6 END;
  v_double_forfeit_diff := (v_games_to_win * v_team_size) * -1;

  RETURN QUERY
  SELECT
    t.id AS team_id,
    t.owner_user_id,
    COALESCE(t.team_name, '')::TEXT AS team_name,
    (SELECT COUNT(*)::BIGINT FROM public.matches m
      WHERE m.league_id = p_league_id AND m.season_id = p_season_id
        AND NOT m.is_playoff
        AND m.status IN ('completed','forfeit') AND m.winner_team_id = t.id) AS wins,
    (SELECT COUNT(*)::BIGINT FROM public.matches m
      WHERE m.league_id = p_league_id AND m.season_id = p_season_id
        AND NOT m.is_playoff
        AND m.status IN ('completed','forfeit')
        AND (m.winner_team_id IS NULL OR m.winner_team_id <> t.id)
        AND t.id IN (m.player_1_team_id, m.player_2_team_id)) AS losses,
    (SELECT COALESCE(SUM(CASE WHEN mr.winner_team_id = t.id THEN mr.pokemon_left_alive ELSE -mr.pokemon_left_alive END), 0)::BIGINT
      FROM public.match_results mr
      JOIN public.matches m ON m.id = mr.match_id
      WHERE m.league_id = p_league_id AND m.season_id = p_season_id
        AND NOT m.is_playoff
        AND mr.pokemon_left_alive IS NOT NULL
        AND t.id IN (m.player_1_team_id, m.player_2_team_id))
    + (SELECT COUNT(*)::BIGINT * v_double_forfeit_diff
      FROM public.matches m
      WHERE m.league_id = p_league_id AND m.season_id = p_season_id
        AND NOT m.is_playoff
        AND m.status IN ('completed','forfeit') AND m.winner_team_id IS NULL
        AND t.id IN (m.player_1_team_id, m.player_2_team_id))
    + (SELECT COUNT(*)::BIGINT * v_double_forfeit_diff
      FROM public.matches m
      WHERE m.league_id = p_league_id AND m.season_id = p_season_id
        AND NOT m.is_playoff
        AND m.status = 'forfeit' AND m.winner_team_id IS NOT NULL
        AND m.winner_team_id <> t.id
        AND t.id IN (m.player_1_team_id, m.player_2_team_id)) AS ko_diff,
    (SELECT COUNT(*)::BIGINT
      FROM public.match_predictions mp
      JOIN public.matches m ON m.id = mp.match_id
      WHERE m.league_id = p_league_id AND m.season_id = p_season_id
        AND mp.user_id = t.owner_user_id
        AND m.status IN ('completed','forfeit')
        AND m.winner_team_id IS NOT NULL
        AND mp.predicted_team_id = m.winner_team_id) AS prediction_points
  FROM public.teams t
  WHERE t.league_id = p_league_id AND t.season_id = p_season_id;
END;
$$;

REVOKE ALL ON FUNCTION public.season_team_totals(UUID, UUID) FROM PUBLIC;

-- Re-issues the standings RPC on top of the shared totals. Behaviour and output
-- are unchanged; the only difference is that the ranking SQL now lives once.
CREATE OR REPLACE FUNCTION public.season_standings_for(
  p_league_id UUID,
  p_season_id UUID
)
RETURNS TABLE (
  team_id UUID,
  team_name TEXT,
  wins BIGINT,
  losses BIGINT,
  ko_diff BIGINT,
  prediction_points BIGINT
)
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
    st.team_id,
    st.team_name,
    st.wins,
    st.losses,
    st.ko_diff,
    st.prediction_points
  FROM public.season_team_totals(p_league_id, p_season_id) st
  ORDER BY st.wins DESC, st.losses ASC, st.ko_diff DESC, st.team_name ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.season_standings_for(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.season_standings_for(UUID, UUID) TO authenticated;

-- -------- awarding --------

-- Credits one team one token for a closing week, once.
--
-- @param p_league_id - League the team belongs to.
-- @param p_season_id - Season the closing week belongs to.
-- @param p_week_number - The week that closed.
-- @param p_team_id - The team being credited.
-- @param p_user_id - That team's owner.
-- @param p_kind - 'pity' or 'future_sight'.
-- @returns 1 when the award was written, 0 when it already existed.
CREATE OR REPLACE FUNCTION public.award_bonus_token(
  p_league_id UUID,
  p_season_id UUID,
  p_week_number INTEGER,
  p_team_id UUID,
  p_user_id UUID,
  p_kind TEXT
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
BEGIN
  INSERT INTO public.weekly_bonus_awards (
    league_id, season_id, team_id, user_id, week_number, kind, amount
  )
  VALUES (
    p_league_id, p_season_id, p_team_id, p_user_id, p_week_number, p_kind, 1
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
  );

  RETURN 1;
END;
$$;

REVOKE ALL ON FUNCTION public.award_bonus_token(UUID, UUID, INTEGER, UUID, UUID, TEXT) FROM PUBLIC;

-- Awards the Pity and Future Sight systems for one closing regular-season week.
--
-- The bottom five of the standings order and the top five of prediction points
-- each receive one token. With fewer than five teams the qualifying set is the
-- whole league, since both slices are bounded by the number of teams rather than
-- padded. Ties use the standings order as the tiebreak.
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
    SELECT
      ranked.team_id,
      ranked.owner_user_id,
      ranked.standing_rank,
      ranked.pp_rank,
      ranked.team_count
    FROM (
      SELECT
        st.team_id,
        st.owner_user_id,
        ROW_NUMBER() OVER (
          ORDER BY st.wins DESC, st.losses ASC, st.ko_diff DESC, st.team_name ASC
        ) AS standing_rank,
        ROW_NUMBER() OVER (
          ORDER BY st.prediction_points DESC, st.wins DESC, st.losses ASC,
            st.ko_diff DESC, st.team_name ASC
        ) AS pp_rank,
        COUNT(*) OVER () AS team_count
      FROM public.season_team_totals(p_league_id, p_season_id) st
    ) ranked
  LOOP
    IF v_pity AND v_team.standing_rank > v_team.team_count - 5 THEN
      v_awarded := v_awarded + public.award_bonus_token(
        p_league_id,
        p_season_id,
        p_week_number,
        v_team.team_id,
        v_team.owner_user_id,
        'pity'
      );
    END IF;

    IF v_future_sight AND v_team.pp_rank <= 5 THEN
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

-- -------- close paths --------

-- Awards the closed week as soon as its last non-playoff match is settled. Every
-- settlement path ends by updating the match status, so one trigger covers them.
CREATE OR REPLACE FUNCTION public.award_allowance_on_week_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.is_playoff THEN
    RETURN NEW;
  END IF;

  IF NEW.status NOT IN ('completed', 'forfeit', 'cancelled') THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.matches m
    WHERE m.season_id = NEW.season_id
      AND m.week_number = NEW.week_number
      AND NOT m.is_playoff
      AND m.status NOT IN ('completed', 'forfeit', 'cancelled')
  ) THEN
    RETURN NEW;
  END IF;

  PERFORM public.award_weekly_allowance(
    NEW.league_id,
    NEW.season_id,
    NEW.week_number,
    'week_complete'
  );

  PERFORM public.award_week_bonus_tokens(
    NEW.league_id,
    NEW.season_id,
    NEW.week_number
  );

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.award_allowance_on_week_complete() FROM PUBLIC;

-- Awards the closing week when the week pointer advances. The early return on
-- the allowance flag is gone: each award checks its own setting, so a league can
-- run the bonus systems without the weekly allowance.
CREATE OR REPLACE FUNCTION public.award_allowance_on_week_advance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_closed_week INTEGER := OLD.current_week;
BEGIN
  IF v_closed_week IS NULL OR v_closed_week < 1 THEN
    RETURN NEW;
  END IF;

  IF (
    NEW.current_week IS DISTINCT FROM OLD.current_week
    AND NEW.current_week > OLD.current_week
  ) OR (
    OLD.regular_season_completed_at IS NULL
    AND NEW.regular_season_completed_at IS NOT NULL
  ) THEN
    PERFORM public.award_weekly_allowance(
      NEW.league_id,
      NEW.season_id,
      v_closed_week,
      'deadline'
    );

    PERFORM public.award_week_bonus_tokens(
      NEW.league_id,
      NEW.season_id,
      v_closed_week
    );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.award_allowance_on_week_advance() FROM PUBLIC;

NOTIFY pgrst, 'reload schema';
