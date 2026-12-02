/*
 * Protected sweep endpoint for the external scheduler.
 *
 * Vercel Hobby cron jobs can only run once per day, so the every-minute draft
 * and weekly sweeps are driven from outside the app. Point a scheduler
 * (cron-job.org, a GitHub Actions schedule, Supabase pg_cron + pg_net, ...) at:
 *
 *   GET https://<app>/api/heartbeat?task=all
 *   Authorization: Bearer <HEARTBEAT_SECRET>
 *
 * once a minute, and at `?task=prune` once a day. Both GET and POST are
 * accepted. The route uses the service-role key because the sweep RPCs are not
 * granted to the browser roles, and it fails closed if either `HEARTBEAT_SECRET`
 * or the service key is missing.
 */
import { NextResponse } from "next/server";

import { isHeartbeatAuthorized } from "@/lib/heartbeat-auth";
import { reportServerError } from "@/lib/report-server-error";
import {
  createSweepClient,
  pruneInternalHistory,
  sweepOverdueDrafts,
  sweepOverdueWeekDeadlines,
} from "@/lib/supabase/sweeps";

export const dynamic = "force-dynamic";

/** The sweep selection accepted by the `task` query parameter. */
type HeartbeatTask = "all" | "draft" | "week" | "prune";

/**
 * Validates the `task` query parameter.
 *
 * @param value - The raw parameter, or null when it was omitted.
 * @returns The task, defaulting to "all", or null for an unknown value.
 */
function parseTask(value: string | null): HeartbeatTask | null {
  if (value === null) {
    return "all";
  }

  return value === "all" ||
    value === "draft" ||
    value === "week" ||
    value === "prune"
    ? value
    : null;
}

/**
 * Runs the requested sweep(s) for an authorized scheduler call.
 *
 * @param request - The scheduler request.
 * @returns JSON counts, or a 4xx/5xx when the caller or configuration is wrong.
 */
async function handleHeartbeat(request: Request) {
  const secret = process.env.HEARTBEAT_SECRET;

  if (!secret) {
    return NextResponse.json(
      { error: "Heartbeat is not configured." },
      { status: 503 },
    );
  }

  if (!isHeartbeatAuthorized(request, secret)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const task = parseTask(new URL(request.url).searchParams.get("task"));

  if (!task) {
    return NextResponse.json({ error: "Unknown task." }, { status: 400 });
  }

  const client = createSweepClient();

  if (!client) {
    return NextResponse.json(
      { error: "Supabase service role is not configured." },
      { status: 503 },
    );
  }

  try {
    if (task === "draft") {
      return NextResponse.json({
        draft: await sweepOverdueDrafts(client),
      });
    }

    if (task === "week") {
      return NextResponse.json({
        week: await sweepOverdueWeekDeadlines(client),
      });
    }

    if (task === "prune") {
      return NextResponse.json({
        prune: await pruneInternalHistory(client),
      });
    }

    const draft = await sweepOverdueDrafts(client);
    const week = await sweepOverdueWeekDeadlines(client);
    return NextResponse.json({ draft, week });
  } catch (error) {
    await reportServerError(error, {
      route: "/api/heartbeat",
      task,
    });
    return NextResponse.json({ error: "Sweep failed." }, { status: 500 });
  }
}

/**
 * Runs the heartbeat for schedulers that use GET.
 *
 * @param request - The scheduler request.
 * @returns The sweep result.
 */
export async function GET(request: Request) {
  return handleHeartbeat(request);
}

/**
 * Runs the heartbeat for schedulers that use POST.
 *
 * @param request - The scheduler request.
 * @returns The sweep result.
 */
export async function POST(request: Request) {
  return handleHeartbeat(request);
}
