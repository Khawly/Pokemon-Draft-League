/*
 * Tests for the Toilet Bowl winner lookup.
 *
 * The cases pin the two mistakes that would hand the badge to the wrong team:
 * crowning a semifinal winner while the final is still unplayed, and treating a
 * bracket with byes as if it had more rounds than it does.
 */
import { describe, expect, it } from "vitest";

import { toiletBowlWinnerTeamId, type ToiletBowlMatch } from "./toilet-bowl";

/** Builds a toilet match. */
function match(
  week: number,
  winner: string | null,
  phase: string | null = "toilet",
): ToiletBowlMatch {
  return { week_number: week, bracket_phase: phase, winner_team_id: winner };
}

describe("toiletBowlWinnerTeamId", () => {
  it("returns the winner of a four-team final", () => {
    const matches = [
      match(7, "a"),
      match(7, "b"),
      match(8, "a"),
    ];

    expect(toiletBowlWinnerTeamId(matches, 4)).toBe("a");
  });

  it("does not crown a semifinal winner before the final is played", () => {
    const matches = [match(7, "a"), match(7, "b")];

    expect(toiletBowlWinnerTeamId(matches, 4)).toBeNull();
  });

  it("waits for the final when a bye leaves one first-round game", () => {
    const matches = [match(7, "a")];

    // Three teams play two rounds: 2 v 3, then 1 v the winner.
    expect(toiletBowlWinnerTeamId(matches, 3)).toBeNull();
  });

  it("returns a bye team's win when the three-team final is played", () => {
    const matches = [match(7, "a"), match(8, "b")];

    expect(toiletBowlWinnerTeamId(matches, 3)).toBe("b");
  });

  it("returns a two-team bracket's only game", () => {
    expect(toiletBowlWinnerTeamId([match(7, "a")], 2)).toBe("a");
  });

  it("reads a bracket with a gap in its weeks", () => {
    // The season's week count was changed after round one; the final still
    // lands one round after the first toilet week.
    const matches = [match(3, "a"), match(3, "b"), match(4, "b")];

    expect(toiletBowlWinnerTeamId(matches, 4)).toBe("b");
  });

  it("ignores playoff matches and other brackets", () => {
    const matches = [
      match(7, "playoff-team", "upper"),
      match(7, "a"),
      match(7, "b"),
      match(8, "a"),
    ];

    expect(toiletBowlWinnerTeamId(matches, 4)).toBe("a");
  });

  it("returns null when the final has no winner", () => {
    const matches = [match(7, "a"), match(7, "b"), match(8, null)];

    expect(toiletBowlWinnerTeamId(matches, 4)).toBeNull();
  });

  it("returns null when nobody entered the bracket", () => {
    expect(toiletBowlWinnerTeamId([], 0)).toBeNull();
    expect(toiletBowlWinnerTeamId([match(7, "a")], 1)).toBeNull();
  });
});
