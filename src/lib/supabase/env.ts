/*
 * Supabase connection settings shared by the server client and the request proxy.
 *
 * Both read the same environment variables. The local development fallbacks are
 * kept for `next dev`, but a production build fails fast when either value is
 * missing: silently falling back to localhost or a demo key would turn a
 * deployment mistake into confusing auth and data failures.
 */

/**
 * Reads the first defined, non-empty environment variable.
 *
 * @param keys - Candidate names, in preference order.
 * @returns The first non-empty value, or undefined when none is set.
 */
function envValue(...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = process.env[key];
    if (value && value.trim().length > 0) {
      return value;
    }
  }

  return undefined;
}

/**
 * Returns a configured value, or a development fallback.
 *
 * @param value - The configured value, if any.
 * @param name - Environment variable name used in the error message.
 * @param fallback - Value used outside production.
 * @returns The configured value or the development fallback.
 * @throws When a production build is missing the value.
 */
function requiredInProduction(
  value: string | undefined,
  name: string,
  fallback: string,
): string {
  if (value) {
    return value;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(`${name} must be set in production.`);
  }

  return fallback;
}

/**
 * The Supabase project URL.
 *
 * @returns The configured URL, or the local development default.
 * @throws When a production build is missing the URL.
 */
export function supabaseUrl(): string {
  return requiredInProduction(
    envValue("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"),
    "NEXT_PUBLIC_SUPABASE_URL",
    "http://localhost:54321",
  );
}

/**
 * The Supabase anon or publishable key.
 *
 * @returns The configured key, or the local development default.
 * @throws When a production build is missing the key.
 */
export function supabaseAnonKey(): string {
  return requiredInProduction(
    envValue(
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_ANON_KEY",
    ),
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "demo-anon-key",
  );
}
