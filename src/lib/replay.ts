/*
 * Pokemon Showdown replay parsing for the Pokemon Draft League.
 *
 * Turns a Showdown replay link into the numbers the league standings need: who
 * won a game and how many Pokemon that winner had left standing. The league's
 * `season_standings` differential is the sum of `+/- pokemon_left_alive` over a
 * team's games, so the parser's job is to read one game's winner and survivor
 * count out of the battle log that Showdown serves next to the replay.
 *
 * The module is deliberately dependency-free so it can run in a server route,
 * a script, or a test harness without pulling in the Supabase client.
 */

/** Hosts a replay log may be fetched from, to keep user-supplied links from becoming SSRF. */
const ALLOWED_REPLAY_HOSTS = new Set(["replay.pokemonshowdown.com"]);

/** Default side size when a log declares neither `teamsize` nor a team preview. */
const FALLBACK_TEAM_SIZE = 6;

/** Largest replay log accepted, so a hostile or broken response cannot exhaust memory. */
const MAX_REPLAY_BYTES = 2 * 1024 * 1024;

/** How the game ended, as far as the log reveals. */
type ReplayOutcome =
  /** A normal finish: one side knocked the other out. */
  | "win"
  /** The turn limit expired, or the log ends with `|tie|`. */
  | "tie"
  /** The log has no `|win|` or `|tie|` line (interrupted, or truncated). */
  | "unfinished";

/** Everything the league needs from one replay log. */
export type ReplaySummary = {
  /** The `tier` line, e.g. `[Gen 9] NatDex 6v6 Doubles Draft`. */
  format: string | null;
  outcome: ReplayOutcome;
  /** The winning side (`p1`/`p2`), or null when the log does not name a winner. */
  winnerSide: string | null;
  /** The losing side, or null when the log does not name a winner. */
  loserSide: string | null;
  winnerName: string | null;
  /** Side -> username, as declared by the `player` lines. */
  players: Record<string, string>;
  /** Side -> declared team size, from `teamsize` or the team preview. */
  teamSizes: Record<string, number>;
  /** Pokemon the winner knocked out. */
  kosFor: number;
  /** Pokemon the winner lost. */
  kosAgainst: number;
  /** The winner's surviving Pokemon, i.e. `teamSize - kosAgainst`. */
  pokemonLeftAlive: number | null;
  /** `kosFor - kosAgainst`; equals `pokemonLeftAlive` for equal-sized sides. */
  koDifferential: number | null;
  /**
   * True only when the log records a knockout finish: a named winner, and a
   * losing side with no Pokemon left standing. A tie, an unfinished log, or a
   * forfeit that ended the game early leaves this false, because none of those
   * produce a survivor count the league can score.
   */
  conclusive: boolean;
  loserPokemonLeftAlive: number | null;
  /** The highest `turn` number seen, i.e. the game length. */
  turnCount: number | null;
};

/** Per-Pokemon totals from one replay, keyed by the side that brought it. */
export type ReplayPokemonStat = {
  /** `p1` or `p2`. */
  side: string;
  /** Canonical species name from team preview, e.g. `Moltres-Galar`. */
  species: string;
  /** Lowercase catalog slug, e.g. `moltres-galar`. */
  slug: string;
  /** Knocked-out opponents credited to this Pokemon. */
  kos: number;
  /** Times this Pokemon fainted. */
  deaths: number;
  /** Opponents this Pokemon damaged before a teammate landed the KO. */
  assists: number;
  /** HP percentage points removed from opposing Pokemon. */
  damage: number;
};

