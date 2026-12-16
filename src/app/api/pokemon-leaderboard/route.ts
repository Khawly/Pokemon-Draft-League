/*
 * Pokemon leaderboard endpoint for the Pokemon Draft League.
 *
 * Reads the season's match results, fetches each submitted Showdown replay on the
 * server, and aggregates per-Pokemon KOs, assists, deaths, and damage. The
 * `scope` parameter picks regular-season or playoff matches, and the browser
 * never talks to Showdown directly. Parsed logs are cached so the Schedule,
 * Teams, and Dashboard panels can share one computation.
 *
 * Stats are only as complete as the replay links on the results. Unreadable or
 * missing links are counted and skipped rather than failing the whole table.
 */
import { NextResponse } from "next/server";
import { getServerUser, createSupabaseServerClient } from "@/lib/supabase/server";
import { consumeRateLimit } from "@/lib/supabase/rate-limit";
import { getPokemonEntryBySlug } from "@/lib/pokeapi";
import {
  fetchReplayLog,
  parseReplayPokemonStats,
  type ReplayPokemonStat,
} from "@/lib/replay";
import type {
  PokemonLeaderboardResponse,
  PokemonLeaderboardRow,
} from "@/lib/pokemon-leaderboard";

/** A season's computed leaderboard, cached briefly to avoid refetching replays. */
const seasonCache = new Map<
  string,
  { at: number; payload: PokemonLeaderboardResponse }
>();

/** One replay's parsed rows, cached longer because replay logs never change. */
const replayCache = new Map<
  string,
  { at: number; stats: ReplayPokemonStat[] }
>();

const SEASON_TTL_MS = 60_000;
const REPLAY_TTL_MS = 10 * 60_000;
const MAX_REPLAY_BYTES = 2 * 1024 * 1024;
const FETCH_CONCURRENCY = 4;

/**
 * Runs async work over a list with a fixed number of workers.
 *
 * @param items - Items to process.
 * @param limit - Maximum concurrent workers.
 * @param work - Work to run for each item.
 * @returns Results in input order.
 */
async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );

  return results;
}

/**
 * Reads one replay and parses its per-Pokemon stats, using the cache when warm.
 *
 * @param url - The Showdown replay link.
 * @returns The parsed rows, or null when the replay cannot be read.
 */
async function loadReplayStats(url: string): Promise<ReplayPokemonStat[] | null> {
  const cached = replayCache.get(url);
  if (cached && Date.now() - cached.at < REPLAY_TTL_MS) {
    return cached.stats;
  }

  try {
    const log = await fetchReplayLog(url, { timeoutMs: 12_000 });
    if (log.length > MAX_REPLAY_BYTES) return null;
    const stats = parseReplayPokemonStats(log);
    if (stats.length === 0) return null;
    replayCache.set(url, { at: Date.now(), stats });
    return stats;
  } catch {
    return null;
  }
}

/**
 * Returns the season's aggregated Pokemon leaderboard.
 *
 * @param request - GET request with `leagueId` and `seasonId`.
 * @returns The aggregated rows and how many replays were read.
 */
export async function GET(request: Request) {
  const { user } = await getServerUser();
  if (!user) {
    return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
  }

  if (!(await consumeRateLimit(null, `leaderboard:${user.id}`, 30, 60))) {
    return NextResponse.json(
      { error: "Too many leaderboard requests. Try again in a minute." },
      { status: 429 },
    );
  }

  const url = new URL(request.url);
  const leagueId = url.searchParams.get("leagueId");
  const seasonId = url.searchParams.get("seasonId");
  const scopeParam = url.searchParams.get("scope");
  const scope = scopeParam === "playoffs" ? "playoffs" : "regular";

  if (!leagueId || !seasonId) {
    return NextResponse.json(
      { error: "A league and season are required." },
      { status: 400 },
    );
  }

  const supabase = await createSupabaseServerClient();

  const [{ data: member }, { data: season }] = await Promise.all([
    supabase
      .from("league_members")
      .select("user_id")
      .eq("league_id", leagueId)
      .eq("user_id", user.id)
      .eq("is_active", true)
      .maybeSingle(),
    supabase
      .from("seasons")
      .select("id")
      .eq("id", seasonId)
      .eq("league_id", leagueId)
      .maybeSingle(),
  ]);

  if (!member) {
    return NextResponse.json(
      { error: "You are not a member of that league." },
      { status: 403 },
    );
  }

  if (!season) {
    return NextResponse.json(
      { error: "That season does not belong to this league." },
      { status: 404 },
    );
  }

  // Cache only after the membership check so a signed-in non-member cannot read
  // a warm payload for a league they do not belong to.
  const cacheKey = `${leagueId}:${seasonId}:${scope}`;
  const cached = seasonCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SEASON_TTL_MS) {
    return NextResponse.json(cached.payload);
  }

  const { data: matches, error: matchesError } = await supabase
    .from("matches")
    .select("id, match_results(replay_url)")
    .eq("league_id", leagueId)
    .eq("season_id", seasonId)
    .eq("is_playoff", scope === "playoffs");

  if (matchesError) {
    return NextResponse.json(
      { error: "The season's replays could not be loaded." },
      { status: 500 },
    );
  }

  const replayUrls = [
    ...new Set(
      ((matches ?? []) as {
        match_results?: { replay_url: string | null }[] | null;
      }[])
        .flatMap((match) =>
          (match.match_results ?? []).map((result) => result.replay_url),
        )
        .map((value) => value?.trim() ?? "")
        .filter((value) => value.length > 0),
    ),
  ];

  const parsed = await mapWithLimit(
    replayUrls,
    FETCH_CONCURRENCY,
    (replayUrl) => loadReplayStats(replayUrl),
  );

  const totals = new Map<
    string,
    { species: string; games: number; kos: number; assists: number; deaths: number; damage: number }
  >();

  let parsedCount = 0;
  for (const stats of parsed) {
    if (!stats) continue;
    parsedCount += 1;

    for (const row of stats) {
      const existing = totals.get(row.slug) ?? {
        species: row.species,
        games: 0,
        kos: 0,
        assists: 0,
        deaths: 0,
        damage: 0,
      };

      existing.games += 1;
      existing.kos += row.kos;
      existing.assists += row.assists;
      existing.deaths += row.deaths;
      existing.damage += row.damage;
      totals.set(row.slug, existing);
    }
  }

  const rows: PokemonLeaderboardRow[] = [...totals.entries()].map(
    ([slug, total]) => {
      const entry = getPokemonEntryBySlug(slug);
      return {
        slug,
        name: entry?.name ?? total.species,
        spriteId: entry?.spriteId ?? 0,
        games: total.games,
        kos: total.kos,
        assists: total.assists,
        deaths: total.deaths,
        damage: Math.round(total.damage),
      };
    },
  );

  const payload: PokemonLeaderboardResponse = {
    rows,
    replays: {
      total: replayUrls.length,
      parsed: parsedCount,
      failed: replayUrls.length - parsedCount,
    },
  };

  seasonCache.set(cacheKey, { at: Date.now(), payload });

  return NextResponse.json(payload);
}
