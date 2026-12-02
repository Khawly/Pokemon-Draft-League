/*
 * League invite helpers for the Pokemon Draft League.
 *
 * Wraps invite-related RPCs for validating tokens, creating invite links, and
 * joining a league by invite.
 */
import { supabase } from "@/lib/supabase/client";

/**
 * Public details about a league surfaced when validating an invite link.
 */
export type LeagueInviteInfo = {
  league_id: string;
  league_name: string;
  member_count: number;
  is_expired: boolean;
};

/**
 * A created league invite, including its token and expiry.
 */
export type LeagueInviteToken = {
  token: string;
  league_id: string;
  expires_at: string | null;
};

/**
 * Validates an invite token and returns the target league's public info.
 *
 * @param token - The invite token to look up.
 * @returns A Promise resolving to the league info, or null if the token is
 *   unknown or invalid.
 */
export async function getLeagueInviteInfo(
  token: string,
): Promise<LeagueInviteInfo | null> {
  const { data, error } = await supabase.rpc("get_league_invite_info", {
    p_token: token,
  });

  if (error) {
    throw new Error(
      error.message || "This invite link could not be validated.",
    );
  }

  const row = (data as LeagueInviteInfo[] | null)?.[0] ?? null;
  return row ?? null;
}

/**
 * Reads the most recently created invite token for a league, if one exists.
 *
 * Used by the dashboard's pre-draft panel so an owner can copy the link that
 * already works instead of issuing another one on every visit. Creating a token
 * stays with {@link createLeagueInvite}, which the panel calls only when there
 * is nothing to copy yet.
 *
 * An expired token is treated as absent so the caller issues a fresh one rather
 * than handing the owner a link the invite page will reject. The expiry is
 * checked here instead of in the query so a null expiry, which means the invite
 * never expires, is accepted without a `or` filter.
 *
 * @param leagueId - The id of the league whose invite is read.
 * @returns A Promise resolving to the token, or null when the league has no
 *   usable invite.
 */
export async function getLatestLeagueInviteToken(
  leagueId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("league_invites")
    .select("token, expires_at")
    .eq("league_id", leagueId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || "Unable to load the invite link.");
  }

  const row = data as { token: string; expires_at: string | null } | null;

  if (!row) {
    return null;
  }

  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    return null;
  }

  return row.token;
}

/**
 * Creates a new invite link for the given league.
 *
 * Issuing a link rotates the league's invites: the previous link stops working
 * immediately, so only the newest token can be redeemed.
 *
 * @param leagueId - The id of the league to create an invite for.
 * @returns A Promise resolving to the created invite token and expiry.
 */
export async function createLeagueInvite(
  leagueId: string,
): Promise<LeagueInviteToken> {
  const { data, error } = await supabase.rpc("create_league_invite", {
    p_league_id: leagueId,
  });

  if (error) {
    throw new Error(error.message || "Unable to create an invite link.");
  }

  const row = (data as LeagueInviteToken[] | null)?.[0] ?? null;

  if (!row) {
    throw new Error("No invite link was created.");
  }

  return row;
}

/**
 * Joins the current user to the league associated with the given invite token.
 *
 * @param token - The invite token used to join.
 * @returns A Promise resolving to the joined league's id and name, or null if
 *   the invite is no longer valid.
 */
export async function joinLeagueByInvite(token: string): Promise<{
  league_id: string;
  league_name: string;
} | null> {
  const { data, error } = await supabase.rpc("join_league_by_invite", {
    p_token: token,
  });

  if (error) {
    throw new Error(error.message || "Unable to join this league.");
  }

  return (data as Array<{ league_id: string; league_name: string }> | null)?.[0] ??
    null;
}
/**
 * Reports whether a member is active in a league.
 *
 * @param leagueId - The league to check.
 * @param userId - The member to check.
 * @returns True when the member has an active membership row.
 */
export async function isActiveLeagueMember(
  leagueId: string,
  userId: string,
): Promise<boolean> {
  const { data } = await supabase
    .from("league_members")
    .select("is_active")
    .eq("league_id", leagueId)
    .eq("user_id", userId)
    .maybeSingle();

  return Boolean((data as { is_active: boolean } | null)?.is_active);
}
