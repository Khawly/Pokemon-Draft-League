/*
 * Shared password policy for the Pokemon Draft League.
 *
 * Mirrors the Supabase Auth project's password requirements so the sign-up and
 * recovery forms reject a weak password before submitting and tell the member
 * exactly what is missing. Supabase Auth should be configured with the same
 * minimum length and character classes.
 */

/** Minimum password length enforced by the forms and auth helpers. */
export const MIN_PASSWORD_LENGTH = 8;

/**
 * Symbols Supabase Auth accepts as its special-character class.
 *
 * Kept in step with the hosted project's `password_required_characters`
 * setting, including its duplicate backslash.
 */
const SPECIAL_CHARACTERS = "!@#$%^&*()_+-=[]{};'\\\\:\"|<>?,./`~";

/** Describes the password rules beside the new-password inputs. */
export const PASSWORD_POLICY_HINT =
  "Use at least 8 characters with a lowercase letter, an uppercase letter, a number, and a symbol.";

/**
 * Joins the unmet requirements into a readable list.
 *
 * @param items - Requirement phrases such as "a number".
 * @returns The phrases separated as a sentence list.
 */
function formatRequirements(items: string[]): string {
  if (items.length === 1) {
    return items[0];
  }

  if (items.length === 2) {
    return `${items[0]} and ${items[1]}`;
  }

  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

/**
 * Checks a password against the shared Supabase Auth policy.
 *
 * @param password - The password to check.
 * @returns A member-facing error message, or null when the password is valid.
 */
export function passwordPolicyError(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }

  const missing: string[] = [];

  if (!/[a-z]/.test(password)) {
    missing.push("a lowercase letter");
  }

  if (!/[A-Z]/.test(password)) {
    missing.push("an uppercase letter");
  }

  if (!/[0-9]/.test(password)) {
    missing.push("a number");
  }

  if (
    ![...password].some((character) =>
      SPECIAL_CHARACTERS.includes(character),
    )
  ) {
    missing.push("a symbol");
  }

  return missing.length > 0
    ? `Password must include ${formatRequirements(missing)}.`
    : null;
}
