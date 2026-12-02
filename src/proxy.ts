/*
 * Request proxy: refreshes the Supabase session before a route renders.
 *
 * The browser client refreshes its own token while a page is open, but a token
 * that aged out while the tab was closed would reach a server route stale. This
 * proxy rotates the cookie up front so the route and its queries see a current
 * token.
 *
 * It makes no authorization decisions. Pages and route handlers still check the
 * user themselves, and an anonymous request is passed through untouched rather
 * than redirected, so the app's existing sign-in flow is unchanged.
 */
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { sessionCookieOptions } from "@/lib/supabase/cookie-options";
import { supabaseAnonKey, supabaseUrl } from "@/lib/supabase/env";

/**
 * Refreshes the request's Supabase session cookie, if there is one.
 *
 * @param request - The incoming request.
 * @returns The response carrying any rotated session cookies.
 */
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const client = createServerClient(supabaseUrl(), supabaseAnonKey(), {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }

        // The cookies have to travel on a response built after the request was
        // updated, or the route sees the old token.
        response = NextResponse.next({ request });

        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
    cookieOptions: sessionCookieOptions,
  });

  /*
   * `getClaims` verifies the access token and refreshes it when it is close to
   * expiry. With asymmetric signing keys the check is local, so a navigation
   * does not pay an Auth round trip; it falls back to the Auth server only for
   * symmetric keys. A failure is ignored: this refreshes, it never gates.
   */
  try {
    await client.auth.getClaims();
  } catch {
    // Leave the request as it was; the route still decides access.
  }

  return response;
}

export const config = {
  /*
   * Only rendered routes and API calls can carry a session. Static assets, the
   * image optimizer, the external heartbeat route, and the client error intake
   * are skipped: the first two would add work to every sprite request, and the
   * last two authenticate with a shared secret or accept anonymous reports.
   */
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/heartbeat|api/errors|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|txt|xml)$).*)",
  ],
};
