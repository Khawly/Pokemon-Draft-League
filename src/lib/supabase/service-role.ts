/*
 * Server-only Supabase service-role client factory.
 *
 * A few operations cannot run as the browser's roles: the sweep RPCs are granted
 * only to the service role, and deleting an auth user requires the admin API.
 * The key is read from the server environment and deliberately never falls back
 * to the anon key, so a missing configuration fails closed instead of quietly
 * running with the wrong privileges.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/** Reads the first non-empty environment variable from the given candidate keys. */
function getEnvValue(...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = process.env[key];
    if (value && value.trim().length > 0) {
      return value;
    }
  }

  return undefined;
}

/**
 * Creates a service-role client for server-side work.
 *
 * @returns A client, or null when the Supabase URL or service key is missing.
 */
export function createServiceRoleClient(): SupabaseClient | null {
  const supabaseUrl = getEnvValue("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL");
  const serviceKey = getEnvValue(
    "SUPABASE_SECRET_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
  );

  if (!supabaseUrl || !serviceKey) {
    return null;
  }

  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
