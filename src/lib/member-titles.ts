/*
 * Shared member title vocabulary.
 *
 * A title is a decorative badge beside a member's name. The authoritative titles
 * come from the previous season's results: the champion crown, the E4 badge, and
 * the Toilet Bowl title. Those earned titles always win. The league owner can
 * still assign a fallback title from Members Settings for a member who earned
 * nothing; "none" clears that fallback. A null database value means "no manual
 * title", so the automatic previous-season honor still applies.
 */

/** The badge a member can wear beside their name. */
export type MemberHonor = "champion" | "elite" | "toilet" | null;

/**
 * A stored manual title.
 *
 * `"none"` is not the same as null: null is simply unset, while "none" is an
 * explicit "no manual title". Neither can suppress an earned honor: the
 * previous season's crown, E4 badge, or Toilet Bowl title takes precedence.
 */
export type MemberTitle = "champion" | "elite" | "toilet" | "none";

/** The options shown in the Members Settings Title column. */
export const MEMBER_TITLE_OPTIONS = [
  { value: "none", label: "N/A" },
  { value: "champion", label: "Crown" },
  { value: "elite", label: "E4" },
  { value: "toilet", label: "Toilet Bowl" },
] as const satisfies ReadonlyArray<{ value: MemberTitle; label: string }>;

/**
 * Window event fired after an owner changes a title, so the global crown scope
 * can re-read the assignments without a full page reload.
 */
export const MEMBER_TITLES_CHANGED_EVENT =
  "pokemon-draft-league:member-titles-changed";
