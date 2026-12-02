/*
 * Fixed-window API rate limiting backed by `public.consume_rate_limit`.
 *
 * The counting happens in Postgres so every serverless instance shares the same
 * window. The helper fails open when the service role is not configured: the
 * limit is a secondary abuse guard, not an authorization boundary, and a
 * missing key must not take the route down.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { createServiceRoleClient } from "@/lib/supabase/service-role";

/**
 * Consumes one unit for a key and reports whether it is still under the limit.
 *
 * @param client - An existing service-role client, or null to create one.
 * @param key - Bucket key, e.g. `replay:<user-id>`.
 * @param limit - Maximum requests allowed in the window.
 * @param windowSeconds - Window length in seconds.
 * @returns True when the request is allowed.
 */
export async function consumeRateLimit(
  client: SupabaseClient | null,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<boolean> {
  const service = client ?? createServiceRoleClient();

  if (!service) {
    console.warn("[rate-limit] service role missing; allowing request");
    return true;
  }

  const { data, error } = await service.rpc("consume_rate_limit", {
    p_key: key,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });

  if (error) {
    console.error("[rate-limit] check failed:", error.message);
    return true;
  }

  return data === true;
}
