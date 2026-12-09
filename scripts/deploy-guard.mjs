/*
 * Vercel ignored build step: hold production deploys while a draft is running.
 *
 * Vercel skips a build when this exits 0 and builds on 1 or greater. A deploy
 * does not take the live site down, but the switch can leave an open draft tab
 * requesting asset chunks from the previous build, which is the failure members
 * see mid-draft. Production deploys therefore wait until no season is
 * `draft_active`.
 *
 * Previews always build. If the check cannot run, the build proceeds rather
 * than blocking a deploy on a transient Supabase or configuration problem. Start
 * the commit subject with `[deploy-anyway]` to override the hold.
 */
const supabaseUrl =
  process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
const commitSubject =
  (process.env.VERCEL_GIT_COMMIT_MESSAGE ?? "").split("\n")[0] ?? "";

async function main() {
  if (process.env.VERCEL_ENV !== "production") {
    console.log("Not a production deployment; building.");
    process.exitCode = 1;
    return;
  }

  if (/\[deploy-anyway\]/i.test(commitSubject)) {
    console.log("[deploy-anyway] in the commit subject; building.");
    process.exitCode = 1;
    return;
  }

  if (!supabaseUrl || !supabaseKey) {
    console.warn(
      "No Supabase server credentials; cannot check for an active draft. Building.",
    );
    process.exitCode = 1;
    return;
  }

  try {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/seasons?select=id,league_id&status=eq.draft_active&limit=1`,
      {
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
        },
      },
    );

    if (!response.ok) {
      throw new Error(`Supabase answered ${response.status}`);
    }

    const rows = await response.json();

    if (Array.isArray(rows) && rows.length > 0) {
      const season = rows[0];
      console.log(
        `Draft hold: season ${season.id} in league ${season.league_id} is draft_active.`,
      );
      console.log(
        "Skipping this production build. Redeploy the commit when the draft ends, or push with [deploy-anyway] to override.",
      );
      process.exitCode = 0;
      return;
    }

    console.log("No active draft; building.");
    process.exitCode = 1;
  } catch (error) {
    console.warn(
      `Draft check failed (${error instanceof Error ? error.message : error}); building anyway.`,
    );
    process.exitCode = 1;
  }
}

await main();
