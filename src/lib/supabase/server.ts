/*
 * Server-side Supabase helpers for the Pokemon Draft League.
 *
 * Provides a server client bound to the request cookie store plus helpers to
 * fetch the active session and the current user's profile.
 */
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { fetchWithRetry } from "@/lib/supabase/fetch-retry";

// Reads the first defined environment variable from the given candidate keys.
const getEnvValue = (...keys: string[]) => {
  for (const key of keys) {
    const value = process.env[key];
    if (value && value.trim().length > 0) {
      return value;
    }
  }

  return undefined;
};

/**
 * Creates a Supabase server client for the current request.
 *
 * Resolves the Supabase URL and anon key from environment variables, falling
 * back to local/dev defaults, and wires cookie reads/writes to the request's
 * cookie store.
 *
 * @returns A Promise resolving to a `createServerClient` instance bound to the
 *   current server request context.
 */
export async function createSupabaseServerClient() {
  const supabaseUrl =
    getEnvValue("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL") ?? "http://localhost:54321";
  const supabaseAnonKey =
    getEnvValue(
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_ANON_KEY",
    ) ?? "demo-anon-key";

  const cookieStore = await cookies();

  return createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const cookie of cookiesToSet) {
            cookieStore.set(cookie.name, cookie.value, cookie.options);
          }
        } catch {
          // Server components may not allow cookie writes in this context.
        }
      },
    },
    global: {
      fetch: fetchWithRetry,
    },
  });
}

/**
 * Fetches the authenticated user for the active request.
 *
 * Uses `getUser()` rather than `getSession()`: a session cookie is only decoded
 * locally, while `getUser()` verifies the access token with Supabase Auth. Server
 * routes base authorization on this identity, so it must not be a locally
 * trusted token.
 *
 * @returns A Promise resolving to `{ user, error }`, where `user` is the
 *   verified user (or null) and `error` is any verification error.
 */
export async function getServerUser() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  return { user: error ? null : user, error: error ?? null };
}
