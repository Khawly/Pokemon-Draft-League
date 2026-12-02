/*
 * Browser-side Supabase client for the Pokemon Draft League.
 *
 * Exports a singleton `createBrowserClient` instance configured with session
 * persistence and auto-refresh so it can be shared across client components.
 * Only the public environment variables are read here: non-public names are not
 * inlined into the browser bundle.
 */
import { createBrowserClient } from "@supabase/ssr";

import { sessionCookieOptions } from "@/lib/supabase/cookie-options";
import { fetchWithRetry } from "@/lib/supabase/fetch-retry";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    "Missing Supabase public environment variables. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.",
  );
}

/**
 * Shared Supabase client for use in browser components.
 *
 * Throws at import time if the public Supabase environment variables are
 * missing, failing fast rather than producing a broken client.
 */
export const supabase = createBrowserClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
  cookieOptions: sessionCookieOptions,
  global: {
    fetch: fetchWithRetry,
  },
});
