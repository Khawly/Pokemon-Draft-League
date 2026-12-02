/*
 * Tests for the browser-side account deletion helper.
 *
 * The helper only orchestrates two things: send the caller's access token to the
 * delete route, and drop the local session once the account is gone. These tests
 * pin both, plus the error message the settings page shows when the route
 * refuses the request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deleteAccount } from "@/lib/supabase/account";

const auth = vi.hoisted(() => ({ getSession: vi.fn() }));

const client = vi.hoisted(() => ({
  supabase: { auth: { signOut: vi.fn() } },
}));

vi.mock("@/lib/supabase/auth", () => auth);
vi.mock("@/lib/supabase/client", () => client);

/** Builds a response whose body is the given JSON. */
function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("deleteAccount", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    auth.getSession.mockResolvedValue({ access_token: "test-token" });
    client.supabase.auth.signOut.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("refuses to call the route without a session", async () => {
    auth.getSession.mockResolvedValue(null);

    await expect(deleteAccount()).rejects.toThrow(
      "You must be signed in to delete your account.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the access token and clears the local session", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { deleted: true }));

    await deleteAccount();

    expect(fetchMock).toHaveBeenCalledWith("/api/account/delete", {
      method: "POST",
      headers: { Authorization: "Bearer test-token" },
    });
    expect(client.supabase.auth.signOut).toHaveBeenCalledWith({
      scope: "local",
    });
  });

  it("surfaces the route's error message", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(500, { error: "Your account could not be deleted." }),
    );

    await expect(deleteAccount()).rejects.toThrow(
      "Your account could not be deleted.",
    );
    expect(client.supabase.auth.signOut).not.toHaveBeenCalled();
  });

  it("falls back to a readable error when the body is not JSON", async () => {
    fetchMock.mockResolvedValue(new Response("nope", { status: 502 }));

    await expect(deleteAccount()).rejects.toThrow(
      "Your account could not be deleted.",
    );
  });
});
