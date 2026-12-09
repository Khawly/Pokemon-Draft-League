/*
 * Makes the champion crown, the E4 badge, and the Toilet Bowl title available to
 * every name the app renders.
 *
 * The honors belong to a member, not a team. The crown is held until somebody
 * else wins it; the E4 badge belongs to the second through fifth finishers from
 * that same playoff season; the Toilet Bowl title belongs to the consolation
 * bracket's winner. Only the shell knows which members those are, so the sets
 * are published through a context rather than threaded down as a prop: names
 * appear in dozens of components that have no business knowing what a season is.
 *
 * Two keys are published per honor, not one. Plenty of call sites have the
 * member's id and can match exactly, but many only have a display name -- the
 * roster rows, the draft board, the rules page. Those match on the name instead,
 * which is what lets the honors reach every surface without threading an id
 * through a dozen data models. An id is preferred whenever one is available, so
 * the exact answer wins wherever it can be given.
 */
"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import {
  crownKeys,
  memberHonor,
  NO_CROWN,
  type CrownKeys,
  type MemberHonor,
  type MemberTitleAssignment,
} from "@/lib/champion-crown";
import { MEMBER_TITLES_CHANGED_EVENT } from "@/lib/member-titles";
import {
  loadCrownedMemberNames,
  loadMemberTitles,
  loadPreviousSeasonHonors,
} from "@/lib/supabase/honors";
import { getSelectedLeague, SELECTED_LEAGUE_CHANGED_EVENT } from "@/lib/league-selection";

/**
 * The default is empty, so a name rendered outside a provider -- a dialog, a test, a page
 * that has not loaded a season yet -- simply has no honor instead of throwing.
 */
const CrownContext = createContext<CrownKeys>(NO_CROWN);

/** Props for the {@link CrownProvider} component. */
export interface CrownProviderProps {
  crownedUserIds: string[];
  /** Their display names, for surfaces that only know the name. */
  crownedNames?: string[];
  /** Member ids who finished second through fifth in the previous season. */
  eliteUserIds?: string[];
  /** Their display names, for surfaces that only know the name. */
  eliteNames?: string[];
  /** Member ids who won the previous season's Toilet Bowl. */
  toiletUserIds?: string[];
  /** Their display names, for surfaces that only know the name. */
  toiletNames?: string[];
  /** Owner-assigned title overrides for the league on screen. */
  titleAssignments?: readonly MemberTitleAssignment[];
  children: ReactNode;
}

/**
 * Publishes which members wear the champion crown, the E4 badge, and the Toilet
 * Bowl title.
 *
 * @param props - {@link CrownProviderProps}
 * @returns The children, with the honoured sets available to any name inside them.
 */
