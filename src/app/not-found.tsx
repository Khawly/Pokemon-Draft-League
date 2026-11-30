/*
 * App-level 404 shown when a URL does not match a route.
 *
 * Rendered inside the root layout, so the navigation chrome stays available and
 * a mistyped link is a dead end with a way back rather than a blank default page.
 */
import Link from "next/link";

/**
 * Renders the not-found page.
 *
 * @returns The 404 panel.
 */
export default function NotFound() {
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-16">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-lg shadow-slate-950/30">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-300">
          404
        </p>
        <h1 className="mt-1 text-xl font-bold text-white">Page not found</h1>
        <p className="mt-2 text-sm text-slate-400">
          That page does not exist, or it belonged to a league you no longer have
          access to.
        </p>
        <Link
          href="/dashboard"
          className="mt-5 inline-block rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-400"
        >
          Go to the dashboard
        </Link>
      </div>
    </main>
  );
}
