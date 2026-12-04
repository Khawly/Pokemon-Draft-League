/*
 * Landing page for the Pokemon Draft League.
 *
 * Explains what the app does and gives visitors a single place to sign in or
 * create an account. A signed-in visitor sees the same explanation with
 * dashboard and logout actions in the top bar instead of the authentication
 * form, so the home button in the top bar can always land on this page.
 *
 * In development, `?devAccount=<key>` still signs in a registered test account
 * and sends it to the dashboard. Without that parameter the landing page stays
 * visible, which is what makes the home button useful while developing.
 */

"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import Link from "next/link";

import { AuthForm, type AuthMode } from "@/components/auth-form";
import { LoadingGif } from "@/components/loading-gif";
import { getSelectedLeague } from "@/lib/league-selection";
import {
  getSession,
  onAuthStateChange,
  setSession,
  signOut,
} from "@/lib/supabase/auth";

/** A feature shown in the landing page's capability grid. */
interface Feature {
  /** Emoji shown in the tile above the heading. */
  icon: string;
  /** Tailwind classes tinting the icon tile. */
  tone: string;
  /** Short heading. */
  title: string;
  /** One-sentence description. */
  description: string;
}

/** The league capabilities highlighted on the landing page. */
const FEATURES: Feature[] = [
  {
    icon: "⚡",
    tone: "border-amber-500/30 bg-amber-500/15 text-amber-300",
    title: "Live Drafts",
    description:
      "Run snake or set drafts with pick timers, autopick, skip flags, and priority lists.",
  },
  {
    icon: "📋",
    tone: "border-emerald-500/30 bg-emerald-500/15 text-emerald-300",
    title: "Rosters And Budgets",
    description:
      "Assign tiers, track token salaries, add free agents, and keep an auditable transaction ledger.",
  },
  {
    icon: "🔁",
    tone: "border-sky-500/30 bg-sky-500/15 text-sky-300",
    title: "Trades",
    description:
      "Propose player or token trades, collect approvals, and settle both rosters atomically.",
  },
  {
    icon: "📅",
    tone: "border-violet-500/30 bg-violet-500/15 text-violet-300",
    title: "Schedules And Results",
    description:
      "Share availability, agree match times, submit results, and follow live standings.",
  },
  {
    icon: "🏆",
    tone: "border-rose-500/30 bg-rose-500/15 text-rose-300",
    title: "Playoffs And History",
    description:
      "Run championship brackets, the consolation Toilet Bowl, and a Hall of Fame for every champion.",
  },
  {
    icon: "🎛️",
    tone: "border-teal-500/30 bg-teal-500/15 text-teal-300",
    title: "Commissioner Tools",
    description:
      "Owners control league settings, salary rules, transaction fees, draft order, and season rollover.",
  },
];

/** The three-step explanation near the bottom of the page. */
const STEPS = [
  {
    title: "Create your league",
    description:
      "Name the league, choose the player count, and invite your trainers with a private link.",
  },
  {
    title: "Build the pool and draft",
    description:
      "Configure the Pokémon pool and tiers, set the draft order, then run the draft live.",
  },
  {
    title: "Play out the season",
    description:
      "Manage rosters, trade, schedule matches, report results, and crown a champion.",
  },
];

/**
 * Landing page. Shows the product overview plus either the auth form or a
 * dashboard action, depending on whether a session already exists.
 *
 * @returns The home page.
 */
