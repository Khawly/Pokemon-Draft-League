/*
 * Discord account linking and draft-DM preferences.
 *
 * POST verifies the caller's Supabase session, reads the Discord identity the
 * OAuth link attached to that user, asks the league bot to open a DM channel,
 * and stores the link on the member's profile. PATCH toggles draft DMs.
 * DELETE clears the stored link so no further DMs are queued.
 *
 * The Discord user id is never taken from the request body: it is read from the
 * verified auth user, so a member cannot point another person's DMs at an
 * arbitrary Discord account.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

import { reportServerError } from "@/lib/report-server-error";
import { consumeRateLimit } from "@/lib/supabase/rate-limit";
import {
  DISCORD_API_BASE,
  connectionFromProfile,
  discordIdentityFromUser,
  type DiscordProfileFields,
} from "@/lib/supabase/discord";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

export const dynamic = "force-dynamic";

/** The profile columns selected after every write. */
const PROFILE_COLUMNS =
  "discord_user_id, discord_username, discord_dm_enabled, discord_dm_error";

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
 * Creates the service-role client, rejecting a tokenless request first so an
 * unauthenticated caller gets 401 even when the deployment is unconfigured.
 *
 * @param request - The incoming request.
 * @returns The client, or a ready-made 401/503 response.
 */
function serviceClientFor(
  request: Request,
): { client: SupabaseClient } | { response: NextResponse } {
  if (!readBearerToken(request)) {
    return {
      response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
    };
  }

  const client = createServiceRoleClient();

  if (!client) {
    return {
      response: NextResponse.json(
        { error: "Discord linking is not configured." },
        { status: 503 },
      ),
    };
  }

  return { client };
}

/**
 * Verifies the request's bearer token.
 *
 * @param request - The incoming request.
 * @param client - Service-role client.
 * @returns The caller's id, or a ready-made 401 response.
 */
async function authenticate(
  request: Request,
  client: SupabaseClient,
): Promise<{ userId: string } | { response: NextResponse }> {
  const token = readBearerToken(request);

  if (!token) {
    return {
      response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
    };
  }

  const { data, error } = await client.auth.getUser(token);

  if (error || !data.user) {
    return {
      response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
    };
  }

  return { userId: data.user.id };
}

/**
 * Asks the league bot to open (or return) its DM channel with a member.
 *
 * A 403 means the bot and member do not share a Discord server, which is the
 * usual first-time failure. It is reported to the settings card rather than
 * failing the link, so the member can join the server and reconnect.
 *
 * @param discordUserId - The member's Discord id.
 * @returns The channel id and a user-facing error, if any.
 */
