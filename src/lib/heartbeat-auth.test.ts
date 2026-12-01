/*
 * Tests for the shared-secret check used by the external heartbeat route.
 *
 * The route is the only server work an external scheduler can trigger, so the
 * comparison has to fail closed when the secret is unset, accept either header
 * shape a scheduler may send, and never throw on a length mismatch.
 */
import { describe, expect, it } from "vitest";

import { isHeartbeatAuthorized } from "@/lib/heartbeat-auth";

/** Builds a request with the given headers. */
function request(headers: Record<string, string> = {}) {
  return new Request("https://example.com/api/heartbeat", { headers });
}

describe("isHeartbeatAuthorized", () => {
  it("fails closed when the secret is not configured", () => {
    expect(
      isHeartbeatAuthorized(request({ authorization: "Bearer anything" }), undefined),
    ).toBe(false);
  });

  it("rejects a request with no credentials", () => {
    expect(isHeartbeatAuthorized(request(), "secret")).toBe(false);
  });

  it("rejects the wrong secret", () => {
    expect(
      isHeartbeatAuthorized(request({ authorization: "Bearer nope" }), "secret"),
    ).toBe(false);
  });

  it("accepts the bearer header", () => {
    expect(
      isHeartbeatAuthorized(
        request({ authorization: "Bearer secret" }),
        "secret",
      ),
    ).toBe(true);
  });

  it("accepts the x-heartbeat-secret header", () => {
    expect(
      isHeartbeatAuthorized(
        request({ "x-heartbeat-secret": "secret" }),
        "secret",
      ),
    ).toBe(true);
  });

  it("does not throw when the lengths differ", () => {
    expect(
      isHeartbeatAuthorized(
        request({ authorization: "Bearer much-longer-than-the-secret" }),
        "secret",
      ),
    ).toBe(false);
  });
});
