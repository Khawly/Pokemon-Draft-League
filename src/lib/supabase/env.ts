/*
 * Supabase connection settings shared by the server client and the request proxy.
 *
 * Both read the same environment variables, including the local development
 * fallbacks, so a request cannot be refreshed with a different project than the
 * route that follows it uses.
 */

/**
 * Reads the first defined, non-empty environment variable.
 *
 * @param keys - Candidate names, in preference order.
 * @returns The first non-empty value, or undefined when none is set.
 */
export function envValue(...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = process.env[key];
    if (value && value.trim().length > 0) {
      return value;
    }
  }

  return undefined;
}

/**
 * The Supabase project URL.
 *
 * @returns The configured URL, or the local development default.
 */
export function supabaseUrl(): string {
  return (
    envValue("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL") ??
    "http://localhost:54321"
  );
}

/**
 * The Supabase anon or publishable key.
 *
 * @returns The configured key, or the local development default.
 */
export function supabaseAnonKey(): string {
  return (
    envValue(
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_ANON_KEY",
    ) ?? "demo-anon-key"
  );
}
