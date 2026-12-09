/*
 * Browser-side Discord account linking.
 *
 * Starts Supabase's Discord identity-link flow and calls the connect route with
 * the member's access token. Kept apart from `discord.ts` because that module
 * is imported by a server route, which must not pull the browser Supabase
 * singleton (and its build-time environment check) into the server graph.
 */
import { supabase } from "@/lib/supabase/client";
import { type DiscordConnection } from "@/lib/supabase/discord";

/**
 * Turns Supabase's setup errors into copy a member can act on.
 *
 * @param message - The error returned by Supabase Auth.
 * @returns The message to show in the settings card.
 */
function friendlyDiscordError(message: string): string {
  if (/manual linking/i.test(message)) {
    return "Discord linking is not enabled on this site yet.";
  }

  if (/provider is not enabled|unsupported provider/i.test(message)) {
    return "Discord sign-in is not enabled on this site yet.";
  }

  return message;
}

/**
 * Reads the current session's access token for a Discord route call.
 *
 * @returns The bearer token.
 * @throws When the member is signed out.
 */
async function accessToken(): Promise<string> {
  const { data, error } = await supabase.auth.getSession();

  if (error || !data.session?.access_token) {
    throw new Error("You must be signed in to connect Discord.");
  }

  return data.session.access_token;
}

/**
 * Parses a Discord route response.
 *
 * @param response - The route's response.
 * @returns The updated connection.
 * @throws With the route's error message when the request failed.
 */
async function readConnection(response: Response): Promise<DiscordConnection> {
  let body: unknown = null;

  try {
    body = await response.json();
  } catch {
    // Fall through to the generic message below.
  }

  if (!response.ok) {
    const message =
      typeof (body as { error?: unknown } | null)?.error === "string"
        ? (body as { error: string }).error
        : "Discord could not be updated.";
    throw new Error(message);
  }

  return (body as { connection: DiscordConnection }).connection;
}

/**
 * Starts Supabase's Discord link flow and redirects the browser to Discord.
 *
 * @returns A promise that usually never resolves because the page navigates.
 * @throws When Supabase cannot start the link (provider disabled, etc.).
 */
export async function startDiscordLink(): Promise<void> {
  const { error } = await supabase.auth.linkIdentity({
    provider: "discord",
    options: {
      redirectTo: `${window.location.origin}/settings?discord=linked`,
      scopes: "identify",
    },
  });

  if (error) {
    throw new Error(friendlyDiscordError(error.message));
  }
}

/**
 * Tells the server to read the newly linked identity and store it.
 *
 * Called after the OAuth redirect. The identity may not be attached yet when
 * the settings page first renders, so callers retry this a few times.
 *
 * @returns The stored connection.
 * @throws When the identity is not linked yet or the server rejects the call.
 */
export async function completeDiscordConnection(): Promise<DiscordConnection> {
  const response = await fetch("/api/discord/connect", {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken()}` },
  });

  return readConnection(response);
}

/**
 * Turns draft DMs on or off for the connected account.
 *
 * @param enabled - Whether the member wants DMs.
 * @returns The updated connection.
 * @throws When the server rejects the change.
 */
export async function setDiscordDmEnabled(
  enabled: boolean,
): Promise<DiscordConnection> {
  const response = await fetch("/api/discord/connect", {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${await accessToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ enabled }),
  });

  return readConnection(response);
}

/**
 * Clears the stored Discord link and DM preference.
 *
 * @returns A promise that resolves once the server has cleared the profile.
 * @throws When the server rejects the change.
 */
export async function clearDiscordConnection(): Promise<void> {
  const response = await fetch("/api/discord/connect", {
    method: "DELETE",
    headers: { Authorization: `Bearer ${await accessToken()}` },
  });

  if (!response.ok) {
    let message = "Discord could not be disconnected.";

    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string") {
        message = body.error;
      }
    } catch {
      // Use the generic message.
    }

    throw new Error(message);
  }
}

/**
 * Removes the Discord identity from the Supabase user.
 *
 * Best-effort: if the identity is already gone, or Supabase refuses to unlink
 * it, the caller has still cleared the DM preference server-side.
 *
 * @returns A promise that resolves once the identity is unlinked or absent.
 * @throws When Supabase returns a real unlink error.
 */
export async function unlinkDiscordIdentity(): Promise<void> {
  const { data, error } = await supabase.auth.getUserIdentities();

  if (error) {
    throw new Error(error.message);
  }

  const identity = data.identities.find(
    (entry) => entry.provider === "discord",
  );

  if (!identity) {
    return;
  }

  const { error: unlinkError } = await supabase.auth.unlinkIdentity(identity);

  if (unlinkError) {
    throw new Error(friendlyDiscordError(unlinkError.message));
  }
}
