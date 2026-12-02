/*
 * Tests for the self-service account closure route.
 *
 * The route is the only way a member can close their own account, so these
 * tests pin the boundaries that matter: it fails closed when unconfigured,
 * rejects a missing or invalid token, throttles repeated attempts, closes only
 * the verified caller, anonymizes the profile instead of deleting league
 * history, and reports a failed step instead of a success-shaped response.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/account/delete/route";

const serviceRole = vi.hoisted(() => ({
  createServiceRoleClient: vi.fn(),
}));

vi.mock("@/lib/supabase/service-role", () => serviceRole);

/** Builds a request with the given headers. */
function request(headers: Record<string, string> = {}) {
  return new Request("https://example.com/api/account/delete", {
    method: "POST",
    headers,
  });
}

/** A service-role client whose auth, profile, and RPC calls the route uses. */
function makeClient() {
  const eq = vi.fn().mockResolvedValue({ error: null });
  const update = vi.fn().mockReturnValue({ eq });
  const from = vi.fn().mockReturnValue({ update });

  return {
    rpc: vi.fn().mockImplementation((fn: string) =>
      Promise.resolve(
        fn === "consume_rate_limit"
          ? { data: true, error: null }
          : { data: [{ leagues_transferred: 1, leagues_deleted: 0 }], error: null },
      ),
    ),
    from,
    update,
    eq,
    auth: {
      getUser: vi.fn(),
      admin: {
        updateUserById: vi.fn(),
        signOut: vi.fn(),
      },
    },
  };
}

const authorized = { authorization: "Bearer test-token" };

describe("POST /api/account/delete", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("rejects a request without a bearer token", async () => {
    const response = await POST(request());

    expect(response.status).toBe(401);
    expect(serviceRole.createServiceRoleClient).not.toHaveBeenCalled();
  });

  it("fails when the service role is not configured", async () => {
    serviceRole.createServiceRoleClient.mockReturnValue(null);

    const response = await POST(request(authorized));

    expect(response.status).toBe(503);
  });

  it("rejects a token the auth server does not recognise", async () => {
    const client = makeClient();
    client.auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { message: "invalid token" },
    });
    serviceRole.createServiceRoleClient.mockReturnValue(client);

    const response = await POST(request(authorized));

    expect(response.status).toBe(401);
    expect(client.update).not.toHaveBeenCalled();
    expect(client.auth.admin.updateUserById).not.toHaveBeenCalled();
  });

  it("throttles repeated closure attempts", async () => {
    const client = makeClient();
    client.auth.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    client.rpc.mockImplementation((fn: string) =>
      Promise.resolve(
        fn === "consume_rate_limit"
          ? { data: false, error: null }
          : { data: [], error: null },
      ),
    );
    serviceRole.createServiceRoleClient.mockReturnValue(client);

    const response = await POST(request(authorized));

    expect(response.status).toBe(429);
    expect(client.update).not.toHaveBeenCalled();
  });

  it("anonymizes the verified caller and bans the auth user", async () => {
    const client = makeClient();
    client.auth.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    client.auth.admin.updateUserById.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    client.auth.admin.signOut.mockResolvedValue({
      data: null,
      error: null,
    });
    serviceRole.createServiceRoleClient.mockReturnValue(client);

    const response = await POST(request(authorized));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ deleted: true });
    expect(client.rpc).toHaveBeenCalledWith("prepare_account_deletion", {
      p_user_id: "user-1",
    });
    expect(client.update).toHaveBeenCalledWith(
      expect.objectContaining({
        display_name: "Deleted member",
        avatar_url: null,
        avatar_initials: null,
        pokemon_showdown_username: null,
        timezone: "UTC",
        name_color: null,
      }),
    );
    expect(client.eq).toHaveBeenCalledWith("id", "user-1");
    expect(client.auth.admin.updateUserById).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        email: "deleted+user-1@users.noreply.invalid",
        email_confirm: true,
        ban_duration: "876000h",
        user_metadata: { display_name: "Deleted member" },
      }),
    );
    expect(client.auth.admin.signOut).toHaveBeenCalledWith(
      "test-token",
      "global",
    );
  });

  it("does not touch the profile when league preparation fails", async () => {
    const client = makeClient();
    client.auth.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    client.rpc.mockImplementation((fn: string) =>
      Promise.resolve(
        fn === "consume_rate_limit"
          ? { data: true, error: null }
          : { data: null, error: { message: "ownership transfer failed" } },
      ),
    );
    serviceRole.createServiceRoleClient.mockReturnValue(client);

    const response = await POST(request(authorized));

    expect(response.status).toBe(500);
    expect(client.update).not.toHaveBeenCalled();
    expect(client.auth.admin.updateUserById).not.toHaveBeenCalled();
  });

  it("does not ban the auth user when anonymization fails", async () => {
    const client = makeClient();
    client.auth.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    client.eq.mockResolvedValueOnce({ error: { message: "profile write failed" } });
    serviceRole.createServiceRoleClient.mockReturnValue(client);

    const response = await POST(request(authorized));

    expect(response.status).toBe(500);
    expect(client.auth.admin.updateUserById).not.toHaveBeenCalled();
  });

  it("reports a failed auth update", async () => {
    const client = makeClient();
    client.auth.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    client.auth.admin.updateUserById.mockResolvedValue({
      data: null,
      error: { message: "boom" },
    });
    serviceRole.createServiceRoleClient.mockReturnValue(client);

    const response = await POST(request(authorized));

    expect(response.status).toBe(500);
  });
});