/** Resolves the `.log` URL that backs a replay page, without fetching it. */
function replayLogUrl(replayUrl: string): string {
  const path = replayUrl.trim().split(/[?#]/)[0].replace(/\/+$/, "");
  if (/\.(?:log|txt)$/i.test(path)) {
    return path.replace(/\.txt$/i, ".log");
  }
  return `${path}.log`;
}

/** Reverses Showdown's HTML escaping of the `&`, `<`, `>`, `"` and `'` entities. */
function unescape(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
  };
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === "#") {
      const isHex = code[1] === "x" || code[1] === "X";
      const point = Number.parseInt(isHex ? code.slice(2) : code.slice(1), isHex ? 16 : 10);
      return Number.isNaN(point) ? match : String.fromCodePoint(point);
    }
    return named[code.toLowerCase()] ?? match;
  });
}

/** Pulls the side out of a `p1a: Name` style token, or null when it has none. */
function sideOf(token: string | undefined): string | null {
  const match = token?.match(/^(p[1-4])(?=[a-z]?:|\s|$)/i);
  return match ? match[1].toLowerCase() : null;
}

/** Case- and escape-insensitive key so `|win|` names match `|player|` names. */
function nameKey(value: string): string {
  return unescape(value).trim().toLowerCase();
}

/**
 * Reads a Showdown battle log and derives the game's winner and KO numbers.
 *
 * Showdown reports knockouts as `|faint|<side>` lines, so the winner's KO count
 * is just the number of faints on the losing side. A `|faint|` line is emitted
 * for every knockout regardless of cause (damage, recoil, self-destruct,
 * Perish Song, sandstorm), and Illusion's `|replace|` fake is not one, which
 * makes the line count reliable without inspecting the move log.
 *
 * @param log - The raw contents of a replay's `.log` file.
 * @returns The winner, the KO counts, and the winner's surviving Pokemon.
 */
function parseReplayLog(log: string): ReplaySummary {
  const players: Record<string, string> = {};
  const teamSizes: Record<string, number> = {};
  const previewed: Record<string, number> = {};
  const faints: Record<string, number> = {};

  let format: string | null = null;
  let turnCount: number | null = null;
  let outcome: ReplayOutcome = "unfinished";
  let winnerName: string | null = null;

  for (const line of log.split(/\r?\n/)) {
    if (!line.startsWith("|")) continue;
    const parts = line.split("|");

    switch (parts[1]) {
      case "player": {
        const side = sideOf(parts[2]);
        const name = parts[3];
        if (side && name) players[side] = unescape(name);
        break;
      }
      case "teamsize": {
        const side = sideOf(parts[2]);
        const size = Number.parseInt(parts[3] ?? "", 10);
        if (side && Number.isInteger(size) && size > 0) teamSizes[side] = size;
        break;
      }
      case "poke": {
        const side = sideOf(parts[2]);
        if (side) previewed[side] = (previewed[side] ?? 0) + 1;
        break;
      }
      case "tier":
        format = unescape(parts[2] ?? "");
        break;
      case "faint": {
        const side = sideOf(parts[2]);
        if (side) faints[side] = (faints[side] ?? 0) + 1;
        break;
      }
      case "turn": {
        const turn = Number.parseInt(parts[2] ?? "", 10);
        if (Number.isInteger(turn)) turnCount = turn;
        break;
      }
      case "win":
        outcome = "win";
        winnerName = unescape(parts[2] ?? "");
        break;
      case "tie":
        outcome = "tie";
        break;
      default:
        break;
    }

    // Nothing after the result line belongs to the game's scoring.
    if (outcome !== "unfinished") break;
  }

  const side = (id: string): number => teamSizes[id] ?? previewed[id] ?? FALLBACK_TEAM_SIZE;
  const knockedOut = (id: string): number => faints[id] ?? 0;

  // `|win|` names a user, not a side, so map it back through the player lines.
  const winnerSide =
    outcome === "win" && winnerName
      ? (Object.keys(players).find((id) => nameKey(players[id]) === nameKey(winnerName)) ?? null)
      : null;
  const loserSide = winnerSide ? (winnerSide === "p1" ? "p2" : "p1") : null;

  const kosFor = loserSide ? knockedOut(loserSide) : 0;
  const kosAgainst = winnerSide ? knockedOut(winnerSide) : 0;
  const pokemonLeftAlive = winnerSide ? Math.max(0, side(winnerSide) - kosAgainst) : null;
  const loserPokemonLeftAlive = loserSide ? Math.max(0, side(loserSide) - kosFor) : null;
  // A knockout finish needs a named winner and empties the loser's team. A tie,
  // an unfinished log, or a forfeit that cut the game short does not.
  const conclusive = winnerSide !== null && loserPokemonLeftAlive === 0;

  return {
    format: format || null,
    outcome,
    winnerSide,
    loserSide,
    winnerName: winnerName || null,
    players,
    teamSizes,
    kosFor,
    kosAgainst,
    pokemonLeftAlive: conclusive ? pokemonLeftAlive : null,
    koDifferential: conclusive ? kosFor - kosAgainst : null,
    conclusive,
    loserPokemonLeftAlive,
    turnCount,
  };
}

