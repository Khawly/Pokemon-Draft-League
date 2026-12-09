/*
 * Targeted realtime invalidation for the Pokemon Draft League.
 *
 * Realtime here is a "this data is stale now" signal, never a data source. An
 * event carries no usable payload for this app's pages: the schedule page renders
 * a week, several derived matchup states, and availability projections, none of
 * which a single row change describes. So an event only marks the data dirty and
 * triggers the same scoped refetch the page already runs on mount, which keeps one
 * code path for loading instead of two that have to agree.
 *
 * Two properties make that safe:
 *
 *   Coalescing. A single logical change can write many rows. Settling a week
 *   updates every match in it, and a week has as many matches as it has players
 *   divided by two. Events are therefore collected and flushed once after a short
 *   quiet period, so a burst of writes costs exactly one refetch.
 *
 *   Pausing. A refetch replaces the page's data, which can move the user off the
 *   matchup they are looking at and throw away a half-filled form. A caller can
 *   suspend invalidation while it is mid-interaction; the pending signal is
 *   remembered and applied when the caller resumes, so the update is deferred
 *   rather than lost.
 *
 * Only the tables a member can notice changing are published; see
 * supabase/migrations/20261029_realtime_publication.sql.
 */
"use client";

import { useEffect, useRef } from "react";
import { supabase } from "@/lib/supabase/client";

/**
 * Tables a page may ask to watch.
 *
 * `trades` joins the three from the original publication because a trade is the one
 * thing after the draft that changes under a member while they are looking at it:
 * the whole page is a two-person negotiation. See
 * supabase/migrations/20261103_trade_workflow.sql for why the narrow-publication
 * rule in 20261029_realtime_publication.sql has an exception here.
 *
 * The draft tables let the draft page learn that a pick happened by event instead
 * of by polling. draft_picks is the one that matters for a pick: manual picks, bot
 * auto-picks and timeout resolutions all write to it, so one subscription covers
 * every way the draft can advance. seasons is watched separately because a pause
 * or resume only stamps the season row; without it, other members kept a running
 * clock until the next poll. See
 * supabase/migrations/20261109_proposals_league_id_and_draft_realtime.sql and
 * 20261225_draft_pause_realtime_and_pick_guard.sql.
 */
type RealtimeTable =
  | "matches"
  | "notifications"
  | "match_scheduling_proposals"
  | "trades"
  | "draft_picks"
  | "draft_priority_lists"
  | "draft_round_settings"
  | "seasons";

/**
 * Tables with no `league_id` column, which therefore cannot be filtered by league.
 *
 * A subscription filter is only possible on a column the table actually has, and an
 * unfiltered subscription is only safe when row-level security already limits the
 * subscriber to their own rows.
 *
 * `match_scheduling_proposals` used to be in this set. It gained a denormalised
 * `league_id` in 20261109, so it is filtered like every other table now.
 *
 * `draft_round_settings` stays unfiltered: it is keyed by season and user, and its
 * policy is already per-user, so a subscriber can only ever be told about rows they
 * could read directly anyway.
 */
const TABLES_WITHOUT_LEAGUE_FILTER: ReadonlySet<RealtimeTable> = new Set([
  "draft_round_settings",
]);

import { refetchDelayMs, isDocumentHidden } from "@/lib/refetch-throttle";

/** One table to watch and what to do when it changes. */
type RealtimeWatcher = {
  table: RealtimeTable;
  /**
   * Called once per coalesced batch of changes to this table. A page uses this to
   * pick how much to re-read: a notification only moves a badge, while a match
   * changing invalidates the whole schedule.
   */
  onChange: () => void;
};

/** Options for {@link useRealtimeInvalidation}. */
export type RealtimeInvalidationOptions = {
  /** League whose rows to watch, or null to stay unsubscribed. */
  leagueId: string | null;
  watchers: RealtimeWatcher[];
  /**
   * Returns true to suspend refetching, e.g. while a form is open. A batch that
   * arrives while paused is remembered and replayed when the caller calls
   * {@link RealtimeInvalidation.flush}, so the update is deferred, not lost.
   */
  isPaused?: () => boolean;
  /**
   * Quiet period before a batch is flushed, in milliseconds. Long enough to merge
   * a multi-row write, short enough that a single change still feels immediate.
   */
  debounceMs?: number;
  /**
   * Minimum spacing between one batch being flushed and the next, in milliseconds.
   *
   * Bounds the cost of a sustained stream of writes. See {@link refetchDelayMs}: a
   * debounce alone refetches once per quiet window for as long as the writes keep coming,
   * so a burst that lasts an hour costs an hour of refetching. A page whose payload is
   * a dozen requests, open in a tab, is what filled the log drain.
   *
   * Raise it for a page where freshness is not urgent; the draft lowers it, because a
   * pick landing is the point of the page and a draft lasts minutes rather than days.
   */
  minIntervalMs?: number;
};

/** Default quiet period before a coalesced batch is flushed. */
const DEFAULT_DEBOUNCE_MS = 250;

/**
 * Fallback poll cadence when the Realtime channel is unavailable.
 *
 * Realtime is best-effort. If the socket is closed, errored, or times out, a
 * page that only listened for events would sit on stale data indefinitely. This
 * interval reuses the same coalesced invalidation path, so a broken channel
 * degrades to polling rather than to silence.
 */
const FALLBACK_POLL_MS = 30_000;

