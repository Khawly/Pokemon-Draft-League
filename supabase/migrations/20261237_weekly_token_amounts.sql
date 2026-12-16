-- Configurable weekly token payouts for the allowance and bonus systems.
--
-- The Weekly Allowance, Pity System, and Future Sight System each credited one
-- token to every qualifying team when a regular-season week closed. Owners can
-- now choose between 1 and 20 tokens per team per week for each system. The
-- columns default to 1, so leagues that never touch the setting keep paying
-- exactly what they paid before.
--
-- Amounts are read when a week closes, so changing the setting only affects
-- later weeks. Award rows record the amount that was actually credited, and the
-- ledger rows carry the same quantity and cost delta, so every balance and
-- history view keeps reading the existing columns.

-- -------- settings --------

ALTER TABLE public.league_settings
  ADD COLUMN IF NOT EXISTS weekly_allowance_amount INTEGER NOT NULL DEFAULT 1
    CHECK (weekly_allowance_amount BETWEEN 1 AND 20);

ALTER TABLE public.league_settings
  ADD COLUMN IF NOT EXISTS pity_system_amount INTEGER NOT NULL DEFAULT 1
    CHECK (pity_system_amount BETWEEN 1 AND 20);

ALTER TABLE public.league_settings
  ADD COLUMN IF NOT EXISTS future_sight_amount INTEGER NOT NULL DEFAULT 1
    CHECK (future_sight_amount BETWEEN 1 AND 20);

-- -------- weekly allowance --------

-- Credits the configured number of tokens to every team in the season for a
-- closing week, once. The amount comes from league_settings and is copied to
-- both the award row and the ledger transaction so history keeps the figure
-- that was paid even if the owner changes the setting later.
--
-- @param p_league_id - League whose setting gates the award.
-- @param p_season_id - Season the closing week belongs to.
-- @param p_week_number - The week that closed.
-- @param p_trigger - 'deadline' or 'week_complete', for the audit row.
-- @returns How many teams were credited on this call.
CREATE OR REPLACE FUNCTION public.award_weekly_allowance(
  p_league_id UUID,
  p_season_id UUID,
  p_week_number INTEGER,
  p_trigger TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_enabled BOOLEAN;
  v_amount INTEGER;
  v_team RECORD;
  v_awarded INTEGER := 0;
  v_inserted INTEGER;
BEGIN
  SELECT
    COALESCE(ls.weekly_allowance_enabled, FALSE),
    COALESCE(ls.weekly_allowance_amount, 1)
  INTO v_enabled, v_amount
  FROM public.league_settings ls
  WHERE ls.league_id = p_league_id
    AND ls.season_id = p_season_id;

  IF NOT COALESCE(v_enabled, FALSE) OR COALESCE(p_week_number, 0) < 1 THEN
    RETURN 0;
  END IF;

  FOR v_team IN
    SELECT t.id, t.owner_user_id
    FROM public.teams t
    WHERE t.league_id = p_league_id
      AND t.season_id = p_season_id
  LOOP
    INSERT INTO public.weekly_allowance_awards (
      league_id,
      season_id,
      team_id,
      user_id,
      week_number,
      amount,
      trigger_source
    )
    VALUES (
      p_league_id,
      p_season_id,
      v_team.id,
      v_team.owner_user_id,
      p_week_number,
      v_amount,
      CASE WHEN p_trigger = 'deadline' THEN 'deadline' ELSE 'week_complete' END
    )
    ON CONFLICT (season_id, week_number, team_id) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    IF v_inserted > 0 THEN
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
        v_team.owner_user_id,
        v_team.id,
        NULL,
        'weekly_allowance',
        v_amount,
        -v_amount,
        'Weekly allowance for week ' || p_week_number,
        'weekly_allowance'
      );

      v_awarded := v_awarded + 1;
    END IF;
  END LOOP;

  RETURN v_awarded;
END;
$$;