export function CrownProvider({
  crownedUserIds,
  crownedNames = [],
  eliteUserIds = [],
  eliteNames = [],
  toiletUserIds = [],
  toiletNames = [],
  titleAssignments = [],
  children,
}: CrownProviderProps) {
  /*
   * Compared by value: the callers rebuild these arrays on every fetch, and a new Set each
   * time would re-render every name beneath the provider.
   */
  const idsKey = crownedUserIds.join("|");
  const namesKey = crownedNames.join("|");
  const eliteIdsKey = eliteUserIds.join("|");
  const eliteNamesKey = eliteNames.join("|");
  const toiletIdsKey = toiletUserIds.join("|");
  const toiletNamesKey = toiletNames.join("|");
  const titlesKey = titleAssignments
    .map(
      (assignment) =>
        `${assignment.userId ?? ""}:${assignment.name ?? ""}:${assignment.title}`,
    )
    .join("|");

  /*
   * Merged with whatever is already published rather than replacing it. A page that loads
   * its own crowned ids nests inside the app-wide scope, and replacing would drop the names
   * the outer one contributed -- which is exactly what surfaces without an id rely on.
   */
  const outer = useContext(CrownContext);

  const value = useMemo(
    () => {
      const local = crownKeys({
        crownedUserIds,
        crownedNames,
        eliteUserIds,
        eliteNames,
        toiletUserIds,
        toiletNames,
        titles: titleAssignments,
      });

      return {
        userIds: new Set([...outer.userIds, ...local.userIds]),
        names: new Set([...outer.names, ...local.names]),
        eliteUserIds: new Set([...outer.eliteUserIds, ...local.eliteUserIds]),
        eliteNames: new Set([...outer.eliteNames, ...local.eliteNames]),
        toiletUserIds: new Set([...outer.toiletUserIds, ...local.toiletUserIds]),
        toiletNames: new Set([...outer.toiletNames, ...local.toiletNames]),
        manualUserTitles: new Map([
          ...outer.manualUserTitles,
          ...local.manualUserTitles,
        ]),
        manualNameTitles: new Map([
          ...outer.manualNameTitles,
          ...local.manualNameTitles,
        ]),
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the joined values
    [
      idsKey,
      namesKey,
      eliteIdsKey,
      eliteNamesKey,
      toiletIdsKey,
      toiletNamesKey,
      titlesKey,
      outer,
    ],
  );

  return <CrownContext.Provider value={value}>{children}</CrownContext.Provider>;
}

/**
 * Loads the reigning champion and the previous season's automatic honors for the
 * league on screen and publishes them.
 *
 * Mounted once in the root layout, so every page under it gets the honors without
 * knowing anything about seasons or brackets. It re-reads when the member switches
 * league or the route changes, which is what stops the previous league's champion
 * and badges appearing on the new one's pages.
 *
 * A failed read is not fatal: the badges are decoration, and the page they sit on is not.
 *
 * @returns The children, with the honors published.
 */
export function CrownScope({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [leagueId, setLeagueId] = useState<string | null>(null);
  const [loadVersion, setLoadVersion] = useState(0);
  const [loaded, setLoaded] = useState<{
    leagueId: string;
    crownedUserIds: string[];
    crownedNames: string[];
    eliteUserIds: string[];
    eliteNames: string[];
    toiletUserIds: string[];
    toiletNames: string[];
    titleAssignments: MemberTitleAssignment[];
  } | null>(null);

  useEffect(() => {
    const read = (event?: Event) => {
      /*
       * A client navigation can land on another league without the switcher: an
       * accepted invite or a shared dashboard link goes straight to
       * `/dashboard?leagueId=...`. Re-reading on every route change keeps the
       * honors tied to the league on screen. The create-league page has no
       * league, so nothing is published there.
       */
      if (pathname.startsWith("/create-league")) {
        setLeagueId(null);
        return;
      }

      /*
       * The switcher announces the league it is about to open before the router
       * changes the URL. Reading the URL first would see the league being left,
       * so its honors would follow the member onto the new league's pages. The
       * event detail is the target, and wins when it is present.
       */
      const announced =
        event instanceof CustomEvent &&
        typeof event.detail?.leagueId === "string"
          ? event.detail.leagueId
          : null;

      /*
       * A league opened from a shared link leads the stored choice, so the honors
       * match the page being viewed. Falling back to the remembered league keeps
       * pages without a `leagueId` query (the dashboard's own route) covered.
       */
      const fromUrl = new URLSearchParams(window.location.search).get(
        "leagueId",
      );
      setLeagueId(announced || fromUrl || getSelectedLeague());
    };

    read();
    window.addEventListener(SELECTED_LEAGUE_CHANGED_EVENT, read);
    // Another tab switching league fires `storage`; this tab fires the event above.
    window.addEventListener("storage", read);
    // Back and forward restore an older URL; re-read it rather than keeping the
    // honors of the page the member navigated away from.
    window.addEventListener("popstate", read);

    return () => {
      window.removeEventListener(SELECTED_LEAGUE_CHANGED_EVENT, read);
      window.removeEventListener("storage", read);
      window.removeEventListener("popstate", read);
    };
  }, [pathname]);

  /*
   * Members Settings applies a title immediately. Re-reading on its event keeps
   * every name in the current tab in step without a full page reload.
   */
  useEffect(() => {
    const refresh = () => setLoadVersion((version) => version + 1);
    window.addEventListener(MEMBER_TITLES_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener(MEMBER_TITLES_CHANGED_EVENT, refresh);
    };
  }, []);

  useEffect(() => {
    if (!leagueId) {
      return;
    }

    let cancelled = false;

    void (async () => {
      const [championResult, honorsResult, titleResult] =
        await Promise.allSettled([
          loadCrownedMemberNames(leagueId),
          loadPreviousSeasonHonors(leagueId),
          loadMemberTitles(leagueId),
        ]);

      if (cancelled) {
        return;
      }

      const championRows =
        championResult.status === "fulfilled" ? championResult.value : [];

      const previous =
        honorsResult.status === "fulfilled"
          ? honorsResult.value
          : { eliteFinishers: [], toiletBowlWinner: null };

      const titles =
        titleResult.status === "fulfilled" ? titleResult.value : [];

      const toiletWinner = previous.toiletBowlWinner;

      setLoaded({
        leagueId,
        crownedUserIds: championRows.map((row) => row.user_id),
        crownedNames: championRows
          .map((row) => row.display_name ?? "")
          .filter((name) => name.length > 0),
        eliteUserIds: previous.eliteFinishers.map((member) => member.userId),
        eliteNames: previous.eliteFinishers
          .map((member) => member.displayName ?? "")
          .filter((name) => name.length > 0),
        toiletUserIds: toiletWinner ? [toiletWinner.userId] : [],
        toiletNames:
          toiletWinner?.displayName && toiletWinner.displayName.length > 0
            ? [toiletWinner.displayName]
            : [],
        titleAssignments: titles.map((assignment) => ({
          userId: assignment.userId,
          name: assignment.displayName,
          title: assignment.title,
        })),
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [leagueId, loadVersion]);

  /*
   * Derived rather than stored, and only trusted while it belongs to the league on screen.
   * A result for the league just switched away from is ignored, so the previous champion's
   * crown does not follow the member onto the new league's pages while the read is in
   * flight. It also keeps the empty case out of the effect.
   */
  const crown =
    loaded && loaded.leagueId === leagueId
      ? loaded
      : {
          crownedUserIds: [] as string[],
          crownedNames: [] as string[],
          eliteUserIds: [] as string[],
          eliteNames: [] as string[],
          toiletUserIds: [] as string[],
          toiletNames: [] as string[],
          titleAssignments: [] as MemberTitleAssignment[],
        };

  return (
    <CrownProvider
      crownedUserIds={crown.crownedUserIds}
      crownedNames={crown.crownedNames}
      eliteUserIds={crown.eliteUserIds}
      eliteNames={crown.eliteNames}
      toiletUserIds={crown.toiletUserIds}
      toiletNames={crown.toiletNames}
      titleAssignments={crown.titleAssignments}
    >
      {children}
    </CrownProvider>
  );
}

/**
 * Resolves the honor, if any, that should sit beside a member's name.
 *
 * @param userId - The member's id, or nullish when the caller does not know it.
 * @param name - The display name being rendered.
 * @returns "champion", "elite", "toilet", or null.
 */
export function useMemberHonor(
  userId: string | null | undefined,
  name: string | null | undefined,
): MemberHonor {
  return memberHonor(useContext(CrownContext), userId, name);
}
