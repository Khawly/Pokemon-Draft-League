/*
 * Unit tests for the shared password policy.
 *
 * The policy mirrors the hosted Supabase Auth requirements, so these cases pin
 * the minimum length, each required character class, and the member-facing
 * message that names every missing class.
 */
import { describe, expect, it } from "vitest";

import {
  MIN_PASSWORD_LENGTH,
  PASSWORD_POLICY_HINT,
  passwordPolicyError,
} from "@/lib/password";

describe("passwordPolicyError", () => {
  it("accepts a password with every required character class", () => {
    expect(passwordPolicyError("Dr4g0n!te")).toBeNull();
  });

  it("accepts symbols from the Supabase special-character set", () => {
    expect(passwordPolicyError("Abcdefg1\\")).toBeNull();
    expect(passwordPolicyError("Abcdefg1`")).toBeNull();
    expect(passwordPolicyError("Abcdefg1~")).toBeNull();
  });

  it("rejects a password shorter than the minimum", () => {
    expect(passwordPolicyError("Aa1!")).toBe(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  });

  it("names each missing character class", () => {
    expect(passwordPolicyError("abcdefg1!")).toBe(
      "Password must include an uppercase letter.",
    );
    expect(passwordPolicyError("ABCDEFG1!")).toBe(
      "Password must include a lowercase letter.",
    );
    expect(passwordPolicyError("Abcdefgh!")).toBe(
      "Password must include a number.",
    );
    expect(passwordPolicyError("Abcdefg1")).toBe(
      "Password must include a symbol.",
    );
  });

  it("lists several missing classes together", () => {
    expect(passwordPolicyError("abcdefgh")).toBe(
      "Password must include an uppercase letter, a number, and a symbol.",
    );
    expect(passwordPolicyError("abcdefg1")).toBe(
      "Password must include an uppercase letter and a symbol.",
    );
  });

  it("hints at every class in the form copy", () => {
    expect(PASSWORD_POLICY_HINT).toContain(String(MIN_PASSWORD_LENGTH));
    expect(PASSWORD_POLICY_HINT).toContain("lowercase");
    expect(PASSWORD_POLICY_HINT).toContain("uppercase");
    expect(PASSWORD_POLICY_HINT).toContain("number");
    expect(PASSWORD_POLICY_HINT).toContain("symbol");
  });
});
