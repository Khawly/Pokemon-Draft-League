/*
 * Tests for the Members page's token-balance helper.
 *
 * Every team starts from the same league salary, so the balance is that figure
 * minus the team's ledger sum. The cases that matter are costs being off, credits
 * moving the figure the way every other page's salary read does, and a team that
 * has spent past its budget being reported honestly rather than clamped.
 */
import { describe, expect, it } from "vitest";

import { computeTokenBalance } from "@/lib/supabase/members";

describe("computeTokenBalance", () => {
  it("returns null when the league does not charge tokens", () => {
    expect(
      computeTokenBalance({
        defaultSalary: 33,
        costsEnabled: false,
        spent: 10,
      }),
    ).toBeNull();
  });

  it("starts from the league salary when nothing has been spent", () => {
    expect(
      computeTokenBalance({
        defaultSalary: 33,
        costsEnabled: true,
        spent: 0,
      }),
    ).toBe(33);
  });

  it("subtracts the ledger sum", () => {
    expect(
      computeTokenBalance({
        defaultSalary: 33,
        costsEnabled: true,
        spent: 5,
      }),
    ).toBe(28);
  });

  it("counts ledger credits as tokens earned", () => {
    // A weekly allowance is a negative cost_delta, so a team that spent 30 and
    // earned 2 has 5 left of a 33 budget.
    expect(
      computeTokenBalance({
        defaultSalary: 33,
        costsEnabled: true,
        spent: 30,
      }),
    ).toBe(3);

    expect(
      computeTokenBalance({
        defaultSalary: 33,
        costsEnabled: true,
        spent: 30 - 2,
      }),
    ).toBe(5);
  });

  it("reports a negative balance rather than clamping it", () => {
    // The page flags this in red; hiding it would leave the owner unable to see
    // why a team cannot pick.
    expect(
      computeTokenBalance({
        defaultSalary: 10,
        costsEnabled: true,
        spent: 12,
      }),
    ).toBe(-2);
  });
});
