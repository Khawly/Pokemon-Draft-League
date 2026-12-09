-- Closes the launch-review findings that live in the database.
--
-- 1. Rate-limit buckets are pruned with the rest of the internal history; the
--    table previously grew forever because the error route is public.
-- 2. The two sweep functions are service-role only. They are internal, and the
--    default function privileges had left them executable by any signed-in user.
-- 3. The Discord DM worker's cron job now sends a bearer secret, stored in
--    `internal_secrets`, so the public function URL cannot be used to drain the
--    queue. The secret row itself is inserted separately and travels in the
--    encrypted backup rather than the repo.

-- Shared secrets for database-scheduled workers. RLS is on with no policies and
-- the browser roles have no grants, so only the service role and postgres read it.
CREATE TABLE IF NOT EXISTS public.internal_secrets (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.internal_secrets ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.internal_secrets FROM anon, authenticated;
GRANT SELECT ON TABLE public.internal_secrets TO service_role;

COMMENT ON TABLE public.internal_secrets IS
  'Secrets read by database-scheduled workers. Never granted to anon or authenticated.';

-- Adds the rate-limit sweep to the existing daily prune. The return type is
-- unchanged so the heartbeat route and pg_cron keep working.
CREATE OR REPLACE FUNCTION public.prune_internal_history()
RETURNS TABLE(notifications_deleted integer, draft_heartbeats_deleted integer, week_heartbeats_deleted integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_notifications INTEGER := 0;
  v_draft_heartbeats INTEGER := 0;
  v_week_heartbeats INTEGER := 0;
BEGIN
  -- One prune at a time across all app-server instances. Returning no rows is a
  -- successful no-op for a concurrent heartbeat.
  IF NOT pg_try_advisory_xact_lock(814771003) THEN
    RETURN;
  END IF;

  DELETE FROM public.notifications
  WHERE created_at < NOW() - INTERVAL '180 days';
  GET DIAGNOSTICS v_notifications = ROW_COUNT;

  DELETE FROM public.draft_sweep_heartbeats
  WHERE invoked_at < NOW() - INTERVAL '90 days';
  GET DIAGNOSTICS v_draft_heartbeats = ROW_COUNT;

  DELETE FROM public.week_deadline_heartbeats
  WHERE invoked_at < NOW() - INTERVAL '90 days';
  GET DIAGNOSTICS v_week_heartbeats = ROW_COUNT;

  -- A day is far longer than any fixed window the routes use, so an expired row
  -- cannot be needed again.
  DELETE FROM public.api_rate_limits
  WHERE window_started_at < NOW() - INTERVAL '1 day';

  RETURN QUERY
    SELECT v_notifications, v_draft_heartbeats, v_week_heartbeats;
END;
$function$;

-- The sweeps are driven by pg_cron and the service-role heartbeat route only.
REVOKE EXECUTE ON FUNCTION public.run_heartbeat_sweeps() FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.advance_overdue_week_deadlines() FROM authenticated;

-- The worker's shared bearer secret is read at call time, so the job definition
-- in the repo never contains it. Re-running updates the named job in place.
SELECT cron.schedule(
  'discord-dm-worker',
  '* * * * *',
  $cmd$
    SELECT net.http_post(
      url := 'https://gxycierqhlhrlktovdsa.supabase.co/functions/v1/discord-dm',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || COALESCE((
          SELECT value FROM public.internal_secrets
          WHERE name = 'discord_worker_secret'
        ), '')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 20000
    );
  $cmd$
);
