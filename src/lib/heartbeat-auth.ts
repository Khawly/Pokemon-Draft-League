/*
 * Shared-secret check for the external heartbeat route.
 *
 * The scheduler is not a signed-in member and must not depend on the Supabase
 * session cookie, so the route authenticates it with a long random value held in
 * `HEARTBEAT_SECRET`. The comparison is constant-time and fails closed when the
 * secret is not configured.
 */
import { timingSafeEqual } from "node:crypto";

/**
 * Reports whether a request carries the configured heartbeat secret.
 *
 * Accepts either `Authorization: Bearer <secret>` or `X-Heartbeat-Secret:
 * <secret>`, because schedulers differ in which header they can send.
 *
 * @param request - The incoming scheduler request.
 * @param secret - The configured secret, or undefined when it is not set.
 * @returns True only when a non-empty secret matches exactly.
 */
export function isHeartbeatAuthorized(
  request: Request,
  secret: string | undefined,
): boolean {
  if (!secret) {
    return false;
  }

  const authorization = request.headers.get("authorization");
  const bearer = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  const provided =
    bearer ?? request.headers.get("x-heartbeat-secret") ?? "";

  const expected = Buffer.from(secret, "utf8");
  const actual = Buffer.from(provided, "utf8");

  return (
    expected.length === actual.length && timingSafeEqual(expected, actual)
  );
}
