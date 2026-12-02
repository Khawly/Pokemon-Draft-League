/*
 * Shared password policy for the Pokemon Draft League.
 *
 * The sign-up form, the recovery form, and the auth helper all enforce the same
 * minimum so a crafted client cannot create a shorter password than the UI
 * allows. Supabase Auth should be configured with the same minimum.
 */

/** Minimum password length enforced by the forms and auth helpers. */
export const MIN_PASSWORD_LENGTH = 8;
