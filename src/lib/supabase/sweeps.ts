/*
 * One-shot server sweeps for overdue draft turns and weekly deadlines.
 *
 * These used to run from `setInterval` loops started by Next.js
 * instrumentation, which only works on a long-lived Node host. On a serverless
 * host such as Vercel the interval is not guaranteed to run and can keep an
 * instance alive, so the schedule now lives outside the app: the protected
 * `/api/heartbeat` route calls these functions when an external scheduler asks
 * it to.
 *
 * The sweep RPCs are granted only to the service role, so the client is built
 * from the shared server-side factory, which reads `SUPABASE_SECRET_KEY` (or
 * `SUPABASE_SERVICE_ROLE_KEY`) and never falls back to the anon key.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { createServiceRoleClient } from "@/lib/supabase/service-role";

/**
 * Creates the service-role client used by the heartbeat route.
 *
 * @returns A client, or null when the Supabase URL or service key is missing.
 */
export function createSweepClient(): SupabaseClient | null {
  return createServiceRoleClient();
}

/**
 * Starts any scheduled draft whose time has passed and resolves any active
 * draft turn that is due.
 *
 * @param client - Service-role client.
 * @returns The number of drafts started or turns resolved.
 * @throws When the RPC returns an error.
 */
export async function sweepOverdueDrafts(
  client: SupabaseClient,
): Promise<number> {
  const { data, error } = await client.rpc("advance_overdue_drafts");

  if (error) {
    throw new Error(error.message);
  }

  return Number(data ?? 0);
}

/**
 * Advances any week whose deadline has passed.
 *
 * @param client - Service-role client.
 * @returns The number of leagues advanced.
 * @throws When the RPC returns an error.
 */
export async function sweepOverdueWeekDeadlines(
  client: SupabaseClient,
): Promise<number> {
  const { data, error } = await client.rpc("advance_overdue_week_deadlines");

  if (error) {
    throw new Error(error.message);
  }

  return Number(data ?? 0);
}

/** Deletion counts returned by the internal-history retention sweep. */
export type PruneResult = {
  notifications_deleted: number;
  draft_heartbeats_deleted: number;
  week_heartbeats_deleted: number;
};

/**
 * Trims old notifications and heartbeat audit rows.
 *
 * The SQL function takes its own advisory lock, so a concurrent call returns no
 * row rather than duplicating the deletes.
 *
 * @param client - Service-role client.
 * @returns The deletion counts, or null when another prune held the lock.
 * @throws When the RPC returns an error.
 */
export async function pruneInternalHistory(
  client: SupabaseClient,
): Promise<PruneResult | null> {
  const { data, error } = await client.rpc("prune_internal_history");

  if (error) {
    throw new Error(error.message);
  }

  const row = Array.isArray(data) ? data[0] : data;
  return (row as PruneResult | undefined) ?? null;
}
