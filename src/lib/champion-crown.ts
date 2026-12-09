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
 * The automatic honor is the default. The owner can replace a preset with another one
 * from Members Settings, and that choice wins. "none" (N/A) is not an override: it
 * clears the manual choice, so the previous season's crown, E4 badge, or Toilet Bowl
 * title still applies. That is what lets an earned title show over an old N/A.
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
 * An owner-assigned preset (Crown, E4, or Toilet Bowl) wins, because it is how
 * the owner corrects or adjusts an automatic award. "none" is not a preset: it
 * means no manual choice, so the automatic honor still applies.
 *
 * Without a manual preset, the earned honors apply in order: champion, then E4,
 * then Toilet Bowl. An id is exact, so it is checked before the name. A name is
 * only consulted when the caller has no id, which keeps a namesake from
 * inheriting an honor.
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
    if (manual !== undefined && manual !== "none") {
      return manual;
    }

    if (crown.userIds.has(userId)) {
      return "champion";
    }

    if (crown.eliteUserIds.has(userId)) {
      return "elite";
    }

    return crown.toiletUserIds.has(userId) ? "toilet" : null;
  }

  if (!trimmed) {
    return null;
  }

  const manual = crown.manualNameTitles.get(trimmed);
  if (manual !== undefined && manual !== "none") {
    return manual;
  }

  if (crown.names.has(trimmed)) {
    return "champion";
  }

  if (crown.eliteNames.has(trimmed)) {
    return "elite";
  }

  return crown.toiletNames.has(trimmed) ? "toilet" : null;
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
