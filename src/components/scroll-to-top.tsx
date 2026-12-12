/*
 * Starts every route at the top of the document.
 *
 * Next's client navigation usually resets the scroll, but a page that grows while
 * its data loads, or a reload the browser restores from its own scroll state, can
 * still leave the reader halfway down. This turns off the browser's automatic
 * restoration and pins each route change to the top so every page opens at its
 * heading.
 */
"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Scrolls the window to the top whenever the route changes, and disables the
 * browser's scroll restoration on reload.
 *
 * @returns Nothing; it only performs the scroll side effect.
 */
export function ScrollToTop() {
  const pathname = usePathname();

  useEffect(() => {
    if ("scrollRestoration" in window.history) {
      window.history.scrollRestoration = "manual";
    }
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [pathname]);

  return null;
}
