/*
 * Finding the team that won a season's Toilet Bowl.
 *
 * The consolation bracket lives in the same `matches` table as the playoffs and
 * is advanced one round at a time, so the final only exists once the semifinals
 * have been reported. A winner is returned only when the game in the bracket's
 * last round has one: the winner of a completed semifinal is never mistaken for
 * the Toilet Bowl champion.
 */

/** The match fields the Toilet Bowl winner lookup reads. */
export interface ToiletBowlMatch {
  /** Week the match was scheduled in; rounds move forward one week at a time. */
  week_number: number;
  /** Bracket phase; the consolation games carry "toilet". */
  bracket_phase: string | null;
  /** The side that won, or null while the game is unfinished or had no winner. */
  winner_team_id: string | null;
}

/**
 * Returns the team that won the season's Toilet Bowl final.
 *
 * The bracket is single elimination, so its final sits `ceil(log2(fieldSize))`
 * rounds after the first toilet week. The first week is read from the bracket
 * itself rather than from the season's week count, which keeps the lookup
 * correct if the schedule was re-shaped after the games were created.
 *
 * @param matches - Every playoff match in the season, including the toilet games.
 * @param fieldSize - How many teams entered the Toilet Bowl.
 * @returns The winning team id, or null when the final has not been decided.
 */
export function toiletBowlWinnerTeamId(
  matches: readonly ToiletBowlMatch[],
  fieldSize: number,
): string | null {
  if (fieldSize < 2) {
    return null;
  }

  const toiletMatches = matches.filter(
    (match) => match.bracket_phase === "toilet",
  );

  if (toiletMatches.length === 0) {
    return null;
  }

  const rounds = Math.ceil(Math.log2(fieldSize));
  const firstWeek = Math.min(...toiletMatches.map((match) => match.week_number));
  const finalWeek = firstWeek + rounds - 1;
  const final = toiletMatches.find((match) => match.week_number === finalWeek);

  return final?.winner_team_id ?? null;
}