/**
 * Turns a Showdown species name into the catalog slug used by the app.
 *
 * @param name - A species name such as `Moltres-Galar` or `Mr. Mime`.
 * @returns The lowercase slug, e.g. `moltres-galar` or `mr-mime`.
 */
function speciesSlug(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/\s+/g, "-");
}

/** Maps a Mega/Gmax form back to the species that was drafted. */
function baseSpeciesSlug(slug: string): string {
  return slug.replace(/-(mega|mega-x|mega-y|gmax|totem)$/i, "");
}

/**
 * Reads a Showdown battle log and derives per-Pokemon league stats.
 *
 * Each side's six team-preview species are always returned, even when a Pokemon
 * never left the bench, so a team page can join its roster against the result.
 * Damage is denominated in HP percentage points; KOs go to the final damage
 * source (including poison, hazards, and Leech Seed), and an assist is recorded
 * for every teammate that damaged the target before the KO.
 *
 * @param log - The raw contents of a replay's `.log` file.
 * @returns One row per Pokemon brought to the battle.
 */
export function parseReplayPokemonStats(log: string): ReplayPokemonStat[] {
  const stats = new Map<string, ReplayPokemonStat>();
  const tokenToKey = new Map<string, string>();
  const hp = new Map<string, number>();
  const contributions = new Map<string, Map<string, number>>();
  const statusSource = new Map<string, string>();
  const leechSource = new Map<string, string>();
  const hazardSource = new Map<string, string>();
  const lastDamageSource = new Map<string, string | null>();
  let lastActor: string | null = null;

  const keyFor = (side: string, slug: string): string => `${side}:${slug}`;

  const ensure = (side: string, slug: string, species: string): string => {
    const key = keyFor(side, slug);
    if (!stats.has(key)) {
      stats.set(key, {
        side,
        species,
        slug,
        kos: 0,
        deaths: 0,
        assists: 0,
        damage: 0,
      });
    }
    return key;
  };

  const token = (
    raw: string | undefined,
  ): { side: string; name: string } | null => {
    const match = /^(p[1-4])([a-z]):\s*(.+)$/i.exec((raw ?? "").trim());
    if (!match) return null;
    return { side: match[1].toLowerCase(), name: match[3].trim() };
  };

  const sideToken = (raw: string | undefined): string | null => {
    const match = /^(p[1-4])\b/i.exec((raw ?? "").trim());
    return match ? match[1].toLowerCase() : null;
  };

  const resolve = (info: { side: string; name: string }): string => {
    const known = tokenToKey.get(`${info.side}:${info.name}`);
    if (known) return known;
    const slug = speciesSlug(info.name);
    const key = ensure(info.side, slug, info.name);
    tokenToKey.set(`${info.side}:${info.name}`, key);
    return key;
  };

  const canonicalSlug = (side: string, species: string): string => {
    const full = speciesSlug(species);
    if (stats.has(keyFor(side, full))) return full;
    const base = baseSpeciesSlug(full);
    if (stats.has(keyFor(side, base))) return base;
    return full;
  };

  const parseHp = (field: string | undefined): number | null => {
    if (!field) return null;
    if (/^\d+\s+fnt/.test(field.trim())) return 0;
    const match = /^(\d+)\/(\d+)/.exec(field.trim());
    return match ? Number(match[1]) : null;
  };

  for (const line of log.split(/\r?\n/)) {
    if (!line.startsWith("|")) continue;
    const parts = line.split("|");
    const tag = parts[1];

    if (tag === "poke") {
      const side = sideToken(parts[2]);
      const species = (parts[3] ?? "").split(",")[0].trim();
      if (side && species) {
        ensure(side, baseSpeciesSlug(speciesSlug(species)), species);
      }
      continue;
    }

    if (tag === "switch" || tag === "drag" || tag === "replace") {
      const info = token(parts[2]);
      if (!info) continue;
      const species = (parts[3] ?? "").split(",")[0].trim();
      if (!species) continue;
      const slug = canonicalSlug(info.side, species);
      const key = ensure(info.side, slug, species);
      tokenToKey.set(`${info.side}:${info.name}`, key);
      const value = parseHp(parts[4]);
      if (value !== null) hp.set(key, value);
      if (!contributions.has(key)) contributions.set(key, new Map());
      statusSource.delete(key);
      leechSource.delete(key);
      lastDamageSource.delete(key);
      continue;
    }

    if (tag === "move") {
      const info = token(parts[2]);
      if (info) lastActor = resolve(info);
      continue;
    }

    if (tag === "-status") {
      const info = token(parts[2]);
      const status = (parts[3] ?? "").toLowerCase();
      if (
        info &&
        lastActor &&
        (status === "psn" || status === "tox" || status === "brn")
      ) {
        statusSource.set(resolve(info), lastActor);
      }
      continue;
    }

    if (tag === "-curestatus") {
      const info = token(parts[2]);
      if (info) statusSource.delete(resolve(info));
      continue;
    }

    if (tag === "-start") {
      const info = token(parts[2]);
      if (info && /Leech Seed/i.test(parts[3] ?? "") && lastActor) {
        leechSource.set(resolve(info), lastActor);
      }
      continue;
    }

    if (tag === "-sidestart") {
      const side = sideToken(parts[2]);
      if (side && /Stealth Rock/i.test(parts[3] ?? "") && lastActor) {
        hazardSource.set(side, lastActor);
      }
      continue;
    }

    if (tag === "-heal" || tag === "-sethp") {
      const info = token(parts[2]);
      if (!info) continue;
      const value = parseHp(parts[3]);
      if (value !== null) hp.set(resolve(info), value);
      continue;
    }

    if (tag === "-damage") {
      const info = token(parts[2]);
      if (!info) continue;
      const targetKey = resolve(info);
      const previous = hp.get(targetKey) ?? null;
      const next = parseHp(parts[3]);
      if (next !== null) hp.set(targetKey, next);

      const text = parts.slice(3).join("|");
      const ofMatch = /\[of\]\s*([^|\]]+)/.exec(text);
      const ofInfo = ofMatch ? token(ofMatch[1]) : null;
      let source: string | null = lastActor;

      if (
        /\[from\]\s*item:\s*Life Orb/i.test(text) ||
        /\[from\]\s*recoil/i.test(text) ||
        /\[from\]\s*confusion/i.test(text)
      ) {
        source = null;
      } else if (/\[from\]\s*(psn|tox|brn|burn)/i.test(text)) {
        source = statusSource.get(targetKey) ?? null;
      } else if (/\[from\]\s*Leech Seed/i.test(text)) {
        source = ofInfo
          ? resolve(ofInfo)
          : (leechSource.get(targetKey) ?? null);
      } else if (/\[from\]\s*Stealth Rock/i.test(text)) {
        source = hazardSource.get(info.side) ?? null;
      } else if (/\[from\]\s*move:/i.test(text) && ofInfo) {
        source = resolve(ofInfo);
      }

      const amount =
        previous !== null && next !== null
          ? Math.max(0, previous - next)
          : 0;
      lastDamageSource.set(targetKey, source);
      if (amount <= 0 || !source || source === targetKey) continue;

      const attacker = stats.get(source);
      if (attacker) attacker.damage += amount;

      const map = contributions.get(targetKey) ?? new Map<string, number>();
      map.set(source, (map.get(source) ?? 0) + amount);
      contributions.set(targetKey, map);
      continue;
    }

    if (tag === "faint") {
      const info = token(parts[2]);
      if (!info) continue;
      const targetKey = resolve(info);
      const target = stats.get(targetKey);
      if (!target) continue;
      target.deaths += 1;

      const killer = lastDamageSource.get(targetKey) ?? null;
      const killerStat = killer ? stats.get(killer) : null;
      if (killer && killerStat && killerStat.side !== target.side) {
        killerStat.kos += 1;
        const map = contributions.get(targetKey);
        if (map) {
          for (const [attackerKey, damage] of map.entries()) {
            const attacker = stats.get(attackerKey);
            if (
              attackerKey !== killer &&
              damage > 0 &&
              attacker &&
              attacker.side === killerStat.side
            ) {
              attacker.assists += 1;
            }
          }
        }
      }

      contributions.delete(targetKey);
      statusSource.delete(targetKey);
      leechSource.delete(targetKey);
      lastDamageSource.delete(targetKey);
    }
  }

  return [...stats.values()];
}

