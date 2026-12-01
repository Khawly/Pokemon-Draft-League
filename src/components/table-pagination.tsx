/*
 * Shared table pagination controls for the Pokemon Draft League.
 *
 * The Pokémon tables can hold thousands of rows. Pages keep the rendered DOM
 * small without changing the data model: the caller slices its already-loaded
 * (and filtered/sorted) rows, then this component supplies the range label and
 * previous/next controls.
 */
"use client";

import type { RefObject } from "react";

/** Props for the {@link TablePagination} component. */
export interface TablePaginationProps {
  /** One-based current page. Values outside the valid range are clamped. */
  page: number;
  pageSize: number;
  total: number;
  /** Called with the requested one-based page. */
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  /** Page sizes offered by the selector. Defaults to 50 and 100. */
  pageSizeOptions?: number[];
  /**
   * Element to bring back into view after a page change. Pass the table wrapper
   * or its scroll container. When it is a scroll container, its own scroll
   * position is reset to the top as well.
   */
  scrollTargetRef?: RefObject<HTMLElement | null>;
}

/**
 * Renders the row range, page-size selector, and previous/next controls.
 *
 * @param props - {@link TablePaginationProps}
 * @returns The pagination bar, or null when there are no rows.
 */
export function TablePagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [50, 100],
  scrollTargetRef,
}: TablePaginationProps) {
  if (total === 0) {
    return null;
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(Math.max(page, 1), totalPages);
  const start = (currentPage - 1) * pageSize + 1;
  const end = Math.min(currentPage * pageSize, total);

  /**
   * Brings the table back to the top after a page change.
   *
   * A target can be the table's outer wrapper (the usual page scroll) or its
   * internal overflow container (the draft arena). In the second case the
   * container's own scrollTop has to be reset too; scrolling the window alone
   * leaves the table still showing its previous rows.
   */
  function scrollToTableTop() {
    const target = scrollTargetRef?.current;

    if (!target) {
      return;
    }

    if (target.scrollHeight > target.clientHeight) {
      target.scrollTo({ top: 0, behavior: "auto" });
    }

    if (typeof window === "undefined") {
      return;
    }

    const navHeight =
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(
          "--app-nav-height",
        ),
      ) || 0;
    const top =
      window.scrollY + target.getBoundingClientRect().top - navHeight - 8;

    window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }

  /** Changes page and returns the viewport to the table's top edge. */
  function goToPage(nextPage: number) {
    onPageChange(nextPage);
    scrollToTableTop();
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-3 text-sm text-slate-400 sm:flex-row sm:items-center sm:justify-between">
      <p>
        Showing{" "}
        <span className="font-medium text-slate-200">
          {start}-{end}
        </span>{" "}
        of <span className="font-medium text-slate-200">{total}</span>
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-xs">
          <span className="uppercase tracking-[0.12em] text-slate-500">
            Rows
          </span>
          <select
            value={pageSize}
            onChange={(event) => {
              const nextSize = Number(event.target.value);

              if (Number.isInteger(nextSize) && nextSize > 0) {
                onPageSizeChange(nextSize);
              }
            }}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-amber-400"
            aria-label="Rows per page"
          >
            {pageSizeOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={() => goToPage(currentPage - 1)}
          disabled={currentPage <= 1}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Previous
        </button>

        <span className="whitespace-nowrap text-xs text-slate-500">
          Page {currentPage} of {totalPages}
        </span>

        <button
          type="button"
          onClick={() => goToPage(currentPage + 1)}
          disabled={currentPage >= totalPages}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </div>
  );
}
