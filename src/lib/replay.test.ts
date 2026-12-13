/*
 * Tests for the replay's per-Pokemon stats parser.
 *
 * The league leaderboard depends on these numbers being credited to the right
 * Pokemon: the final blow gets the KO, residual damage goes to the Pokemon that
 * set it, and every teammate that damaged the target gets an assist. Mega forms
 * must fold back into the species that was brought.
 */
import { describe, expect, it } from "vitest";

import { parseReplayPokemonStats } from "@/lib/replay";

/**
 * Builds a log line array into the format Showdown serves.
 *
 * @param lines - Raw battle-log lines.
 * @returns The joined log.
 */
function logOf(...lines: string[]): string {
  return lines.join("\n");
}

describe("parseReplayPokemonStats", () => {
  it("returns every previewed Pokemon, including those that never acted", () => {
    const rows = parseReplayPokemonStats(
      logOf(
        "|poke|p1|Blastoise, F|",
        "|poke|p1|Ferroseed, F|",
        "|poke|p2|Moltres-Galar, M|",
        "|switch|p1a: Blastoise|Blastoise, F|100/100",
        "|switch|p2a: Kaisel|Moltres-Galar, M|100/100",
      ),
    );

    expect(rows.map((row) => row.slug).sort()).toEqual([
      "blastoise",
      "ferroseed",
      "moltres-galar",
    ]);
    expect(rows.every((row) => row.kos === 0 && row.deaths === 0)).toBe(true);
  });

  it("credits a KO to the final blow and an assist to earlier damage", () => {
    const rows = parseReplayPokemonStats(
      logOf(
        "|poke|p1|Blastoise, F|",
        "|poke|p1|Ferroseed, F|",
        "|poke|p2|Moltres-Galar, M|",
        "|switch|p1a: Blastoise|Blastoise, F|100/100",
        "|switch|p1b: Ferroseed|Ferroseed, F|100/100",
        "|switch|p2a: Kaisel|Moltres-Galar, M|100/100",
        "|move|p1a: Blastoise|Ice Beam|p2a: Kaisel",
        "|-damage|p2a: Kaisel|70/100",
        "|move|p1b: Ferroseed|Toxic|p2a: Kaisel",
        "|-status|p2a: Kaisel|tox",
        "|-damage|p2a: Kaisel|64/100 tox|[from] psn",
        "|move|p1a: Blastoise|Ice Beam|p2a: Kaisel",
        "|-damage|p2a: Kaisel|0 fnt",
        "|faint|p2a: Kaisel",
      ),
    );

    const blastoise = rows.find((row) => row.slug === "blastoise");
    const ferroseed = rows.find((row) => row.slug === "ferroseed");
    const moltres = rows.find((row) => row.slug === "moltres-galar");

    expect(blastoise).toMatchObject({ kos: 1, deaths: 0, damage: 94 });
    expect(ferroseed).toMatchObject({ kos: 0, assists: 1, damage: 6 });
    expect(moltres).toMatchObject({ kos: 0, deaths: 1 });
  });

  it("credits residual damage to its source, including a residual KO", () => {
    const rows = parseReplayPokemonStats(
      logOf(
        "|poke|p1|Ferroseed, F|",
        "|poke|p1|Blastoise, F|",
        "|poke|p2|Moltres-Galar, M|",
        "|switch|p1a: Ferroseed|Ferroseed, F|100/100",
        "|switch|p1b: Blastoise|Blastoise, F|100/100",
        "|switch|p2a: Kaisel|Moltres-Galar, M|100/100",
        "|move|p1a: Ferroseed|Toxic|p2a: Kaisel",
        "|-status|p2a: Kaisel|tox",
        "|move|p1b: Blastoise|Ice Beam|p2a: Kaisel",
        "|-damage|p2a: Kaisel|10/100 tox",
        "|-damage|p2a: Kaisel|0 fnt|[from] psn",
        "|faint|p2a: Kaisel",
      ),
    );

    const ferroseed = rows.find((row) => row.slug === "ferroseed");
    const blastoise = rows.find((row) => row.slug === "blastoise");

    // The poison tick is the final damage, so Ferroseed gets the KO; Blastoise
    // did the earlier damage and gets the assist.
    expect(ferroseed).toMatchObject({ kos: 1, assists: 0 });
    expect(blastoise).toMatchObject({ kos: 0, assists: 1 });
  });

  it("folds Mega forms back into the previewed species", () => {
    const rows = parseReplayPokemonStats(
      logOf(
        "|poke|p1|Blastoise, F|",
        "|poke|p2|Espurr, F|",
        "|switch|p1a: Blastoise|Blastoise, F|100/100",
        "|switch|p2a: Bellion|Espurr, F|100/100",
        "|detailschange|p1a: Blastoise|Blastoise-Mega, F",
        "|move|p1a: Blastoise|Aura Sphere|p2a: Bellion",
        "|-damage|p2a: Bellion|0 fnt",
        "|faint|p2a: Bellion",
      ),
    );

    expect(rows.find((row) => row.slug === "blastoise")).toMatchObject({
      kos: 1,
      damage: 100,
    });
    expect(rows.find((row) => row.slug === "espurr")).toMatchObject({
      deaths: 1,
    });
  });
});
