/*
 * Sends queued draft-turn DMs through the league Discord bot.
 *
 * Run every minute from Supabase Cron. The function claims a batch from
 * `discord_dm_outbox` with the service role, opens (or reuses) a DM channel
 * with each member, and sends one message per turn. Failures are retried up to
 * three times; a missing shared server is treated as permanent because
 * retrying cannot fix it.
 *
 * Required secrets:
 *   DISCORD_BOT_TOKEN   Bot token from the Discord Developer Portal.
 *   APP_URL             Public site origin used in the draft-board link.
 *
 * SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by the Supabase
 * Edge Function runtime.
 */
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

/** Discord REST API version used for DMs. */
const DISCORD_API = "https://discord.com/api/v10";

/** Fallback site origin when APP_URL is not configured. */
const DEFAULT_APP_URL = "https://www.pokemondraftleague.org";

/** Rows claimed per invocation; keeps one run inside the function timeout. */
const BATCH_SIZE = 10;

/** Delivery attempts before a transient failure becomes permanent. */
const MAX_ATTEMPTS = 3;

/** How long sent and failed rows are kept for troubleshooting. */
const OUTBOX_RETENTION_DAYS = 90;

/** The subset of an outbox row the worker needs. */
interface OutboxRow {
  id: string;
  league_id: string;
  season_id: string;
  user_id: string;
  league_name: string;
  season_number: number | null;
  round_number: number;
  pick_in_round: number;
  overall_pick: number;
  attempts: number;
}

/** The profile fields used to address a member on Discord. */
interface DiscordProfile {
  discord_user_id: string | null;
  discord_dm_enabled: boolean | null;
  discord_dm_channel_id: string | null;
}

/** A created DM channel or the reason it could not be created. */
type DmChannelResult =
  | { channelId: string; error?: never; permanent?: never }
  | { channelId?: never; error: string; permanent: boolean };

/** Builds a JSON response with the given status. */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Compares two strings without an early exit on the first differing byte. */
function safeEqual(left: string, right: string): boolean {
  const first = new TextEncoder().encode(left);
  const second = new TextEncoder().encode(right);
  if (first.length !== second.length) {
    return false;
  }

  let difference = 0;
  for (let index = 0; index < first.length; index += 1) {
    difference |= first[index] ^ second[index];
  }
  return difference === 0;
}

/** Reads a response body for logs without letting a read error escape. */
async function safeText(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 300);
  } catch {
    return "";
  }
}

/**
 * Formats the DM shown when a member's pick clock starts.
 *
 * @param row - The queued turn.
 * @param appUrl - Public site origin, without a trailing slash.
 * @returns Discord-flavoured Markdown for the message body.
 */
function buildMessage(row: OutboxRow, appUrl: string): string {
  const season = row.season_number
    ? ` — Season ${row.season_number}`
    : "";
  const board = `${appUrl}/draftboard?leagueId=${encodeURIComponent(row.league_id)}`;

  return [
    `**It's your turn to draft in ${row.league_name}${season}.**`,
    `Round ${row.round_number}, pick ${row.pick_in_round} (#${row.overall_pick} overall).`,
    `[Open the draft board](${board})`,
  ].join("\n\n");
}

/**
 * Opens (or returns) the bot's DM channel with a Discord user.
 *
 * Discord only allows this when the bot shares a guild with the member, so a
 * 403 is surfaced as a permanent, user-actionable error.
 *
 * @param botToken - Discord bot token.
 * @param discordUserId - The member's Discord snowflake.
 * @returns The channel id, or an error with whether a retry can help.
 */
async function createDmChannel(
  botToken: string,
  discordUserId: string,
): Promise<DmChannelResult> {
  const response = await fetch(`${DISCORD_API}/users/@me/channels`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${botToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ recipient_id: discordUserId }),
  });

  if (response.ok) {
    const body = (await response.json()) as { id?: string };
    return body.id
      ? { channelId: body.id }
      : { error: "Discord returned no DM channel.", permanent: false };
  }

  const detail = await safeText(response);

  if (response.status === 403) {
    return {
      error:
        "The league bot could not DM this member. Join the league Discord server, then reconnect Discord in User Settings.",
      permanent: true,
    };
  }

  if (response.status === 401) {
    return {
      error: "The league Discord bot token was rejected.",
      permanent: true,
    };
  }

  console.error("discord-dm: create channel failed", response.status, detail);
  return {
    error: `Discord could not open a DM (${response.status}).`,
    permanent: response.status !== 429 && response.status < 500,
  };
}

