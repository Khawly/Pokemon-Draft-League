/*
 * Tests for the Discord link route.
 *
 * The route is the trust boundary for Discord DMs: it must only ever store the
 * Discord id from the verified Supabase identity, fail closed when the service
 * role is missing, and keep the link even when the bot cannot reach the member
 * so the settings card can explain what to fix.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DELETE, PATCH, POST } from "@/app/api/discord/connect/route";

const serviceRole = vi.hoisted(() => ({
  createServiceRoleClient: vi.fn(),
}));

const reportServerError = vi.hoisted(() => vi.fn());

const rateLimit = vi.hoisted(() => ({
  consumeRateLimit: vi.fn(),
}));

vi.mock("@/lib/supabase/service-role", () => serviceRole);
vi.mock("@/lib/report-server-error", () => ({ reportServerError }));
vi.mock("@/lib/supabase/rate-limit", () => rateLimit);

/** A profile row returned after a successful update. */
const linkedProfile = {
  discord_user_id: "987654321",
  discord_username: "khawly",
  discord_dm_enabled: true,
  discord_dm_error: null,
};

/**
 * Builds a service-role client with the query builder shape the route uses.
 *
 * @returns The client plus the spies tests assert against.
 */
function makeClient() {
  const existingSingle = vi.fn();
  const updateSingle = vi.fn();
  const select = vi.fn(() => ({
    eq: vi.fn(() => ({ maybeSingle: existingSingle })),
  }));
  const update = vi.fn(() => ({
    eq: vi.fn(() => ({
      select: vi.fn(() => ({ maybeSingle: updateSingle })),
    })),
  }));
  const from = vi.fn(() => ({ select, update }));

  return {
    from,
    select,
    update,
    existingSingle,
    updateSingle,
    auth: {
      getUser: vi.fn(),
      admin: {
        getUserById: vi.fn(),
      },
    },
  };
}

