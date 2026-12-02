/*
 * Client-side error reporting for the app's error boundaries.
 *
 * The payload is sent to the same-origin `/api/errors` route, which adds the
 * server-side log and optional webhook. Reporting is best effort and must never
 * replace the original render error.
 */

/**
 * Reports a client render error to the internal error endpoint.
 *
 * @param error - The error caught by the boundary.
 * @param context - Optional digest when the boundary receives one separately.
 */
export function reportClientError(
  error: unknown,
  context: { digest?: string } = {},
): void {
  if (typeof window === "undefined") {
    return;
  }

  const message =
    error instanceof Error ? error.message : String(error ?? "Unknown error");
  const digest =
    context.digest ??
    (typeof error === "object" &&
    error !== null &&
    "digest" in error
      ? String((error as { digest?: unknown }).digest)
      : undefined);

  try {
    void fetch("/api/errors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: message.slice(0, 2_000),
        digest,
        path: window.location.pathname,
      }),
      keepalive: true,
    });
  } catch {
    // Never let reporting hide the original error.
  }
}
