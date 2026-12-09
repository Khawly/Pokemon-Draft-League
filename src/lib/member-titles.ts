/*
 * Shared member title vocabulary.
 *
 * A title is a decorative badge beside a member's name. Most titles come from
 * the previous season's results, but the league owner can override one from
 * Members Settings. "none" is an explicit N/A override: it suppresses an
 * inherited crown or E4 badge. A null database value means "no override", so
 * the automatic previous-season honor still applies.
 */

/** The badge a member can wear beside their name. */
export type MemberHonor = "champion" | "elite" | "toilet" | null;

/**
 * A stored title override.
 *
 * `"none"` is not the same as null: null defers to the automatic honor, while
 * "none" tells the app to draw no badge even if one would otherwise apply.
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
