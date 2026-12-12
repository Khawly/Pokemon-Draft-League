/*
 * Cloudflare Turnstile widget for the sign-in, sign-up, and password-reset forms.
 *
 * Supabase's CAPTCHA setting is project-wide, so every password auth call needs a
 * token: sign-up, sign-in, and password recovery. The widget loads Cloudflare's
 * script once, renders explicitly into this container, and hands the token to the
 * parent. Tokens are single use, so the parent increments `resetKey` after a
 * failed submit to get a fresh one.
 */
"use client";

import { useEffect, useRef } from "react";

/** The Turnstile render options this app uses. */
type TurnstileRenderOptions = {
  sitekey: string;
  theme?: "auto" | "light" | "dark";
  callback: (token: string) => void;
  "expired-callback"?: () => void;
  "error-callback"?: () => void;
};

/** The subset of the Turnstile browser API the widget calls. */
type TurnstileApi = {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_ID = "cf-turnstile-script";
const SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** Shared loader so navigating between auth forms does not add extra scripts. */
let scriptPromise: Promise<void> | null = null;

/**
 * Loads the Turnstile script once.
 *
 * @returns A promise that resolves when `window.turnstile` is available.
 */
function loadTurnstile(): Promise<void> {
  if (typeof window === "undefined" || window.turnstile) {
    return Promise.resolve();
  }

  if (scriptPromise) {
    return scriptPromise;
  }

  scriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.getElementById(SCRIPT_ID) as
      | HTMLScriptElement
      | null;

    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error("Turnstile could not be loaded.")),
        { once: true },
      );
      return;
    }

    const script = document.createElement("script");
    script.id = SCRIPT_ID;
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener(
      "error",
      () => reject(new Error("Turnstile could not be loaded.")),
      { once: true },
    );
    document.head.appendChild(script);
  });

  return scriptPromise;
}

/** Props for {@link TurnstileWidget}. */
export interface TurnstileWidgetProps {
  /** Public Turnstile site key. */
  siteKey: string;
  /** Receives the token, or null when it expires or fails. */
  onToken: (token: string | null) => void;
  /** Increment to reset the widget after a failed submit. */
  resetKey?: number;
  className?: string;
}

/**
 * Renders the Turnstile challenge and reports its token.
 *
 * @param props - {@link TurnstileWidgetProps}
 * @returns The widget container, or null when no site key is configured.
 */
export function TurnstileWidget({
  siteKey,
  onToken,
  resetKey = 0,
  className,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);

  useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);

  useEffect(() => {
    if (!siteKey) {
      onTokenRef.current(null);
      return;
    }

    let cancelled = false;
    const container = containerRef.current;

    if (!container) {
      return;
    }

    loadTurnstile()
      .then(() => {
        if (cancelled || !window.turnstile) {
          return;
        }

        widgetIdRef.current = window.turnstile.render(container, {
          sitekey: siteKey,
          theme: "dark",
          callback: (token) => onTokenRef.current(token),
          "expired-callback": () => onTokenRef.current(null),
          "error-callback": () => onTokenRef.current(null),
        });
      })
      .catch(() => {
        if (!cancelled) {
          onTokenRef.current(null);
        }
      });

    return () => {
      cancelled = true;

      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [siteKey]);

  useEffect(() => {
    if (resetKey > 0 && widgetIdRef.current && window.turnstile) {
      window.turnstile.reset(widgetIdRef.current);
    }
  }, [resetKey]);

  if (!siteKey) {
    return null;
  }

  return <div ref={containerRef} className={className} />;
}
