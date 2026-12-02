/*
 * Next.js instrumentation hook for the Pokemon Draft League.
 *
 * Server errors captured by the framework are routed into the same structured
 * report path the API routes use, so Vercel logs and the optional alert webhook
 * see the route, request method, and digest. Client render errors are reported
 * separately by the app error boundaries.
 */
import type { Instrumentation } from "next";

/**
 * Reports an uncaught server error.
 *
 * @param error - The framework-captured error.
 * @param request - The request that failed.
 * @param context - Router and route metadata.
 */
export const onRequestError: Instrumentation.onRequestError = async (
  error,
  request,
  context,
) => {
  const { reportServerError } = await import("@/lib/report-server-error");
  const digest =
    typeof error === "object" && error !== null && "digest" in error
      ? String((error as { digest?: unknown }).digest)
      : undefined;

  await reportServerError(error, {
    route: context.routePath,
    method: request.method,
    path: request.path,
    digest,
    routerKind: context.routerKind,
    routeType: context.routeType,
  });
};
