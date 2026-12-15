/*
 * Support form delivery.
 *
 * Sends a member's message to the league support inbox through Resend. The
 * sender is the verified no-reply address, and the member's address is set as
 * Reply-To so replying from the inbox goes straight back to them.
 *
 * The route is intentionally usable without a session: the support page is
 * public, and a signed-out visitor may still need help. A per-IP rate limit
 * keeps the public form from being used as an open relay.
 */
import { NextResponse } from "next/server";

import { reportServerError } from "@/lib/report-server-error";
import { consumeRateLimit } from "@/lib/supabase/rate-limit";
import { optionalText, requireEmail, requireText } from "@/lib/validation";

export const dynamic = "force-dynamic";

/** Longest support message accepted, in characters. */
const MAX_MESSAGE_LENGTH = 5000;

/** Default inbox when the deployment does not override it. */
const DEFAULT_SUPPORT_INBOX = "pkdlsupport@gmail.com";

/** Default verified sender used by the Resend account. */
const DEFAULT_SUPPORT_FROM =
  "Pokémon Draft League Support <no-reply@mail.pokemondraftleague.org>";

/**
 * Reads the Resend API key at request time so a deploy without it fails with a
 * clear message instead of a module-load crash.
 *
 * @returns The trimmed key, or an empty string.
 */
function resendApiKey(): string {
  return process.env.RESEND_API_KEY?.trim() ?? "";
}

/**
 * Reads the support inbox from the environment.
 *
 * @returns The destination address.
 */
function supportInbox(): string {
  return process.env.SUPPORT_INBOX?.trim() || DEFAULT_SUPPORT_INBOX;
}

/**
 * Reads the sender identity from the environment.
 *
 * @returns The Resend `from` value.
 */
function supportFrom(): string {
  return process.env.SUPPORT_FROM_EMAIL?.trim() || DEFAULT_SUPPORT_FROM;
}

/**
 * Escapes a value for the HTML body.
 *
 * @param value - Raw user input.
 * @returns The escaped text.
 */
function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character] ?? character,
  );
}

/**
 * Reads the caller's address for the rate-limit key.
 *
 * Vercel sets `x-real-ip` to the connection address. The leftmost
 * `x-forwarded-for` entry is client-supplied, so keying on it would let a caller
 * rotate the bucket on every request and use the form as an open relay.
 *
 * @param request - The incoming request.
 * @returns A bounded address string, or "unknown".
 */
function clientAddress(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",");

  return (
    (request.headers.get("x-real-ip") ?? forwarded?.at(-1) ?? "unknown")
      .trim()
      .slice(0, 45) || "unknown"
  );
}

/**
 * Accepts a support message and emails it to the league inbox.
 *
 * @param request - JSON body with `name`, `email`, `subject`, `message`, and the
 *   hidden `company` honeypot.
 * @returns `{ ok: true }`, or a 4xx/5xx with a user-facing error.
 */
export async function POST(request: Request) {
  const declaredLength = Number(request.headers.get("content-length") ?? 0);

  if (declaredLength > 16 * 1024) {
    return NextResponse.json({ error: "Message is too large." }, { status: 413 });
  }

  const body = (await request.json().catch(() => null)) as {
    name?: unknown;
    email?: unknown;
    subject?: unknown;
    message?: unknown;
    company?: unknown;
  } | null;

  // A filled honeypot is a bot; acknowledge without sending anything.
  if (typeof body?.company === "string" && body.company.trim()) {
    return NextResponse.json({ ok: true });
  }

  let name: string;
  let email: string;
  let subject: string;
  let message: string;

  try {
    email = requireEmail(String(body?.email ?? ""));
    message = requireText(
      String(body?.message ?? ""),
      "Message",
      MAX_MESSAGE_LENGTH,
    );
    name = optionalText(String(body?.name ?? ""), "Name", 80) ?? "Anonymous Trainer";
    subject =
      optionalText(String(body?.subject ?? ""), "Subject", 120) ??
      "Support request";
  } catch (caughtError) {
    return NextResponse.json(
      {
        error:
          caughtError instanceof Error
            ? caughtError.message
            : "Check the form and try again.",
      },
      { status: 400 },
    );
  }

  if (
    !(await consumeRateLimit(
      null,
      `support:${clientAddress(request)}`,
      5,
      3600,
    ))
  ) {
    return NextResponse.json(
      { error: "Too many support messages. Please try again later." },
      { status: 429 },
    );
  }

  const apiKey = resendApiKey();

  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          "The support form is not configured yet. Please email pkdlsupport@gmail.com directly.",
      },
      { status: 503 },
    );
  }

  const text = [
    `Name: ${name}`,
    `Email: ${email}`,
    `Subject: ${subject}`,
    "",
    message,
  ].join("\n");

  const html = [
    "<h2>Support request</h2>",
    `<p><strong>Name:</strong> ${escapeHtml(name)}</p>`,
    `<p><strong>Email:</strong> ${escapeHtml(email)}</p>`,
    `<p><strong>Subject:</strong> ${escapeHtml(subject)}</p>`,
    `<pre style="white-space:pre-wrap;font-family:inherit;">${escapeHtml(
      message,
    )}</pre>`,
  ].join("");

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: supportFrom(),
        to: [supportInbox()],
        reply_to: email,
        subject: `[Support] ${subject}`,
        text,
        html,
      }),
    });

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      await reportServerError(
        new Error(`Resend rejected support email (${response.status}): ${detail}`),
        { route: "/api/support" },
      );
      return NextResponse.json(
        { error: "Your message could not be sent. Please try again." },
        { status: 502 },
      );
    }

    return NextResponse.json({ ok: true });
  } catch (caughtError) {
    await reportServerError(caughtError, { route: "/api/support" });
    return NextResponse.json(
      { error: "Your message could not be sent. Please try again." },
      { status: 500 },
    );
  }
}
