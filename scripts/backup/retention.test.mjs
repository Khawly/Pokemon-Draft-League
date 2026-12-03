/*
 * Tests for backup rotation.
 *
 * Retention is the part of the backup pipeline that quietly deletes data, so
 * the cases that matter are the boundaries: a second run on the same day, a
 * week that straddles a month, and a bucket that is allowed to keep nothing.
 */
import { describe, expect, it } from "vitest";
import { formatRunId, parseRunId, selectRunsToKeep } from "./retention.mjs";

describe("run ids", () => {
  it("formats a UTC timestamp as a sortable id", () => {
    expect(formatRunId(new Date("2026-12-03T05:17:00Z"))).toBe(
      "2026-12-03T05-17-00Z",
    );
  });

  it("round trips a formatted id", () => {
    const date = new Date("2026-01-09T23:59:59Z");
    expect(parseRunId(formatRunId(date))?.toISOString()).toBe(
      date.toISOString(),
    );
  });

  it("rejects ids that are not backup runs", () => {
    expect(parseRunId("latest")).toBeNull();
    expect(parseRunId("2026-12-03")).toBeNull();
  });
});

describe("selectRunsToKeep", () => {
  it("keeps only the newest run for a day", () => {
    const keep = selectRunsToKeep(
      ["2026-12-03T05-17-00Z", "2026-12-03T09-30-00Z"],
      { daily: 1, weekly: 0, monthly: 0 },
    );

    expect([...keep]).toEqual(["2026-12-03T09-30-00Z"]);
  });

  it("keeps one run for each of the last seven days", () => {
    const runIds = [
      "2026-11-26T05-00-00Z",
      "2026-11-27T05-00-00Z",
      "2026-11-28T05-00-00Z",
      "2026-11-29T05-00-00Z",
      "2026-11-30T05-00-00Z",
      "2026-12-01T05-00-00Z",
      "2026-12-02T05-00-00Z",
      "2026-12-03T05-00-00Z",
    ];

    const keep = selectRunsToKeep(runIds, { daily: 7, weekly: 0, monthly: 0 });

    expect(keep.size).toBe(7);
    expect(keep.has("2026-11-26T05-00-00Z")).toBe(false);
    expect(keep.has("2026-12-03T05-00-00Z")).toBe(true);
  });

  it("keeps one run per month and drops the oldest month", () => {
    const runIds = Array.from({ length: 13 }, (_, index) => {
      const month = String(index + 1).padStart(2, "0");
      return `2026-${month}-15T05-00-00Z`;
    });

    const keep = selectRunsToKeep(runIds, { daily: 0, weekly: 0, monthly: 12 });

    expect(keep.size).toBe(12);
    expect(keep.has("2026-01-15T05-00-00Z")).toBe(false);
  });

  it("treats runs in the same ISO week as one bucket", () => {
    const keep = selectRunsToKeep(
      ["2026-12-01T05-00-00Z", "2026-12-02T05-00-00Z", "2026-12-03T05-00-00Z"],
      { daily: 0, weekly: 1, monthly: 0 },
    );

    expect([...keep]).toEqual(["2026-12-03T05-00-00Z"]);
  });

  it("keeps the newest run even when every bucket is zero", () => {
    const keep = selectRunsToKeep(
      ["2026-12-02T05-00-00Z", "2026-12-03T05-00-00Z"],
      { daily: 0, weekly: 0, monthly: 0 },
    );

    expect([...keep]).toEqual(["2026-12-03T05-00-00Z"]);
  });

  it("ignores ids it cannot parse", () => {
    const keep = selectRunsToKeep(
      ["not-a-run", "2026-12-03T05-00-00Z"],
      { daily: 1, weekly: 1, monthly: 1 },
    );

    expect(keep.has("not-a-run")).toBe(false);
    expect(keep.size).toBe(1);
  });
});
