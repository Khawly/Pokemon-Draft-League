/*
 * Tests for the self-service account deletion route.
 *
 * The route is the only way a member can remove their own auth user, so these
 * tests pin the boundaries that matter: it fails closed when unconfigured,
 * rejects a missing or invalid token, deletes only the verified caller, and
 * reports a failed deletion instead of a success-shaped response.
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

/** A service-role client whose auth and notification calls the route uses. */
function makeClient() {
  const eq = vi.fn().mockResolvedValue({ error: null });
  const update = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ update }));

  return {
    from,
    auth: {
      getUser: vi.fn(),
      admin: { deleteUser: vi.fn() },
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
    expect(client.auth.admin.deleteUser).not.toHaveBeenCalled();
  });

  it("deletes the verified caller", async () => {
    const client = makeClient();
    client.auth.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    client.auth.admin.deleteUser.mockResolvedValue({ error: null });
    serviceRole.createServiceRoleClient.mockReturnValue(client);

    const response = await POST(request(authorized));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ deleted: true });
    expect(client.auth.getUser).toHaveBeenCalledWith("test-token");
    expect(client.from).toHaveBeenCalledWith("notifications");
    expect(client.auth.admin.deleteUser).toHaveBeenCalledWith("user-1");
  });

  it("reports a failed deletion", async () => {
    const client = makeClient();
    client.auth.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    client.auth.admin.deleteUser.mockResolvedValue({
      error: { message: "boom" },
    });
    serviceRole.createServiceRoleClient.mockReturnValue(client);

    const response = await POST(request(authorized));

    expect(response.status).toBe(500);
  });
});
