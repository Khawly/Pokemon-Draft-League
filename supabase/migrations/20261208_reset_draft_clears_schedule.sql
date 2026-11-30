-- Clear the scheduled draft time when a draft is reset.
--
-- The auto-start sweep starts any draft_pending season whose draft_at has
-- passed. reset_draft put the season back into draft_pending but left draft_at
-- alone, so a reset draft was started again on the next sweep -- minutes after
-- the owner reset it, and with the old scheduled date still on the board.
--
-- Clearing draft_at makes a reset a real return to "not scheduled yet". The
-- owner sets a new date or presses Start Draft. The draft-time notification
-- trigger reports the cleared date to the league, which is intentional: members
-- should know the old automatic start is no longer pending.
--
-- Everything else in reset_draft is unchanged from 20261132.

CREATE OR REPLACE FUNCTION public.reset_draft(
  p_league_id UUID
)
RETURNS TABLE (season_id UUID, status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_season_id UUID;
  v_status TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to reset the draft.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.leagues l
    WHERE l.id = p_league_id AND l.owner_id = v_user_id
  ) THEN
    RAISE EXCEPTION 'Only the league owner can reset the draft.';
  END IF;

  SELECT s.id, s.status INTO v_season_id, v_status
  FROM public.seasons s
  WHERE s.league_id = p_league_id
  ORDER BY s.season_number DESC
  LIMIT 1;

  IF v_season_id IS NULL THEN
    RAISE EXCEPTION 'No active season exists for this league.';
  END IF;

  IF v_status = 'draft_pending' THEN
    RETURN QUERY SELECT v_season_id, 'draft_pending';
    RETURN;
  END IF;

  /*
   * Tear the season down in dependency order.
   *
   * Matches and trades go first and are named explicitly, even though every one of
   * these tables hangs off public.teams by ON DELETE CASCADE. Deleting them up
   * front means the cascades have nothing left to reach, so the result is the same
   * whatever order the planner happens to run the statements in, and the blast
   * radius of a reset is written down rather than inferred from the schema.
   *
   * matches takes match_results and match_scheduling_proposals with it; trades
   * takes trade_items. See the header for why the trade rows must go too rather
   * than surviving as empty shells.
   */
  DELETE FROM public.matches m
  WHERE m.league_id = p_league_id AND m.season_id = v_season_id;

  DELETE FROM public.trades t
  WHERE t.league_id = p_league_id AND t.season_id = v_season_id;

  DELETE FROM public.transactions x
  WHERE x.league_id = p_league_id AND x.season_id = v_season_id;

  DELETE FROM public.team_roster r
  USING public.teams t
  WHERE r.team_id = t.id
    AND t.league_id = p_league_id
    AND t.season_id = v_season_id;

  DELETE FROM public.draft_picks d
  WHERE d.league_id = p_league_id AND d.season_id = v_season_id;

  DELETE FROM public.draft_priority_lists pl
  WHERE pl.season_id = v_season_id;

  -- Put the priority lists back the way the league built them. The picks those
  -- lists referred to were just deleted, so restoring an entry is consistent
  -- rather than resurrecting an already-taken Pokemon.
  INSERT INTO public.draft_priority_lists (
    league_id, season_id, user_id, round_number, slot_index, pokemon_id, auto_pick, skip_pick
  )
  SELECT s.league_id, s.season_id, s.user_id, s.round_number,
         s.slot_index, s.pokemon_id, s.auto_pick, s.skip_pick
  FROM public.draft_priority_snapshots s
  WHERE s.season_id = v_season_id;

  -- The snapshot has done its job. Dropping it means a later start re-captures
  -- the current lists rather than restoring this older copy.
  DELETE FROM public.draft_priority_snapshots s
  WHERE s.season_id = v_season_id;

  -- Teams last. Everything above that references them has already gone, so this
  -- delete has no cascade left to perform; start_draft then mints fresh rows on the
  -- next start, which is why the frozen bracket seeds cannot survive it.
  DELETE FROM public.teams t
  WHERE t.league_id = p_league_id AND t.season_id = v_season_id;

  -- Clear the league-level state that pointed at the season just torn down.
  -- The frozen bracket seeds are the important one: start_draft mints fresh team
  -- ids, so leaving them behind makes generate_playoff_round fail on a foreign
  -- key and retry silently forever. current_week and the anchor would otherwise
  -- keep advancing against a season with no matches, and the week progression
  -- journal has to go with them or undo would read as current.
  --
  -- draft_at is cleared here because the schedule was consumed by the draft that
  -- is being reset. Leaving it in the past made the auto-start sweep treat the
  -- freshly reset season as overdue and start it again immediately.
  UPDATE public.league_settings ls
  SET playoff_state_json = '{}'::jsonb,
      current_week = 0,
      regular_season_completed_at = NULL,
      week_deadline_anchor_date = NULL,
      draft_at = NULL,
      updated_at = NOW()
  WHERE ls.season_id = v_season_id;

  DELETE FROM public.week_progress_log w
  WHERE w.season_id = v_season_id;

  UPDATE public.seasons
  SET status = 'draft_pending',
      draft_started_at = NULL,
      draft_pick_started_at = NULL,
      draft_completed_at = NULL,
      draft_paused_at = NULL
  WHERE id = v_season_id;

  RETURN QUERY SELECT v_season_id, 'draft_pending';
END;
$$;

REVOKE ALL ON FUNCTION public.reset_draft(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reset_draft(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
