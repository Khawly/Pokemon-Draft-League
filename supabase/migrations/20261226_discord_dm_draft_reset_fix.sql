-- Fix Discord DMs after a draft reset.
--
-- The outbox dedupe key was season + overall pick, so a league that reset its
-- draft could never queue a DM for a pick number it had already notified in the
-- previous draft. The key now includes the draft's start stamp, which changes
-- when reset_draft/start_draft begins a new draft and stays stable across a
-- pause/resume of the same draft.
--
-- Only the dedupe key changes; the rest of the trigger is the same as 20261223.

CREATE OR REPLACE FUNCTION public.enqueue_draft_turn_dm()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_league_id UUID;
  v_league_name TEXT;
  v_season_number INTEGER;
  v_draft_format TEXT;
  v_total_rounds INTEGER;
  v_teams_count INTEGER;
  v_next_pick INTEGER;
  v_round INTEGER;
  v_pick_in_round INTEGER;
  v_team_slot INTEGER;
  v_user_id UUID;
  v_discord_user_id TEXT;
  v_dm_enabled BOOLEAN;
  v_draft_generation TEXT;
BEGIN
  -- Only a newly started pick clock matters. Pausing changes a different
  -- column; completing or resetting the draft leaves no active status.
  IF NEW.status IS DISTINCT FROM 'draft_active'
     OR NEW.draft_pick_started_at IS NULL
     OR NEW.draft_pick_started_at IS NOT DISTINCT FROM OLD.draft_pick_started_at THEN
    RETURN NEW;
  END IF;

  SELECT s.league_id, l.name, s.season_number
  INTO v_league_id, v_league_name, v_season_number
  FROM public.seasons s
  JOIN public.leagues l ON l.id = s.league_id
  WHERE s.id = NEW.id;

  SELECT ls.draft_format, COALESCE(ls.total_rounds, 1)
  INTO v_draft_format, v_total_rounds
  FROM public.league_settings ls
  WHERE ls.season_id = NEW.id;

  IF v_total_rounds IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*)::INTEGER INTO v_teams_count
  FROM public.teams t
  WHERE t.season_id = NEW.id;

  SELECT COUNT(*)::INTEGER INTO v_next_pick
  FROM public.draft_picks d
  WHERE d.season_id = NEW.id;

  v_next_pick := v_next_pick + 1;

  IF v_teams_count <= 0 OR v_next_pick > v_teams_count * v_total_rounds THEN
    RETURN NEW;
  END IF;

  -- Pick number within the round is always read left-to-right; only the team
  -- lookup reverses on even snake rounds, exactly as get_draft_turn does.
  v_round := ((v_next_pick - 1) / v_teams_count) + 1;
  v_pick_in_round := ((v_next_pick - 1) % v_teams_count) + 1;
  v_team_slot := v_pick_in_round;

  IF v_draft_format = 'snake' AND v_round % 2 = 0 THEN
    v_team_slot := v_teams_count - v_team_slot + 1;
  END IF;

  SELECT t.owner_user_id INTO v_user_id
  FROM public.teams t
  WHERE t.season_id = NEW.id AND t.draft_position = v_team_slot;

  IF v_user_id IS NULL OR public.is_test_bot_user(v_user_id) THEN
    RETURN NEW;
  END IF;

  SELECT NULLIF(btrim(p.discord_user_id), ''), COALESCE(p.discord_dm_enabled, FALSE)
  INTO v_discord_user_id, v_dm_enabled
  FROM public.profiles p
  WHERE p.id = v_user_id;

  IF v_discord_user_id IS NULL OR NOT v_dm_enabled THEN
    RETURN NEW;
  END IF;

  /*
   * A reset draft starts again with the same season id and pick numbers. Using
   * the draft start stamp as a generation marker lets a reset draft notify the
   * same pick again, while a pause/resume of one draft keeps the same key and
   * cannot send twice.
   */
  v_draft_generation :=
    COALESCE(NEW.draft_started_at, NEW.draft_pick_started_at)::text;

  INSERT INTO public.discord_dm_outbox (
    league_id, season_id, user_id, league_name, season_number,
    round_number, pick_in_round, overall_pick, dedupe_key
  ) VALUES (
    v_league_id, NEW.id, v_user_id, v_league_name, v_season_number,
    v_round, v_pick_in_round, v_next_pick,
    'draft_turn:' || NEW.id::text || ':' || v_draft_generation || ':' ||
      v_next_pick::text
  )
  ON CONFLICT (dedupe_key) DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_draft_turn_dm() FROM PUBLIC, anon, authenticated;
