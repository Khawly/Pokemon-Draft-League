/*
 * Unit tests for the stale-build recovery patterns.
 */
import { describe, expect, it } from "vitest";

import { isChunkLoadError } from "./chunk-recovery";

describe("isChunkLoadError", () => {
  it("matches the errors a stale deployment produces", () => {
    expect(isChunkLoadError(new Error("Loading chunk 42 failed."))).toBe(true);
    expect(
      isChunkLoadError(
        new Error("Failed to fetch dynamically imported module: /_next/static/chunks/a.js"),
      ),
    ).toBe(true);
    expect(isChunkLoadError(new Error("Importing a module script failed."))).toBe(
      true,
    );
  });

  it("matches errors by name", () => {
    const error = new Error("something");
    error.name = "ChunkLoadError";
    expect(isChunkLoadError(error)).toBe(true);
  });

  it("leaves ordinary errors alone", () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(
      false,
    );
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError("network down")).toBe(false);
  });
});
