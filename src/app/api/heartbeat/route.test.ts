/*
 * Tests for the protected external-heartbeat route.
 *
 * The route is the scheduler's only entry point, so these tests cover the
 * boundary that matters: fail closed when unconfigured, reject a wrong secret,
 * honour the task selector, and surface an RPC failure as a 500 rather than a
 * success-shaped response.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/heartbeat/route";

const sweeps = vi.hoisted(() => ({
  createSweepClient: vi.fn(),
  sweepOverdueDrafts: vi.fn(),
  sweepOverdueWeekDeadlines: vi.fn(),
  pruneInternalHistory: vi.fn(),
}));

vi.mock("@/lib/supabase/sweeps", () => sweeps);

/** Builds a scheduler request with the given path and headers. */
function request(path: string, headers: Record<string, string> = {}) {
  return new Request(`https://example.com${path}`, { headers });
}

/** The header a configured scheduler should send. */
const authorized = { authorization: "Bearer test-secret" };

describe("GET /api/heartbeat", () => {
  beforeEach(() => {
    vi.stubEnv("HEARTBEAT_SECRET", "test-secret");
    vi.spyOn(console, "error").mockImplementation(() => {});
    sweeps.createSweepClient.mockReturnValue({});
    sweeps.sweepOverdueDrafts.mockResolvedValue(2);
    sweeps.sweepOverdueWeekDeadlines.mockResolvedValue(1);
    sweeps.pruneInternalHistory.mockResolvedValue({
      notifications_deleted: 4,
      draft_heartbeats_deleted: 5,
      week_heartbeats_deleted: 6,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("fails closed when the secret is not configured", async () => {
    vi.stubEnv("HEARTBEAT_SECRET", "");

    const response = await GET(request("/api/heartbeat", authorized));

    expect(response.status).toBe(503);
  });

  it("rejects a request without the secret", async () => {
    const response = await GET(request("/api/heartbeat"));

    expect(response.status).toBe(401);
  });

  it("rejects the wrong secret", async () => {
    const response = await GET(
      request("/api/heartbeat", { authorization: "Bearer wrong" }),
    );

    expect(response.status).toBe(401);
  });

  it("runs both sweeps for the default task", async () => {
    const response = await GET(request("/api/heartbeat", authorized));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ draft: 2, week: 1 });
    expect(sweeps.sweepOverdueDrafts).toHaveBeenCalledTimes(1);
    expect(sweeps.sweepOverdueWeekDeadlines).toHaveBeenCalledTimes(1);
  });

  it("runs only the requested sweep", async () => {
    const response = await GET(
      request("/api/heartbeat?task=draft", authorized),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ draft: 2 });
    expect(sweeps.sweepOverdueWeekDeadlines).not.toHaveBeenCalled();
  });

  it("runs the retention prune for the prune task", async () => {
    const response = await GET(
      request("/api/heartbeat?task=prune", authorized),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      prune: {
        notifications_deleted: 4,
        draft_heartbeats_deleted: 5,
        week_heartbeats_deleted: 6,
      },
    });
    expect(sweeps.sweepOverdueDrafts).not.toHaveBeenCalled();
  });

  it("rejects an unknown task", async () => {
    const response = await GET(
      request("/api/heartbeat?task=unknown", authorized),
    );

    expect(response.status).toBe(400);
  });

  it("returns 503 when the service role is not configured", async () => {
    sweeps.createSweepClient.mockReturnValue(null);

    const response = await GET(request("/api/heartbeat", authorized));

    expect(response.status).toBe(503);
  });

  it("returns 500 when a sweep fails", async () => {
    sweeps.sweepOverdueDrafts.mockRejectedValue(new Error("boom"));

    const response = await GET(request("/api/heartbeat", authorized));

    expect(response.status).toBe(500);
  });
});