/**
 * Default minimum spacing between flushes, in milliseconds.
 *
 * Chosen against the payload a change costs rather than against how the update feels:
 * two seconds is five full refetches a minute from one tab even under a write stream that
 * never lets up, against the four a second a bare debounce allowed.
 */
const DEFAULT_MIN_INTERVAL_MS = 2_000;

/**
 * The handle a page gets back from {@link useRealtimeInvalidation}.
 */
export type RealtimeInvalidation = {
  /**
   * Applies an update that was deferred while paused. Safe to call at any time:
   * it does nothing unless a batch is actually waiting, so a page can call it
   * unconditionally when it finishes an interaction.
   */
  flush: () => void;
};

/**
 * Refetches when a watched table changes, coalescing bursts and deferring while
 * the caller is busy.
 *
 * A batch is also held back while the document is hidden, and applied when the tab is
 * shown again. The subscription stays open either way, so nothing is missed.
 *
 * @param options - The league, the tables to watch, and the callbacks to drive.
 * @returns A handle with `flush`, for applying deferred updates.
 */
export function useRealtimeInvalidation({
  leagueId,
  watchers,
  isPaused,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
}: RealtimeInvalidationOptions): RealtimeInvalidation {
  /*
   * Watchers are read through a ref so a new array identity on every render does
   * not tear down and rebuild the channel. Without this, inline arrow functions
   * would resubscribe constantly, which is wasteful and loses events in the gap.
   */
  const watchersRef = useRef(watchers);
  const isPausedRef = useRef(isPaused);

  useEffect(() => {
    watchersRef.current = watchers;
    isPausedRef.current = isPaused;
  }, [watchers, isPaused]);

  /*
   * Only the watched set, not the callbacks, decides the channel's identity. A
   * change to which tables are watched rebuilds; a change to a callback does not.
   */
  const tableKey = watchers.map((watcher) => watcher.table).sort().join(",");

  const flushRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!leagueId) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    let queued: Set<RealtimeTable> | null = null;
    let disposed = false;
    let lastAppliedAt: number | null = null;

    const deliver = () => {
      timer = null;

      if (disposed || !queued) {
        return;
      }

      /*
       * A hidden tab would spend the refetch on pixels nobody is looking at, and the
       * batch is still queued, so it is left to the visibility listener below. This is
       * the cheapest of the guards and the one that matters most overnight: a tab left
       * open on a desk was refetching the whole payload every two seconds indefinitely.
       */
      if (isDocumentHidden(document.visibilityState)) {
        return;
      }

      if (isPausedRef.current?.()) {
        // Remember it, and apply it when the caller calls flush().
        return;
      }

      const due = new Set(queued);
      queued = null;
      lastAppliedAt = Date.now();

      for (const watcher of watchersRef.current) {
        if (due.has(watcher.table)) {
          watcher.onChange();
        }
      }
    };

    const schedule = (table: RealtimeTable) => () => {
      if (disposed) {
        return;
      }

      if (!queued) {
        queued = new Set();
      }
      queued.add(table);

      // Already armed, or waiting on a tab that is not being looked at.
      if (timer || isDocumentHidden(document.visibilityState)) {
        return;
      }

      timer = setTimeout(
        deliver,
        refetchDelayMs(Date.now(), lastAppliedAt, debounceMs, minIntervalMs),
      );
    };

    /** Applies whatever arrived while the tab was hidden. */
    const onVisibilityChange = () => {
      if (disposed || !queued || timer || isDocumentHidden(document.visibilityState)) {
        return;
      }

      timer = setTimeout(deliver, debounceMs);
    };

    /*
     * When the socket is down, fall back to a slow poll through the same
     * coalescing queue. Starting/stopping is idempotent because a reconnect can
     * emit several status transitions.
     */
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;

    const stopFallback = () => {
      if (fallbackTimer) {
        clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
    };

    const startFallback = () => {
      if (disposed || fallbackTimer) {
        return;
      }

      fallbackTimer = setInterval(() => {
        if (disposed) {
          return;
        }

        for (const watcher of watchersRef.current) {
          schedule(watcher.table)();
        }
      }, FALLBACK_POLL_MS);
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    flushRef.current = () => {
      if (disposed) {
        return;
      }

      if (timer) {
        clearTimeout(timer);
      }

      deliver();
    };

    const channel = supabase.channel(`realtime:${tableKey}:${leagueId}`);

    for (const watcher of watchersRef.current) {
      const onChange = schedule(watcher.table);

      // Tables without a league column cannot be filtered. See
      // TABLES_WITHOUT_LEAGUE_FILTER for why each of these is still safe to
      // receive unfiltered.
      if (TABLES_WITHOUT_LEAGUE_FILTER.has(watcher.table)) {
        channel.on(
          "postgres_changes",
          { event: "*", schema: "public", table: watcher.table },
          onChange,
        );
        continue;
      }

      channel.on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: watcher.table,
          filter: `league_id=eq.${leagueId}`,
        },
        onChange,
      );
    }

    void channel.subscribe((status) => {
      if (disposed) {
        return;
      }

      if (status === "SUBSCRIBED") {
        stopFallback();
        return;
      }

      if (
        status === "CHANNEL_ERROR" ||
        status === "TIMED_OUT" ||
        status === "CLOSED"
      ) {
        startFallback();
      }
    });

    return () => {
      disposed = true;
      if (timer) {
        clearTimeout(timer);
      }
      stopFallback();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      void supabase.removeChannel(channel);
      flushRef.current = () => undefined;
    };
  }, [leagueId, tableKey, debounceMs, minIntervalMs]);

  return { flush: () => flushRef.current() };
}
