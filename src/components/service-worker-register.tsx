/*
 * Registers the static-asset service worker in production.
 *
 * The worker only caches immutable app assets, so it is safe to leave running:
 * it never serves stale HTML or API data. Registration is skipped in development
 * so a cached worker cannot mask local changes.
 */
"use client";

import { useEffect } from "react";

/**
 * Registers `/sw.js` once the app is running in a production browser.
 *
 * @returns Nothing; the component renders no markup.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") {
      return;
    }

    if (!("serviceWorker" in navigator)) {
      return;
    }

    void navigator.serviceWorker.register("/sw.js").catch(() => {
      // The app works without the worker; a failed registration is not fatal.
    });
  }, []);

  return null;
}
