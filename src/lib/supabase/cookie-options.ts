/*
 * Supabase session cookie options shared by the browser client, the server
 * client, and the request proxy.
 *
 * The browser client has to read the session, so the cookie cannot be HttpOnly
 * without changing the auth architecture. It is marked Secure in production and
 * expires after 30 days; the access token itself stays short-lived and is
 * refreshed by the client or the proxy.
 */

/** Cookie options applied to every Supabase session cookie. */
export const sessionCookieOptions = {
  path: "/",
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  maxAge: 30 * 24 * 60 * 60,
};
