/*
 * Tests for the one-shot sweeps used by the external heartbeat route.
 *
 * The route replaced the old instrumentation intervals, so these tests pin the
 * contract the route relies on: the right RPC is called, the count is normalised
 * to a number, an RPC error becomes a thrown Error, and a missing service key
 * leaves the client unconfigured rather than falling back to the anon key.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createSweepClient,
  pruneInternalHistory,
  sweepOverdueDrafts,
  sweepOverdueWeekDeadlines,
} from "@/lib/supabase/sweeps";

/** Minimal stand-in for the Supabase client: the sweeps only call rpc(). */
function makeClient(result: {
  data?: unknown;
  error?: { message: string } | null;
}) {
  const rpc = vi.fn().mockResolvedValue(result);
  return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe("sweepOverdueDrafts", () => {
  it("calls advance_overdue_drafts and returns its count", async () => {
    const { client, rpc } = makeClient({ data: 3, error: null });

    await expect(sweepOverdueDrafts(client)).resolves.toBe(3);
    expect(rpc).toHaveBeenCalledWith("advance_overdue_drafts");
  });

  it("treats a null count as zero", async () => {
    const { client } = makeClient({ data: null, error: null });

    await expect(sweepOverdueDrafts(client)).resolves.toBe(0);
  });

  it("throws the RPC message when the sweep fails", async () => {
    const { client } = makeClient({ error: { message: "boom" } });

    await expect(sweepOverdueDrafts(client)).rejects.toThrow("boom");
  });
});

describe("sweepOverdueWeekDeadlines", () => {
  it("calls advance_overdue_week_deadlines and returns its count", async () => {
    const { client, rpc } = makeClient({ data: 4, error: null });

    await expect(sweepOverdueWeekDeadlines(client)).resolves.toBe(4);
    expect(rpc).toHaveBeenCalledWith("advance_overdue_week_deadlines");
  });

  it("throws the RPC message when the sweep fails", async () => {
    const { client } = makeClient({ error: { message: "week boom" } });

    await expect(sweepOverdueWeekDeadlines(client)).rejects.toThrow(
      "week boom",
    );
  });
});

describe("pruneInternalHistory", () => {
  it("returns the deletion counts row", async () => {
    const row = {
      notifications_deleted: 1,
      draft_heartbeats_deleted: 2,
      week_heartbeats_deleted: 3,
    };
    const { client, rpc } = makeClient({ data: [row], error: null });

    await expect(pruneInternalHistory(client)).resolves.toEqual(row);
    expect(rpc).toHaveBeenCalledWith("prune_internal_history");
  });

  it("returns null when another prune held the advisory lock", async () => {
    const { client } = makeClient({ data: [], error: null });

    await expect(pruneInternalHistory(client)).resolves.toBeNull();
  });

  it("throws the RPC message when the prune fails", async () => {
    const { client } = makeClient({ error: { message: "prune boom" } });

    await expect(pruneInternalHistory(client)).rejects.toThrow("prune boom");
  });
});

describe("createSweepClient", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns null when the service key is missing", () => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");

    expect(createSweepClient()).toBeNull();
  });

  it("returns a client when the URL and service key are present", () => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-service-key");

    expect(createSweepClient()).not.toBeNull();
  });
});
