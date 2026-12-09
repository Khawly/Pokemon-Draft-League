/*
 * Root-layout error boundary.
 *
 * A render error in the root layout or template replaces the layout entirely,
 * so this page supplies its own document and inline styles. It reports through
 * the same client error endpoint as the segment boundary.
 */
"use client";

import { useEffect } from "react";

import { recoverFromChunkError } from "@/lib/chunk-recovery";
import { reportClientError } from "@/lib/report-client-error";

/**
 * Renders the last-resort fallback for a root-layout error.
 *
 * @param props.error - The error that escaped the segment boundary.
 * @param props.reset - Re-renders the root segment.
 * @returns A self-contained error document.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: unknown;
  reset: () => void;
}) {
  useEffect(() => {
    if (recoverFromChunkError(error)) return;
    console.error(error);
    reportClientError(error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "2rem",
          background: "#020817",
          color: "#e2e8f0",
          fontFamily:
            "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        }}
      >
        <main
          style={{
            width: "100%",
            maxWidth: "36rem",
            borderRadius: "1rem",
            border: "1px solid #1e293b",
            background: "#0f172a",
            padding: "2rem",
            boxShadow: "0 24px 60px rgba(2, 8, 23, 0.6)",
          }}
        >
          <h1 style={{ margin: 0, fontSize: "1.5rem", color: "#ffffff" }}>
            Something Went Wrong
          </h1>
          <p style={{ marginTop: "0.75rem", lineHeight: 1.6, color: "#fecdd3" }}>
            The app hit an unexpected error. Your league data is unchanged; try
            loading the page again.
          </p>
          <button
            type="button"
            onClick={reset}
            style={{
              marginTop: "1.25rem",
              borderRadius: "0.75rem",
              border: 0,
              background: "#f59e0b",
              color: "#020817",
              padding: "0.65rem 1rem",
              fontSize: "0.875rem",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