/** Builds a route request with an optional bearer token and JSON body. */
function request({
  method = "POST",
  token = "test-token",
  body,
}: {
  method?: string;
  token?: string | null;
  body?: unknown;
} = {}) {
  return new Request("https://example.com/api/discord/connect", {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

/** A verified caller with no linked Discord identity. */
function signedInClient() {
  const client = makeClient();
  client.auth.getUser.mockResolvedValue({
    data: { user: { id: "user-1" } },
    error: null,
  });
  client.auth.admin.getUserById.mockResolvedValue({
    data: { user: { identities: [] } },
    error: null,
  });
  client.existingSingle.mockResolvedValue({ data: null, error: null });
  client.updateSingle.mockResolvedValue({ data: linkedProfile, error: null });
  serviceRole.createServiceRoleClient.mockReturnValue(client);

  return client;
}

describe("POST /api/discord/connect", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rateLimit.consumeRateLimit.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("rejects a request without a bearer token", async () => {
    const response = await POST(request({ token: null }));

    expect(response.status).toBe(401);
    expect(serviceRole.createServiceRoleClient).not.toHaveBeenCalled();
  });

  it("fails closed when the service role is not configured", async () => {
    serviceRole.createServiceRoleClient.mockReturnValue(null);

    const response = await POST(request());

    expect(response.status).toBe(503);
  });

  it("rejects a token the auth server does not recognise", async () => {
    const client = makeClient();
    client.auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { message: "invalid token" },
    });
    serviceRole.createServiceRoleClient.mockReturnValue(client);

    const response = await POST(request());

    expect(response.status).toBe(401);
    expect(client.update).not.toHaveBeenCalled();
  });

  it("throttles repeated connect attempts", async () => {
    const client = signedInClient();
    client.auth.admin.getUserById.mockResolvedValue({
      data: {
        user: {
          identities: [
            {
              provider: "discord",
              identity_id: "987654321",
              identity_data: { username: "khawly" },
            },
          ],
        },
      },
      error: null,
    });
    rateLimit.consumeRateLimit.mockResolvedValue(false);

    const response = await POST(request());

    expect(response.status).toBe(429);
    expect(client.update).not.toHaveBeenCalled();
  });

  it("rejects a user with no linked Discord identity", async () => {
    const client = signedInClient();

    const response = await POST(request());

    expect(response.status).toBe(400);
    expect(client.update).not.toHaveBeenCalled();
  });

  it("stores the verified identity and the bot's DM channel", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "dm-1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = signedInClient();
    client.auth.admin.getUserById.mockResolvedValue({
      data: {
        user: {
          identities: [
            {
              provider: "discord",
              identity_id: "987654321",
              identity_data: { username: "khawly" },
            },
          ],
        },
      },
      error: null,
    });

    const response = await POST(request());
    const body = (await response.json()) as {
      connection: { connected: boolean; username: string | null };
    };

    expect(response.status).toBe(200);
    expect(body.connection).toMatchObject({
      connected: true,
      username: "khawly",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://discord.com/api/v10/users/@me/channels",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ recipient_id: "987654321" }),
      }),
    );
    expect(client.update).toHaveBeenCalledWith(
      expect.objectContaining({
        discord_user_id: "987654321",
        discord_username: "khawly",
        discord_dm_channel_id: "dm-1",
        discord_dm_error: null,
      }),
    );
  });

  it("keeps the link and explains a missing shared server", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("{}", { status: 403 })),
    );
    const client = signedInClient();
    client.auth.admin.getUserById.mockResolvedValue({
      data: {
        user: {
          identities: [
            {
              provider: "discord",
              identity_id: "987654321",
              identity_data: { username: "khawly" },
            },
          ],
        },
      },
      error: null,
    });
    client.updateSingle.mockResolvedValue({
      data: {
        ...linkedProfile,
        discord_dm_channel_id: null,
        discord_dm_error:
          "The league bot cannot DM you yet. Join the league Discord server, then connect Discord again.",
      },
      error: null,
    });

    const response = await POST(request());
    const body = (await response.json()) as {
      connection: { connected: boolean; dmError: string | null };
    };

    expect(response.status).toBe(200);
    expect(body.connection.connected).toBe(true);
    expect(body.connection.dmError).toContain("Join the league Discord server");
    expect(client.update).toHaveBeenCalledWith(
      expect.objectContaining({ discord_user_id: "987654321" }),
    );
  });

  it("stores the identity with a setup message when no bot token exists", async () => {
    const client = signedInClient();
    client.auth.admin.getUserById.mockResolvedValue({
      data: {
        user: {
          identities: [
            {
              provider: "discord",
              identity_id: "987654321",
              identity_data: { username: "khawly" },
            },
          ],
        },
      },
      error: null,
    });
    client.updateSingle.mockResolvedValue({
      data: {
        ...linkedProfile,
        discord_dm_error:
          "The league Discord bot is not configured yet. Ask the league owner to finish the Discord setup.",
      },
      error: null,
    });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(client.update).toHaveBeenCalledWith(
      expect.objectContaining({
        discord_user_id: "987654321",
        discord_dm_channel_id: null,
      }),
    );
  });
});

describe("PATCH /api/discord/connect", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("rejects a body without an enabled flag", async () => {
    signedInClient();

    const response = await PATCH(request({ method: "PATCH", body: {} }));

    expect(response.status).toBe(400);
  });

  it("updates the member's draft-DM preference", async () => {
    const client = signedInClient();
    client.updateSingle.mockResolvedValue({
      data: { ...linkedProfile, discord_dm_enabled: false },
      error: null,
    });

    const response = await PATCH(
      request({ method: "PATCH", body: { enabled: false } }),
    );
    const body = (await response.json()) as {
      connection: { dmEnabled: boolean };
    };

    expect(response.status).toBe(200);
    expect(body.connection.dmEnabled).toBe(false);
    expect(client.update).toHaveBeenCalledWith(
      expect.objectContaining({ discord_dm_enabled: false }),
    );
  });
});

describe("DELETE /api/discord/connect", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("clears the stored link and DM preference", async () => {
    const client = signedInClient();
    client.updateSingle.mockResolvedValue({
      data: {
        discord_user_id: null,
        discord_username: null,
        discord_dm_enabled: true,
        discord_dm_error: null,
      },
      error: null,
    });

    const response = await DELETE(request({ method: "DELETE" }));
    const body = (await response.json()) as {
      connection: { connected: boolean; dmError: string | null };
    };

    expect(response.status).toBe(200);
    expect(body.connection).toMatchObject({
      connected: false,
      dmError: null,
    });
    expect(client.update).toHaveBeenCalledWith(
      expect.objectContaining({
        discord_user_id: null,
        discord_username: null,
        discord_dm_channel_id: null,
      }),
    );
  });
});