REVOKE ALL ON FUNCTION public.award_weekly_allowance(UUID, UUID, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;

-- -------- owner toggle and amount --------

-- The two-argument toggle is replaced by a three-argument version that stores
-- the token amount alongside the enabled flag. p_amount defaults to 1 so a
-- client still on the old payload keeps working during a rollout.
DROP FUNCTION IF EXISTS public.set_weekly_allowance(UUID, BOOLEAN);

CREATE OR REPLACE FUNCTION public.set_weekly_allowance(
  p_league_id UUID,
  p_enabled BOOLEAN,
  p_amount INTEGER DEFAULT 1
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

  IF p_amount IS NULL OR p_amount < 1 OR p_amount > 20 THEN
    RAISE EXCEPTION 'Weekly allowance must be a whole number between 1 and 20.';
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
      weekly_allowance_amount = p_amount,
      updated_at = NOW()
  WHERE league_id = p_league_id
    AND season_id = v_season_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_weekly_allowance(UUID, BOOLEAN, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_weekly_allowance(UUID, BOOLEAN, INTEGER) TO authenticated;

-- -------- pity and future sight ledger writer --------

DROP FUNCTION IF EXISTS public.award_bonus_token(UUID, UUID, INTEGER, UUID, UUID, TEXT, INTEGER);

-- Credits one team the configured number of tokens for a closing week, once.
--
-- @param p_league_id - League the team belongs to.
-- @param p_season_id - Season the closing week belongs to.
-- @param p_week_number - The week that closed.
-- @param p_team_id - The team being credited.
-- @param p_user_id - That team's owner.
-- @param p_kind - 'pity' or 'future_sight'.
-- @param p_pp_gained - Future Sight's weekly PP for the team, else null.
-- @param p_amount - Tokens to credit; 1-20.
-- @returns 1 when the award was written, 0 when it already existed.
CREATE OR REPLACE FUNCTION public.award_bonus_token(
  p_league_id UUID,
  p_season_id UUID,
  p_week_number INTEGER,
  p_team_id UUID,
  p_user_id UUID,
  p_kind TEXT,
  p_pp_gained INTEGER DEFAULT NULL,
  p_amount INTEGER DEFAULT 1
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inserted INTEGER;
  v_amount INTEGER;
  v_action TEXT;
  v_note TEXT;
  v_transaction_id UUID;
BEGIN
  IF p_amount IS NULL OR p_amount < 1 OR p_amount > 20 THEN
    RAISE EXCEPTION 'Bonus tokens must be a whole number between 1 and 20.';
  END IF;

  v_amount := p_amount;

  INSERT INTO public.weekly_bonus_awards (
    league_id, season_id, team_id, user_id, week_number, kind, amount, pp_gained
  )
  VALUES (
    p_league_id, p_season_id, p_team_id, p_user_id, p_week_number, p_kind,
    v_amount, p_pp_gained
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
    v_amount,
    -v_amount,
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

REVOKE ALL ON FUNCTION public.award_bonus_token(UUID, UUID, INTEGER, UUID, UUID, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;

-- -------- weekly bonus awards --------

-- Awards the Pity and Future Sight systems for one closing regular-season week.
--
-- Pity takes the bottom five by wins (lowest), losses (highest), and KO diff
-- (lowest); Future Sight takes the top five by that week's prediction points,
-- then the same record order. The fifth row's rank is the cut-off, and every
-- team sharing that rank is included, so ties can widen a slice beyond five.
-- With five or fewer teams the whole league qualifies. Each system pays the
-- amount stored in league_settings, between 1 and 20 tokens.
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
  v_pity_amount INTEGER;
  v_future_sight_amount INTEGER;
  v_team RECORD;
  v_awarded INTEGER := 0;
BEGIN
  SELECT
    COALESCE(ls.pity_system_enabled, FALSE),
    COALESCE(ls.future_sight_enabled, FALSE),
    COALESCE(ls.pity_system_amount, 1),
    COALESCE(ls.future_sight_amount, 1)
  INTO v_pity, v_future_sight, v_pity_amount, v_future_sight_amount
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
        'pity',
        NULL,
        v_pity_amount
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
        v_team.weekly_pp::INTEGER,
        v_future_sight_amount
      );
    END IF;
  END LOOP;

  RETURN v_awarded;
END;
$$;

REVOKE ALL ON FUNCTION public.award_week_bonus_tokens(UUID, UUID, INTEGER) FROM PUBLIC;

NOTIFY pgrst, 'reload schema';
