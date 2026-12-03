-- Runs the league sweeps from Supabase pg_cron.
--
-- The sweeps used to depend on an external scheduler calling /api/heartbeat
-- every minute, because Vercel Hobby cron jobs cannot run more often than daily.
-- pg_cron needs no HTTP endpoint, secret, or extra service, so it drives the
-- same functions directly.
--
-- Free-tier friendly: both sweep functions only write an audit row when they
-- actually advanced a league, so an idle minute costs two small scans. The
-- daily prune trims notifications (180 days), sweep audit rows (90 days), and
-- pg_cron's own run log (7 days, about 10k rows at one job per minute).

CREATE EXTENSION IF NOT EXISTS pg_cron;

-- Runs both overdue sweeps in one cron invocation, so a minute costs one job
-- instead of two.
CREATE OR REPLACE FUNCTION public.run_heartbeat_sweeps()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.advance_overdue_drafts();
  PERFORM public.advance_overdue_week_deadlines();
END;
$$;

REVOKE ALL ON FUNCTION public.run_heartbeat_sweeps() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.run_heartbeat_sweeps() TO service_role;

-- Scheduling by name is idempotent, so replaying this migration updates the
-- existing jobs rather than creating duplicates.
SELECT cron.schedule(
  'heartbeat-sweeps',
  '* * * * *',
  $cmd$SELECT public.run_heartbeat_sweeps();$cmd$
);

SELECT cron.schedule(
  'heartbeat-prune',
  '17 3 * * *',
  $cmd$SELECT public.prune_internal_history();$cmd$
);

SELECT cron.schedule(
  'cron-history-prune',
  '27 3 * * *',
  $cmd$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '7 days';$cmd$
);
