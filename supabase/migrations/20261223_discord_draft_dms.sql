-- Discord draft-turn notifications.
--
-- Stores the Discord account a member linked in User Settings and enqueues one
-- DM each time a human member's draft pick clock starts. Delivery is handled by
-- the `discord-dm` Edge Function, which is scheduled from Supabase Cron; the
-- outbox is service-role only, so browsers never read another member's queue.
--
-- The outbox is a queue rather than a direct HTTP call so a slow or failed
-- Discord request cannot hold the draft transaction open, and a retry after a
-- Discord outage does not lose the notification.

-- Columns holding the member's linked Discord account and DM preference. The
-- user id, username, and DM channel are written by /api/discord/connect, not by
-- the browser directly. The error is shown in User Settings when the bot cannot
-- reach the member (usually because they are not in the league server).
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS discord_user_id TEXT,
  ADD COLUMN IF NOT EXISTS discord_username TEXT,
  ADD COLUMN IF NOT EXISTS discord_dm_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS discord_dm_channel_id TEXT,
  ADD COLUMN IF NOT EXISTS discord_dm_error TEXT;

-- One row per draft turn that should produce a DM. `dedupe_key` makes the
-- enqueue idempotent when a draft is paused and resumed on the same pick.
CREATE TABLE IF NOT EXISTS public.discord_dm_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id UUID NOT NULL REFERENCES public.leagues(id) ON DELETE CASCADE,
  season_id UUID NOT NULL REFERENCES public.seasons(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'draft_turn',
  -- Snapshotted so the message stays meaningful if the league is renamed.
  league_name TEXT NOT NULL,
  season_number INTEGER,
  round_number INTEGER NOT NULL,
  pick_in_round INTEGER NOT NULL,
  overall_pick INTEGER NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ
);

-- The worker claims the oldest pending rows; a partial index keeps that scan
-- small even after years of draft history.
CREATE INDEX IF NOT EXISTS discord_dm_outbox_pending_idx
  ON public.discord_dm_outbox (created_at)
  WHERE status IN ('pending', 'sending');

-- Supports the "has this member already been notified" lookups and cleanup.
CREATE INDEX IF NOT EXISTS discord_dm_outbox_user_idx
  ON public.discord_dm_outbox (user_id, created_at DESC);

ALTER TABLE public.discord_dm_outbox ENABLE ROW LEVEL SECURITY;

-- Delivery is server-only: no browser needs the queue, and the webhook/bot
-- token never lives in a client-readable table.
REVOKE ALL ON TABLE public.discord_dm_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.discord_dm_outbox TO service_role;

-- Enqueues a DM for the member whose pick clock just started.
--
-- Fires after a season's pick stamp changes, so it covers the first pick of a
-- draft, a normal pick, an auto-pick/skip, and a resume. The next pick is
-- derived from the pick ledger using the same snake/set rules as
-- get_draft_turn; test bots and members without a linked Discord account are
-- skipped. A resume on the same pick hits the dedupe key and does nothing.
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

  INSERT INTO public.discord_dm_outbox (
    league_id, season_id, user_id, league_name, season_number,
    round_number, pick_in_round, overall_pick, dedupe_key
  ) VALUES (
    v_league_id, NEW.id, v_user_id, v_league_name, v_season_number,
    v_round, v_pick_in_round, v_next_pick,
    'draft_turn:' || NEW.id::text || ':' || v_next_pick::text
  )
  ON CONFLICT (dedupe_key) DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_draft_turn_dm() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS seasons_enqueue_draft_turn_dm ON public.seasons;
CREATE TRIGGER seasons_enqueue_draft_turn_dm
AFTER UPDATE OF draft_pick_started_at, status ON public.seasons
FOR EACH ROW
EXECUTE FUNCTION public.enqueue_draft_turn_dm();

-- Atomically claims a batch of DMs for the worker.
--
-- Rows whose draft has moved on (or finished) are expired first, claims left
-- behind by a crashed worker are released, and the oldest pending rows are
-- claimed with FOR UPDATE SKIP LOCKED so overlapping cron runs cannot send the
-- same message twice. Paused drafts stay pending until the draft resumes.
--
-- @param p_limit - Maximum rows to claim; clamped to 1..25.
-- @returns The claimed outbox rows, already marked 'sending'.
CREATE OR REPLACE FUNCTION public.claim_discord_dms(p_limit INTEGER DEFAULT 10)
RETURNS SETOF public.discord_dm_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.discord_dm_outbox o
  SET status = 'failed',
      last_error = 'The draft moved on before this DM could be sent.',
      updated_at = NOW()
  WHERE o.status = 'pending'
    AND NOT EXISTS (
      SELECT 1
      FROM public.seasons s
      WHERE s.id = o.season_id
        AND s.status = 'draft_active'
        AND o.overall_pick = (
          SELECT COUNT(*) + 1
          FROM public.draft_picks d
          WHERE d.season_id = o.season_id
        )
    );

  UPDATE public.discord_dm_outbox o
  SET status = 'pending', updated_at = NOW()
  WHERE o.status = 'sending'
    AND o.updated_at < NOW() - INTERVAL '10 minutes'
    AND o.attempts < 3;

  UPDATE public.discord_dm_outbox o
  SET status = 'failed',
      last_error = 'The delivery worker did not finish.',
      updated_at = NOW()
  WHERE o.status = 'sending'
    AND o.updated_at < NOW() - INTERVAL '10 minutes'
    AND o.attempts >= 3;

  RETURN QUERY
  WITH claimed AS (
    SELECT o.id
    FROM public.discord_dm_outbox o
    JOIN public.seasons s ON s.id = o.season_id
    WHERE o.status = 'pending'
      AND s.status = 'draft_active'
      AND s.draft_paused_at IS NULL
      AND o.overall_pick = (
        SELECT COUNT(*) + 1
        FROM public.draft_picks d
        WHERE d.season_id = o.season_id
      )
    ORDER BY o.created_at
    LIMIT LEAST(GREATEST(p_limit, 1), 25)
    FOR UPDATE OF o SKIP LOCKED
  )
  UPDATE public.discord_dm_outbox o
  SET status = 'sending',
      attempts = o.attempts + 1,
      updated_at = NOW()
  FROM claimed
  WHERE o.id = claimed.id
  RETURNING o.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_discord_dms(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_discord_dms(INTEGER) TO service_role;
