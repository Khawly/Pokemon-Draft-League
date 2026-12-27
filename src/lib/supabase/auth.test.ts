/*
 * Unit tests for the pure auth helpers.
 *
 * Supabase answers a sign-up for an already registered address with a fake user
 * and no error when email confirmation is on, so the duplicate check is tested
 * against that shape. The password update only has one branch that does not need
 * a network call: the minimum length the sign-up form already enforces.
 */
import { describe, expect, it } from "vitest";

import { MIN_PASSWORD_LENGTH } from "@/lib/password";
import { isDuplicateSignUpUser, updatePassword } from "@/lib/supabase/auth";

describe("isDuplicateSignUpUser", () => {
  it("flags the obfuscated duplicate, which has no identities", () => {
    expect(isDuplicateSignUpUser({ identities: [] })).toBe(true);
  });

  it("accepts a real sign-up, which carries the email identity", () => {
    expect(
      isDuplicateSignUpUser({ identities: [{ identity_id: "abc" }] }),
    ).toBe(false);
  });

  it("treats a missing response or missing identities as not a duplicate", () => {
    expect(isDuplicateSignUpUser(null)).toBe(false);
    expect(isDuplicateSignUpUser({})).toBe(false);
  });
});

describe("updatePassword", () => {
  it("rejects a password shorter than the sign-up minimum", async () => {
    await expect(updatePassword("short")).rejects.toThrow(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  });

  it("rejects a password missing a required character class", async () => {
    await expect(updatePassword("Abcdefgh")).rejects.toThrow(
      "Password must include a number and a symbol.",
    );
  });
});
