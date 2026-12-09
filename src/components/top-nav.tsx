/*
 * Sticky top navigation bar for the Pokemon Draft League app.
 *
 * One bar now carries everything that used to be split between the top bar and
 * the league sub-navigation: the home link, the league selector, the season
 * selector, the league page tabs, the alert badges, the Donate and Discord links,
 * the settings gear, and the member's own avatar, which opens User Settings.
 * Keeping them together means the league and season a page is showing are
 * visible beside the tabs that switch pages, and there is no second sticky row
 * eating vertical space.
 *
 * The profile, memberships, selected league, seasons, ownership, and alert
 * counts all come from the shared league shell provider, so the bar issues no
 * queries of its own. The league and season panels hide themselves while the
 * selector is on "Create New League" or the member has no active league, so they
 * never point at a league that is not on screen.
 */
"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useRef } from "react";

import { LeagueSettingsMenu } from "@/components/league-settings-menu";
import { MemberAvatar } from "@/components/member-avatar";
import { PokemonSprite } from "@/components/pokemon-sprite";
import { TabNotification } from "@/components/nav-alert-badge";
import { useLeagueShell } from "@/components/league-shell-context";
import { LEAGUE_TABS, routeFor } from "@/lib/league-routes";
import { setSelectedLeague } from "@/lib/league-selection";
import { formatSeasonLabel } from "@/lib/supabase/seasons";
import { confirmDiscardUnsavedChanges } from "@/lib/unsaved-changes";

/**
 * PayPal's hosted Donate button for the league's business account.
 *
 * The hosted-button id is public (it is printed in PayPal's own embed code), so
 * it is kept here rather than behind an environment variable. Opening the hosted
 * donate page directly keeps the nav free of a third-party script.
 */
const PAYPAL_DONATE_URL = "https://www.paypal.com/ncp/payment/P6VVAFE8P5RWS";

/**
 * Permanent invite to the league's Discord server.
 *
 * Created from the server's general channel with no expiry and no use limit, so
 * the nav can use a plain link without a bot or a third-party script.
 */
const DISCORD_INVITE_URL = "https://discord.gg/TX34JsNaNJ";

/**
 * Keeps `--app-nav-height` on the document root in sync with the sticky nav.
 *
 * Pages that pin a header below the nav read the variable, so the offset tracks
 * the nav's wrapped height at every viewport instead of assuming one fixed row.
 *
 * @returns A callback ref for the nav's header element.
 */
function useAppNavHeightRef() {
  const observerRef = useRef<ResizeObserver | null>(null);

  return useCallback((node: HTMLElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;

    if (!node) {
      return;
    }

    const publish = () => {
      document.documentElement.style.setProperty(
        "--app-nav-height",
        `${node.getBoundingClientRect().height}px`,
      );
    };

    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(node);
    observerRef.current = observer;
  }, []);
}

/**
 * Placeholder header shown while the shell identity and league list load, and
 * while Next.js resolves the client search params that the shell provider reads.
 *
 * @returns The skeleton top bar.
 */
function TopNavSkeleton() {
  const navRef = useAppNavHeightRef();

  return (
    <header
      ref={navRef}
      data-app-nav
      className="sticky top-0 z-50 border-b border-slate-800 bg-slate-950/90 backdrop-blur-sm"
    >
      <div className="mx-auto flex max-w-[96rem] items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="h-10 w-20 rounded-xl border border-slate-700 bg-slate-900" />
        <div className="flex-1 px-2">
          <div className="h-10 w-full rounded-xl border border-slate-700 bg-slate-900" />
        </div>
        <div className="h-10 w-10 rounded-xl border border-slate-700 bg-slate-900" />
      </div>
    </header>
  );
}

/**
 * Sticky top navigation bar.
 *
 * @returns The header, a loading skeleton, or nothing outside the app shell.
 */