async function openDmChannel(
  discordUserId: string,
): Promise<{ channelId: string | null; error: string | null }> {
  const botToken = process.env.DISCORD_BOT_TOKEN?.trim() ?? "";

  if (!botToken) {
    return {
      channelId: null,
      error:
        "The league Discord bot is not configured yet. Ask the league owner to finish the Discord setup.",
    };
  }

  try {
    const response = await fetch(`${DISCORD_API_BASE}/users/@me/channels`, {
      method: "POST",
      headers: {
        Authorization: `Bot ${botToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ recipient_id: discordUserId }),
      cache: "no-store",
    });

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      console.error(
        "discord connect: DM channel failed",
        response.status,
        detail,
      );

      const error =
        response.status === 403
          ? "The league bot cannot DM you yet. Join the league Discord server, then connect Discord again."
          : response.status === 401
            ? "The league Discord bot is not configured correctly."
            : "Discord could not open a DM. Try again in a moment.";

      return { channelId: null, error };
    }

    const body = (await response.json()) as { id?: string };

    return body.id
      ? { channelId: body.id, error: null }
      : { channelId: null, error: "Discord returned no DM channel." };
  } catch (caughtError) {
    await reportServerError(caughtError, { route: "/api/discord/connect" });
    return {
      channelId: null,
      error: "Could not reach Discord. Try again in a moment.",
    };
  }
}

/**
 * Wraps a profile row in the response shape the settings card expects.
 *
 * @param profile - The updated Discord columns.
 * @returns The JSON response.
 */
function connectionResponse(profile: DiscordProfileFields): NextResponse {
  return NextResponse.json({ connection: connectionFromProfile(profile) });
}

/**
 * Links the verified Discord identity to the caller's profile.
 *
 * @param request - The member's link request.
 * @returns The stored connection, or a 4xx/5xx on failure.
 */
export async function POST(request: Request) {
  const setup = serviceClientFor(request);

  if ("response" in setup) {
    return setup.response;
  }

  const client = setup.client;
  const caller = await authenticate(request, client);

  if ("response" in caller) {
    return caller.response;
  }

  const { data: userData, error: userError } =
    await client.auth.admin.getUserById(caller.userId);

  if (userError || !userData.user) {
    return NextResponse.json(
      { error: "Your account could not be read." },
      { status: 500 },
    );
  }

  const identity = discordIdentityFromUser(userData.user);

  if (!identity) {
    return NextResponse.json(
      {
        error:
          "Discord is not linked to this account yet. Finish the Discord sign-in and try again.",
      },
      { status: 400 },
    );
  }

  // Each real connect can ask Discord to create a channel, so cap retries.
  const allowed = await consumeRateLimit(
    client,
    `discord-connect:${caller.userId}`,
    10,
    3600,
  );

  if (!allowed) {
    return NextResponse.json(
      { error: "Too many Discord connection attempts. Try again later." },
      { status: 429 },
    );
  }

  const { data: existing } = await client
    .from("profiles")
    .select("discord_user_id, discord_dm_channel_id")
    .eq("id", caller.userId)
    .maybeSingle<{
      discord_user_id: string | null;
      discord_dm_channel_id: string | null;
    }>();

  const sameAccount = existing?.discord_user_id === identity.id;
  const dm = await openDmChannel(identity.id);

  const { data: profile, error: updateError } = await client
    .from("profiles")
    .update({
      discord_user_id: identity.id,
      discord_username: identity.username,
      // Keep a working cached channel when reconnecting the same account, but
      // never reuse another Discord account's channel.
      discord_dm_channel_id:
        dm.channelId ?? (sameAccount ? existing?.discord_dm_channel_id : null),
      discord_dm_error: dm.error,
      updated_at: new Date().toISOString(),
    })
    .eq("id", caller.userId)
    .select(PROFILE_COLUMNS)
    .maybeSingle<DiscordProfileFields>();

  if (updateError || !profile) {
    await reportServerError(updateError ?? new Error("Profile not found."), {
      route: "/api/discord/connect",
      userId: caller.userId,
    });
    return NextResponse.json(
      { error: "Your Discord link could not be saved." },
      { status: 500 },
    );
  }

  return connectionResponse(profile);
}

/**
 * Turns the member's draft DMs on or off.
 *
 * @param request - A request whose JSON body contains `{ enabled: boolean }`.
 * @returns The updated connection, or a 4xx/5xx on failure.
 */
export async function PATCH(request: Request) {
  const setup = serviceClientFor(request);

  if ("response" in setup) {
    return setup.response;
  }

  const client = setup.client;
  const caller = await authenticate(request, client);

  if ("response" in caller) {
    return caller.response;
  }

  const body = (await request.json().catch(() => null)) as {
    enabled?: unknown;
  } | null;

  if (typeof body?.enabled !== "boolean") {
    return NextResponse.json(
      { error: "Choose whether to receive Discord DMs." },
      { status: 400 },
    );
  }

  const { data: profile, error } = await client
    .from("profiles")
    .update({
      discord_dm_enabled: body.enabled,
      updated_at: new Date().toISOString(),
    })
    .eq("id", caller.userId)
    .select(PROFILE_COLUMNS)
    .maybeSingle<DiscordProfileFields>();

  if (error || !profile) {
    await reportServerError(error ?? new Error("Profile not found."), {
      route: "/api/discord/connect",
      userId: caller.userId,
    });
    return NextResponse.json(
      { error: "Your Discord preference could not be saved." },
      { status: 500 },
    );
  }

  return connectionResponse(profile);
}

/**
 * Stops draft DMs and clears the stored Discord link.
 *
 * The Supabase identity is unlinked by the browser separately; this only stops
 * the queue from using it, so a failed unlink cannot leave DMs switched on.
 *
 * @param request - The member's disconnect request.
 * @returns The cleared connection, or a 4xx/5xx on failure.
 */
export async function DELETE(request: Request) {
  const setup = serviceClientFor(request);

  if ("response" in setup) {
    return setup.response;
  }

  const client = setup.client;
  const caller = await authenticate(request, client);

  if ("response" in caller) {
    return caller.response;
  }

  const { data: profile, error } = await client
    .from("profiles")
    .update({
      discord_user_id: null,
      discord_username: null,
      discord_dm_channel_id: null,
      discord_dm_error: null,
      discord_dm_enabled: true,
      updated_at: new Date().toISOString(),
    })
    .eq("id", caller.userId)
    .select(PROFILE_COLUMNS)
    .maybeSingle<DiscordProfileFields>();

  if (error || !profile) {
    await reportServerError(error ?? new Error("Profile not found."), {
      route: "/api/discord/connect",
      userId: caller.userId,
    });
    return NextResponse.json(
      { error: "Your Discord link could not be removed." },
      { status: 500 },
    );
  }

  return connectionResponse(profile);
}
