/*
 * Client error intake for the app's error boundaries.
 *
 * The browser sends a small JSON payload here, the route rate-limits by IP,
 * writes a structured server log, and forwards to the optional alert webhook.
 * It is intentionally public: render errors can happen before a member is
 * signed in. Payloads are size-capped and never rendered as HTML.
 */
import { NextResponse } from "next/server";

import { reportServerError } from "@/lib/report-server-error";
import { consumeRateLimit } from "@/lib/supabase/rate-limit";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

export const dynamic = "force-dynamic";

/** Largest JSON body accepted from the browser. */
const MAX_BODY_BYTES = 8 * 1024;

/** Longest client message kept in the log. */
const MAX_MESSAGE_LENGTH = 2_000;

/**
 * Records a client render error.
 *
 * @param request - The boundary's POST request.
 * @returns 204 on success, or 4xx/429 when the report is unusable or abusive.
 */
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const host = (
    request.headers.get("x-forwarded-host") ??
    request.headers.get("host") ??
    ""
  )
    .split(",")[0]
    .trim();

  /*
   * Compare the browser origin to the public host, not to the internal request
   * URL: behind Vercel the request URL and the custom domain can differ, and a
   * false 403 would silently drop real error reports. The rate limit below is
   * the primary abuse guard.
   */
  if (origin) {
    let originHost: string | null = null;

    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = null;
    }

    if (!originHost || !host || originHost !== host) {
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    }
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);

  if (declaredLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Report is too large." }, { status: 413 });
  }

  const text = await request.text();

  if (text.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Report is too large." }, { status: 413 });
  }

  let body: unknown;

  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid report." }, { status: 400 });
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid report." }, { status: 400 });
  }

  const record = body as {
    message?: unknown;
    digest?: unknown;
    path?: unknown;
  };
  const message =
    typeof record.message === "string"
      ? record.message.trim().slice(0, MAX_MESSAGE_LENGTH)
      : "";

  if (!message) {
    return NextResponse.json({ error: "A message is required." }, { status: 400 });
  }

  /*
   * Vercel sets `x-real-ip` to the connection address. The leftmost
   * `x-forwarded-for` entry is client-supplied, and keying on it would let a
   * caller rotate the rate-limit bucket on every request. Fall back to the
   * entry the nearest proxy appended, and cap the key so a forged header cannot
   * create an oversized row.
   */
  const forwarded = request.headers.get("x-forwarded-for")?.split(",");
  const ip =
    (request.headers.get("x-real-ip") ?? forwarded?.at(-1) ?? "unknown")
      .trim()
      .slice(0, 45) || "unknown";
  const client = createServiceRoleClient();

  if (
    client &&
    !(await consumeRateLimit(client, `errors:${ip}`, 20, 60))
  ) {
    return NextResponse.json(
      { error: "Too many error reports." },
      { status: 429 },
    );
  }

  await reportServerError(new Error(message), {
    source: "client",
    route: "/api/errors",
    path: typeof record.path === "string" ? record.path.slice(0, 500) : undefined,
    digest:
      typeof record.digest === "string"
        ? record.digest.slice(0, 200)
        : undefined,
    ip,
  });

  return new NextResponse(null, { status: 204 });
}
