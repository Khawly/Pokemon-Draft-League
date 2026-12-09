-- Draft pause: realtime propagation and a server-side pick guard.
--
-- Pausing writes seasons.draft_paused_at, but the draft page only subscribed to
-- the draft tables, so other members kept their running clock until the next
-- 20-second poll. Publishing seasons makes pause and resume reach every open
-- draft page through the same invalidation path as a pick.
--
-- The pick resolver already ignores a paused draft, but make_draft_pick did not:
-- a member could still submit a selection (or pass) while the owner had the
-- timer frozen. The function is recreated with an explicit pause check so the
-- rule is enforced in the database, not only by the disabled controls.

-- Realtime filtering needs the league_id in the old tuple for reliable DELETE
-- delivery; updates (pause/resume) carry the full new row either way. Seasons
-- rows are small and change only a few times per draft.
ALTER TABLE public.seasons REPLICA IDENTITY FULL;

-- Add seasons to the realtime publication, idempotently. The draft page
-- subscribes with a league filter, which the SELECT policy already scopes to
-- active members.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'seasons'
  ) THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.seasons';
  END IF;
END;
$$;

-- Recreates make_draft_pick unchanged except for the pause guard. The function
-- remains SECURITY DEFINER with the same grants (CREATE OR REPLACE preserves
-- them), and timeout/bot resolution still calls insert_draft_pick directly.
--
-- @param p_league_id - The league whose draft is being picked from.
-- @param p_pokemon_id - The slug of the Pokemon to draft (NULL to pass).
-- @returns The recorded pick's season/round/pick metadata and season status.
CREATE OR REPLACE FUNCTION public.make_draft_pick(
  p_league_id UUID,
  p_pokemon_id TEXT DEFAULT NULL
)
RETURNS TABLE (season_id UUID, overall_pick INTEGER, round_number INTEGER, pick_in_round INTEGER, status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_turn RECORD;
  v_species TEXT;
  v_tier INTEGER;
  v_cost INTEGER;
  v_enable_costs BOOLEAN;
  v_per_team BOOLEAN;
  v_budget INTEGER;
  v_override INTEGER;
  v_spent INTEGER;
BEGIN
  -- Resolve and validate the on-turn team (raises for non-members/inactive).
  FOR v_turn IN SELECT * FROM public.get_draft_turn(p_league_id) LOOP
    EXIT;
  END LOOP;

  IF auth.uid() <> v_turn.on_turn_user_id THEN
    RAISE EXCEPTION 'It is not your turn to make a pick.';
  END IF;

  -- A frozen clock must not accept a pick or a pass, even if a stale client
  -- still shows the controls. Timeout resolution checks the pause before it
  -- writes, so this guard covers the human path without blocking a forced
  -- server settlement.
  IF EXISTS (
    SELECT 1
    FROM public.seasons s
    WHERE s.id = v_turn.season_id
      AND s.draft_paused_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'The draft is paused. Wait for the owner to resume it.';
  END IF;

  SELECT
    COALESCE(ls.enable_pokemon_costs, FALSE),
    COALESCE(ls.allow_per_team_salary, FALSE)
  INTO v_enable_costs, v_per_team
  FROM public.league_settings ls
  WHERE ls.season_id = v_turn.season_id;

  IF p_pokemon_id IS NULL THEN
    RETURN QUERY
    SELECT ins.season_id, v_turn.overall_pick, v_turn.round_number,
           v_turn.pick_in_round, ins.status
    FROM public.insert_draft_pick(
      p_league_id, v_turn.season_id, v_turn.team_id, auth.uid(),
      v_turn.round_number, v_turn.pick_in_round, v_turn.overall_pick,
      NULL, NULL, 0, 0, TRUE
    ) AS ins;
    RETURN;
  END IF;

  -- Resolve species/tier from the season's draft pool (any active pool, or all
  -- pools when none has been marked active), matching start_draft's scope.
  SELECT dpp.species_name, dpp.tier_value INTO v_species, v_tier
  FROM public.draft_pool_pokemon dpp
  JOIN public.draft_pools dp ON dp.id = dpp.draft_pool_id
  WHERE dp.season_id = v_turn.season_id
    AND dpp.pokemon_id = p_pokemon_id
    AND dpp.is_in_pool = TRUE
    AND (
      dp.is_active = TRUE
      OR NOT EXISTS (
        SELECT 1 FROM public.draft_pools a
        WHERE a.season_id = v_turn.season_id AND a.is_active = TRUE
      )
    )
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'That Pokemon is not in the draft pool.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.draft_picks d
    WHERE d.season_id = v_turn.season_id AND d.pokemon_id = p_pokemon_id
  ) THEN
    RAISE EXCEPTION 'That Pokemon has already been drafted.';
  END IF;

  -- Also refuse to re-draft a species already on any roster from earlier data.
  IF EXISTS (
    SELECT 1 FROM public.team_roster r
    JOIN public.teams t ON t.id = r.team_id
    WHERE t.season_id = v_turn.season_id AND r.pokemon_id = p_pokemon_id
  ) THEN
    RAISE EXCEPTION 'That Pokemon is already on a roster.';
  END IF;

  v_cost := 0;
  IF v_enable_costs THEN
    v_cost := v_tier;

    SELECT COALESCE(SUM(d.cost_delta), 0) INTO v_spent
    FROM public.draft_picks d
    WHERE d.season_id = v_turn.season_id AND d.team_id = v_turn.team_id;

    IF v_per_team THEN
      SELECT t.total_salary_override INTO v_override
      FROM public.teams t
      WHERE t.id = v_turn.team_id;
      v_budget := v_override;
    END IF;

    IF v_budget IS NULL THEN
      SELECT ls.total_token_salary INTO v_budget
      FROM public.league_settings ls
      WHERE ls.season_id = v_turn.season_id;
    END IF;

    IF v_budget IS NULL OR (v_budget - v_spent - v_cost) < 0 THEN
      RAISE EXCEPTION 'This pick would put your salary below 0.';
    END IF;
  END IF;

  RETURN QUERY
  SELECT ins.season_id, v_turn.overall_pick, v_turn.round_number,
         v_turn.pick_in_round, ins.status
  FROM public.insert_draft_pick(
    p_league_id, v_turn.season_id, v_turn.team_id, auth.uid(),
    v_turn.round_number, v_turn.pick_in_round, v_turn.overall_pick,
    p_pokemon_id, v_species, v_tier, v_cost, FALSE
  ) AS ins;
  RETURN;
END;
$$;
