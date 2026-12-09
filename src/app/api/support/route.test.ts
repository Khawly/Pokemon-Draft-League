/*
 * Tests for the public support form route.
 *
 * The route is reachable without a session, so the tests pin the boundaries:
 * it validates the message, refuses to run without a mail key, throttles
 * repeated submissions, and sends the member's address as Reply-To.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/support/route";

const rateLimit = vi.hoisted(() => ({
  consumeRateLimit: vi.fn(),
}));

const reportServerError = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/rate-limit", () => rateLimit);
vi.mock("@/lib/report-server-error", () => ({ reportServerError }));

/** Builds a support request. */
function request(body: Record<string, unknown>) {
  return new Request("https://example.com/api/support", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** A valid message body. */
const validBody = {
  name: "Ash Ketchum",
  email: "ash@example.com",
  subject: "Draft help",
  message: "My pick timer looks stuck.",
};

describe("POST /api/support", () => {
  beforeEach(() => {
    rateLimit.consumeRateLimit.mockResolvedValue(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("rejects a missing message", async () => {
    const response = await POST(
      request({ ...validBody, message: "  " }),
    );

    expect(response.status).toBe(400);
  });

  it("fails clearly when the mail key is not configured", async () => {
    const response = await POST(request(validBody));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining("pkdlsupport@gmail.com"),
    });
  });

  it("sends the message with the member as Reply-To", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "email-1" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(request(validBody));

    expect(response.status).toBe(200);
    expect(rateLimit.consumeRateLimit).toHaveBeenCalled();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");

    const payload = JSON.parse(String(init.body)) as {
      to: string[];
      reply_to: string;
      subject: string;
      text: string;
    };
    expect(payload.to).toEqual(["pkdlsupport@gmail.com"]);
    expect(payload.reply_to).toBe("ash@example.com");
    expect(payload.subject).toBe("[Support] Draft help");
    expect(payload.text).toContain("My pick timer looks stuck.");
  });

  it("throttles repeated submissions", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    rateLimit.consumeRateLimit.mockResolvedValue(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(request(validBody));

    expect(response.status).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
