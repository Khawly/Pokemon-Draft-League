/*
 * Closes the signed-in member's account without deleting league history.
 *
 * A browser session cannot disable its auth user, so this route verifies the
 * caller's access token and then, with the service role:
 *
 *   1. hands any league the member owns to another active member (or deletes a
 *      league nobody else is left in),
 *   2. deactivates the member's league memberships,
 *   3. anonymizes the profile, and
 *   4. replaces the email/password, bans the auth user, and revokes sessions.
 *
 * The profile and team rows are kept so drafts, rosters, schedules, results,
 * standings, and the transaction ledger retain their foreign keys. The member
 * can no longer sign in, and their personal details are removed.
 *
 * The token is read from the Authorization header rather than a cookie so the
 * route stays usable from the client without a second session lookup.
 */
import { randomBytes } from "node:crypto";

import { NextResponse } from "next/server";

import { reportServerError } from "@/lib/report-server-error";
import { consumeRateLimit } from "@/lib/supabase/rate-limit";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

export const dynamic = "force-dynamic";

/** How long the disabled auth user stays banned, in hours (100 years). */
const ACCOUNT_BAN_DURATION = "876000h";

/**
 * Extracts the bearer token from a request.
 *
 * @param request - The incoming request.
 * @returns The token, or null when the header is absent or malformed.
 */
function readBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization")?.trim();

  if (!header) {
    return null;
  }

  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1]?.trim() || null;
}

/**
 * Closes the account belonging to the request's bearer token.
 *
 * @param request - The member's delete request.
 * @returns `{ deleted: true }`, or a 401/429/503/500 when the caller cannot be
 *   verified, is throttled, or the operation fails.
 */
export async function POST(request: Request) {
  const token = readBearerToken(request);

  if (!token) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const client = createServiceRoleClient();

  if (!client) {
    return NextResponse.json(
      { error: "Account deletion is not configured." },
      { status: 503 },
    );
  }

  // Verifying the token with the admin client still validates the JWT as that
  // user, so one member can never close another account by sending a made-up id.
  const { data: userData, error: userError } =
    await client.auth.getUser(token);

  if (userError || !userData.user) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const userId = userData.user.id;

  if (!(await consumeRateLimit(client, `account-delete:${userId}`, 5, 3600))) {
    return NextResponse.json(
      { error: "Too many account deletion attempts. Try again later." },
      { status: 429 },
    );
  }

  try {
    // Reassign or remove the leagues this account owns and deactivate the
    // memberships, while keeping the team and history rows.
    const { error: prepareError } = await client.rpc(
      "prepare_account_deletion",
      { p_user_id: userId },
    );

    if (prepareError) {
      await reportServerError(prepareError, {
        route: "/api/account/delete",
        userId,
      });
      return NextResponse.json(
        { error: "Your account could not be closed." },
        { status: 500 },
      );
    }

    // Remove the personal details that other pages could render. The profile
    // row stays so teams and league history keep their owner references.
    const { error: anonymizeError } = await client
      .from("profiles")
      .update({
        display_name: "Deleted member",
        avatar_url: null,
        avatar_initials: null,
        pokemon_showdown_username: null,
        timezone: "UTC",
        name_color: null,
        discord_user_id: null,
        discord_username: null,
        discord_dm_enabled: false,
        discord_dm_channel_id: null,
        discord_dm_error: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", userId);

    if (anonymizeError) {
      await reportServerError(anonymizeError, {
        route: "/api/account/delete",
        userId,
      });
      return NextResponse.json(
        { error: "Your account could not be closed." },
        { status: 500 },
      );
    }

    // Replace the sign-in identity, confirm the placeholder address so no mail
    // is sent, and ban the user so no future session can be issued. The random
    // password includes every character class because Supabase Auth rejects a
    // replacement that does not satisfy the project's password policy.
    const placeholderEmail = `deleted+${userId}@users.noreply.invalid`;
    const placeholderPassword = `Aa1!${randomBytes(24).toString("base64url")}`;
    const { error: authError } = await client.auth.admin.updateUserById(
      userId,
      {
        email: placeholderEmail,
        password: placeholderPassword,
        email_confirm: true,
        ban_duration: ACCOUNT_BAN_DURATION,
        user_metadata: { display_name: "Deleted member" },
      },
    );

    if (authError) {
      await reportServerError(authError, {
        route: "/api/account/delete",
        userId,
      });
      return NextResponse.json(
        { error: "Your account could not be closed." },
        { status: 500 },
      );
    }

    // Revoke the sessions that already exist. A failure is logged but does not
    // undo the ban; the access token will expire on its own within the hour.
    const { error: signOutError } = await client.auth.admin.signOut(
      token,
      "global",
    );

    if (signOutError) {
      await reportServerError(signOutError, {
        route: "/api/account/delete",
        userId,
      });
    }

    return NextResponse.json({ deleted: true });
  } catch (error) {
    await reportServerError(error, {
      route: "/api/account/delete",
      userId,
    });
    return NextResponse.json(
      { error: "Your account could not be closed." },
      { status: 500 },
    );
  }
}
