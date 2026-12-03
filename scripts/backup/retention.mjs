/*
 * Backup rotation policy for the R2 bucket.
 *
 * Supabase's free plan keeps no backups, so the only protection is the set of
 * dumps this pipeline uploads. Retention is expressed as "one run per day for a
 * week, one per week for a month, one per month for a year", which keeps the
 * bucket at roughly two dozen objects no matter how long the league runs.
 *
 * Run ids are sortable UTC timestamps, for example `2026-12-03T05-17-00Z`.
 */

const RUN_ID_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})Z$/;

/**
 * Builds the run id used as the R2 prefix for a backup.
 *
 * @param {Date} [date] Instant to encode, defaults to now.
 * @returns {string} Timestamp such as `2026-12-03T05-17-00Z`.
 */
export function formatRunId(date = new Date()) {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replace(/:/g, "-");
}

/**
 * Parses a run id produced by {@link formatRunId}.
 *
 * @param {string} runId Candidate id.
 * @returns {Date | null} The instant, or null when the id is not a backup run.
 */
export function parseRunId(runId) {
  const match = RUN_ID_PATTERN.exec(runId);
  if (!match) {
    return null;
  }

  const [, year, month, day, hour, minute, second] = match.map(Number);
  const date = new Date(
    Date.UTC(year, month - 1, day, hour, minute, second),
  );

  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Returns the run ids that must survive rotation.
 *
 * The newest run is always kept even when the policy is empty, because a
 * backup set with nothing in it is worse than one that ignores the schedule.
 *
 * @param {string[]} runIds Every complete run currently stored.
 * @param {{ daily?: number, weekly?: number, monthly?: number }} [policy]
 *   How many days, ISO weeks, and calendar months to cover.
 * @returns {Set<string>} Run ids to keep.
 */
export function selectRunsToKeep(
  runIds,
  { daily = 7, weekly = 4, monthly = 12 } = {},
) {
  const parsed = runIds
    .map((id) => ({ id, date: parseRunId(id) }))
    .filter((run) => run.date !== null)
    .sort((a, b) => b.date.getTime() - a.date.getTime());

  const limits = { daily, weekly, monthly };
  const seen = { daily: new Set(), weekly: new Set(), monthly: new Set() };
  const keep = new Set();

  for (const { id, date } of parsed) {
    const buckets = {
      daily: date.toISOString().slice(0, 10),
      weekly: isoWeekKey(date),
      monthly: date.toISOString().slice(0, 7),
    };

    for (const bucket of ["daily", "weekly", "monthly"]) {
      if (seen[bucket].size >= limits[bucket]) {
        continue;
      }

      if (seen[bucket].has(buckets[bucket])) {
        continue;
      }

      seen[bucket].add(buckets[bucket]);
      keep.add(id);
    }
  }

  if (keep.size === 0 && parsed.length > 0) {
    keep.add(parsed[0].id);
  }

  return keep;
}

/**
 * Formats an instant as an ISO 8601 week key such as `2026-W49`.
 *
 * The week is anchored to its Thursday, which is the ISO rule that keeps
 * January 1st in the week that owns most of its days.
 *
 * @param {Date} date Instant to place in a week.
 * @returns {string} Sortable week key.
 */
function isoWeekKey(date) {
  const thursday = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const weekday = thursday.getUTCDay() || 7;
  thursday.setUTCDate(thursday.getUTCDate() + 4 - weekday);

  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = Math.ceil(
    ((thursday.getTime() - yearStart) / 86_400_000 + 1) / 7,
  );

  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