/**
 * Sends one message to a DM channel.
 *
 * @param botToken - Discord bot token.
 * @param channelId - The DM channel to post into.
 * @param content - Message body.
 * @returns The response status and whether it succeeded.
 */
async function sendMessage(
  botToken: string,
  channelId: string,
  content: string,
): Promise<{ ok: boolean; status: number; detail: string }> {
  const response = await fetch(`${DISCORD_API}/channels/${channelId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${botToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      content,
      // The link is enough; never let a league name turn into an @everyone.
      allowed_mentions: { parse: [] },
    }),
  });

  return {
    ok: response.ok,
    status: response.status,
    detail: response.ok ? "" : await safeText(response),
  };
}

/**
 * Persists the result of one delivery attempt.
 *
 * @param supabase - Service-role client.
 * @param row - The claimed outbox row.
 * @param status - New outbox status.
 * @param error - Human-readable failure text, if any.
 * @returns Nothing.
 */
async function markOutbox(
  supabase: SupabaseClient,
  row: OutboxRow,
  status: "pending" | "sent" | "failed",
  error: string | null,
): Promise<void> {
  const now = new Date().toISOString();
  const { error: updateError } = await supabase
    .from("discord_dm_outbox")
    .update({
      status,
      last_error: error,
      updated_at: now,
      ...(status === "sent" ? { sent_at: now } : {}),
    })
    .eq("id", row.id);

  if (updateError) {
    console.error("discord-dm: could not update outbox", row.id, updateError);
  }
}

/**
 * Records a permanent profile-level Discord problem so User Settings can show
 * it, or clears it after a successful send.
 *
 * @param supabase - Service-role client.
 * @param userId - Profile id.
 * @param error - Message to show, or null to clear it.
 * @returns Nothing.
 */
async function setProfileError(
  supabase: SupabaseClient,
  userId: string,
  error: string | null,
): Promise<void> {
  const { error: updateError } = await supabase
    .from("profiles")
    .update({ discord_dm_error: error })
    .eq("id", userId);

  if (updateError) {
    console.error("discord-dm: could not update profile", userId, updateError);
  }
}

/**
 * Delivers one queued draft-turn DM.
 *
 * @param supabase - Service-role client.
 * @param botToken - Discord bot token.
 * @param appUrl - Public site origin.
 * @param row - The claimed outbox row.
 * @returns True when Discord accepted the message.
 */
async function deliver(
  supabase: SupabaseClient,
  botToken: string,
  appUrl: string,
  row: OutboxRow,
): Promise<boolean> {
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("discord_user_id, discord_dm_enabled, discord_dm_channel_id")
    .eq("id", row.user_id)
    .maybeSingle<DiscordProfile>();

  if (profileError) {
    console.error("discord-dm: profile read failed", row.user_id, profileError);
    await markOutbox(
      supabase,
      row,
      row.attempts >= MAX_ATTEMPTS ? "failed" : "pending",
      "Could not read Discord settings.",
    );
    return false;
  }

  if (!profile?.discord_user_id || !profile.discord_dm_enabled) {
    await markOutbox(
      supabase,
      row,
      "failed",
      "Discord DMs are not enabled for this member.",
    );
    return false;
  }

  const { data: membership } = await supabase
    .from("league_members")
    .select("is_active")
    .eq("league_id", row.league_id)
    .eq("user_id", row.user_id)
    .maybeSingle<{ is_active: boolean }>();

  if (!membership?.is_active) {
    await markOutbox(
      supabase,
      row,
      "failed",
      "The member is no longer active in the league.",
    );
    return false;
  }

  let channelId = profile.discord_dm_channel_id;
  if (!channelId) {
    const created = await createDmChannel(botToken, profile.discord_user_id);

    if (created.error) {
      await setProfileError(supabase, row.user_id, created.error);
      await markOutbox(
        supabase,
        row,
        created.permanent || row.attempts >= MAX_ATTEMPTS ? "failed" : "pending",
        created.error,
      );
      return false;
    }

    channelId = created.channelId;
  }

  const content = buildMessage(row, appUrl);
  let result = await sendMessage(botToken, channelId, content);

  // A member can close the DM; Discord then reports the cached channel as
  // missing. Drop the cache and open a fresh one once.
  if (!result.ok && result.status === 404) {
    await supabase
      .from("profiles")
      .update({ discord_dm_channel_id: null })
      .eq("id", row.user_id);

    const recreated = await createDmChannel(botToken, profile.discord_user_id);

    if (recreated.error) {
      await setProfileError(supabase, row.user_id, recreated.error);
      await markOutbox(
        supabase,
        row,
        recreated.permanent || row.attempts >= MAX_ATTEMPTS ? "failed" : "pending",
        recreated.error,
      );
      return false;
    }

    channelId = recreated.channelId;
    result = await sendMessage(botToken, channelId, content);
  }

  if (!result.ok) {
    const message = `Discord rejected the DM (${result.status}).`;
    console.error("discord-dm: send failed", row.id, result.status, result.detail);

    const permanent = result.status === 401 || result.status === 403;
    if (permanent) {
      await setProfileError(supabase, row.user_id, message);
    }

    await markOutbox(
      supabase,
      row,
      permanent || row.attempts >= MAX_ATTEMPTS ? "failed" : "pending",
      message,
    );
    return false;
  }

  await supabase
    .from("profiles")
    .update({
      discord_dm_channel_id: channelId,
      discord_dm_error: null,
    })
    .eq("id", row.user_id);

  await markOutbox(supabase, row, "sent", null);
  return true;
}

/**
 * Entry point for the scheduled worker.
 *
 * @param request - The cron invocation; the body is unused.
 * @returns JSON counts, or a 503 when the function is not configured.
 */
Deno.serve(async (request: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  if (!supabaseUrl || !serviceKey) {
    return json({ error: "Supabase is not configured." }, 503);
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  /*
   * The cron job authenticates with a shared secret stored next to the queue.
   * Without this check the public function URL could be used to drain the
   * outbox, forcing sends and burning Discord's rate limit.
   */
  const { data: secretRow, error: secretError } = await supabase
    .from("internal_secrets")
    .select("value")
    .eq("name", "discord_worker_secret")
    .maybeSingle<{ value: string }>();

  if (secretError) {
    console.error("discord-dm: could not read worker secret", secretError);
    return json({ error: "The Discord worker is not configured." }, 500);
  }

  const expectedSecret = secretRow?.value?.trim();

  if (!expectedSecret) {
    return json({ error: "The Discord worker is not configured." }, 503);
  }

  const providedSecret = (request.headers.get("authorization") ?? "")
    .replace(/^Bearer\s+/i, "")
    .trim();

  if (!safeEqual(providedSecret, expectedSecret)) {
    return json({ error: "Unauthorized." }, 401);
  }

  const botToken = Deno.env.get("DISCORD_BOT_TOKEN")?.trim();

  if (!botToken) {
    return json({ error: "Discord is not configured." }, 503);
  }

  const appUrl = (Deno.env.get("APP_URL") ?? DEFAULT_APP_URL).replace(
    /\/+$/,
    "",
  );

  const { data: rows, error } = await supabase.rpc("claim_discord_dms", {
    p_limit: BATCH_SIZE,
  });

  if (error) {
    console.error("discord-dm: claim failed", error);
    return json({ error: "Could not claim the DM queue." }, 500);
  }

  const claimed = (rows ?? []) as OutboxRow[];
  let sent = 0;
  let failed = 0;

  for (const row of claimed) {
    if (await deliver(supabase, botToken, appUrl, row)) {
      sent += 1;
    } else {
      failed += 1;
    }
  }

  // Best-effort retention. Losing this delete only leaves a few audit rows.
  const cutoff = new Date(
    Date.now() - OUTBOX_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  await supabase
    .from("discord_dm_outbox")
    .delete()
    .lt("created_at", cutoff)
    .in("status", ["sent", "failed"]);

  return json({ claimed: claimed.length, sent, failed });
});
