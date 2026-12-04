-- Allows a zero-week regular season and randomises its playoff seeds.
--
-- A league can be set up to skip the regular season: `generate_schedule` now
-- accepts p_weeks = 0, creates no round-robin matches, and leaves the playoff
-- bracket as the only schedule. Because every team is then 0-0, the normal
-- standings order is just alphabetical, so the first bracket build draws the
-- seeds at random instead. The seeds freeze in playoff_state_json as usual, so
-- a mid-playoff rebuild keeps the bracket it started with.

CREATE OR REPLACE FUNCTION public.generate_schedule(
  p_league_id UUID,
  p_weeks INTEGER,
  p_match_format TEXT,
  p_playoff_team_count INTEGER,
  p_playoff_match_format TEXT,
  p_playoff_format TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_season_id UUID;
  v_teams UUID[];
  v_team_count INTEGER;
  v_n INTEGER;
  v_cycle INTEGER;
  v_list UUID[];
  v_new UUID[];
  v_pair_a UUID[];
  v_pair_b UUID[];
  v_last_keys TEXT[];
  v_keys TEXT[];
  v_attempt INTEGER;
  v_created INTEGER := 0;
  v_repeat BOOLEAN;
  v_a UUID;
  v_b UUID;
  v_w INTEGER;
  v_i INTEGER;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to generate a schedule.';
  END IF;

  IF NOT public.is_league_owner(p_league_id) THEN
    RAISE EXCEPTION 'Only the league owner can generate the schedule.';
  END IF;

  IF p_weeks IS NULL OR p_weeks < 0 THEN
    RAISE EXCEPTION 'Regular season weeks cannot be negative.';
  END IF;

  IF p_match_format NOT IN ('single', 'best_of_3') THEN
    RAISE EXCEPTION 'Invalid regular season match format.';
  END IF;

  IF p_playoff_team_count IS NULL OR p_playoff_team_count < 0 THEN
    RAISE EXCEPTION 'Invalid playoff team count.';
  END IF;

  IF p_playoff_match_format NOT IN ('single', 'best_of_3') THEN
    RAISE EXCEPTION 'Invalid playoff match format.';
  END IF;

  IF p_playoff_format NOT IN ('single_elimination', 'double_elimination') THEN
    RAISE EXCEPTION 'Invalid playoff format.';
  END IF;

  SELECT s.id INTO v_season_id
  FROM public.seasons s
  WHERE s.league_id = p_league_id AND s.status <> 'archived'
  ORDER BY s.season_number DESC
  LIMIT 1;

  IF v_season_id IS NULL THEN
    RAISE EXCEPTION 'This league has no active season.';
  END IF;

  SELECT COUNT(*)::INTEGER INTO v_team_count
  FROM public.teams
  WHERE league_id = p_league_id AND season_id = v_season_id;

  IF p_playoff_team_count > v_team_count THEN
    RAISE EXCEPTION 'Playoff teams cannot exceed the league size of %.', v_team_count;
  END IF;

  -- With no regular season the bracket is the whole competition, so there must
  -- be a field to run.
  IF p_weeks = 0 AND COALESCE(p_playoff_team_count, 0) < 2 THEN
    RAISE EXCEPTION 'A league with no regular season needs at least two playoff teams.';
  END IF;

  INSERT INTO public.league_settings (league_id, season_id, regular_season_weeks, match_format, playoff_team_count, playoff_match_format, playoff_format, updated_at)
  VALUES (p_league_id, v_season_id, p_weeks, p_match_format, p_playoff_team_count, p_playoff_match_format, p_playoff_format, NOW())
  ON CONFLICT (league_id, season_id)
  DO UPDATE SET
    regular_season_weeks = EXCLUDED.regular_season_weeks,
    match_format = EXCLUDED.match_format,
    playoff_team_count = EXCLUDED.playoff_team_count,
    playoff_match_format = EXCLUDED.playoff_match_format,
    playoff_format = EXCLUDED.playoff_format,
    updated_at = NOW();

  -- Replace any prior schedule for this season (results cascade with matches).
  DELETE FROM public.matches WHERE league_id = p_league_id AND season_id = v_season_id;
  UPDATE public.league_settings SET playoff_state_json = '{}'::jsonb, updated_at = NOW() WHERE season_id = v_season_id;

  SELECT ARRAY_AGG(t.id) INTO v_teams
  FROM public.teams t
  WHERE t.league_id = p_league_id AND t.season_id = v_season_id;

  IF v_teams IS NULL OR array_length(v_teams, 1) < 2 THEN
    RAISE EXCEPTION 'At least two teams are required to generate a schedule.';
  END IF;

  v_list := v_teams;
  v_n := array_length(v_list, 1);

  IF v_n % 2 = 1 THEN
    v_list := v_list || ARRAY[NULL::UUID];
    v_n := v_n + 1;
  END IF;

  v_cycle := v_n - 1;
  v_last_keys := ARRAY[]::TEXT[];

  FOR v_w IN 1..p_weeks LOOP
    IF (v_w - 1) % v_cycle = 0 THEN
      v_list := public.shuffle_uuid_array(v_list);
    END IF;

    v_attempt := 0;
    LOOP
      v_pair_a := ARRAY[]::UUID[];
      v_pair_b := ARRAY[]::UUID[];
      v_keys := ARRAY[]::TEXT[];

      FOR v_i IN 1..(v_n / 2) LOOP
        v_a := v_list[v_i];
        v_b := v_list[v_n + 1 - v_i];
        IF v_a IS NULL OR v_b IS NULL OR v_a = v_b THEN
          CONTINUE;
        END IF;
        v_pair_a := array_append(v_pair_a, v_a);
        v_pair_b := array_append(v_pair_b, v_b);
        v_keys := v_keys || ARRAY[
          LEAST(v_a::TEXT, v_b::TEXT) || '~' || GREATEST(v_a::TEXT, v_b::TEXT)
        ];
      END LOOP;

      SELECT EXISTS (
        SELECT 1 FROM unnest(v_keys) k WHERE k = ANY (v_last_keys)
      ) INTO v_repeat;

      v_attempt := v_attempt + 1;
      EXIT WHEN NOT v_repeat OR v_attempt >= 12;

      v_list := public.shuffle_uuid_array(v_list);
    END LOOP;

    FOR v_i IN 1..array_length(v_pair_a, 1) LOOP
      v_a := v_pair_a[v_i];
      v_b := v_pair_b[v_i];

      IF random() >= 0.5 THEN
        v_a := v_pair_b[v_i];
        v_b := v_pair_a[v_i];
      END IF;

      INSERT INTO public.matches (league_id, season_id, week_number, is_playoff, player_1_team_id, player_2_team_id, status, bracket_phase)
      VALUES (p_league_id, v_season_id, v_w, FALSE, v_a, v_b, 'scheduled', NULL);
      v_created := v_created + 1;
    END LOOP;

    v_last_keys := v_keys;

    v_new := ARRAY[v_list[1], v_list[v_n]]::UUID[];
    IF v_n > 2 THEN
      FOR v_i IN 2..(v_n - 1) LOOP
        v_new := v_new || ARRAY[v_list[v_i]]::UUID[];
      END LOOP;
    END IF;
    v_list := v_new;
  END LOOP;

  RETURN v_created;
END;
$$;

CREATE OR REPLACE FUNCTION public.generate_playoff_round(p_league_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_season_id UUID;
  v_season_status TEXT;
  v_playoff_teams INTEGER;
  v_playoff_format TEXT;
  v_base_weeks INTEGER;
  v_team_count INTEGER;
  v_state JSONB;
  v_seeds UUID[];
  v_j INTEGER;
  v_count INTEGER;
  v_press INTEGER;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to manage the playoff bracket.';
  END IF;

  IF NOT public.is_league_owner(p_league_id) THEN
    RAISE EXCEPTION 'Only the league owner can manage the playoff bracket.';
  END IF;

  SELECT s.id, s.status INTO v_season_id, v_season_status
  FROM public.seasons s
  WHERE s.league_id = p_league_id
  ORDER BY s.season_number DESC
  LIMIT 1;

  IF v_season_id IS NULL THEN
    RAISE EXCEPTION 'This league has no seasons yet.';
  END IF;

  IF v_season_status <> 'draft_complete' THEN
    RAISE EXCEPTION 'The playoff bracket unlocks once the draft is complete.';
  END IF;

  SELECT COALESCE(playoff_team_count, 0),
         COALESCE(playoff_format, 'single_elimination'),
         COALESCE(regular_season_weeks, 0)
  INTO v_playoff_teams, v_playoff_format, v_base_weeks
  FROM public.league_settings
  WHERE season_id = v_season_id;

  SELECT COUNT(*)::INTEGER INTO v_team_count
  FROM public.teams
  WHERE league_id = p_league_id AND season_id = v_season_id;

  IF v_playoff_teams < 2 THEN
    RAISE EXCEPTION 'A playoff bracket needs at least 2 teams; this league is configured for %.', v_playoff_teams;
  END IF;

  IF v_playoff_teams > v_team_count THEN
    RAISE EXCEPTION 'A playoff bracket cannot be larger than the league; this league has % teams and is configured for %.', v_team_count, v_playoff_teams;
  END IF;

  v_state := COALESCE(
    (SELECT playoff_state_json FROM public.league_settings WHERE season_id = v_season_id),
    '{}'::jsonb
  );

  v_seeds := ARRAY[]::UUID[];

  IF jsonb_typeof(v_state -> 'seeds') = 'array'
     AND jsonb_array_length(v_state -> 'seeds') >= v_playoff_teams THEN
    FOR v_j IN 0..(jsonb_array_length(v_state -> 'seeds') - 1) LOOP
      v_seeds := v_seeds || ARRAY[(v_state -> 'seeds' ->> v_j)::UUID]::UUID[];
    END LOOP;
  END IF;

  IF array_length(v_seeds, 1) IS NULL THEN
    IF v_base_weeks = 0 THEN
      /*
       * No regular season: every team is 0-0, so the standings order would just
       * be alphabetical. Randomise it so the bracket is a fair draw.
       */
      SELECT ARRAY_AGG(t.id ORDER BY random())
      INTO v_seeds
      FROM public.teams t
      WHERE t.league_id = p_league_id
        AND t.season_id = v_season_id;
    ELSE
      SELECT ARRAY_AGG(st.team_id ORDER BY st.wins DESC, st.losses ASC, st.ko_diff DESC, st.team_name ASC)
      INTO v_seeds
      FROM public.season_standings(p_league_id) st;
    END IF;

    IF v_seeds IS NULL OR array_length(v_seeds, 1) < v_playoff_teams THEN
      RAISE EXCEPTION 'The bracket needs at least % teams.', v_playoff_teams;
    END IF;

    v_seeds := v_seeds[1:v_playoff_teams];
    v_state := jsonb_set(v_state, '{seeds}', to_jsonb(v_seeds));
    UPDATE public.league_settings
    SET playoff_state_json = v_state, updated_at = NOW()
    WHERE season_id = v_season_id;
  END IF;

  SELECT COALESCE(MAX(m.playoff_round_no), 0) + 1 INTO v_press
  FROM public.matches m
  WHERE m.league_id = p_league_id
    AND m.season_id = v_season_id
    AND m.is_playoff;

  v_count := public.playoff_advance(
    p_league_id, v_season_id, v_base_weeks, v_seeds, v_playoff_teams, v_playoff_format
  );

  PERFORM public.playoff_settle_pending_byes(p_league_id, v_season_id);

  PERFORM public.toilet_advance(
    p_league_id, v_season_id, v_base_weeks, v_playoff_teams, v_press
  );

  PERFORM public.playoff_settle_pending_byes(p_league_id, v_season_id);

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_schedule(UUID, INTEGER, TEXT, INTEGER, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.generate_schedule(UUID, INTEGER, TEXT, INTEGER, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.generate_playoff_round(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.generate_playoff_round(UUID) TO authenticated;

-- Force PostgREST to pick up the new function bodies immediately.
NOTIFY pgrst, 'reload schema';
