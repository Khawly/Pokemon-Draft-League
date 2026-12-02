/*
 * Deletes the signed-in member's own account.
 *
 * A browser session cannot delete its auth user, so this route verifies the
 * caller's access token and then removes that user with the service role.
 *
 * Before the profile row cascades, `prepare_account_deletion` hands any league
 * the member owns to another active member (owner, then admin, then member) or
 * deletes a league nobody else is left in. Without that step the cascading
 * `leagues.owner_id` foreign key would take the whole league with the account.
 *
 * The token is read from the Authorization header rather than a cookie so the
 * route stays usable from the client without a second session lookup.
 */
import { NextResponse } from "next/server";

import { createServiceRoleClient } from "@/lib/supabase/service-role";

export const dynamic = "force-dynamic";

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
 * Deletes the account belonging to the request's bearer token.
 *
 * @param request - The member's delete request.
 * @returns `{ deleted: true }`, or a 401/503/500 when the caller cannot be
 *   verified or the deletion fails.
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
  // user, so one member can never delete another by sending a made-up id.
  const { data: userData, error: userError } =
    await client.auth.getUser(token);

  if (userError || !userData.user) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  // Reassign or remove the leagues this account owns in one transaction, and
  // clear notification actor references so history cannot pin the profile.
  const { error: prepareError } = await client.rpc(
    "prepare_account_deletion",
    { p_user_id: userData.user.id },
  );

  if (prepareError) {
    console.error(
      "[account-delete] preparation failed:",
      prepareError.message,
    );
    return NextResponse.json(
      { error: "Your account could not be deleted." },
      { status: 500 },
    );
  }

  const { error: deleteError } = await client.auth.admin.deleteUser(
    userData.user.id,
  );

  if (deleteError) {
    console.error("[account-delete] failed:", deleteError.message);
    return NextResponse.json(
      { error: "Your account could not be deleted." },
      { status: 500 },
    );
  }

  return NextResponse.json({ deleted: true });
}
