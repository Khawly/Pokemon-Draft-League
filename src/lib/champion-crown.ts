/*
 * Deciding who wears the champion crown and who carries the E4 badge.
 *
 * Kept out of the provider so the rule can be tested without a DOM. The rule is small but
 * has one subtlety worth pinning: an id is exact and is preferred, while a name is only a
 * fallback for the many surfaces that render a name and nothing else. Getting the
 * precedence backwards would let a namesake outrank the real champion. A champion is
 * never also labelled with the previous season's E4 badge.
 *
 * An owner-assigned override wins over the inherited honor. "none" is an explicit N/A
 * override that suppresses an inherited crown or E4 badge; null means no override.
 */

import type { MemberHonor, MemberTitle } from "@/lib/member-titles";

export type { MemberHonor } from "@/lib/member-titles";

/** One manual title assignment, used to build the lookup maps. */
export interface MemberTitleAssignment {
  userId: string | null;
  name: string | null;
  title: MemberTitle;
}

/** The keys a titled member can be recognised by. */
export type CrownKeys = {
  /** Member ids known to be crowned. */
  userIds: ReadonlySet<string>;
  /** Their display names, lower-cased. */
  names: ReadonlySet<string>;
  /** Member ids who finished second through fifth in the previous season. */
  eliteUserIds: ReadonlySet<string>;
  /** Their display names, lower-cased. */
  eliteNames: ReadonlySet<string>;
  /** Owner-assigned titles, keyed by exact member id. */
  manualUserTitles: ReadonlyMap<string, MemberTitle>;
  /** Owner-assigned titles, keyed by lower-cased display name. */
  manualNameTitles: ReadonlyMap<string, MemberTitle>;
};

/** Nothing crowned. */
export const NO_CROWN: CrownKeys = {
  userIds: new Set<string>(),
  names: new Set<string>(),
  eliteUserIds: new Set<string>(),
  eliteNames: new Set<string>(),
  manualUserTitles: new Map<string, MemberTitle>(),
  manualNameTitles: new Map<string, MemberTitle>(),
};

/**
 * Normalises display names into the lower-cased keys used for matching.
 *
 * @param names - Display names, possibly with blanks.
 * @returns The non-empty keys.
 */
function nameKeys(names: readonly string[]): Set<string> {
  return new Set(
    names
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name.length > 0),
  );
}

/**
 * Builds the lookup keys from the crowned and elite members' ids and names.
 *
 * @param userIds - Champion member ids.
 * @param names - Champion display names.
 * @param eliteUserIds - Second-through-fifth finisher ids.
 * @param eliteNames - Their display names.
 * @param titles - Owner-assigned title overrides.
 * @returns The keys, with the names normalised for matching.
 */
export function crownKeys(
  userIds: readonly string[],
  names: readonly string[],
  eliteUserIds: readonly string[] = [],
  eliteNames: readonly string[] = [],
  titles: readonly MemberTitleAssignment[] = [],
): CrownKeys {
  const manualUserTitles = new Map<string, MemberTitle>();
  const manualNameTitles = new Map<string, MemberTitle>();

  for (const assignment of titles) {
    if (assignment.userId) {
      manualUserTitles.set(assignment.userId, assignment.title);
    }

    const name = assignment.name?.trim().toLowerCase();
    if (name) {
      manualNameTitles.set(name, assignment.title);
    }
  }

  return {
    userIds: new Set(userIds),
    names: nameKeys(names),
    eliteUserIds: new Set(eliteUserIds),
    eliteNames: nameKeys(eliteNames),
    manualUserTitles,
    manualNameTitles,
  };
}

/**
 * Resolves whether a member is the champion, an elite finisher, a Toilet Bowl
 * holder, or neither.
 *
 * An owner-assigned title wins first. An id is exact, so it is checked before
 * the name; a name is only consulted when the caller has no id or the member
 * has no id-keyed override. "none" suppresses an inherited honor entirely.
 * After that, the inherited champion/E4 rule applies: an id wins over a name,
 * and a champion is never also labelled with the previous season's E4 badge.
 *
 * @param crown - The published keys.
 * @param userId - The member's id, or nullish when the caller does not know it.
 * @param name - The display name being rendered.
 * @returns The member's honor, or null when they have none.
 */
export function memberHonor(
  crown: CrownKeys,
  userId: string | null | undefined,
  name: string | null | undefined,
): MemberHonor {
  const trimmed = name?.trim().toLowerCase();

  if (userId) {
    const manual = crown.manualUserTitles.get(userId);
    if (manual !== undefined) {
      return manual === "none" ? null : manual;
    }
  } else if (trimmed) {
    const manual = crown.manualNameTitles.get(trimmed);
    if (manual !== undefined) {
      return manual === "none" ? null : manual;
    }
  }

  if (userId) {
    if (crown.userIds.has(userId)) {
      return "champion";
    }

    return crown.eliteUserIds.has(userId) ? "elite" : null;
  }

  if (!trimmed) {
    return null;
  }

  if (crown.names.has(trimmed)) {
    return "champion";
  }

  return crown.eliteNames.has(trimmed) ? "elite" : null;
}

/**
 * Whether a member wears the crown.
 *
 * @param crown - The crowned keys.
 * @param userId - The member's id, or nullish when the caller does not know it.
 * @param name - The display name being rendered.
 * @returns True when this member is the reigning champion.
 */
export function isCrownedMember(
  crown: CrownKeys,
  userId: string | null | undefined,
  name: string | null | undefined,
): boolean {
  return memberHonor(crown, userId, name) === "champion";
}