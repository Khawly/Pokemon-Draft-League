/*
 * Tests for the leaderboard's ranking helpers.
 *
 * The KD rule is deliberately simple: deaths of zero divide by one so the ratio
 * stays finite and sortable. These tests pin that down along with the roster
 * join used by the Teams page.
 */
import { describe, expect, it } from "vitest";

import {
  formatKd,
  kdValue,
  mergeRosterRows,
  sortLeaderboardRows,
  type PokemonLeaderboardRow,
} from "@/lib/pokemon-leaderboard";

/**
 * Builds a leaderboard row with just the fields the helpers read.
 *
 * @param slug - Row identifier and display name.
 * @param kos - Knockouts.
 * @param deaths - Deaths.
 * @param games - Games brought.
 * @returns The row.
 */
function row(
  slug: string,
  kos: number,
  deaths: number,
  games = 2,
): PokemonLeaderboardRow {
  return {
    slug,
    name: slug,
    spriteId: 0,
    games,
    kos,
    assists: 0,
    deaths,
    damage: 0,
  };
}

describe("kdValue", () => {
  it("divides by one when there are no deaths", () => {
    expect(kdValue(row("a", 3, 0))).toBe(3);
    expect(kdValue(row("b", 0, 0))).toBe(0);
  });

  it("stays finite so it can be sorted and formatted", () => {
    expect(formatKd(row("a", 2, 0))).toBe("2.00");
    expect(formatKd(row("b", 1, 2))).toBe("0.50");
  });
});

describe("sortLeaderboardRows", () => {
  it("ranks by KD, then KOs, then fewer deaths", () => {
    const rows = [
      row("low", 1, 2),
      row("high", 5, 2),
      row("clean", 3, 0),
      row("tie-a", 2, 1),
      row("tie-b", 2, 1),
    ];

    expect(sortLeaderboardRows(rows).map((entry) => entry.slug)).toEqual([
      "clean",
      "high",
      "tie-a",
      "tie-b",
      "low",
    ]);
  });

  it("caps the result when a limit is passed", () => {
    const rows = [row("a", 1, 1), row("b", 3, 1), row("c", 2, 1)];
    expect(sortLeaderboardRows(rows, 2).map((entry) => entry.slug)).toEqual([
      "b",
      "c",
    ]);
  });
});

describe("mergeRosterRows", () => {
  it("keeps roster order and fills Pokemon with no replay data", () => {
    const rows = [row("played", 4, 1)];
    const merged = mergeRosterRows(rows, [
      { slug: "benched", name: "Benched", spriteId: 1 },
      { slug: "played", name: "Played", spriteId: 2 },
    ]);

    expect(merged.map((entry) => entry.slug)).toEqual(["benched", "played"]);
    expect(merged[0]).toMatchObject({ games: 0, kos: 0, deaths: 0 });
    expect(merged[1].kos).toBe(4);
  });
});
