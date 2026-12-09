/*
 * App-level error boundary.
 *
 * A thrown render error in a page segment lands here instead of the framework's
 * default fallback, so the member keeps the app chrome and gets a way back. The
 * root layout sits above this boundary and is unaffected.
 */
"use client";

import { useEffect } from "react";

import { recoverFromChunkError } from "@/lib/chunk-recovery";
import { reportClientError } from "@/lib/report-client-error";

/**
 * Renders the fallback for an unexpected render error.
 *
 * @param props.error - The error that was thrown.
 * @param props.retry - Re-fetches and re-renders the failed segment.
 * @returns The error panel.
 */
export default function AppError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    if (recoverFromChunkError(error)) return;
    console.error(error);
    reportClientError(error);
  }, [error]);

  return (
    <main className="mx-auto w-full max-w-xl px-4 py-16">
      <div className="rounded-2xl border border-rose-800 bg-rose-950/40 p-6 shadow-lg shadow-slate-950/30">
        <h1 className="text-xl font-bold text-white">Something Went Wrong</h1>
        <p className="mt-2 text-sm text-rose-200">
          This page could not be rendered. Your league data is unchanged; try
          loading the page again.
        </p>
        <button
          type="button"
          onClick={retry}
          className="mt-5 rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-400"
        >
          Try again
        </button>
      </div>
    </main>
  );
}
