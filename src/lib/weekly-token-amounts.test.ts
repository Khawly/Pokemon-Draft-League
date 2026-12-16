/*
 * Tests for the weekly token amount bounds.
 *
 * The settings inputs and the save path both lean on these helpers, so the
 * clamping and validation rules are pinned here: a stored or typed value is
 * always a whole number between 1 and 20.
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_WEEKLY_TOKEN_AMOUNT,
  isValidWeeklyTokenAmount,
  normalizeWeeklyTokenAmount,
} from "@/lib/weekly-token-amounts";

describe("normalizeWeeklyTokenAmount", () => {
  it("falls back to the default for missing or malformed values", () => {
    expect(normalizeWeeklyTokenAmount(null)).toBe(DEFAULT_WEEKLY_TOKEN_AMOUNT);
    expect(normalizeWeeklyTokenAmount(undefined)).toBe(DEFAULT_WEEKLY_TOKEN_AMOUNT);
    expect(normalizeWeeklyTokenAmount("")).toBe(DEFAULT_WEEKLY_TOKEN_AMOUNT);
    expect(normalizeWeeklyTokenAmount("not a number")).toBe(
      DEFAULT_WEEKLY_TOKEN_AMOUNT,
    );
  });

  it("clamps values outside the 1-20 range", () => {
    expect(normalizeWeeklyTokenAmount(0)).toBe(1);
    expect(normalizeWeeklyTokenAmount(-4)).toBe(1);
    expect(normalizeWeeklyTokenAmount(21)).toBe(20);
    expect(normalizeWeeklyTokenAmount("999")).toBe(20);
  });

  it("keeps whole numbers in range and truncates fractions", () => {
    expect(normalizeWeeklyTokenAmount(1)).toBe(1);
    expect(normalizeWeeklyTokenAmount(20)).toBe(20);
    expect(normalizeWeeklyTokenAmount(7)).toBe(7);
    expect(normalizeWeeklyTokenAmount(3.9)).toBe(3);
    expect(normalizeWeeklyTokenAmount("12")).toBe(12);
  });
});

describe("isValidWeeklyTokenAmount", () => {
  it("accepts only whole numbers between 1 and 20", () => {
    expect(isValidWeeklyTokenAmount(1)).toBe(true);
    expect(isValidWeeklyTokenAmount(20)).toBe(true);
    expect(isValidWeeklyTokenAmount(0)).toBe(false);
    expect(isValidWeeklyTokenAmount(21)).toBe(false);
    expect(isValidWeeklyTokenAmount(2.5)).toBe(false);
    expect(isValidWeeklyTokenAmount(Number.NaN)).toBe(false);
  });
});