export function TopNav() {
  const router = useRouter();
  const pathname = usePathname();
  const {
    isReady,
    profile,
    leagueOptions,
    selectedLeague,
    seasons,
    selectedSeasonId,
    isOwner,
    alerts,
    markAlertsRead,
    selectSeason,
  } = useLeagueShell();

  const navRef = useAppNavHeightRef();

  if (pathname === "/") {
    return null;
  }

  if (!isReady) {
    return <TopNavSkeleton />;
  }

  const activeSlug = pathname?.split("/")[1] ?? "";
  const hasLeague =
    Boolean(selectedLeague) && selectedLeague !== "create-league";
  /**
   * The page tab to reflect in the mobile dropdown. The draft arena sits under
   * the Draft Board tab, and settings pages are not tabs, so they show the
   * neutral placeholder instead of selecting an unrelated tab.
   */
  const activePageTabSlug =
    activeSlug === "draft"
      ? "draftboard"
      : LEAGUE_TABS.some((tab) => tab.slug === activeSlug)
        ? activeSlug
        : "";

  /*
   * The single exit point for every navigation this bar performs.
   *
   * `beforeunload` cannot cover client-side transitions, so a dirty settings
   * form would otherwise disappear without a warning. Navigating to the page
   * already open is left unguarded on purpose.
   */
  async function navigate(href: string) {
    const targetPath = href.split("?")[0];

    if (targetPath !== pathname) {
      const allowed = await confirmDiscardUnsavedChanges();

      if (!allowed) {
        return;
      }
    }

    router.push(href);
  }

  async function handleLeagueChange(
    event: React.ChangeEvent<HTMLSelectElement>,
  ) {
    const nextValue = event.target.value;

    if (nextValue === "create-league") {
      await navigate("/create-league");
      return;
    }

    if (!leagueOptions.some((league) => league.id === nextValue)) {
      return;
    }

    const target = `/dashboard?leagueId=${nextValue}`;
    const targetPath = target.split("?")[0];

    if (targetPath !== pathname) {
      const allowed = await confirmDiscardUnsavedChanges();

      if (!allowed) {
        return;
      }
    }

    setSelectedLeague(nextValue);

    await navigate(target);
  }

  /**
   * Navigates to a league tab, asking a dirty page to confirm first, and clears
   * the matching alert badge when the member is on their way to deal with it.
   *
   * @param slug - The tab's route slug.
   */
  async function handleTabClick(slug: string) {
    if (!hasLeague || !LEAGUE_TABS.some((tab) => tab.slug === slug)) {
      return;
    }

    const targetPath = `/${slug}`;

    if (targetPath !== pathname) {
      const allowed = await confirmDiscardUnsavedChanges();

      if (!allowed) {
        return;
      }
    }

    if (slug === "schedule") {
      markAlertsRead("match");
    }

    if (slug === "trades") {
      markAlertsRead("trade");
    }

    router.push(routeFor(slug, selectedLeague));
  }

  return (
    <header
      ref={navRef}
      data-app-nav
      className="sticky top-0 z-50 border-b border-slate-800 bg-slate-950/90 backdrop-blur-sm"
    >
      <div className="mx-auto flex max-w-[96rem] flex-wrap items-center gap-2 px-3 py-1.5 sm:px-6 sm:py-2">
        <button
          type="button"
          onClick={() => void navigate("/")}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-slate-100 transition hover:border-slate-500 hover:bg-slate-800"
          aria-label="Go home"
          title="Home"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="h-5 w-5 fill-current"
          >
            <path d="M12 3.3 3 10.5v9.2a1.3 1.3 0 0 0 1.3 1.3h5.6v-6.3h4.2v6.3h5.6A1.3 1.3 0 0 0 21 19.7v-9.2L12 3.3Zm0-2.2 10.6 7.8c.5.4.9 1.1.9 1.7v10.2A3.3 3.3 0 0 1 20.2 21H15v-6.3a1.3 1.3 0 0 0-1.3-1.3h-3.4a1.3 1.3 0 0 0-1.3 1.3V21H3.8A3.3 3.3 0 0 1 .5 17.7V10.5c0-.6.3-1.3.8-1.7L12 1.1Z" />
          </svg>
        </button>

        {/*
          The league selector is no longer the whole middle of the bar: the
          season selector sits immediately to its right, then the tabs, so the
          league and season a page belongs to read as one group. A member with no
          leagues gets the create action by itself, since there is nothing to
          select from yet.
        */}
        {leagueOptions.length === 0 ? (
          <button
            type="button"
            onClick={() => void navigate("/create-league")}
            className="inline-flex h-10 min-w-0 flex-1 shrink-0 items-center justify-center rounded-xl border border-amber-500/60 bg-amber-500/10 px-3 text-sm font-semibold text-amber-200 transition hover:bg-amber-500/20 sm:flex-none"
          >
            + Create New League
          </button>
        ) : (
          <label className="min-w-0 flex-1 sm:flex-none">
            <span className="sr-only">League menu</span>
            <select
              value={selectedLeague}
              onChange={handleLeagueChange}
              className="h-10 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 text-sm font-medium text-slate-100 outline-none transition focus:border-amber-400 sm:w-56"
              aria-label="League dropdown"
            >
              {leagueOptions.map((league) => (
                <option key={league.id} value={league.id}>
                  {league.label}
                </option>
              ))}

              <option value="create-league">+ Create New League</option>
            </select>
          </label>
        )}

        {hasLeague && seasons.length > 1 && (
          <label className="shrink-0">
            <select
              value={selectedSeasonId ?? ""}
              onChange={(event) => {
                const nextSeasonId = event.target.value;

                if (seasons.some((season) => season.id === nextSeasonId)) {
                  void selectSeason(nextSeasonId);
                }
              }}
              className="h-10 rounded-xl border border-slate-700 bg-slate-900 px-3 text-sm text-slate-100 outline-none focus:border-amber-500"
              aria-label="Season"
            >
              {seasons.map((season) => (
                <option key={season.id} value={season.id}>
                  {formatSeasonLabel(season)}
                </option>
              ))}
            </select>
          </label>
        )}

        {hasLeague && (
          <label className="min-w-0 flex-1 sm:hidden">
            <span className="sr-only">League pages</span>
            <select
              value={activePageTabSlug}
              onChange={(event) => void handleTabClick(event.target.value)}
              className="h-10 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 text-sm font-medium text-slate-100 outline-none transition focus:border-amber-400"
              aria-label="League page"
            >
              {activePageTabSlug === "" && (
                <option value="" disabled>
                  Pages
                </option>
              )}
              {LEAGUE_TABS.map((tab) => (
                <option key={tab.slug} value={tab.slug}>
                  {tab.label}
                </option>
              ))}
            </select>
          </label>
        )}

        {hasLeague && (
          <nav
            aria-label="League pages"
            className="hidden min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-1 sm:flex sm:w-auto sm:flex-none sm:flex-wrap sm:overflow-visible sm:pb-0"
          >
            {LEAGUE_TABS.map((tab) => {
              /*
               * The draft arena is reached from the Draft Board and has no tab
               * of its own, so it keeps that tab lit rather than leaving the
               * whole row unselected on a core page.
               */
              const active =
                activeSlug === tab.slug ||
                (tab.slug === "draftboard" && activeSlug === "draft");
              const badge =
                tab.slug === "schedule"
                  ? { badge: alerts.match.count, subject: "match time" }
                  : tab.slug === "trades"
                    ? { badge: alerts.trade.count, subject: "trade" }
                    : null;

              return (
                <button
                  key={tab.slug}
                  type="button"
                  onClick={() => void handleTabClick(tab.slug)}
                  aria-current={active ? "page" : undefined}
                  className={`relative inline-flex h-10 shrink-0 items-center rounded-full px-3 text-sm font-medium transition ${
                    active
                      ? "bg-amber-500 text-slate-950"
                      : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                  }`}
                >
                  {tab.label}
                  {badge && (
                    <TabNotification
                      badge={badge.badge}
                      total={0}
                      subject={badge.subject}
                    />
                  )}
                </button>
              );
            })}
          </nav>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <div className="flex items-center gap-1">
            {/*
              The sprite is larger than its 64px slot on purpose: the slot fixes
              the nav row's height, and overflow-hidden trims the image's
              transparent frame so the art cannot overlap the Donate button or
              capture its clicks. Rendering at the source's 96px keeps the pixel
              art crisp, and nudging it up 7.5px aligns the visible art with the
              Donate button's centre instead of its empty lower edge.
            */}
            <span
              className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden -mr-4"
              title="Gimmighoul (Roaming Form)"
              aria-hidden="true"
            >
              <span className="shrink-0 -translate-y-[7.5px]">
                <PokemonSprite
                  spriteId={10263}
                  name="Gimmighoul (Roaming Form)"
                  size={96}
                />
              </span>
            </span>

            <a
              href={PAYPAL_DONATE_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Donate via PayPal"
              title="Donate via PayPal"
              className="inline-flex h-10 items-center rounded-full border border-amber-500/40 bg-amber-500/10 px-3 text-sm font-semibold text-amber-200 transition hover:border-amber-400 hover:bg-amber-500/20"
            >
              Donate
            </a>

            <a
              href={DISCORD_INVITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Join the Discord server"
              title="Join the Discord server"
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#5865F2]/50 bg-[#5865F2]/15 text-[#c7ccff] transition hover:border-[#5865F2] hover:bg-[#5865F2]/25 hover:text-white"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="currentColor"
                className="h-5 w-5"
              >
                <path d="M20.317 4.3698a19.7913 19.7913 0 0 0-4.8851-1.5152.0741.0741 0 0 0-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 0 0-.0785-.037 19.7363 19.7363 0 0 0-4.8852 1.515.0699.0699 0 0 0-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 0 0 .0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 0 0 .0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 0 0-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 0 1-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 0 1 .0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 0 1 .0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 0 1-.0066.1276 12.2986 12.2986 0 0 1-1.873.8914.0766.0766 0 0 0-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 0 0 .0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 0 0 .0312-.0561c.5-5.178-.838-9.6739-3.548-13.6618a.061.061 0 0 0-.0312-.0286ZM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189Zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" />
              </svg>
            </a>
          </div>

          <LeagueSettingsMenu
            leagueId={
              selectedLeague === "create-league" ? null : selectedLeague
            }
            seasonId={selectedSeasonId}
            isOwner={isOwner}
          />

          {/*
            The member's avatar doubles as the User Settings button. Showing the
            picture they chose is a clearer account affordance than a second
            text button, and it keeps the identity visible from every page.
          */}
          <button
            type="button"
            onClick={() => {
              void navigate("/settings");
            }}
            aria-label="User Settings"
            aria-current={pathname === "/settings" ? "page" : undefined}
            title={
              profile.displayName
                ? `${profile.displayName} — User Settings`
                : "User Settings"
            }
            className={`rounded-full transition hover:opacity-85 ${
              pathname === "/settings"
                ? "ring-2 ring-amber-400 ring-offset-2 ring-offset-slate-950"
                : ""
            }`}
          >
            <MemberAvatar
              name={profile.displayName}
              color={profile.nameColor}
              avatarUrl={profile.avatarUrl}
              initials={profile.avatarInitials}
              size={40}
              textClassName="text-sm"
            />
          </button>
        </div>
      </div>
    </header>
  );
}
