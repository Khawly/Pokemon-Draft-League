/*
 * Global application chrome.
 *
 * Renders the single top navigation bar and wraps both the bar and the page
 * content in the shared shell-data provider. Wrapping the pages is what lets
 * them read the identity, league, and season the bar already resolved instead
 * of repeating those queries themselves.
 *
 * The provider needs `useSearchParams`, which suspends. It handles that with an
 * internal boundary around a parameter bridge, so the pages under it still
 * render in the prerendered HTML rather than being replaced by a skeleton.
 */
"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";

import { LeagueBusyNotice } from "@/components/league-busy-notice";
import { LeagueShellProvider } from "@/components/league-shell-context";
import { TopNav } from "@/components/top-nav";

/**
 * Routes that own their full viewport instead of rendering the league chrome.
 *
 * The landing page has no league context, the privacy policy has to stay
 * readable for visitors who are not signed in, and the recovery page runs
 * before the shell can know which league the visitor belongs to.
 */
const STANDALONE_ROUTES = new Set(["/", "/privacy", "/auth/reset"]);

/**
 * Renders the app-wide navigation chrome around the current page.
 *
 * @returns The top navigation bar and the page, or only the page on a
 *   standalone route such as the landing page or privacy policy.
 */
export function AppChrome({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  if (STANDALONE_ROUTES.has(pathname ?? "")) {
    return <>{children}</>;
  }

  return (
    <>
      <LeagueShellProvider>
        <TopNav />
        {children}
      </LeagueShellProvider>
      <LeagueBusyNotice />
    </>
  );
}
