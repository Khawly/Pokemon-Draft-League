/*
 * Deciding who wears the champion crown, who carries the E4 badge, and who holds
 * the Toilet Bowl title.
 *
 * Kept out of the provider so the rules can be tested without a DOM. The rules are
 * small but have one subtlety worth pinning: an id is exact and is preferred, while a
 * name is only a fallback for the many surfaces that render a name and nothing else.
 * Getting the precedence backwards would let a namesake outrank the real champion. A
 * member wears at most one automatic honor, and the champion outranks the E4 badge;
 * the Toilet Bowl is the consolation bracket, so its winner is never also a playoff
 * finisher.
 *
 * An earned honor always wins. The previous season's results are authoritative, so a
 * crown, E4 badge, or Toilet Bowl title overwrites whatever the owner assigned before.
 * An owner-assigned title is only a fallback for a member who earned nothing last
 * season; "none" clears that fallback and never suppresses an earned honor.
 */

import type { MemberHonor, MemberTitle } from "@/lib/member-titles";

export type { MemberHonor } from "@/lib/member-titles";

/** One manual title assignment, used to build the lookup maps. */
export interface MemberTitleAssignment {
  userId: string | null;
  name: string | null;
  title: MemberTitle;
}

/** The honor sets a league publishes to every name it renders. */
export interface CrownHonorSets {
  /** Reigning champion member ids. */
  crownedUserIds?: readonly string[];
  /** Champion display names, for surfaces that only know the name. */
  crownedNames?: readonly string[];
  /** Previous season's second-through-fifth finisher ids. */
  eliteUserIds?: readonly string[];
  /** Their display names, for surfaces that only know the name. */
  eliteNames?: readonly string[];
  /** Previous season's Toilet Bowl winner ids. */
  toiletUserIds?: readonly string[];
  /** Their display names, for surfaces that only know the name. */
  toiletNames?: readonly string[];
  /** Owner-assigned title overrides. */
  titles?: readonly MemberTitleAssignment[];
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
  /** Member ids who won the previous season's Toilet Bowl. */
  toiletUserIds: ReadonlySet<string>;
  /** Their display names, lower-cased. */
  toiletNames: ReadonlySet<string>;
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
  toiletUserIds: new Set<string>(),
  toiletNames: new Set<string>(),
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
 * Builds the lookup keys from the honoured members' ids and names.
 *
 * @param honors - The inherited honor sets and owner-assigned overrides.
 * @returns The keys, with the names normalised for matching.
 */
export function crownKeys(honors: CrownHonorSets = {}): CrownKeys {
  const manualUserTitles = new Map<string, MemberTitle>();
  const manualNameTitles = new Map<string, MemberTitle>();

  for (const assignment of honors.titles ?? []) {
    if (assignment.userId) {
      manualUserTitles.set(assignment.userId, assignment.title);
    }

    const name = assignment.name?.trim().toLowerCase();
    if (name) {
      manualNameTitles.set(name, assignment.title);
    }
  }

  return {
    userIds: new Set(honors.crownedUserIds ?? []),
    names: nameKeys(honors.crownedNames ?? []),
    eliteUserIds: new Set(honors.eliteUserIds ?? []),
    eliteNames: nameKeys(honors.eliteNames ?? []),
    toiletUserIds: new Set(honors.toiletUserIds ?? []),
    toiletNames: nameKeys(honors.toiletNames ?? []),
    manualUserTitles,
    manualNameTitles,
  };
}

/**
 * Resolves whether a member is the champion, an elite finisher, the previous
 * season's Toilet Bowl holder, or neither.
 *
 * The earned honors are checked first, in order: champion, then E4, then Toilet
 * Bowl. They overwrite any stored title because the previous season's results
 * are authoritative. An owner-assigned title is consulted only when the member
 * earned nothing; "none" simply means no manual fallback.
 *
 * An id is exact, so it is checked before the name. A name is only consulted
 * when the caller has no id, which keeps a namesake from inheriting an honor.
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
    if (crown.userIds.has(userId)) {
      return "champion";
    }

    if (crown.eliteUserIds.has(userId)) {
      return "elite";
    }

    if (crown.toiletUserIds.has(userId)) {
      return "toilet";
    }

    const manual = crown.manualUserTitles.get(userId);
    return manual === undefined || manual === "none" ? null : manual;
  }

  if (!trimmed) {
    return null;
  }

  if (crown.names.has(trimmed)) {
    return "champion";
  }

  if (crown.eliteNames.has(trimmed)) {
    return "elite";
  }

  if (crown.toiletNames.has(trimmed)) {
    return "toilet";
  }

  const manual = crown.manualNameTitles.get(trimmed);
  return manual === undefined || manual === "none" ? null : manual;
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
