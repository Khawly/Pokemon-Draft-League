/*
 * Bounds and normalisation for the weekly token systems.
 *
 * The Weekly Allowance, Pity System, and Future Sight System each award a
 * configurable number of tokens per qualifying team when a regular-season week
 * closes. The database enforces the same 1-20 range with CHECK constraints, and
 * the settings UI keeps its inputs inside it so a bad value is caught before the
 * save round trip.
 */

/** Smallest number of tokens a weekly system can award per team. */
export const MIN_WEEKLY_TOKEN_AMOUNT = 1;

/** Largest number of tokens a weekly system can award per team. */
export const MAX_WEEKLY_TOKEN_AMOUNT = 20;

/** Payout used when a league has never set an amount. */
export const DEFAULT_WEEKLY_TOKEN_AMOUNT = 1;

/**
 * Reports whether a value is a whole number inside the supported range.
 *
 * @param value - Candidate payout.
 * @returns True when the value is an integer between 1 and 20.
 */
export function isValidWeeklyTokenAmount(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= MIN_WEEKLY_TOKEN_AMOUNT &&
    value <= MAX_WEEKLY_TOKEN_AMOUNT
  );
}

/**
 * Coerces a stored or typed value into the supported range.
 *
 * Fractions are truncated and out-of-range values are clamped, so a blank or
 * malformed value falls back to the default instead of reaching a save.
 *
 * @param value - Stored column value, numeric input value, or null.
 * @returns A whole number between 1 and 20.
 */
export function normalizeWeeklyTokenAmount(
  value: number | string | null | undefined,
): number {
  const parsed =
    typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);

  if (!Number.isFinite(parsed)) {
    return DEFAULT_WEEKLY_TOKEN_AMOUNT;
  }

  return Math.min(
    MAX_WEEKLY_TOKEN_AMOUNT,
    Math.max(MIN_WEEKLY_TOKEN_AMOUNT, Math.trunc(parsed)),
  );
}
