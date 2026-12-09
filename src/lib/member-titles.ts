/*
 * Shared member title vocabulary.
 *
 * A title is a decorative badge beside a member's name. The previous season's
 * results set the default: the champion crown, the E4 badge, and the Toilet Bowl
 * title. The league owner can replace a preset from Members Settings, and that
 * choice wins. "none" (N/A) clears the manual choice, so it means "no override"
 * rather than "no badge": an earned honor still applies. A null database value
 * behaves the same way.
 */

/** The badge a member can wear beside their name. */
export type MemberHonor = "champion" | "elite" | "toilet" | null;

/**
 * A stored manual title.
 *
 * A preset (`champion`, `elite`, `toilet`) overrides the automatic honor.
 * `"none"` is the N/A option: it removes the override, letting the previous
 * season's crown, E4 badge, or Toilet Bowl title show again.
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
