/*
 * Structured server-side error reporting.
 *
 * Every report becomes a JSON console line, which Vercel and any log drain
 * capture, and is forwarded to `ERROR_WEBHOOK_URL` when that server-only
 * variable is configured. The webhook can point at Slack, Discord, Sentry's
 * ingest, or another collector; no vendor SDK is required for the app to keep
 * running when reporting is unconfigured.
 */

/** Extra fields attached to an error report. */
export type ErrorReportContext = {
  /** Whether the report came from a server route or the client boundary. */
  source?: "server" | "client";
  route?: string;
  method?: string;
  path?: string;
  digest?: string;
  userId?: string;
  ip?: string;
  [key: string]: unknown;
};

/** Truncates a string so a noisy error cannot flood the log. */
function limit(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? value.slice(0, max) : undefined;
}

/**
 * Logs an error and, when configured, forwards it to the alert webhook.
 *
 * Reporting never throws: a failure to report must not replace the original
 * failure.
 *
 * @param error - The thrown value.
 * @param context - Route, request, or user fields to attach.
 * @returns A promise that resolves once reporting is attempted.
 */
export async function reportServerError(
  error: unknown,
  context: ErrorReportContext = {},
): Promise<void> {
  const message =
    error instanceof Error ? error.message : String(error ?? "Unknown error");
  const stack = error instanceof Error ? error.stack : undefined;
  const digest =
    context.digest ??
    (typeof error === "object" &&
    error !== null &&
    "digest" in error
      ? String((error as { digest?: unknown }).digest)
      : undefined);

  const payload = {
    ...context,
    source: context.source ?? "server",
    message: limit(message, 2_000),
    stack: limit(stack, 8_000),
    digest: limit(digest, 200),
    at: new Date().toISOString(),
  };

  console.error("[error]", JSON.stringify(payload));

  const webhook = process.env.ERROR_WEBHOOK_URL;

  if (!webhook) {
    return;
  }

  try {
    await fetch(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3_000),
    });
  } catch (reportingError) {
    console.error(
      "[error] webhook failed:",
      reportingError instanceof Error
        ? reportingError.message
        : String(reportingError),
    );
  }
}