/**
 * Fetches a replay's battle log from Showdown.
 *
 * @param replayUrl - A Showdown replay link, e.g. `https://replay.pokemonshowdown.com/gen9ou-1`.
 * @param options - Optional `timeoutMs` (default 10s) and `fetchImpl` for tests.
 * @returns The raw log text.
 * @throws When the link is not a Showdown replay, or the log cannot be fetched.
 */
export async function fetchReplayLog(
  replayUrl: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const logUrl = replayLogUrl(replayUrl);
  const parsed = new URL(logUrl);
  if (
    parsed.protocol !== "https:" ||
    !ALLOWED_REPLAY_HOSTS.has(parsed.hostname)
  ) {
    throw new Error("That does not look like a Pokemon Showdown replay link.");
  }

  const { timeoutMs = 10_000, fetchImpl = fetch } = options;
  const response = await fetchImpl(parsed.toString(), {
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
    // The host allowlist is the SSRF guard; a redirect would step outside it.
    redirect: "manual",
  });
  if (!response.ok) {
    throw new Error("That replay could not be found on Pokemon Showdown.");
  }

  const declaredLength = Number(response.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_REPLAY_BYTES) {
    throw new Error("That replay is too large to read.");
  }

  return response.text();
}

/**
 * Fetches a replay's battle log from Showdown and parses it.
 *
 * @param replayUrl - A Showdown replay link, e.g. `https://replay.pokemonshowdown.com/gen9ou-1`.
 * @param options - Optional `timeoutMs` (default 10s) and `fetchImpl` for tests.
 * @returns The parsed summary of the game.
 * @throws When the link is not a Showdown replay, or the log cannot be fetched.
 */
export async function fetchReplaySummary(
  replayUrl: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<ReplaySummary> {
  const log = await fetchReplayLog(replayUrl, options);
  if (log.length > MAX_REPLAY_BYTES) {
    throw new Error("That replay is too large to read.");
  }
  const summary = parseReplayLog(log);
  // Showdown answers unknown replays with a 404 page rendered as HTML.
  if (Object.keys(summary.players).length === 0) {
    throw new Error("That replay could not be read as a Pokemon Showdown battle log.");
  }
  return summary;
}