export default function Home() {
  const router = useRouter();
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [isSignedIn, setIsSignedIn] = useState(false);
  const [signedInLabel, setSignedInLabel] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode>("login");
  /** Internal path to return to after signing in, e.g. an invite link. */
  const [redirectAfterSignIn, setRedirectAfterSignIn] = useState<string | null>(
    null,
  );
  const [isSigningOut, setIsSigningOut] = useState(false);

  useEffect(() => {
    let isMounted = true;

    async function checkSession() {
      /*
       * Dev auto-login is opt-in: only a URL with `?devAccount=` adopts a test
       * session. Without it the landing page remains visible, so the home
       * button can actually show this page in development.
       */
      if (process.env.NEXT_PUBLIC_DEV_AUTO_LOGIN === "true") {
        const devAccount = new URLSearchParams(window.location.search).get(
          "devAccount",
        );

        if (devAccount) {
          try {
            const response = await fetch(
              `/api/auth/dev-login?account=${encodeURIComponent(devAccount)}`,
            );

            if (response.ok) {
              const tokens = (await response.json()) as {
                access_token: string | null;
                refresh_token: string | null;
              };

              if (tokens.access_token && tokens.refresh_token) {
                await setSession(tokens.access_token, tokens.refresh_token);

                if (isMounted) {
                  router.replace("/dashboard");
                  return;
                }
              }
            }
          } catch {}
        }
      }

      /*
       * The invite page sends people here with `next` to come back after signing
       * in, and `mode` so the right form tab is already open.
       */
      const params = new URLSearchParams(window.location.search);
      const next = params.get("next");

      if (params.get("mode") === "signup") {
        setAuthMode("signup");
      }

      if (next && next.startsWith("/") && !next.startsWith("//")) {
        setRedirectAfterSignIn(next);
      }

      const session = await getSession();

      if (!isMounted) {
        return;
      }

      setIsSignedIn(Boolean(session?.user));
      setSignedInLabel(
        (session?.user?.user_metadata?.display_name as string | undefined) ??
          session?.user?.email ??
          null,
      );
      setIsCheckingSession(false);
    }

    checkSession();

    const unsubscribe = onAuthStateChange((session) => {
      if (!isMounted) {
        return;
      }

      setIsSignedIn(Boolean(session?.user));
      setSignedInLabel(
        (session?.user?.user_metadata?.display_name as string | undefined) ??
          session?.user?.email ??
          null,
      );
      setIsCheckingSession(false);
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [router]);

  /**
   * Opens the dashboard on the league the browser last selected, falling back
   * to the dashboard's own most-recent-league resolution.
   */
  function goToDashboard() {
    const leagueId = getSelectedLeague();
    router.push(leagueId ? `/dashboard?leagueId=${leagueId}` : "/dashboard");
  }

  /** Signs the current user out and returns the page to its signed-out state. */
  async function handleSignOut() {
    setIsSigningOut(true);

    try {
      await signOut();
      router.refresh();
    } finally {
      setIsSigningOut(false);
    }
  }

  if (isCheckingSession) {
    return (
      <main className="min-h-dvh bg-[radial-gradient(circle_at_top,_rgba(245,158,11,0.18),_rgba(15,23,42,0.2)_30%,_#020817_100%)] px-6 py-10 text-slate-100">
        <div className="mx-auto max-w-[96rem] rounded-2xl border border-slate-800 bg-slate-900/80 p-8 text-sm text-slate-400 shadow-xl shadow-slate-950/40">
          <LoadingGif label="Loading home page" />
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-dvh bg-[radial-gradient(circle_at_top,_rgba(245,158,11,0.18),_rgba(15,23,42,0.2)_30%,_#020817_100%)] px-4 py-8 text-slate-100 sm:px-6 sm:py-10">
      <div className="mx-auto max-w-[96rem] space-y-16">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className="flex shrink-0 items-center">
              {/*
               * The wordmark is a transparent SVG, so it sits directly on the
               * header with no disc behind it. It is decorative here: the league
               * name beside it carries the same text for assistive technology.
               * The glow is baked into the artwork, so no CSS shadow is added.
               */}
              <Image
                src="/images/pkdl-logo.svg"
                alt=""
                width={794}
                height={248}
                loading="eager"
                unoptimized
                className="h-10 w-auto sm:h-12"
              />
            </span>
            <div>
              <p className="text-sm font-semibold text-white">
                Pokémon Draft League
              </p>
              <p className="text-xs text-slate-500">Draft. Build. Compete.</p>
            </div>
          </div>

          {isSignedIn && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={goToDashboard}
                className="rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-amber-400"
              >
                Go to dashboard
              </button>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                disabled={isSigningOut}
                className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSigningOut ? "Logging out..." : "Log out"}
              </button>
            </div>
          )}
        </header>

        <section className="grid gap-10 lg:grid-cols-[1.15fr_0.85fr] lg:items-start">
          <div className="space-y-6">
            <p className="text-xs font-semibold uppercase tracking-[0.3em] text-amber-400">
              League management, built for trainers
            </p>
            <h1 className="max-w-2xl text-4xl font-bold tracking-tight text-white sm:text-5xl">
              Run your Pokémon league from the{" "}
              <span className="text-amber-400">first pick</span> to the{" "}
              <span className="text-amber-400">final crown</span>.
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-slate-300 sm:text-lg">
              Draft with your friends, manage rosters and token budgets, trade
              players, schedule matches, and crown a champion.
            </p>
          </div>

          <div id="auth" className="scroll-mt-6 lg:sticky lg:top-8">
            {isSignedIn ? (
              <div className="rounded-2xl border border-slate-700 bg-slate-900/90 p-6 shadow-2xl shadow-slate-950/60 backdrop-blur-sm sm:p-8">
                <p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-400">
                  You are signed in
                </p>
                <h2 className="mt-3 text-2xl font-bold text-white sm:text-3xl">
                  Welcome back
                  {signedInLabel ? `, ${signedInLabel}` : ""}.
                </h2>
                <p className="mt-2 text-sm text-slate-400">
                  Your session is active. Use the dashboard button above to pick
                  up with your league.
                </p>
              </div>
            ) : (
              <AuthForm
                mode={authMode}
                onModeChange={setAuthMode}
                redirectTo={redirectAfterSignIn}
              />
            )}
          </div>
        </section>

        <section aria-labelledby="features-heading" className="space-y-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.25em] text-amber-400">
              What is inside
            </p>
            <h2
              id="features-heading"
              className="mt-2 text-2xl font-bold text-white sm:text-3xl"
            >
              Everything your league needs.
            </h2>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((feature) => (
              <article
                key={feature.title}
                className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 transition hover:-translate-y-0.5 hover:border-slate-700 hover:bg-slate-900"
              >
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-base font-semibold text-white">
                    {feature.title}
                  </h3>
                  <span
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-lg ${feature.tone}`}
                    aria-hidden="true"
                  >
                    {feature.icon}
                  </span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">
                  {feature.description}
                </p>
              </article>
            ))}
          </div>
        </section>

        <section
          aria-labelledby="how-heading"
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 sm:p-8"
        >
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.25em] text-amber-400">
              How it works
            </p>
            <h2
              id="how-heading"
              className="mt-2 text-2xl font-bold text-white sm:text-3xl"
            >
              From league setup to championship night.
            </h2>
          </div>

          <ol className="mt-8 grid gap-6 md:grid-cols-3">
            {STEPS.map((step, index) => (
              <li key={step.title} className="flex gap-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-700 bg-slate-950 text-sm font-bold text-amber-300">
                  {index + 1}
                </span>
                <div>
                  <h3 className="text-base font-semibold text-white">
                    {step.title}
                  </h3>
                  <p className="mt-1 text-sm leading-relaxed text-slate-400">
                    {step.description}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <footer className="space-y-2 border-t border-slate-800 pt-6 text-center text-xs text-slate-500">
          <p>Pokémon Draft League — draft, trade, schedule, and crown a champion.</p>
          <p className="mx-auto max-w-2xl leading-relaxed">
            Pokémon Draft League is a fan-made tool and is not affiliated with
            Nintendo, Game Freak or The Pokémon Company. Pokémon names and
            sprites are property of their respective owners.
          </p>
          <p>
            <Link
              href="/privacy"
              className="font-medium text-slate-400 underline-offset-4 transition hover:text-amber-300 hover:underline"
            >
              Privacy Policy
            </Link>
          </p>
        </footer>
      </div>
    </main>
  );
}
