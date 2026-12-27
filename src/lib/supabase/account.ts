/*
 * Account operations for the signed-in member.
 *
 * Supabase only allows a user to be deleted with the service role, so the
 * deletion is performed by `/api/account/delete` rather than from the browser.
 * This module hands that route the caller's access token and clears the local
 * session once the account is gone.
 */
import { supabase } from "@/lib/supabase/client";
import { getSession } from "@/lib/supabase/auth";

/** Shape of the error body the delete route returns. */
type DeleteAccountError = { error?: string };

/**
 * Permanently deletes the signed-in member's account.
 *
 * The server first hands any league the member owns to another active member
 * (or deletes a league nobody else is left in), deactivates their memberships,
 * anonymizes the profile, and soft-deletes the auth user (scrubbing every
 * linked identity so no email stays reserved for sign-up). The team and league
 * history stay in place; the profile's personal fields are cleared.
 *
 * @throws When there is no session, the route is not configured, or the delete
 *   request fails.
 */
export async function deleteAccount(): Promise<void> {
  const session = await getSession();

  if (!session?.access_token) {
    throw new Error("You must be signed in to delete your account.");
  }

  const response = await fetch("/api/account/delete", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${session.access_token}`,
    },
  });

  if (!response.ok) {
    const payload = (await response
      .json()
      .catch(() => null)) as DeleteAccountError | null;

    throw new Error(payload?.error ?? "Your account could not be deleted.");
  }

  /*
   * The auth user no longer exists, so a normal sign-out would send the server a
   * token it has already invalidated. Clearing the local copy is enough to drop
   * the session this browser still holds.
   */
  await supabase.auth.signOut({ scope: "local" });
}
