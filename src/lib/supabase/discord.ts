/*
 * Discord identity helpers shared by the connect route and the settings page.
 *
 * These are pure reads over a Supabase user and profile row, with no client
 * dependency, so the server route can import them without pulling the browser
 * Supabase singleton into its module graph. The browser-side link flow lives in
 * `discord-link.ts`.
 */
import type { User, UserIdentity } from "@supabase/supabase-js";

/** Discord REST API version used to open a DM channel. */
export const DISCORD_API_BASE = "https://discord.com/api/v10";

/** The Discord identity extracted from a Supabase user. */
export interface DiscordIdentity {
  /** Discord's numeric user id (stored as a string). */
  id: string;
  /** Discord username or display name, when the provider returned one. */
  username: string | null;
}

/** The Discord settings shown in User Settings. */
export interface DiscordConnection {
  connected: boolean;
  username: string | null;
  /** Whether the member wants a DM when their pick clock starts. */
  dmEnabled: boolean;
  /** A delivery problem the member needs to fix, e.g. no shared server. */
  dmError: string | null;
}

/** The profile columns that back the Discord card. */
export interface DiscordProfileFields {
  discord_user_id: string | null;
  discord_username: string | null;
  discord_dm_enabled: boolean | null;
  discord_dm_error: string | null;
}

/**
 * Reads the Discord identity attached to a Supabase user.
 *
 * @param user - The user whose identities to search.
 * @returns The Discord id and username, or null when Discord is not linked.
 */
export function discordIdentityFromUser(
  user: Pick<User, "identities"> | null | undefined,
): DiscordIdentity | null {
  const identity = user?.identities?.find(
    (entry) => entry.provider === "discord",
  );

  if (!identity) {
    return null;
  }

  const id = discordIdentityId(identity);
  return id ? { id, username: discordUsername(identity) } : null;
}

/**
 * Extracts Discord's numeric user id from a linked identity.
 *
 * The provider payload exposes it as `provider_id` (and `sub`) in
 * `identity_data`; `identity_id` is the same value in current GoTrue versions
 * but can be an internal UUID on older ones, so the numeric fields win. A
 * non-numeric value is rejected rather than stored, because Discord would
 * reject it later.
 *
 * @param identity - The linked identity.
 * @returns The id, or null when the payload has no numeric id.
 */
function discordIdentityId(identity: UserIdentity): string | null {
  const data = identity.identity_data ?? {};
  const candidates = [data.provider_id, data.sub, identity.identity_id];

  for (const candidate of candidates) {
    if (typeof candidate === "string" && /^\d{1,25}$/.test(candidate.trim())) {
      return candidate.trim();
    }
  }

  return null;
}

/**
 * Normalizes a Discord username.
 *
 * Older Supabase payloads put the legacy `name` value, such as
 * `khawly#0`, in the identity. The handle is the part before the
 * discriminator; modern usernames have no `#` at all.
 *
 * @param value - The raw provider value.
 * @returns The handle without a legacy discriminator.
 */
function normalizeDiscordUsername(value: string): string {
  const trimmed = value.trim();
  return trimmed.replace(/#\d{1,4}$/, "").trim() || trimmed;
}

/**
 * Reads a handle from a Discord identity.
 *
 * Discord's provider payload has used `username`, `user_name`,
 * `preferred_username`, `full_name`, and the legacy `name` field over time.
 * `full_name` is the current username, so it wins over the legacy
 * `name` (which can still carry a `#0` discriminator).
 *
 * @param identity - The linked identity.
 * @returns The best available handle, or null.
 */
export function discordUsername(identity: UserIdentity): string | null {
  const data = identity.identity_data ?? {};
  const customClaims =
    typeof data.custom_claims === "object" && data.custom_claims !== null
      ? (data.custom_claims as Record<string, unknown>)
      : {};
  const candidates = [
    data.username,
    data.user_name,
    data.preferred_username,
    data.full_name,
    data.global_name,
    data.name,
    customClaims.global_name,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return normalizeDiscordUsername(candidate);
    }
  }

  return null;
}

/**
 * Maps a profile row to the Discord card's state.
 *
 * @param row - The Discord profile columns, or null before the row loads.
 * @returns The connection state shown in User Settings.
 */
export function connectionFromProfile(
  row: DiscordProfileFields | null | undefined,
): DiscordConnection {
  const id = row?.discord_user_id?.trim();

  return {
    connected: Boolean(id),
    username: id ? row?.discord_username?.trim() || null : null,
    dmEnabled: row?.discord_dm_enabled ?? true,
    dmError: id ? row?.discord_dm_error?.trim() || null : null,
  };
}
