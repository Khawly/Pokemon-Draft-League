/*
 * Shared types and helpers for the Pokemon replay leaderboard.
 *
 * The stats are derived from submitted Showdown replays by
 * `/api/pokemon-leaderboard`, then rendered on the Schedule, Teams, and Dashboard
 * pages. Keeping the ranking rules here means every placement sorts and formats
 * KD identically.
 */

/** One Pokemon's aggregate totals for a season. */
export interface PokemonLeaderboardRow {
  /** Catalog slug, e.g. `moltres-galar`. */
  slug: string;
  /** Display name from the catalog, or the replay species when unknown. */
  name: string;
  /** Sprite id used by the bundled sprite set. */
  spriteId: number;
  /** Battle appearances counted from team preview. */
  games: number;
  kos: number;
  assists: number;
  deaths: number;
  /** HP percentage points removed from opponents. */
  damage: number;
}

/** The API payload behind the leaderboard panels. */
export interface PokemonLeaderboardResponse {
  rows: PokemonLeaderboardRow[];
  replays: {
    /** Replay links found on the season's results. */
    total: number;
    /** Links that parsed successfully. */
    parsed: number;
    /** Links that were unreadable or missing. */
    failed: number;
  };
}

/** A roster entry the Teams page joins against the leaderboard. */
export interface LeaderboardRosterEntry {
  slug: string;
  name: string;
  spriteId: number;
}

/**
 * Computes the KD value used for ranking.
 *
 * A Pokemon with no deaths divides its KOs by 1 rather than becoming infinite,
 * so the column stays comparable and sortable.
 *
 * @param row - The leaderboard row.
 * @returns The ratio.
 */
export function kdValue(row: Pick<PokemonLeaderboardRow, "kos" | "deaths">): number {
  return row.kos / Math.max(1, row.deaths);
}

/**
 * Formats a KD ratio for display.
 *
 * @param row - The leaderboard row.
 * @returns The ratio to two decimals.
 */
export function formatKd(
  row: Pick<PokemonLeaderboardRow, "kos" | "deaths">,
): string {
  return kdValue(row).toFixed(2);
}

/**
 * Sorts rows by KD, then KOs, then fewer deaths, then name.
 *
 * @param rows - Rows to sort.
 * @param limit - Optional maximum number of rows.
 * @returns A new sorted array.
 */
export function sortLeaderboardRows(
  rows: PokemonLeaderboardRow[],
  limit?: number,
): PokemonLeaderboardRow[] {
  const sorted = [...rows].sort((a, b) => {
    const aKd = kdValue(a);
    const bKd = kdValue(b);

    if (bKd !== aKd) return bKd - aKd;
    if (b.kos !== a.kos) return b.kos - a.kos;
    if (a.deaths !== b.deaths) return a.deaths - b.deaths;
    return a.name.localeCompare(b.name);
  });

  return typeof limit === "number" ? sorted.slice(0, limit) : sorted;
}

/** The phases the replay leaderboard can cover. */
export type PokemonLeaderboardScope = "regular" | "playoffs";

/**
 * Loads the season leaderboard from the app's replay-stats route.
 *
 * @param leagueId - The league whose season to read.
 * @param seasonId - The season to read.
 * @param scope - Whether to use regular-season or playoff replays.
 * @returns The aggregated rows and replay counts.
 * @throws When the route rejects the request.
 */
export async function loadPokemonLeaderboard(
  leagueId: string,
  seasonId: string,
  scope: PokemonLeaderboardScope = "regular",
): Promise<PokemonLeaderboardResponse> {
  const params = new URLSearchParams({ leagueId, seasonId, scope });
  const response = await fetch(`/api/pokemon-leaderboard?${params}`, {
    cache: "no-store",
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? "The Pokemon leaderboard could not be loaded.");
  }

  return (await response.json()) as PokemonLeaderboardResponse;
}

/**
 * Filters aggregated rows to a roster and fills in Pokemon with no replay data.
 *
 * @param rows - The season's aggregated rows.
 * @param roster - The selected team's roster.
 * @returns One row per roster Pokemon, in roster order.
 */
export function mergeRosterRows(
  rows: PokemonLeaderboardRow[],
  roster: LeaderboardRosterEntry[],
): PokemonLeaderboardRow[] {
  const bySlug = new Map(rows.map((row) => [row.slug, row]));

  return roster.map((entry) => {
    const row = bySlug.get(entry.slug);
    return (
      row ?? {
        slug: entry.slug,
        name: entry.name,
        spriteId: entry.spriteId,
        games: 0,
        kos: 0,
        assists: 0,
        deaths: 0,
        damage: 0,
      }
    );
  });
}
