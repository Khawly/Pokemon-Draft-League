/*
 * Live draft arena for the Pokemon Draft League.
 *
 * A single-page orchestration of the season's draft: the pick-order strip on
 * top, the draftable Pokemon pool table on the left (matching the pool page's
 * search/filter/sort/sprite experience), and the current user's per-round
 * priority list on the right. The draft engine lives in the database (the
 * draft_picks ledger plus the make_draft_pick / resolve_draft_timeout /
 * save_priority_list RPCs in @/lib/supabase/draft); this page polls that
 * state, computes the current turn and pick deadline, drives the countdown
 * timer and audio/visual notifications, asks the database to resolve expired
 * or zero-token turns, and issues the pick/priority actions.
 *
 * The page is split into a Suspense wrapper (to satisfy useSearchParams) and a
 * client content component that owns polling, the timer, and all mutations.
 *
 * Player names on the pick board render through MemberName, so each one carries
 * the colour that member chose in their own profile.
 */

/*
 * NOTE: This file was collapsed from an earlier multi-file draft-component
 * experiment. The repo convention (matching the pool and draftboard pages) is
 * a single self-contained client page, so all arena UI lives here instead of
 * under src/components/draft. Any stale files under that directory should be
 * removed; this page imports only from the shared draft data layer and pokeapi
 * helpers.
 */
"use client";

import Image from "next/image";
import {
  Suspense,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "next/navigation";
import { useConfirm } from "@/components/confirm-dialog";
import { useRealtimeInvalidation } from "@/lib/use-realtime-invalidation";
import { isDocumentHidden } from "@/lib/refetch-throttle";
import { TYPE_STYLES } from "@/lib/type-styles";
import { formatSeasonLabel } from "@/lib/supabase/seasons";
import {
  DraftGoods,
  DraftTeam,
  DraftPoolRow,
  DraftStatus,
  DraftPick,
  computeDraftSlice,
  getPickDeadlineMs,
  getTeamSalary,
  loadDraftData,
  loadDraftLiveData,
  resetDraft,
  resolveQuietHours,
  resolveDraftTimeout,
  savePriorityList,
  setDraftPaused,
  setPriorityRoundFlags,
  submitDraftPick,
  DraftPriorityEntry,
} from "@/lib/supabase/draft";
import { AbilityTooltip } from "@/components/ability-tooltip";
import { MemberName } from "@/components/member-name";
import { MemberAvatar } from "@/components/member-avatar";
import {
  getPokemonDetailsBySlug,
  getPokemonEntryBySlug,
  getSpriteUrl,
} from "@/lib/pokeapi";
import { useUserTimeZone } from "@/lib/user-timezone";
import {
  PageShell,
  PageShellCard,
  PageShellError,
  PageShellLoading,
} from "@/components/page-shell";
import { TablePagination } from "@/components/table-pagination";
import { getSelectedSeason } from "@/lib/season-selection";
import { Card } from "@/components/card";

/*
 * Small shared building blocks, mirroring the pool page's sprite/type/tier
 * conventions so the arena feels like the rest of the app.
 */

/**
 * Renders one draft-pool type filter chip.
 *
 * The chips sit flush against each other in a wrapping bar, so the selected
 * ring is inset: an offset ring would overlap the neighbouring chips.
 *
 * @param props.type - The type name, or null for the All chip.
 * @param props.count - How many Pokemon of the type remain in the pool.
 * @param props.onSelect - Selects this chip (or clears the filter for All).
 * @returns The filter chip button.
 */
function TypeFilterChip({
  type,
  count,
  selected,
  dimmed,
  onSelect,
}: {
  type: string | null;
  count?: number;
  selected: boolean;
  dimmed: boolean;
  onSelect: () => void;
}) {
  const label = type ? type.charAt(0).toUpperCase() + type.slice(1) : "All";

  return (
    <button
      type="button"
      onClick={onSelect}
      title={
        type
          ? `${count} ${type}-type Pokémon left in the pool`
          : "Show every type"
      }
      className={`min-w-0 rounded-full px-1.5 py-1 text-[11px] font-semibold transition sm:px-2.5 sm:text-xs ${
        type ? (TYPE_STYLES[type] ?? "bg-slate-700 text-slate-200") : ""
      } ${
        selected
          ? type
            ? "ring-2 ring-inset ring-amber-400"
            : "bg-amber-500/15 text-amber-300"
          : dimmed
            ? "opacity-50 hover:opacity-100"
            : type
              ? "hover:brightness-110"
              : "bg-slate-800 text-slate-400 hover:bg-slate-700"
      }`}
    >
      <span className="flex min-w-0 items-center justify-center gap-1 sm:gap-1.5">
        <span className="truncate">{label}</span>
        {type && (
          /*
           * Remaining count for the type. Dimmed to 0 once the type is
           * exhausted, so a chip reads as spent rather than as data the page
           * forgot to load.
           */
          <span
            className={`shrink-0 rounded-full bg-slate-900/70 px-1 text-[9px] font-bold tabular-nums sm:px-1.5 sm:text-[10px] ${
              count === 0 ? "text-slate-500" : "text-slate-300"
            }`}
          >
            {count}
          </span>
        )}
      </span>
    </button>
  );
}

/**
 * Renders a Pokemon sprite from the bundled sprite set, or a placeholder square
 * when the sprite id is unknown.
 *
 * @param props - Sprite id, alt text, and pixel size.
 * @returns The sprite image element.
 */
function Sprite({
  spriteId,
  name,
  size,
}: {
  /** Dex number (species) or 10001+ form id used to build the sprite URL. */
  spriteId: number;
  /** Alt text describing the sprite. */
  name: string;
  /** Square pixel dimensions. */
  size: number;
}) {
  if (spriteId <= 0) {
    return (
      <div
        style={{ width: size, height: size }}
        className="flex shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs text-slate-500"
      >
        ?
      </div>
    );
  }

  /*
   * Sprites are ~1 KB static files already served with a long cache header, so
   * Vercel's optimizer saves nothing worth its transformation quota. Serving
   * the originals keeps every sprite request out of /_next/image.
   */
  return (
    <Image
      src={getSpriteUrl(spriteId)}
      alt={name}
      width={size}
      height={size}
      unoptimized
      style={{ width: size, height: size }}
      className="shrink-0 object-contain"
    />
  );
}

/**
 * Formats a remaining-duration string ("m:ss") from a deadline and a wall
 * clock timestamp.
 *
 * @param deadline - The deadline timestamp (may be null when no timer runs).
 * @param now - The current timestamp.
 * @returns The countdown string, or null when no deadline exists.
 */
function formatCountdown(deadline: number | null, now: number): string | null {
  if (deadline == null) {
    return null;
  }
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}:${remainder.toString().padStart(2, "0")}`;
}

/**
 * Maps a season status to its header pill styles.
 */
const STATUS_STYLES: Record<string, string> = {
  draft_pending: "bg-slate-800 text-slate-300",
  draft_active: "bg-amber-500/15 text-amber-300",
  draft_complete: "bg-emerald-500/15 text-emerald-300",
  archived: "bg-slate-700 text-slate-400",
};

/** Human-readable season status labels. */
const STATUS_LABELS: Record<string, string> = {
  draft_pending: "Not started",
  draft_active: "Live",
  draft_complete: "Complete",
  archived: "Archived",
};

/*
 * Props shared by the arena panels. Each panel gets the loaded draft state and
 * a small slice of act-sheet actions it is allowed to trigger, plus the timer's
 * current wall-clock timestamp for countdown rendering.
 */

/** Actions the arena page passes down to the pool panel. */
type PoolActions = {
  /** Submits a draft pick (null pokemon = pass) for the on-clock team. */
  onPick: (pokemonId: string | null) => void;
  /** Opens the mobile round picker to pin a pool Pokemon to the priority list. */
  onAddToPriority: (pokemonId: string) => void;
};

/** Actions the arena page passes down to the priority panel. */
type PriorityActions = {
  /** Adds a pool Pokemon to a round of the current user's priority list. */
  onAddToRound: (pokemonId: string, roundNumber: number) => void;
  /** Moves an entry to an absolute position within a round via drag-and-drop. */
  onMoveEntry: (key: string, targetRound: number, targetIndex: number) => void;
  /** Requests a confirm dialog pick for a priority card (on your turn). */
  onPick: (pokemonId: string) => void;
  /** Sets the Auto-Pick / Skip-Pick flags for a round via the RPC. */
  onSetRoundFlags: (
    roundNumber: number,
    autoPick: boolean,
    skipPick: boolean,
  ) => void;
  /** Removes an entry dropped outside any round bucket. */
  onRemove: (key: string) => void;
  /** Removes every entry from the priority list. */
  onClear: () => void;
  /** Clears any list-level error shown by the panel. */
  onClearError: () => void;
};

/** Shared arena panel props for all three panels. */
type ArenaPanelProps = {
  goods: DraftGoods;
  now: number;
};

/*
 * The on-draft header: league/season identity, a draft timer showing the pick
 * time limit from draft settings (paused while the draft has not started), the
 * season status pill, and live round/pick info.
 */

/**
 * Formats a millisecond duration as "m:ss" without a live deadline.
 *
 * @param ms - The duration in milliseconds.
 * @returns The formatted duration string.
 */
function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}:${remainder.toString().padStart(2, "0")}`;
}

/**
 * Renders the draft timer pinned top-right of the arena header.
 *
 * The timer is seeded with the pick time limit configured in draft settings and
 * counts down while a pick is on the clock; it sits paused at the full limit
 * until the draft starts, turns red/urgent inside the final minute, and is
 * frozen once the draft completes.
 *
 * @param props.limitMinutes - Pick time limit from draft settings.
 * @param props.startedAt - When the current on-clock pick started (persisted).
 * @param props.pausedAt - When the owner paused the timer, or null when running.
 * @param props.now - Current wall-clock timestamp.
 * @returns The timer markup.
 */
function DraftTimer({
  limitMinutes,
  status,
  startedAt,
  pausedAt,
  now,
  quietActive = false,
}: {
  limitMinutes: number | null;
  status: DraftStatus | null;
  startedAt: string | null;
  pausedAt: string | null;
  now: number;
  /**
   * True while the league's quiet hours window is open, so the timer can present
   * itself as held rather than running down into an auto-pick that the server is
   * going to refuse anyway.
   */
  quietActive?: boolean;
}) {
  const limitMs =
    (limitMinutes && limitMinutes > 0 ? limitMinutes : 5) * 60_000;

  if (status === "draft_active" && startedAt) {
    const deadline = new Date(startedAt).getTime() + limitMs;

    if (pausedAt || quietActive) {
      /*
       * Frozen. Both a manual pause and an open quiet hours window stop the clock,
       * so the countdown is anchored to the start stamp and reads as the full pick
       * budget rather than draining to zero. That is also what the server settles
       * on: it parks draft_pick_started_at at the end of the window, which hands
       * the picker a fresh full pick when quiet hours lift.
       */
      const pausedAtMs = new Date(pausedAt ?? startedAt).getTime();
      return (
        <div className="flex items-center gap-3 rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-2.5">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
              {quietActive ? "Quiet Hours" : "Draft Timer"}
            </p>
            <p className="font-mono text-xl font-bold tabular-nums text-slate-100">
              {formatCountdown(deadline, pausedAtMs)}
            </p>
          </div>
          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-300">
            {quietActive ? "Held" : "Paused"}
          </span>
        </div>
      );
    }

    const remaining = Math.max(0, deadline - now);
    const urgent = remaining <= URGENT_THRESHOLD_MS;
    return (
      <div
        className={`flex items-center gap-3 rounded-xl border px-4 py-2.5 ${
          urgent
            ? "animate-pulse border-red-500/40 bg-red-500/10"
            : "border-slate-700 bg-slate-800/60"
        }`}
      >
        <div>
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
            Draft Timer
          </p>
          <p className="font-mono text-xl font-bold tabular-nums text-slate-100">
            {formatCountdown(deadline, now)}
          </p>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
            urgent
              ? "bg-red-500/15 text-red-300"
              : "bg-emerald-500/15 text-emerald-300"
          }`}
        >
          {urgent ? "Urgent" : "Running"}
        </span>
      </div>
    );
  }

  const finished = status === "draft_complete" || status === "archived";
  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-2.5">
      <div>
        <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
          Draft Timer
        </p>
        <p className="font-mono text-xl font-bold tabular-nums text-slate-100">
          {finished ? "0:00" : formatDuration(limitMs)}
        </p>
      </div>
      <span
        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
          finished
            ? "bg-slate-700 text-slate-300"
            : "bg-slate-700 text-amber-300"
        }`}
      >
        {finished ? "Complete" : "Paused"}
      </span>
    </div>
  );
}

/**
 * Renders the arena header with league identity, the draft timer, status, and
 * quiet hours.
 *
 * @param props - {@link ArenaPanelProps}
 * @returns The header markup.
 */
function DraftHeader({
  goods,
  now,
  isOwner = false,
  onReset,
  resetting = false,
  onTogglePause,
  pausing = false,
}: ArenaPanelProps & {
  /** Whether the signed-in user owns the league (enables the reset action). */
  isOwner?: boolean;
  /** Invoked when the owner confirms a draft reset. */
  onReset?: () => void;
  /** True while the reset RPC is in flight. */
  resetting?: boolean;
  /** Invoked when the owner toggles the Pause/Play timer control. */
  onTogglePause?: () => void;
  /** True while the pause/resume RPC is in flight. */
  pausing?: boolean;
}) {
  const season = goods.season;
  const status = season?.status ?? "draft_pending";
  const isPaused = season?.draft_paused_at != null;
  const canTogglePause =
    !!isOwner && status === "draft_active" && !!onTogglePause;

  /*
   * The quiet hours window, rendered in the reader's own zone rather than the zone
   * the league stores it in. Both are true at once and mean different things: the
   * stored zone is what the server decides the window in, and this label is so each
   * member reads the same window in the clock they actually keep.
   */
  const timeZone = useUserTimeZone();
  const quietHours = resolveQuietHours(goods, timeZone, new Date(now));

  return (
    <header className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-xl sm:p-6 shadow-slate-950/30">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Draft</h1>
          <p className="mt-1 text-sm text-slate-400">
            {goods.league.name}
            {" · "}
            {formatSeasonLabel(goods.season)}
            {" · "}
            {goods.settings?.total_rounds ?? "—"} rounds
            {goods.settings?.draft_format === "snake"
              ? " · Snake"
              : goods.settings?.draft_format === "set"
                ? " · Set"
                : ""}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <DraftTimer
            limitMinutes={goods.settings?.pick_time_limit_minutes ?? null}
            status={status}
            startedAt={season?.draft_pick_started_at ?? null}
            pausedAt={season?.draft_paused_at ?? null}
            now={now}
            quietActive={quietHours.activeNow}
          />

          {canTogglePause && (
            <button
              type="button"
              onClick={onTogglePause}
              disabled={pausing}
              className="rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-2 text-sm font-medium text-slate-100 transition hover:bg-slate-700/60 disabled:cursor-not-allowed disabled:opacity-40"
              title={
                isPaused ? "Resume the draft timer" : "Pause the draft timer"
              }
            >
              {pausing ? "..." : isPaused ? "Play" : "Pause"}
            </button>
          )}

          <span
            className={`rounded-full px-3 py-1.5 text-sm font-semibold ${
              STATUS_STYLES[status] ?? STATUS_STYLES.draft_pending
            }`}
          >
            {STATUS_LABELS[status] ?? status}
          </span>

          {isOwner && onReset && season && (
            <button
              type="button"
              onClick={onReset}
              disabled={resetting || status === "draft_pending"}
              className="rounded-xl border border-red-800 bg-red-950/40 px-4 py-2 text-sm font-medium text-red-300 transition hover:bg-red-950/70 hover:text-red-200 disabled:cursor-not-allowed disabled:opacity-40"
              title="Return the draft to its pre-draft state, restoring each player's priority list"
            >
              {resetting ? "Resetting..." : "Reset Draft"}
            </button>
          )}
        </div>
      </div>

      {quietHours.enabled && quietHours.label && (
        <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-slate-800 pt-4 text-sm">
          {/*
            The window itself, in the reader's zone, plus a live marker when it
            is open right now. Shown whenever the league has quiet hours
            switched on, not only while active: a member planning a pick needs to
            know when the timer will be held, which is the one thing they cannot
            infer from a countdown that is currently running.
          */}
          <span
            className={
              quietHours.activeNow ? "text-amber-300" : "text-slate-400"
            }
            title={
              quietHours.zone
                ? `Set by the league in ${quietHours.zone}`
                : undefined
            }
          >
            Quiet hours {quietHours.label}
            {quietHours.activeNow ? " · active now" : ""}
          </span>
        </div>
      )}
    </header>
  );
}

/*
 * The pick board: one card per player (in draft order), showing that player's
 * Pokemon card for each round once a pick lands, so the board shows the season's
 * picks at a glance. The on-clock player and current round are highlighted.
 *
 * The player cards themselves can be arranged in a row (side by side, as they
 * have always been) or in a column (one full-width card per row); see
 * {@link PickBoardLayout} for why both exist.
 */

/** How the draft board is presented. */
type PickBoardLayout = "column" | "row" | "table";

/** LocalStorage key persisting the member's preferred pick board layout. */
const PICK_BOARD_LAYOUT_STORAGE_KEY = "pokemon-draft-league:draft-board-layout";

/**
 * The board views offered by the header toggle, in the order they appear.
 *
 * Declared as data so the render has no per-view special cases, matching how the
 * pool panel builds its own tab strip.
 */
const PICK_BOARD_LAYOUT_OPTIONS = [
  {
    key: "column",
    label: "Column",
    title: "One player card per row, full panel width",
  },
  {
    key: "row",
    label: "Row",
    title: "Player cards side by side in a row",
  },
  {
    key: "table",
    label: "Table",
    title: "One row per player, one column per round",
  },
] as const satisfies ReadonlyArray<{
  key: PickBoardLayout;
  label: string;
  title: string;
}>;

/**
 * Reads the stored pick board layout.
 *
 * Defaults to the row layout, which is the denser of the card views and the one
 * the board opens on. An explicit choice is still honored, so a member who has
 * switched view keeps it. Anything unrecognized or unreadable falls back to the
 * default, so a private-mode browser or a stale key cannot leave the board
 * unrenderable.
 *
 * @returns The stored layout, or `"row"` when none is stored.
 */
function getStoredPickBoardLayout(): PickBoardLayout {
  if (typeof window === "undefined") {
    return "row";
  }

  try {
    const stored = window.localStorage.getItem(PICK_BOARD_LAYOUT_STORAGE_KEY);
    return stored === "column" || stored === "row" || stored === "table"
      ? stored
      : "row";
  } catch {
    return "row";
  }
}

/**
 * Persists the pick board layout so the board opens the way it was left.
 *
 * @param layout - The layout to remember.
 */
function storePickBoardLayout(layout: PickBoardLayout) {
  try {
    window.localStorage.setItem(PICK_BOARD_LAYOUT_STORAGE_KEY, layout);
  } catch {
    // A failed write only costs the preference, never the layout itself.
  }
}

/**
 * Resolves the sprite id for a pick's Pokemon slug.
 *
 * Alternate forms carry a 10001+ sprite id of their own, so a pick like "raichu-alola"
 * must not fall back to the species dex number: that draws the base form, and for a form
 * whose dex number the old lookup did not know it drew nothing at all. This resolves
 * either kind through the catalog, which is the same path the pool rows use.
 *
 * @param pokemonId - The stored Pokemon slug, or null for a pass.
 * @returns The sprite id, or 0 when the slug is unknown.
 */
function spriteIdOf(pokemonId: string | null): number {
  if (!pokemonId) {
    return 0;
  }

  return getPokemonEntryBySlug(pokemonId)?.spriteId ?? 0;
}

/** One player, resolved for whichever board view is showing. */
type PickBoardRow = {
  /** The member's user id; stable across renders, so usable as a React key. */
  userId: string;
  /**
   * The player's name. A board names a person, so this reads their live display
   * name and only falls back to the draft-time team-name snapshot.
   */
  name: string;
  /**
   * The player's stored name colour, carried alongside the name so each board
   * view can render it in the colour they chose. Null leaves the name inheriting
   * its container's text colour.
   */
  nameColor: string | null;
  /** Draft position, or null when none has been assigned. */
  draftPosition: number | null;
  /** The player's avatar, or null when they have not set one. */
  avatarUrl: string | null;
  /**
   * The player's stored avatar initials, or null when they have not picked any,
   * in which case the shared derivation from their name is used instead.
   */
  avatarInitials: string | null;
  /** Whether this player is on the clock right now. */
  isOnClock: boolean;
  /** The round on the clock when it is this player's turn, else null. */
  currentRound: number | null;
  /** Budget remaining and total, or null when token costs are switched off. */
  salary: { remaining: number; budget: number } | null;
  /** This player's picks, keyed by round number. */
  picks: Map<number, DraftPick>;
  /** The player's team row, once the draft has mirrored one. */
  team: DraftTeam | null;
  /**
   * The overall draft pick number for one of this player's rounds.
   *
   * @param round - The round number to resolve.
   * @returns The overall pick position in the draft.
   */
  overallPickFor: (round: number) => number;
};

/**
 * Resolves the board's per-player state, shared by the card and table views.
 *
 * All three views describe the same league state, so draft order, the pick
 * lookup, the on-clock player, and the salary figures are derived once here
 * rather than re-derived per view, where they would drift apart.
 *
 * @param goods - The loaded draft state.
 * @returns One resolved row per player, in draft order.
 */
function usePickBoardRows(goods: DraftGoods): PickBoardRow[] {
  const slice = computeDraftSlice(goods);

  // "On clock" is a live-draft state, not a preview label. A pending season
  // still shows the draft order, but nobody is actually on the clock yet.
  const onClockOwnerUserId =
    goods.season?.status === "draft_active" && !slice.isOver
      ? (slice.currentTeam?.owner_user_id ?? null)
      : null;

  // Teams by owner so each player can show its drafted team name once the season
  // has started; players still resolve before start via their member row.
  const teamByOwner = useMemo(() => {
    const map = new Map<string, DraftTeam>();
    goods.teams.forEach((team) => {
      map.set(team.owner_user_id, team);
    });
    return map;
  }, [goods.teams]);

  // Order players by their own draft slot, falling back to join order.
  const ordered = useMemo(() => {
    const withPosition = goods.members.filter(
      (member) => member.draft_position !== null,
    );
    return (withPosition.length > 0 ? withPosition : goods.members).sort(
      (a, b) =>
        (a.draft_position ?? Number.MAX_SAFE_INTEGER) -
        (b.draft_position ?? Number.MAX_SAFE_INTEGER),
    );
  }, [goods.members]);

  // Group picks by owner once, so each row can take its own without every view
  // rebuilding the same index.
  const picksByOwner = useMemo(() => {
    const map = new Map<string, DraftPick[]>();
    goods.picks.forEach((pick) => {
      const existing = map.get(pick.owner_user_id);
      if (existing) {
        existing.push(pick);
      } else {
        map.set(pick.owner_user_id, [pick]);
      }
    });
    return map;
  }, [goods.picks]);

  // Overall pick number for a draft slot: snakes (reverse) every even round.
  const isSnake = (goods.settings?.draft_format ?? "snake") === "snake";
  const numPlayers = Math.max(ordered.length, 1);
  const costsEnabled = goods.settings?.enable_pokemon_costs === true;

  return useMemo(
    () =>
      ordered.map((member, index) => {
        const team = teamByOwner.get(member.user_id) ?? null;
        const slot = member.draft_position ?? index + 1;
        const isOnClock = onClockOwnerUserId === member.user_id;

        const picks = new Map<number, DraftPick>();
        (picksByOwner.get(member.user_id) ?? []).forEach((pick) => {
          picks.set(pick.round_number, pick);
        });

        return {
          userId: member.user_id,
          name: member.display_name ?? team?.team_name ?? "Unnamed player",
          nameColor: member.name_color ?? null,
          draftPosition: member.draft_position,
          avatarUrl: member.avatar_url,
          avatarInitials: member.avatar_initials ?? null,
          isOnClock,
          currentRound: isOnClock ? slice.roundNumber : null,
          salary: team && costsEnabled ? getTeamSalary(goods, team.id) : null,
          picks,
          team,
          overallPickFor: (round: number): number => {
            const pickInRound =
              isSnake && round % 2 === 0 ? numPlayers - slot + 1 : slot;
            return (round - 1) * numPlayers + pickInRound;
          },
        };
      }),
    [
      ordered,
      teamByOwner,
      picksByOwner,
      onClockOwnerUserId,
      slice.roundNumber,
      isSnake,
      numPlayers,
      costsEnabled,
      goods,
    ],
  );
}

/**
 * The pick board panel: owns the view toggle, carries the live round and pick
 * counters beside its heading, and renders the chosen view.
 *
 * Three views share one header and one set of resolved rows:
 *
 * - "row" (the default) puts the player cards side by side in a horizontally
 *   scrolling strip, each a narrow column with its picks stacked down it. That is
 *   the denser read: it compares players against each other, which is what you
 *   want mid-draft, and every round of every player is visible at once because the
 *   cards grow to fit rather than scrolling internally.
 * - "column" puts one full-width card per row instead, and lays that card's picks
 *   out along a single line. A wide card reads as a per-player season summary, but
 *   it pushes the last players below the fold, so it is the worse view for
 *   tracking who is on the clock.
 * - "table" drops the cards entirely for a grid of one row per player and one
 *   column per round, carrying only names and token budgets.
 *
 * The layout is read in a state initializer rather than an effect: the board only
 * mounts once `loadDraftData` has resolved on the client, so there is no
 * server-rendered markup for it to disagree with, and seeding it lazily avoids
 * the extra render an effect-seeded value would cost.
 *
 * @param props - {@link ArenaPanelProps}
 * @returns The pick board panel markup.
 */
function PickBoard({ goods }: ArenaPanelProps) {
  const [layout, setLayout] = useState<PickBoardLayout>(
    getStoredPickBoardLayout,
  );

  const slice = computeDraftSlice(goods);
  const totalRounds = goods.settings?.total_rounds ?? slice.totalRounds;
  const rounds = useMemo(
    () => Array.from({ length: totalRounds }, (_, index) => index + 1),
    [totalRounds],
  );

  const rows = usePickBoardRows(goods);
  const mine = rows.find((row) => row.userId === goods.currentUserId);

  const changeLayout = (next: PickBoardLayout) => {
    setLayout(next);
    storePickBoardLayout(next);
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl shadow-slate-950/30">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-[0.2em] text-slate-400">
            Draft Board
          </h2>
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-400">Round</span>
            <span className="font-semibold text-slate-100">
              {slice.isOver ? "—" : slice.roundNumber}
            </span>
            <span className="text-slate-600">/</span>
            <span className="text-slate-400">{slice.totalRounds}</span>
          </div>
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-400">Pick</span>
            <span className="font-semibold text-slate-100">
              {slice.isOver ? "—" : slice.pickInRound}
            </span>
            <span className="text-slate-600">/</span>
            <span className="text-slate-400">
              {goods.teams.length > 0 ? `${goods.teams.length}` : "—"}
            </span>
          </div>
          {slice.isSnakeReversal && !slice.isOver && (
            <span className="text-sm text-amber-400">Snake reversal</span>
          )}
          {goods.season?.status === "draft_complete" && (
            <span className="text-sm font-semibold text-emerald-300">
              Complete
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {PICK_BOARD_LAYOUT_OPTIONS.map((option) => (
            <button
              key={option.key}
              type="button"
              title={option.title}
              onClick={() => changeLayout(option.key)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                layout === option.key
                  ? "border-amber-400 bg-amber-500/10 text-amber-200"
                  : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-xl border border-slate-800 p-8 text-center text-sm text-slate-500">
          No players in this league yet.
        </div>
      ) : layout === "table" ? (
        <PickBoardTable rows={rows} rounds={rounds} />
      ) : (
        <PickBoardCards
          goods={goods}
          rows={rows}
          rounds={rounds}
          cardsInRow={layout === "row"}
        />
      )}
    </section>
  );
}

/**
 * Renders the pick board as one card per player, in draft order, with a cell per
 * round filling in as picks are made. Players come from the league roster so the
 * board renders before the draft starts.
 *
 * @param props.rows - Per-player rows from {@link usePickBoardRows}.
 * @param props.cardsInRow - Whether cards sit side by side or one per row.
 * @returns The player card markup.
 */
function PickBoardCards({
  goods,
  rows,
  rounds,
  cardsInRow,
}: {
  goods: DraftGoods;
  rows: PickBoardRow[];
  rounds: number[];
  cardsInRow: boolean;
}) {
  /*
   * Per-layout classes for a pick cell and the text inside it, held as data
   * because the row layout needs them in three places and the reasoning is worth
   * stating once.
   *
   * The row layout's cells are the full width of their player card rather than a
   * fixed one. A fixed-width cell had nowhere to go once it outgrew the card's
   * 13rem: the round label, sprite, species name, and the typing and tier chips
   * together need roughly 220px, so the cell either shrank and centered (leaving
   * a gap down the left of every card) or overflowed and got clipped mid-chip.
   * Filling the card removes the gap entirely and gives the content the whole
   * width, with the board's own horizontal scroll absorbing any excess.
   */
  const cellLayoutClasses = cardsInRow
    ? "flex h-[4.5rem] w-full items-center justify-start gap-2 overflow-hidden text-left"
    : "flex h-[9rem] w-48 shrink-0 flex-col items-center justify-center gap-1 overflow-hidden text-center";

  const pickTextBlockClasses = cardsInRow
    ? "min-w-0 flex-1 overflow-hidden"
    : "w-full overflow-hidden";

  const chipRowClasses = cardsInRow
    ? "mt-0.5 flex flex-nowrap items-center justify-start gap-1 overflow-hidden"
    : "mt-0.5 flex flex-nowrap items-center justify-center gap-1 overflow-hidden";

  // Index pool rows by pokemon slug so picked cards resolve the exact catalog
  // sprite id, typings, and tier the pool table uses (anniversary sprites etc.).
  const poolRowByPokemon = useMemo(() => {
    const map = new Map<string, DraftPoolRow>();
    goods.poolRows.forEach((row) => {
      map.set(row.pokemon_id, row);
    });
    return map;
  }, [goods.poolRows]);

  return (
    <div
      className={`pb-2 ${
        cardsInRow ? "flex gap-3 overflow-x-auto" : "flex flex-col gap-3"
      }`}
    >
      {rows.map((row, index) => {
        const { name, nameColor, salary, isOnClock, currentRound } = row;

        return (
          <div
            key={row.userId}
            className={`rounded-2xl border p-3 transition ${
              cardsInRow
                ? "min-w-[17rem] flex-1 shrink-0 sm:min-w-[18rem]"
                : "w-full"
            } ${
              isOnClock
                ? "border-amber-400 bg-amber-500/10 shadow-lg shadow-amber-500/10"
                : "border-slate-800 bg-slate-950/50"
            }`}
          >
            <div className="flex items-center gap-2">
              <MemberAvatar
                name={name}
                color={nameColor}
                avatarUrl={row.avatarUrl}
                initials={row.avatarInitials}
                size={36}
              />
              <div className="min-w-0 flex-1">
                <MemberName
                  name={name}
                  color={nameColor}
                  className="truncate text-sm font-semibold text-slate-100"
                />
                <p className="truncate text-[10px] uppercase tracking-wider text-slate-500">
                  Pick #{row.draftPosition ?? index + 1}
                </p>
                {salary && (
                  <p
                    className={`truncate font-mono text-xs font-semibold tabular-nums ${
                      salary.remaining < 0 ? "text-red-400" : "text-emerald-300"
                    }`}
                  >
                    {salary.remaining}/{salary.budget} tokens
                  </p>
                )}
              </div>
              {isOnClock && (
                <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[9px] font-bold uppercase text-amber-300">
                  On Clock
                </span>
              )}
            </div>

            {/*
                The picks for this player, one cell per round. The two layouts
                share one scroll container and only differ on its flex axis: a
                narrow card in the row layout stacks its picks down the card,
                while a full-width card in the column layout has room to lay them
                out along a single line instead. Swapping the axis rather than
                building a second renderer keeps the round numbering, the
                on-clock highlight, and the pick cell contents identical between
                them.

                The row layout is deliberately uncapped. It used to stop at
                22rem and scroll internally, which hid the later rounds behind a
                scrollbar even on a tall monitor; letting the card grow to fit its
                rounds means a player's whole draft is readable at once, and the
                page itself scrolls instead. The column layout keeps its
                horizontal scroll because a single line of many rounds overflows
                even a full-width card.
              */}
            <div
              className={`mt-3 pr-1 ${
                cardsInRow ? "space-y-1.5" : "flex gap-1.5 overflow-x-auto"
              }`}
            >
              {rounds.map((round) => {
                const pick = row.picks.get(round);
                const isCurrentSlot = currentRound === round;
                return (
                  <div
                    key={round}
                    className={`rounded-lg border px-2.5 py-1.5 transition ${
                      isCurrentSlot
                        ? "border-amber-400/70 bg-amber-500/10"
                        : pick
                          ? pick.is_pass
                            ? "border-slate-800 bg-slate-900/60"
                            : "border-slate-700 bg-slate-900"
                          : "border-slate-800/80 bg-slate-950/40"
                    } ${
                      /*
                       * Layout classes are chosen outright rather than
                       * appended, because both layouts would otherwise set
                       * align-items and gap, and Tailwind resolves same-group
                       * utilities by stylesheet order rather than by the order
                       * they appear in this string.
                       *
                       * Every cell is a fixed height so the rounds line up
                       * evenly down a card. They have to be: a picked cell
                       * carries a sprite, a name, and its typing chips, while a
                       * passed or not-yet-drafted cell carries a single line of
                       * text, so left to size themselves the rows came out at
                       * three different heights and the board read as a ragged
                       * list. Overflow is clipped rather than allowed to grow
                       * the cell, which is what would reintroduce the unevenness.
                       */
                      cellLayoutClasses
                    }`}
                  >
                    {/*
                     * The round label spells itself out in the column
                     * layout, which has the width for it, and stays
                     * abbreviated to "R1" in the row layout, where the cell
                     * shares a single line with the sprite, name, and chips
                     * and a full word would push them all out of view. The
                     * fixed gutter width belongs to the row layout only; the
                     * column cell is a stack, so the label spans it instead.
                     */}
                    <span
                      className={`shrink-0 text-[11px] font-bold uppercase tracking-wider text-slate-500 ${
                        cardsInRow ? "w-7" : "w-full"
                      }`}
                    >
                      {cardsInRow ? `R${round}` : `Round ${round}`}
                    </span>
                    {pick ? (
                      pick.is_pass ? (
                        <span className="text-xs font-medium text-slate-500">
                          Pass
                        </span>
                      ) : (
                        <>
                          <Sprite
                            spriteId={
                              pick.pokemon_id
                                ? (poolRowByPokemon.get(pick.pokemon_id)
                                    ?.spriteId ?? spriteIdOf(pick.pokemon_id))
                                : 0
                            }
                            name={pick.species_name ?? "Picked"}
                            size={56}
                          />
                          <div className={pickTextBlockClasses}>
                            <p className="truncate text-sm font-medium text-slate-100">
                              {pick.species_name}
                            </p>
                            <div className={chipRowClasses}>
                              {(
                                [
                                  poolRowByPokemon.get(pick.pokemon_id ?? "")
                                    ?.type_primary,
                                  poolRowByPokemon.get(pick.pokemon_id ?? "")
                                    ?.type_secondary,
                                ] as (string | null | undefined)[]
                              )
                                .filter(Boolean)
                                .map((type) => (
                                  <span
                                    key={type}
                                    className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                                      TYPE_STYLES[type ?? ""] ??
                                      "bg-slate-700 text-slate-200"
                                    }`}
                                  >
                                    {type}
                                  </span>
                                ))}
                              {pick.tier_value > 0 && (
                                <span className="rounded bg-slate-700 px-1.5 py-0.5 text-[11px] font-bold text-slate-200">
                                  T{pick.tier_value}
                                </span>
                              )}
                            </div>
                          </div>
                        </>
                      )
                    ) : (
                      <span className="text-xs font-medium text-slate-500">
                        Round {round} · Pick #{row.overallPickFor(round)}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Renders the pick board as a table: one row per player and one column per round.
 *
 * Deliberately text-only. The card views carry a sprite, the typing chips, and the
 * tier badge per pick, which is what you want while picking but is a lot of ink for
 * a grid this wide; the table exists to answer "who has what, and who has budget
 * left" at a glance, so a cell holds the species name and nothing else. Tokens
 * remaining is shown as a plain number, with the budget in the cell's tooltip for
 * when the absolute figure matters.
 *
 * The player column is sticky because the round count is wide enough that scrolling
 * right would otherwise lose track of whose row you are reading.
 *
 * @param props.rows - Per-player rows from {@link usePickBoardRows}.
 * @returns The pick board table markup.
 */
function PickBoardTable({
  rows,
  rounds,
}: {
  rows: PickBoardRow[];
  rounds: number[];
}) {
  return (
    <div className="overflow-x-auto pb-2">
      <table className="w-full text-left text-sm">
        <thead className="text-slate-400">
          <tr className="border-b border-slate-800">
            <th className="sticky left-0 z-10 bg-slate-900 px-3 py-2 font-medium">
              Player
            </th>
            <th
              className="px-3 py-2 text-left font-medium"
              title="Tokens remaining in this player's budget"
            >
              Tokens
            </th>
            {rounds.map((round) => (
              <th key={round} className="px-3 py-2 text-left font-medium">
                Round {round}
              </th>
            ))}
          </tr>
        </thead>

        <tbody>
          {rows.map((row) => (
            <tr
              key={row.userId}
              className={`border-b border-slate-800/80 transition ${
                row.isOnClock ? "bg-amber-500/10" : "hover:bg-slate-800/40"
              }`}
            >
              {/*
                Sticky cells need their own opaque background or the scrolled
                round columns show through them.
              */}
              <td className="sticky left-0 z-10 whitespace-nowrap bg-slate-900 px-3 py-2 font-medium text-slate-100">
                <MemberName name={row.name} color={row.nameColor} />
              </td>

              <td
                className={`whitespace-nowrap px-3 py-2 text-left font-mono text-xs tabular-nums ${
                  !row.salary
                    ? "text-slate-600"
                    : row.salary.remaining < 0
                      ? "text-red-400"
                      : "text-emerald-300"
                }`}
                title={
                  row.salary
                    ? `${row.salary.remaining} of ${row.salary.budget} tokens left`
                    : "Token costs are off for this league"
                }
              >
                {row.salary ? row.salary.remaining : "—"}
              </td>

              {rounds.map((round) => {
                const pick = row.picks.get(round);
                const isCurrentSlot = row.currentRound === round;

                return (
                  <td
                    key={round}
                    className={`max-w-[9rem] truncate px-3 py-2 ${
                      isCurrentSlot ? "bg-amber-500/10" : ""
                    }`}
                    title={
                      pick && !pick.is_pass
                        ? `R${round}: ${pick.species_name} (pick #${row.overallPickFor(round)})`
                        : undefined
                    }
                  >
                    {!pick ? (
                      <span className="text-slate-700">—</span>
                    ) : pick.is_pass ? (
                      <span className="text-slate-500">Pass</span>
                    ) : (
                      <span
                        className={
                          isCurrentSlot
                            ? "font-semibold text-amber-200"
                            : "text-slate-200"
                        }
                      >
                        {pick.species_name}
                      </span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/*
 * NOTE: sprites in the board derive their dex id from the pick's pokemon_id
 * slug via the shared catalog helper; see the pool page for the same pattern.
 */

/*
 * The pool panel: a searchable/filterable/sortable table of the draftable pool,
 * mirroring the pool page. Each row offers a single action: draft the Pokemon
 * when it is the current user's turn (respecting the salary budget), or add it
 * to a chosen round of the priority list otherwise.
 */

type SortKey =
  | "dex"
  | "tier"
  | "bst"
  | "generation"
  | "hp"
  | "attack"
  | "defense"
  | "specialAttack"
  | "specialDefense"
  | "speed";
type SortDir = "asc" | "desc";

/**
 * Renders the left pool panel: search box, type filter, sort controls, and the
 * draftable Pokemon table.
 *
 * Memoized because the arena clock ticks every second and this panel has no
 * countdown of its own. Leaving `now` out of its props and keeping the action
 * object stable means the full pool table only re-renders when the draft state
 * or the pick handler actually changes, not once a second during a live draft.
 *
 * On touch devices a tap doubles as the drag-and-drop gesture: a pickable row
 * still opens the draft confirmation, while every other available row opens the
 * round picker that pins it to the priority list.
 *
 * @param props - {@link DraftGoods} plus the {@link PoolActions} it may trigger.
 * @returns The pool panel markup.
 */
const PoolPanel = memo(function PoolPanel({
  goods,
  actions,
  isTouch,
}: {
  goods: DraftGoods;
  actions: PoolActions;
  isTouch: boolean;
}) {
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>("tier");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [tab, setTab] = useState<"table" | "tiers">("table");
  /*
   * Table-tab paging only. The whole draftable pool stays loaded: search, type
   * chips, pick validation and drag-to-priority all read the full set, so
   * paging limits rendering rather than state. That matters here because the
   * arena clock re-renders this panel every second during a live draft.
   */
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  /** Table scroll container reset when pagination changes pages. */
  const poolTableRef = useRef<HTMLDivElement | null>(null);

  /*
   * The type filter chips, each labelled with how many Pokemon of that type are
   * still unclaimed in the pool.
   *
   * A dual-type Pokemon counts toward both of its types, which is the same rule
   * the filter itself matches on (a row passes when either its primary or
   * secondary type equals the selected type), so the number on a chip always
   * equals the number of rows that chip would show. Drafted Pokemon are
   * subtracted from the pool total, so each chip counts down as the draft runs.
   * That needs no local bookkeeping: goods.picks is the whole season's ledger
   * and is refreshed on the draft poll interval and by realtime invalidation.
   *
   * Types whose count reaches zero stay on the bar rather than disappearing, so
   * an exhausted type reads as a 0 instead of the chip vanishing mid-draft.
   */
  const typeOptions = useMemo(() => {
    const counts = new Map<string, number>();
    const add = (type: string | null, delta: number) => {
      if (!type) {
        return;
      }
      counts.set(type, (counts.get(type) ?? 0) + delta);
    };

    goods.poolRows.forEach((row) => {
      add(row.type_primary, 1);
      add(row.type_secondary, 1);
    });

    const poolByPokemon = new Map(
      goods.poolRows.map((row) => [row.pokemon_id, row]),
    );
    goods.picks.forEach((pick) => {
      const row = pick.pokemon_id ? poolByPokemon.get(pick.pokemon_id) : null;
      if (!row) {
        return;
      }
      add(row.type_primary, -1);
      add(row.type_secondary, -1);
    });

    return [...counts.entries()]
      .map(([type, count]) => ({ type, count: Math.max(0, count) }))
      .sort((a, b) => a.type.localeCompare(b.type));
  }, [goods.poolRows, goods.picks]);

  const picked = useMemo(
    () => new Set(goods.picks.map((pick) => pick.pokemon_id)),
    [goods.picks],
  );
  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return goods.poolRows.filter((row) => {
      if (q && !row.species_name.toLowerCase().includes(q)) return false;
      if (
        typeFilter &&
        ![row.type_primary, row.type_secondary].includes(typeFilter)
      )
        return false;
      return true;
    });
  }, [goods.poolRows, query, typeFilter]);

  const rows = useMemo(() => {
    const dir = sortDir === "asc" ? 1 : -1;
    return [...filteredRows].sort((a, b) => {
      if (sortKey === "dex") return (a.dex - b.dex) * dir;
      if (sortKey === "tier") {
        const tierDelta = (a.tier_value - b.tier_value) * dir;
        if (tierDelta !== 0) return tierDelta;
        return (b.bst ?? 0) - (a.bst ?? 0);
      }
      if (sortKey === "bst") return ((a.bst ?? 0) - (b.bst ?? 0)) * dir;
      if (
        sortKey === "hp" ||
        sortKey === "attack" ||
        sortKey === "defense" ||
        sortKey === "specialAttack" ||
        sortKey === "specialDefense" ||
        sortKey === "speed"
      ) {
        const aStat =
          getPokemonDetailsBySlug(a.pokemon_id)?.stats?.[sortKey] ?? -1;
        const bStat =
          getPokemonDetailsBySlug(b.pokemon_id)?.stats?.[sortKey] ?? -1;
        return (aStat - bStat) * dir;
      }
      return (a.generation ?? "").localeCompare(b.generation ?? "") * dir;
    });
  }, [filteredRows, sortKey, sortDir]);

  /*
   * Clamp rather than store the page: changing a filter can leave the member on
   * a page past the end. Deriving the visible page from the sorted row count
   * keeps the slice valid on the same render.
   */
  const tablePageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const tablePage = Math.min(page, tablePageCount);
  const tableRows = useMemo(
    () => rows.slice((tablePage - 1) * pageSize, tablePage * pageSize),
    [rows, tablePage, pageSize],
  );

  /**
   * Switches the rows-per-page setting and returns to the first page, so the
   * member is never left on a page number that the larger/smaller size removed.
   *
   * @param nextPageSize - The newly selected page size.
   */
  function handlePageSizeChange(nextPageSize: number) {
    setPageSize(nextPageSize);
    setPage(1);
  }

  // Groups the filtered rows into tier buckets (descending, unranked last) for
  // the Tier List tab, mirroring the draft pool page's tier list layout.
  const groupedByTier = useMemo(() => {
    const groups = new Map<number, DraftPoolRow[]>();
    filteredRows.forEach((row) => {
      const list = groups.get(row.tier_value) ?? [];
      list.push(row);
      groups.set(row.tier_value, list);
    });
    const tiers = [...groups.keys()].sort((a, b) =>
      a === 0 ? 1 : b === 0 ? -1 : b - a,
    );
    return tiers.map((tier) => ({
      tier,
      label: tier === 0 ? "0" : `Tier ${tier}`,
      rows: groups.get(tier) ?? [],
    }));
  }, [filteredRows]);

  const mySalary = goods.myTeamId ? getTeamSalary(goods, goods.myTeamId) : null;
  // Set briefly true after a row drag ends, so a synthetic click after a drop
  // into the priority panel is not treated as a pick click.
  const rowDragEndedRecentlyRef = useRef(false);

  function toggleSort(key: SortKey) {
    setPage(1);
    if (sortKey === key) {
      setSortDir((dir) => (dir === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      // A newly selected column opens highest-first, so the best values are
      // visible without needing a second click.
      setSortDir("desc");
    }
  }

  // Whether this row can be drafted right now (must be the user's turn in a
  // live, unpaused draft, the Pokemon still in the pool, and affordable under
  // the salary budget). Shared by the table rows and the tier list cards. A
  // pending season is a preview of the order, so it must not make rows
  // pickable, and a paused draft keeps the pool browsable but not selectable.
  function canPickRow(row: DraftPoolRow): boolean {
    const isTaken = picked.has(row.pokemon_id);
    if (isTaken || goods.userRole === null) return false;
    if (goods.season?.status !== "draft_active") return false;
    if (goods.season?.draft_paused_at != null) return false;
    if (!sliceOf(goods).isMyTurn) return false;
    return (
      mySalary?.remaining != null &&
      (mySalary.remaining >= row.tier_value ||
        !goods.settings?.enable_pokemon_costs)
    );
  }

  // Clicking a row/card while not freshly dragging requests a pick (the arena
  // validates turn/salary/picked state before showing the confirmation dialog).
  // On touch devices the same tap adds an available Pokemon to the priority
  // list instead, since there is no drag gesture to do it with; picked Pokemon
  // stay inert because they can no longer be added meaningfully.
  function handleRowClick(row: DraftPoolRow) {
    if (rowDragEndedRecentlyRef.current) return;
    if (canPickRow(row)) {
      actions.onPick(row.pokemon_id);
      return;
    }
    if (isTouch && !picked.has(row.pokemon_id)) {
      actions.onAddToPriority(row.pokemon_id);
    }
  }

  // Seeds the drag payload so a pool row can be dropped into a priority round.
  // Picked Pokemon are still draggable (a no-op drop) since the row stays
  // visible for reference.
  function handlePoolDragStart(
    event: React.DragEvent<HTMLElement>,
    pokemonId: string,
  ) {
    event.dataTransfer.setData(DND_POKEMON, pokemonId);
    // copyMove so the target can pick either a copy (add) or move (reorder)
    // drop effect without the browser invalidating the drop.
    event.dataTransfer.effectAllowed = "copyMove";
  }

  return (
    <section className="flex w-full min-h-0 min-w-0 flex-col rounded-2xl border border-slate-800 bg-slate-900/80 shadow-xl shadow-slate-950/30">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-800 p-4">
        <div className="flex shrink-0 items-center gap-2 text-sm">
          {(
            [
              { key: "table", label: "Table" },
              { key: "tiers", label: "Tiers" },
            ] as const
          ).map((tabItem) => (
            <button
              key={tabItem.key}
              type="button"
              onClick={() => setTab(tabItem.key)}
              className={`rounded-xl border px-4 py-2 font-medium transition ${
                tab === tabItem.key
                  ? "border-amber-400 bg-amber-500/10 text-amber-200"
                  : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600"
              }`}
            >
              {tabItem.label}
            </button>
          ))}
        </div>

        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(1);
          }}
          placeholder="Enter Pokemon Name"
          aria-label="Search the draft pool"
          className="w-56 shrink-0 rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-amber-400"
        />
        {/*
         * One wrapping row of intrinsically sized chips with no gaps: the bar
         * packs as many filters per line as the width allows, so it needs the
         * fewest rows possible without scrolling sideways.
         */}
        <div className="flex w-full flex-wrap items-center gap-0 sm:w-auto sm:min-w-0 sm:flex-1">
          <TypeFilterChip
            type={null}
            selected={typeFilter == null}
            dimmed={false}
            onSelect={() => {
              setTypeFilter(null);
              setPage(1);
            }}
          />
          {typeOptions.map(({ type, count }) => (
            <TypeFilterChip
              key={type}
              type={type}
              count={count}
              selected={typeFilter === type}
              dimmed={typeFilter != null && typeFilter !== type}
              onSelect={() => {
                setTypeFilter((current) => (current === type ? null : type));
                setPage(1);
              }}
            />
          ))}
        </div>
      </div>

      {tab === "table" && (
        <div
          ref={poolTableRef}
          className="min-h-0 w-full min-w-0 flex-1 overflow-auto"
        >
          <table className="w-full divide-y divide-slate-800 text-center text-sm">
            <thead className="sticky top-0 z-10 bg-slate-900 text-slate-400">
              <tr>
                <th className="px-4 py-3 text-center">
                  <button
                    type="button"
                    onClick={() => toggleSort("tier")}
                    className={`inline-flex items-center gap-1 font-semibold ${
                      sortKey === "tier" ? "text-amber-300" : ""
                    }`}
                  >
                    Tier {sortKey === "tier" && (sortDir === "asc" ? "▲" : "▼")}
                  </button>
                </th>
                <th className="px-4 py-3 text-left font-semibold">Pokémon</th>
                <th className="px-4 py-3 text-center font-semibold">Type</th>
                <th className="px-4 py-3 text-center font-semibold">
                  Abilities
                </th>
                <th className="px-2 py-3 text-center">
                  <button
                    type="button"
                    onClick={() => toggleSort("bst")}
                    className={`inline-flex items-center gap-1 font-semibold ${
                      sortKey === "bst" ? "text-amber-300" : ""
                    }`}
                  >
                    BST {sortKey === "bst" && (sortDir === "asc" ? "▲" : "▼")}
                  </button>
                </th>
                {(
                  [
                    { label: "HP", column: "hp" },
                    { label: "Atk", column: "attack" },
                    { label: "Def", column: "defense" },
                    { label: "SpA", column: "specialAttack" },
                    { label: "SpD", column: "specialDefense" },
                    { label: "Spe", column: "speed" },
                  ] as const
                ).map((stat) => (
                  <th key={stat.column} className="px-2 py-3 text-center">
                    <button
                      type="button"
                      onClick={() => toggleSort(stat.column as SortKey)}
                      className={`inline-flex items-center gap-1 font-semibold ${
                        sortKey === stat.column ? "text-amber-300" : ""
                      }`}
                    >
                      {stat.label}{" "}
                      {sortKey === stat.column &&
                        (sortDir === "asc" ? "▲" : "▼")}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80 bg-slate-950/40">
              {tableRows.map((row) => {
                const isTaken = picked.has(row.pokemon_id);
                const canPick = canPickRow(row);
                const details = getPokemonDetailsBySlug(row.pokemon_id);
                const stats = details?.stats ?? null;
                return (
                  <tr
                    key={row.pokemon_id}
                    draggable
                    onDragStart={(event) =>
                      handlePoolDragStart(event, row.pokemon_id)
                    }
                    onDragEnd={() => {
                      rowDragEndedRecentlyRef.current = true;
                      window.setTimeout(() => {
                        rowDragEndedRecentlyRef.current = false;
                      }, 350);
                    }}
                    onClick={() => handleRowClick(row)}
                    className={`${
                      isTaken
                        ? "opacity-45"
                        : canPick || isTouch
                          ? "cursor-pointer hover:bg-slate-800/50"
                          : "cursor-grab hover:bg-slate-800/50 active:cursor-grabbing"
                    }`}
                  >
                    <td className="px-4 py-2.5 text-slate-300">
                      {row.tier_value > 0 ? row.tier_value : "—"}
                    </td>
                    <td className="px-4 py-2.5 text-left">
                      <div className="flex items-center justify-start gap-3">
                        <Sprite
                          spriteId={row.spriteId}
                          name={row.species_name}
                          size={48}
                        />
                        <span className="font-medium text-slate-100">
                          {row.species_name}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap justify-center gap-1">
                        {[row.type_primary, row.type_secondary]
                          .filter(Boolean)
                          .map((type) => (
                            <span
                              key={type}
                              className={`rounded px-1.5 py-0.5 text-xs font-semibold ${
                                TYPE_STYLES[type ?? ""] ??
                                "bg-slate-700 text-slate-200"
                              }`}
                            >
                              {type}
                            </span>
                          ))}
                      </div>
                    </td>
                    <td className="max-w-[150px] px-2 py-2.5 text-slate-400">
                      {details && details.abilities.length > 0 ? (
                        <span className="flex flex-wrap items-center justify-center gap-1">
                          {details.abilities.map((ability) => (
                            <AbilityTooltip
                              key={ability.name}
                              slug={ability.name}
                            />
                          ))}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-2 py-2.5 whitespace-nowrap text-center tabular-nums text-slate-300">
                      {row.bst ?? "—"}
                    </td>
                    <td className="px-2 py-2.5 whitespace-nowrap text-center tabular-nums text-slate-300">
                      {stats?.hp ?? "—"}
                    </td>
                    <td className="px-2 py-2.5 whitespace-nowrap text-center tabular-nums text-slate-300">
                      {stats?.attack ?? "—"}
                    </td>
                    <td className="px-2 py-2.5 whitespace-nowrap text-center tabular-nums text-slate-300">
                      {stats?.defense ?? "—"}
                    </td>
                    <td className="px-2 py-2.5 whitespace-nowrap text-center tabular-nums text-slate-300">
                      {stats?.specialAttack ?? "—"}
                    </td>
                    <td className="px-2 py-2.5 whitespace-nowrap text-center tabular-nums text-slate-300">
                      {stats?.specialDefense ?? "—"}
                    </td>
                    <td className="px-2 py-2.5 whitespace-nowrap text-center tabular-nums text-slate-300">
                      {stats?.speed ?? "—"}
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td
                    colSpan={11}
                    className="px-4 py-10 text-center text-slate-500"
                  >
                    No Pokémon match your filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === "table" && (
        <div className="shrink-0 border-t border-slate-800 p-3">
          <TablePagination
            page={tablePage}
            pageSize={pageSize}
            total={rows.length}
            onPageChange={setPage}
            onPageSizeChange={handlePageSizeChange}
            scrollTargetRef={poolTableRef}
          />
        </div>
      )}

      {tab === "tiers" && (
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {groupedByTier.length === 0 ? (
            <Card className="p-8 text-center text-sm text-slate-400">
              No Pokémon match your filters.
            </Card>
          ) : (
            <div className="space-y-6">
              {groupedByTier.map((group) => (
                <section
                  key={group.tier}
                  className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5"
                >
                  <h2 className="mb-4 text-lg font-semibold text-white">
                    {group.label}
                    <span className="ml-2 text-sm font-normal text-slate-500">
                      {group.rows.length} Pokémon
                    </span>
                  </h2>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {group.rows.map((row) => {
                      const isTaken = picked.has(row.pokemon_id);
                      const canPick = canPickRow(row);
                      return (
                        <div
                          key={row.pokemon_id}
                          draggable
                          onDragStart={(event) =>
                            handlePoolDragStart(event, row.pokemon_id)
                          }
                          onDragEnd={() => {
                            rowDragEndedRecentlyRef.current = true;
                            window.setTimeout(() => {
                              rowDragEndedRecentlyRef.current = false;
                            }, 350);
                          }}
                          onClick={() => handleRowClick(row)}
                          className={`flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 transition ${
                            isTaken
                              ? "opacity-45"
                              : canPick || isTouch
                                ? "cursor-pointer hover:border-amber-500/60 hover:bg-slate-900"
                                : "cursor-grab hover:border-slate-600 hover:bg-slate-900 active:cursor-grabbing"
                          }`}
                        >
                          <Sprite
                            spriteId={row.spriteId}
                            name={row.species_name}
                            size={56}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-slate-100">
                              {row.species_name}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-1">
                              {[row.type_primary, row.type_secondary]
                                .filter(Boolean)
                                .map((type) => (
                                  <span
                                    key={type}
                                    className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                                      TYPE_STYLES[type ?? ""] ??
                                      "bg-slate-700 text-slate-200"
                                    }`}
                                  >
                                    {type}
                                  </span>
                                ))}
                            </div>
                          </div>
                          <span className="shrink-0 text-xs font-semibold text-slate-400">
                            {row.bst != null ? `${row.bst} BST` : ""}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-4 py-3 text-xs text-slate-400">
        <span>
          {rows.length} of {goods.poolRows.length} in the pool
        </span>
        {isTouch && (
          <span className="text-slate-500">
            Tap a Pokémon to add it to your priority list.
          </span>
        )}
        {goods.season?.status === "draft_active" &&
          sliceOf(goods).isMyTurn &&
          mySalary && (
            <span className="font-medium text-slate-300">
              Salary: {mySalary.remaining.toLocaleString()} remaining
            </span>
          )}
      </div>
    </section>
  );
});

/*
 * The pick confirmation dialog: shown when a user clicks a pool row or priority
 * card while on the clock, asking them to confirm the draft pick before the
 * RPC runs. It resolves the candidate from the pool so sprites, typing, tier,
 * and BST always render from the same dataset the table uses.
 */

/**
 * Renders the confirmation overlay for a pending draft pick.
 *
 * @param props - The selected pool row, confirm/cancel callbacks, and a busy flag.
 * @returns The modal markup.
 */
function PickConfirm({
  row,
  isSaving,
  onConfirm,
  onCancel,
}: {
  row: DraftPoolRow;
  isSaving: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl shadow-slate-950/60"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-white">Draft This Pokémon?</h2>
        <div className="mt-4 flex items-center gap-4 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
          {/*
            The form's own sprite id, not the species dex number: an alternate
            form such as raichu-alola carries a 10001+ id, and drawing row.dex
            would show the base form in the confirmation.
          */}
          <Sprite spriteId={row.spriteId} name={row.species_name} size={64} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-slate-100">
              {row.species_name}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {[row.type_primary, row.type_secondary]
                .filter(Boolean)
                .map((type) => (
                  <span
                    key={type}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      TYPE_STYLES[type ?? ""] ?? "bg-slate-700 text-slate-200"
                    }`}
                  >
                    {type}
                  </span>
                ))}
              {row.tier_value > 0 && (
                <span className="text-[10px] font-bold text-amber-300">
                  T{row.tier_value}
                </span>
              )}
            </div>
          </div>
          <div className="text-right">
            <p className="text-xs text-slate-500">BST</p>
            <p className="font-mono text-lg font-bold text-slate-100">
              {row.bst ?? "—"}
            </p>
          </div>
        </div>

        <div className="mt-5 flex items-center gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={isSaving}
            className="flex-1 rounded-xl border border-slate-700 px-4 py-2.5 text-sm font-bold text-slate-300 transition hover:bg-slate-800 disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isSaving}
            className="flex-1 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400 disabled:opacity-40"
          >
            {isSaving ? "Picking..." : "Confirm draft"}
          </button>
        </div>
      </div>
    </div>
  );
}

/*
 * The mobile round picker: the touch-device replacement for dragging a pool
 * Pokemon into a priority round. Tapping a pool row without a pick opens it,
 * and choosing a round pins the Pokemon there in one tap.
 */

/**
 * Renders the modal that asks which priority round a tapped pool Pokemon
 * should be added to.
 *
 * Rounds already holding the Pokemon are marked and disabled so a tap cannot
 * silently no-op, while every other round shows how many Pokemon it already
 * has. Selecting a round adds the Pokemon and closes the dialog.
 *
 * @param props - The tapped pool row, the draft's round count, per-round entry
 *   counts, rounds that already contain the Pokemon, and select/cancel callbacks.
 * @returns The round picker markup.
 */
function RoundPicker({
  row,
  totalRounds,
  roundCounts,
  existingRounds,
  onSelect,
  onCancel,
}: {
  row: DraftPoolRow;
  totalRounds: number;
  roundCounts: Map<number, number>;
  existingRounds: Set<number>;
  onSelect: (round: number) => void;
  onCancel: () => void;
}) {
  const rounds = Array.from({ length: totalRounds }, (_, index) => index + 1);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Add ${row.species_name} to a priority round`}
        className="max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl shadow-slate-950/60"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-white">Add to Priority List</h2>
        <p className="mt-1 text-sm text-slate-400">
          Choose the round to add this Pokémon to.
        </p>

        <div className="mt-4 flex items-center gap-4 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
          <Sprite spriteId={row.spriteId} name={row.species_name} size={56} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-slate-100">
              {row.species_name}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {[row.type_primary, row.type_secondary]
                .filter(Boolean)
                .map((type) => (
                  <span
                    key={type}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      TYPE_STYLES[type ?? ""] ?? "bg-slate-700 text-slate-200"
                    }`}
                  >
                    {type}
                  </span>
                ))}
              {row.tier_value > 0 && (
                <span className="text-[10px] font-bold text-amber-300">
                  T{row.tier_value}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="mt-4 grid max-h-64 grid-cols-3 gap-2 overflow-auto">
          {rounds.map((round) => {
            const added = existingRounds.has(round);
            const count = roundCounts.get(round) ?? 0;
            return (
              <button
                key={round}
                type="button"
                onClick={() => onSelect(round)}
                disabled={added}
                className={`rounded-xl border px-2 py-3 text-sm font-semibold transition ${
                  added
                    ? "cursor-default border-emerald-700/60 bg-emerald-950/40 text-emerald-300"
                    : "border-slate-700 bg-slate-950/60 text-slate-200 hover:border-amber-400 hover:bg-amber-500/10"
                }`}
              >
                <span className="block">Round {round}</span>
                <span
                  className={`mt-0.5 block text-[10px] font-normal ${
                    added ? "text-emerald-400" : "text-slate-500"
                  }`}
                >
                  {added ? "Added" : `${count} Pokémon`}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onCancel}
          className="mt-5 w-full rounded-xl border border-slate-700 px-4 py-2.5 text-sm font-bold text-slate-300 transition hover:bg-slate-800"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/*
 * The mobile priority-card editor: the touch replacement for dragging a card to
 * another round or out of the list. Tapping one of the user's cards when it is
 * not their turn opens it so the card can be moved or removed.
 */

/**
 * Renders the modal that moves a priority card to another round or removes it.
 *
 * Rounds that already hold the same Pokemon are marked and disabled so a card
 * cannot be duplicated into a round, matching the round picker used when adding
 * a Pokemon. The current round is marked as such and is not a move target.
 *
 * @param props - The card, the draft's round count, per-round counts, the rounds
 *   already holding the Pokemon, and move/remove/cancel callbacks.
 * @returns The priority-card editor markup.
 */
function PriorityCardEditor({
  entry,
  totalRounds,
  roundCounts,
  occupiedRounds,
  onMove,
  onRemove,
  onCancel,
}: {
  entry: DraftPriorityEntry;
  totalRounds: number;
  roundCounts: Map<number, number>;
  occupiedRounds: Set<number>;
  onMove: (round: number) => void;
  onRemove: () => void;
  onCancel: () => void;
}) {
  const rounds = Array.from({ length: totalRounds }, (_, index) => index + 1);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Edit ${entry.species_name} in your priority list`}
        className="max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl shadow-slate-950/60"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-white">Edit Priority</h2>
        <p className="mt-1 text-sm text-slate-400">
          Move this Pokémon to another round, or remove it from your list.
        </p>

        <div className="mt-4 flex items-center gap-4 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
          <Sprite spriteId={entry.spriteId} name={entry.species_name} size={48} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-slate-100">
              {entry.species_name}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {[entry.type_primary, entry.type_secondary]
                .filter(Boolean)
                .map((type) => (
                  <span
                    key={type}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      TYPE_STYLES[type ?? ""] ?? "bg-slate-700 text-slate-200"
                    }`}
                  >
                    {type}
                  </span>
                ))}
              {entry.tier_value > 0 && (
                <span className="text-[10px] font-bold text-amber-300">
                  T{entry.tier_value}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="mt-4 grid max-h-64 grid-cols-3 gap-2 overflow-auto">
          {rounds.map((round) => {
            const isCurrent = round === entry.round_number;
            const occupied = occupiedRounds.has(round);
            const count = roundCounts.get(round) ?? 0;
            return (
              <button
                key={round}
                type="button"
                onClick={() => onMove(round)}
                disabled={isCurrent || occupied}
                className={`rounded-xl border px-2 py-3 text-sm font-semibold transition ${
                  isCurrent
                    ? "cursor-default border-amber-700/60 bg-amber-950/40 text-amber-300"
                    : occupied
                      ? "cursor-default border-emerald-700/60 bg-emerald-950/40 text-emerald-300"
                      : "border-slate-700 bg-slate-950/60 text-slate-200 hover:border-amber-400 hover:bg-amber-500/10"
                }`}
              >
                <span className="block">Round {round}</span>
                <span
                  className={`mt-0.5 block text-[10px] font-normal ${
                    isCurrent
                      ? "text-amber-400"
                      : occupied
                        ? "text-emerald-400"
                        : "text-slate-500"
                  }`}
                >
                  {isCurrent
                    ? "Current"
                    : occupied
                      ? "Already listed"
                      : `${count} Pokémon`}
                </span>
              </button>
            );
          })}
        </div>

        <div className="mt-5 space-y-2">
          <button
            type="button"
            onClick={onRemove}
            className="w-full rounded-xl border border-red-800 bg-red-950/60 px-4 py-2.5 text-sm font-bold text-red-200 transition hover:bg-red-900/60"
          >
            Remove from List
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="w-full rounded-xl border border-slate-700 px-4 py-2.5 text-sm font-bold text-slate-300 transition hover:bg-slate-800"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/*
 * The priority panel: the current user's per-round priority listsestr. Circular
 * lists are stored by round_number; entries within a round are order-sensitive
 * (leftmost = highest priority). Reordering stays client-side until Save.
 */

/**
 * Computes the current-turn slice (cached per goods reference).
 *
 * @param goods - The loaded draft state.
 * @returns The derived {@link computeDraftSlice} result.
 */
function sliceOf(goods: DraftGoods) {
  return computeDraftSlice(goods);
}

/**
 * Renders the right priority panel: round buckets of the user's priority list.
 *
 * Cards are drag-and-drop surfaces: drag a pool Pokemon into any round to pin
 * it, drag a card within its round to reorder (topmost = highest priority),
 * drag a card to another round to move it, or drop a card on the panel's empty
 * space to remove it. Every change auto-saves to the user's account, and each
 * card shows the Pokemon's typing chips and tier.
 *
 * Touch devices have no drag gesture: a tap on a card opens the pick confirmation
 * on the member's turn, or the card editor (move or remove) at any other time,
 * and a tap on a pool row adds one (the pool panel opens the round picker).
 *
 * @param props - {@link ArenaPanelProps} plus {@link PriorityActions}.
 * @returns The priority panel markup.
 */
function PriorityPanel({
  goods,
  actions,
  entries,
  error,
  isSaving,
  isTouch,
  roundFlags,
}: ArenaPanelProps & {
  actions: PriorityActions;
  /** The current user's ordered priority entries. */
  entries: DraftPriorityEntry[];
  /** List-level error text, or null when none. */
  error: string | null;
  /** True while a save is in flight. */
  isSaving: boolean;
  /** True when the primary pointer is coarse, so a tap drops a card. */
  isTouch: boolean;
  /** Per-round Auto-Pick / Skip-Pick flag state (round number key). */
  roundFlags: Map<number, { autoPick: boolean; skipPick: boolean }>;
}) {
  const byRound = useMemo(() => {
    const map = new Map<number, DraftPriorityEntry[]>();
    entries.forEach((entry) => {
      const list = map.get(entry.round_number) ?? [];
      list.push(entry);
      map.set(entry.round_number, list);
    });
    return map;
  }, [entries]);

  const roundCounts = useMemo(() => {
    const counts = new Map<number, number>();
    byRound.forEach((list, round) => counts.set(round, list.length));
    return counts;
  }, [byRound]);

  const totalRounds = goods.settings?.total_rounds ?? 1;
  const rounds = Array.from({ length: totalRounds }, (_, index) => index + 1);
  // Highlights the round/card under the cursor while a drag passes over, and
  // tracks an in-flight priority drag so the panel can hint at drag-out delete.
  const [overRound, setOverRound] = useState<number | null>(null);
  const [overCard, setOverCard] = useState<string | null>(null);
  const [draggingEntry, setDraggingEntry] = useState<string | null>(null);
  // The card whose mobile editor is open, or null when none is.
  const [editingEntry, setEditingEntry] = useState<DraftPriorityEntry | null>(
    null,
  );
  // The panel's DOM node, so a card released outside its bounds can be removed.
  const panelRef = useRef<HTMLElement | null>(null);
  // Set briefly true after a drag ends so a synthetic click fired by the
  // browser right after a drop isn't mistaken for a pick click.
  const dragEndedRecentlyRef = useRef(false);

  function handleCardDragStart(
    event: React.DragEvent<HTMLLIElement>,
    key: string,
  ) {
    event.dataTransfer.setData(DND_ENTRY, key);
    event.dataTransfer.effectAllowed = "move";
    setDraggingEntry(key);
  }

  // Called after the browser has resolved the drop: inside the panel the round
  // drop handlers already reordered/moved the card, and empty-panel drops were
  // already removed. This handles a release anywhere outside the panel bounds,
  // which plain HTML DnD has no drop target for.
  function handleCardDragEnd(event: React.DragEvent<HTMLLIElement>) {
    const { clientX, clientY } = event;
    const outside =
      clientX > 0 &&
      clientY > 0 &&
      panelRef.current != null &&
      !pointWithinRect(
        clientX,
        clientY,
        panelRef.current.getBoundingClientRect(),
      );
    if (outside && draggingEntry) {
      actions.onRemove(draggingEntry);
    }
    dragEndedRecentlyRef.current = true;
    window.setTimeout(() => {
      dragEndedRecentlyRef.current = false;
    }, 350);
    setDraggingEntry(null);
    setOverCard(null);
    setOverRound(null);
  }

  // Clicking a card while not dragging requests a pick (the arena validates
  // turn/salary/picked state before showing the confirmation dialog). On a
  // touch device, a tap while the member is on the clock does the same; at any
  // other time it opens the card editor, since touch has no drag gesture to move
  // or remove the card. A click shortly after a drag is treated as the drag's
  // synthetic cleanup rather than a genuine intent.
  function handleCardClick(entry: DraftPriorityEntry) {
    if (dragEndedRecentlyRef.current) return;

    if (!isTouch) {
      actions.onPick(entry.pokemon_id);
      return;
    }

    const slice = sliceOf(goods);
    const canPickNow =
      slice.isMyTurn &&
      !slice.isOver &&
      goods.season?.status === "draft_active" &&
      goods.season?.draft_paused_at == null;

    if (canPickNow) {
      actions.onPick(entry.pokemon_id);
      return;
    }

    setEditingEntry(entry);
  }

  function handleRoundDragOver(
    event: React.DragEvent<HTMLDivElement>,
    round: number,
  ) {
    event.preventDefault();
    // Match the drop effect to the payload the target accepts so the browser
    // doesn't reject the drop (pool copies in, priority cards move).
    event.dataTransfer.dropEffect = isPoolDrag(event) ? "copy" : "move";
    setOverRound(round);
  }

  // A drop anywhere on a round bucket: a pool Pokemon gets appended to the
  // round, a dragged card is moved into the round (appended at the end).
  function handleRoundDrop(
    event: React.DragEvent<HTMLDivElement>,
    round: number,
  ) {
    event.preventDefault();
    event.stopPropagation();
    setOverRound(null);
    setDraggingEntry(null);
    const entryKeyData = event.dataTransfer.getData(DND_ENTRY);
    if (entryKeyData) {
      const list = byRound.get(round) ?? [];
      actions.onMoveEntry(entryKeyData, round, list.length);
      return;
    }
    const pokemonId = event.dataTransfer.getData(DND_POKEMON);
    if (pokemonId) {
      actions.onAddToRound(pokemonId, round);
    }
  }

  // A drop on an individual card: reorder/move relative to that card's slot.
  function handleCardDrop(
    event: React.DragEvent<HTMLLIElement>,
    entry: DraftPriorityEntry,
    index: number,
    round: number,
  ) {
    event.preventDefault();
    event.stopPropagation();
    setOverRound(null);
    setOverCard(null);
    setDraggingEntry(null);
    const entryKeyData = event.dataTransfer.getData(DND_ENTRY);
    if (entryKeyData) {
      // Account for the dragged card vacating its slot when it is above the
      // target in the same round (removal before insertion shifts indices).
      let targetIndex = index;
      const sourceRound = Number(entryKeyData.split(":")[0]);
      if (sourceRound === round) {
        const sourceList = byRound.get(round) ?? [];
        const sourceIndex = sourceList.findIndex(
          (candidate) => entryKey(candidate) === entryKeyData,
        );
        if (sourceIndex >= 0 && sourceIndex < index) {
          targetIndex -= 1;
        }
      }
      actions.onMoveEntry(entryKeyData, round, targetIndex);
      return;
    }
    const pokemonId = event.dataTransfer.getData(DND_POKEMON);
    if (pokemonId) {
      actions.onAddToRound(pokemonId, round);
    }
  }

  // A drop on the panel's empty space (outside every round) deletes the card.
  function handlePanelDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setOverRound(null);
    setOverCard(null);
    setDraggingEntry(null);
    const entryKeyData = event.dataTransfer.getData(DND_ENTRY);
    if (entryKeyData) {
      actions.onRemove(entryKeyData);
    }
  }

  return (
    <section
      ref={panelRef}
      className="flex h-full min-h-0 flex-col rounded-2xl border border-slate-800 bg-slate-900/80 shadow-xl shadow-slate-950/30"
    >
      <div className="flex items-center justify-between border-b border-slate-800 p-4">
        <h2 className="text-sm font-semibold uppercase tracking-[0.2em] text-slate-400">
          Priority List
        </h2>
        <span className="text-xs text-slate-500">
          {draggingEntry
            ? "Drop on empty space to remove"
            : isTouch
              ? "Tap a Pokémon to pick or edit it"
              : "Topmost = highest priority"}
        </span>
      </div>

      <div
        className="min-h-0 flex-1 space-y-6 overflow-auto p-4"
        onDragOver={(event) => event.preventDefault()}
        onDrop={handlePanelDrop}
      >
        {rounds.map((round) => {
          const list = byRound.get(round) ?? [];
          return (
            <div
              key={round}
              onDragOver={(event) => handleRoundDragOver(event, round)}
              onDrop={(event) => handleRoundDrop(event, round)}
            >
              <div className="flex items-center justify-between">
                <p className="text-sm font-bold text-slate-100">
                  Round {round}
                </p>
                <div className="flex items-center gap-3">
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-400">
                    <input
                      type="checkbox"
                      checked={roundFlags.get(round)?.autoPick ?? false}
                      onChange={(event) =>
                        actions.onSetRoundFlags(
                          round,
                          event.target.checked,
                          false,
                        )
                      }
                      className="h-3.5 w-3.5 rounded accent-amber-500"
                    />
                    Auto Pick
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-400">
                    <input
                      type="checkbox"
                      checked={roundFlags.get(round)?.skipPick ?? false}
                      onChange={(event) =>
                        actions.onSetRoundFlags(
                          round,
                          false,
                          event.target.checked,
                        )
                      }
                      className="h-3.5 w-3.5 rounded accent-amber-500"
                    />
                    Skip Pick
                  </label>
                  <span className="text-xs text-slate-500">
                    {list.length} Pokémon
                  </span>
                </div>
              </div>

              {list.length === 0 ? (
                <div
                  onDragOver={(event) => handleRoundDragOver(event, round)}
                  onDrop={(event) => handleRoundDrop(event, round)}
                  className={`mt-2 rounded-xl border border-dashed p-3 text-xs text-slate-600 transition ${
                    overRound === round
                      ? "border-amber-400 bg-amber-500/10 text-amber-200"
                      : "border-slate-800"
                  }`}
                >
                  {isTouch
                    ? "Tap a Pokémon in the pool, then choose this round to add it."
                    : "Empty — drag Pokémon from the pool into this round."}
                </div>
              ) : (
                <ol className="mt-2 space-y-1.5">
                  {list.map((entry, index) => (
                    <li
                      key={entryKey(entry)}
                      draggable
                      onDragStart={(event) =>
                        handleCardDragStart(event, entryKey(entry))
                      }
                      onDragEnd={handleCardDragEnd}
                      onClick={() => handleCardClick(entry)}
                      onDragOver={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        event.dataTransfer.dropEffect = isPoolDrag(event)
                          ? "copy"
                          : "move";
                        setOverCard(entryKey(entry));
                        setOverRound(round);
                      }}
                      onDrop={(event) =>
                        handleCardDrop(event, entry, index, round)
                      }
                      className={`flex items-center gap-2 rounded-xl border bg-slate-950/50 p-2 transition ${
                        isTouch
                          ? "cursor-pointer active:bg-slate-900"
                          : "cursor-grab active:cursor-grabbing"
                      } ${
                        overCard === entryKey(entry)
                          ? "border-amber-400 bg-amber-500/10"
                          : overRound === round
                            ? "border-slate-500"
                            : "border-slate-800 hover:border-slate-600"
                      }`}
                    >
                      <Sprite
                        spriteId={entry.spriteId}
                        name={entry.species_name}
                        size={48}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          {/*
                           * No flex-1 here: the name keeps its natural width so
                           * the type/tier/BST chips sit right beside it instead
                           * of being pushed to the far edge of a full-width
                           * mobile card. It still truncates when long.
                           */}
                          <p className="min-w-0 truncate text-sm font-medium text-slate-100">
                            {entry.species_name}
                          </p>
                          <div className="flex shrink-0 items-center gap-1">
                            {[entry.type_primary, entry.type_secondary]
                              .filter(Boolean)
                              .map((type) => (
                                <span
                                  key={type}
                                  className={`rounded px-1.5 py-0.5 text-xs font-semibold ${
                                    TYPE_STYLES[type ?? ""] ??
                                    "bg-slate-700 text-slate-200"
                                  }`}
                                >
                                  {type}
                                </span>
                              ))}
                            {entry.tier_value > 0 && (
                              <span className="text-xs font-bold text-amber-300">
                                T{entry.tier_value}
                              </span>
                            )}
                            {entry.bst != null && (
                              <span className="text-xs font-semibold text-slate-400">
                                {entry.bst} BST
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          );
        })}
      </div>

      <div className="border-t border-slate-800 p-4">
        {error && (
          <p className="mb-3 text-xs font-semibold text-red-300">{error}</p>
        )}
        <div className="flex flex-col items-center gap-3">
          {entries.length > 0 && (
            <button
              type="button"
              onClick={actions.onClear}
              className="rounded-lg border border-red-800 bg-red-950/40 px-3 py-1.5 text-xs font-bold text-red-300 transition hover:bg-red-900/50"
            >
              Clear List
            </button>
          )}
          <p className="text-center text-xs text-slate-500">
            {isSaving
              ? "Saving…"
              : "Changes save automatically to your account."}
          </p>
        </div>
      </div>

      {editingEntry &&
        entries.some(
          (entry) => entryKey(entry) === entryKey(editingEntry),
        ) && (
          <PriorityCardEditor
            entry={editingEntry}
            totalRounds={totalRounds}
            roundCounts={roundCounts}
            occupiedRounds={
              new Set(
                entries
                  .filter(
                    (entry) => entry.pokemon_id === editingEntry.pokemon_id,
                  )
                  .map((entry) => entry.round_number),
              )
            }
            onMove={(round) => {
              const targetIndex = byRound.get(round)?.length ?? 0;
              actions.onMoveEntry(entryKey(editingEntry), round, targetIndex);
              setEditingEntry(null);
            }}
            onRemove={() => {
              actions.onRemove(entryKey(editingEntry));
              setEditingEntry(null);
            }}
            onCancel={() => setEditingEntry(null)}
          />
        )}
    </section>
  );
}

/** Builds a stable key for a priority entry. */
function entryKey(entry: DraftPriorityEntry): string {
  return `${entry.round_number}:${entry.pokemon_id}`;
}

/**
 * Compares two priority lists by their ordered round/pokemon keys.
 *
 * @param left - The first priority list.
 * @param right - The second priority list.
 * @returns True when both lists hold the same entries in the same order.
 */
function sameEntries(
  left: DraftPriorityEntry[],
  right: DraftPriorityEntry[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every(
    (entry, index) => entryKey(entry) === entryKey(right[index]),
  );
}

/**
 * Renders a compact empty-draft state when no season exists yet.
 *
 * @param props - The league name for context.
 * @returns The empty-state markup.
 */
function EmptyDraft({ leagueName }: { leagueName: string }) {
  return (
    <Card className="p-10 text-center">
      <p className="text-sm font-medium text-slate-400">
        {leagueName} has no draft season yet.
      </p>
      <p className="mt-2 text-sm text-slate-500">
        Start the draft from the draft board to open the arena.
      </p>
    </Card>
  );
}

/*
 * The arena orchestrator: loads draft state, polls it on an interval, drives
 * the pick deadline timer and audio/visual notifications, and wires the panel
 * actions (pick, priority add/reorder/save) to the draft RPCs.
 */

/**
 * Fallback poll interval for draft state, in milliseconds.
 *
 * This is a safety net, not the update path. Realtime carries pick events
 * (see the useRealtimeInvalidation call in DraftArena), so a pick normally shows up
 * in well under a second and the lag between turns is set by event delivery rather
 * than by this number.
 *
 * It still runs because realtime is best-effort: a dropped websocket, a reconnect
 * mid-draft, or a change made by something outside the app would otherwise leave the
 * arena showing stale state indefinitely, and a draft has a per-pick timer running
 * against that state. A minute apart, and reading only the fields a pick can move,
 * keeps that correction cheap enough to run for a whole draft without competing with
 * the pick writes.
 */
const POLL_INTERVAL_MS = 60_000;

/** Custom MIME type carrying a pool `pokemon_id` on the drag payload. */
const DND_POKEMON = "application/x-draft-pokemon-id";

/** Custom MIME type carrying a priority entry key on the drag payload. */
const DND_ENTRY = "application/x-draft-priority-key";

// Whether the in-flight drag carries a pool Pokemon (copy) rather than a
// priority card (move). Must match on the source's `effectAllowed`.
function isPoolDrag(event: React.DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.items).some(
    (item) => item.kind === "string" && item.type === DND_POKEMON,
  );
}

// Whether a cursor point falls inside a CSS rect (used to detect drag-out
// deletes without dedicated drop targets).
function pointWithinRect(x: number, y: number, rect: DOMRect): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}
/** Timer tick cadence, in milliseconds. */
const TICK_INTERVAL_MS = 1000;
/** Milliseconds below which the countdown turns urgent. */
const URGENT_THRESHOLD_MS = 60_000;

/**
 * Tracks whether the device's primary pointer is coarse (a finger rather than
 * a mouse), which is the arena's signal to swap drag-and-drop for taps.
 *
 * The initial render reports `false` so the server and first client render
 * agree; the media query is read once the component mounts.
 *
 * @returns True while the primary pointer is coarse.
 */
function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(false);

  useEffect(() => {
    const query = window.matchMedia("(pointer: coarse)");
    const update = () => setCoarse(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  return coarse;
}

/**
 * Main arena content: owns polling, the countdown timer, notifications, and the
 * pick/priority mutations.
 *
 * @param props - The league id whose draft to render.
 * @returns The arena markup.
 */
function DraftArena({ leagueId }: { leagueId: string }) {
  const { confirm, confirmDialog } = useConfirm();
  const isTouch = useCoarsePointer();
  const [goods, setGoods] = useState<DraftGoods | null>(null);
  const goodsRef = useRef<DraftGoods | null>(null);
  useEffect(() => {
    goodsRef.current = goods;
  }, [goods]);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [priorityEntries, setPriorityEntries] = useState<DraftPriorityEntry[]>(
    [],
  );
  const [isSaving, setIsSaving] = useState(false);
  const [priorityError, setPriorityError] = useState<string | null>(null);
  const [roundFlags, setRoundFlags] = useState<
    Map<number, { autoPick: boolean; skipPick: boolean }>
  >(new Map());
  const [busyPick, setBusyPick] = useState(false);
  const [busyReset, setBusyReset] = useState(false);
  const [busyPause, setBusyPause] = useState(false);
  const [pendingPickId, setPendingPickId] = useState<string | null>(null);
  const [pendingAddId, setPendingAddId] = useState<string | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const prevDeadlineRef = useRef<number | null>(null);
  const warnedRef = useRef(false);
  // Overall pick number whose timer the client has already asked the engine to
  // resolve, so the one-second tick cannot re-fire resolve attempts for the
  // same turn while a refresh is in flight.
  const resolvingTurnRef = useRef<number | null>(null);
  // Mirror of the priority list so async callbacks (save/poll) never read a
  // stale closure, plus a flag tracking unsaved local edits so server polls
  // don't clobber in-progress add/remove/reorder work.
  const priorityEntriesRef = useRef<DraftPriorityEntry[]>([]);
  const priorityDirtyRef = useRef(false);
  // Serializes overlapping priority saves and lets only the newest one refresh
  // the panel after it completes.
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const saveVersionRef = useRef(0);

  // Adopts a freshly loaded server snapshot only when the user has no unsaved
  // local edits, so the 5s poll cannot undo in-progress changes.
  const applyServerState = useCallback(
    (state: {
      priority: DraftPriorityEntry[];
      roundFlags: Map<number, { autoPick: boolean; skipPick: boolean }>;
    }) => {
      if (priorityDirtyRef.current) return;
      priorityEntriesRef.current = state.priority;
      setPriorityEntries(state.priority);
      setRoundFlags(state.roundFlags);
    },
    [],
  );

  // Reloads the whole payload: the first load, and after an action that can
  // change the league or season shape (a reset).
  const reloadDraft = useCallback(async () => {
    const next = await loadDraftData(leagueId, getSelectedSeason(leagueId));
    setGoods(next);
    applyServerState({
      priority: next.priority,
      roundFlags: next.roundFlags,
    });
    setError(null);
  }, [leagueId, applyServerState]);

  /*
   * Reloads only the live slice after a pick, timer resolution, priority save,
   * or another member's event. The pool, teams, and members are fixed while
   * the arena is open, so re-reading them on every event was most of the
   * request volume.
   */
  const refreshGoods = useCallback(async () => {
    const current = goodsRef.current;

    if (!current) {
      return;
    }

    const live = await loadDraftLiveData(leagueId, current.season?.id ?? null, {
      currentUserId: current.currentUserId,
      poolRows: current.poolRows,
      quietHoursTimeZone: current.settings?.quiet_hours_timezone ?? null,
    });

    setGoods((previous) => (previous ? { ...previous, ...live } : previous));
    applyServerState({
      priority: live.priority,
      roundFlags: live.roundFlags,
    });
    setError(null);
  }, [leagueId, applyServerState]);

  /*
   * Realtime is the primary signal that the draft has moved, and the poll below is
   * only a slow safety net.
   *
   * draft_picks is the table that matters for a pick: a manual pick, a bot
   * auto-pick, and a timeout resolution all write a row to it, so one subscription
   * covers every way the draft can advance. Without this the page had to poll a
   * 12-request load every five seconds purely to notice a pick, which put up to
   * five seconds of lag on every turn change and on a timer expiring.
   *
   * seasons is watched for the pause/resume stamp (and for a draft being started or
   * completed elsewhere). It is separate from the pick tables because freezing the
   * clock does not write a pick.
   *
   * Priority lists and round flags are watched too so an edit made on another device
   * shows up here. The pending-confirmation dialog is paused rather than dropped, so
   * an event arriving while the member is choosing a Pokemon defers the refresh and
   * replays it once they answer instead of yanking the pool out from under them.
   */
  const { flush: flushDraftRealtime } = useRealtimeInvalidation({
    leagueId,
    watchers: [
      { table: "draft_picks", onChange: () => void refreshGoods() },
      { table: "seasons", onChange: () => void refreshGoods() },
      { table: "draft_priority_lists", onChange: () => void refreshGoods() },
      { table: "draft_round_settings", onChange: () => void refreshGoods() },
    ],
    isPaused: () => pendingPickId !== null,
    // A draft turns over in minutes and the whole point of the page is seeing a pick
    // land, so the floor is lowered well below the default. It is still a floor: a
    // fourteen-team draft picking in quick succession cannot turn into a request stream.
    minIntervalMs: 500,
  });

  const slice = useMemo(
    () => (goods ? computeDraftSlice(goods) : null),
    [goods],
  );

  // The on-turn player's remaining salary (unlimited when costs are disabled).
  const myRemaining = useMemo(() => {
    if (!goods?.myTeamId || !goods.settings?.enable_pokemon_costs) {
      return null;
    }
    return getTeamSalary(goods, goods.myTeamId).remaining;
  }, [goods]);
  const pendingPickRow = useMemo(
    () =>
      goods && pendingPickId
        ? (goods.poolRows.find((row) => row.pokemon_id === pendingPickId) ??
          null)
        : null,
    [goods, pendingPickId],
  );
  const pendingAddRow = useMemo(
    () =>
      goods && pendingAddId
        ? (goods.poolRows.find((row) => row.pokemon_id === pendingAddId) ??
          null)
        : null,
    [goods, pendingAddId],
  );
  const priorityRoundCounts = useMemo(() => {
    const counts = new Map<number, number>();
    priorityEntries.forEach((entry) => {
      counts.set(entry.round_number, (counts.get(entry.round_number) ?? 0) + 1);
    });
    return counts;
  }, [priorityEntries]);

  // Rounds that already contain the Pokemon awaiting the round picker, so they
  // can be marked instead of silently ignoring a tap.
  const pendingAddRounds = useMemo(() => {
    if (!pendingAddId) {
      return new Set<number>();
    }
    return new Set(
      priorityEntries
        .filter((entry) => entry.pokemon_id === pendingAddId)
        .map((entry) => entry.round_number),
    );
  }, [priorityEntries, pendingAddId]);
  useEffect(() => {
    let cancelled = false;

    async function refresh() {
      if (cancelled) return;

      /*
       * A hidden tab is not showing the pool, so reloading it spends the request
       * on nothing; the server sweep advances turns regardless. Coming back to
       * the tab refreshes immediately (below).
       *
       * The first call has no payload yet and does the full load. After that
       * this poll is a safety net for a missed realtime event, not the way a
       * pick is noticed, so it re-reads only the live slice once a minute.
       */
      if (isDocumentHidden(document.visibilityState)) return;

      try {
        if (!goodsRef.current) {
          await reloadDraft();
        } else {
          await refreshGoods();
        }
      } catch (cause) {
        if (cancelled) return;
        setError(cause instanceof Error ? cause.message : "Draft load failed.");
      }
    }

    void refresh();
    const pollTimer = setInterval(() => void refresh(), POLL_INTERVAL_MS);
    const tickTimer = setInterval(() => setNow(Date.now()), TICK_INTERVAL_MS);

    // Catch up the moment the tab is looked at again, rather than waiting out the poll.
    const onVisibilityChange = () => {
      if (!isDocumentHidden(document.visibilityState)) {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      clearInterval(pollTimer);
      clearInterval(tickTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [reloadDraft, refreshGoods]);

  // Seeding of local priority entries happens in the load callbacks alongside
  // setGoods, so the entries stay in sync without a separate sync-in-effect pass.

  // Notification: when the on-clock deadline appears (turn changes) and when it
  // crosses the one-minute mark, play a short tone and mark the banner urgent.
  const deadline = useMemo(() => {
    return goods ? getPickDeadlineMs(goods) : null;
  }, [goods]);

  useEffect(() => {
    if (deadline == null) {
      warnedRef.current = false;
      return;
    }

    if (prevDeadlineRef.current == null) {
      // A new deadline (turn started): play the "on the clock" tone.
      playTone(audioRef, 880, 0.12);
      warnedRef.current = false;
    } else if (deadline !== prevDeadlineRef.current) {
      playTone(audioRef, 880, 0.12);
      warnedRef.current = false;
    }
    prevDeadlineRef.current = deadline;
    if (deadline - now <= URGENT_THRESHOLD_MS && !warnedRef.current) {
      playTone(audioRef, 440, 0.35);
      warnedRef.current = true;
    }
  }, [deadline, now]);

  // Pick-flow driver: once the on-clock deadline passes (or the on-turn player
  // has no salary left with costs enabled), ask the database to resolve the
  // turn so the timer resets and the pick passes on. The engine handles the
  // auto-pick/pass decision, the zero-token skip, and completion, so this only
  // needs to fire once per turn; benign errors (another client advanced the
  // draft first) clear the guard and retry on the next tick. While the owner
  // has paused the timer no resolution fires at all.
  useEffect(() => {
    if (
      !goods ||
      goods.season?.status !== "draft_active" ||
      goods.season?.draft_paused_at != null ||
      !slice ||
      slice.isOver ||
      slice.overallPick === resolvingTurnRef.current
    ) {
      return;
    }

    const expired = deadline != null && now >= deadline;
    const outOfTokens =
      myRemaining != null &&
      slice.isMyTurn &&
      goods.settings?.enable_pokemon_costs &&
      myRemaining <= 0;

    // Round-level flags resolve immediately on my turn: skip-pick passes right
    // away, and auto-pick fires right away even when the round's priority list
    // is empty (the engine falls back to the best available pool Pokemon).
    const myRoundFlag = slice.isMyTurn
      ? (goods.roundFlags.get(slice.roundNumber) ?? null)
      : null;
    const flagImmediate =
      slice.isMyTurn &&
      myRoundFlag != null &&
      (myRoundFlag.skipPick || myRoundFlag.autoPick);

    if (!expired && !outOfTokens && !flagImmediate) {
      return;
    }

    // Guard against double-firing for the same turn. This effect re-runs every
    // tick (now is a dependency), so the guard — not a cleanup — is what keeps
    // a single in-flight resolve: a cleanup would cancel the just-issued RPC on
    // the next tick, stranding the guard and freezing the draft at 0:00 until a
    // manual refresh. Success/error paths release the guard, and a 4s watchdog
    // force-releases it even if the RPC never settles, so the next tick can
    // always retry.
    resolvingTurnRef.current = slice.overallPick;
    const run = resolveDraftTimeout(goods.league.id)
      .then(async (result) => {
        if (result.status === "not_due") {
          return;
        }
        await refreshGoods();
      })
      .catch(() => {
        // Transport/DB error: the guard watchdog clears it and the next tick
        // (or the server sweep) retries.
      });
    const watchdog = new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 4000);
      timeout.unref?.();
    });
    void Promise.race([run, watchdog]).finally(() => {
      resolvingTurnRef.current = null;
    });
  }, [goods, slice, deadline, now, myRemaining, refreshGoods]);

  // Opens the confirmation dialog for a pending pick, guarded to only when the
  // draft is live and the Pokemon is a valid, unpicked, affordable choice on the
  // user's turn. Memoized so the pool panel's action prop keeps a stable identity
  // between clock ticks.
  const requestPick = useCallback(
    (pokemonId: string | null) => {
      if (!goods || busyPick || !pokemonId || !goods.isCurrentSeason) return;
      if (goods.season?.status !== "draft_active") return;
      if (goods.season?.draft_paused_at != null) return;
      const row = goods.poolRows.find(
        (candidate) => candidate.pokemon_id === pokemonId,
      );
      if (!row) return;
      const expensesOn = goods.settings?.enable_pokemon_costs;
      const salary = goods.myTeamId
        ? getTeamSalary(goods, goods.myTeamId)
        : null;
      const affordable =
        !expensesOn || (salary?.remaining ?? 0) >= row.tier_value;
      const slice = computeDraftSlice(goods);
      const alreadyPicked = goods.picks.some(
        (pick) => pick.pokemon_id === pokemonId,
      );
      if (
        !slice.isMyTurn ||
        slice.isOver ||
        alreadyPicked ||
        !affordable ||
        goods.userRole === null
      ) {
        return;
      }
      setPendingPickId(pokemonId);
    },
    [goods, busyPick],
  );

  // Opens the mobile round picker for a tapped pool Pokemon. The read-only
  // history guard keeps a stale tap after switching seasons from opening a
  // dialog whose save would be rejected anyway.
  const requestPriorityAdd = useCallback(
    (pokemonId: string) => {
      if (!goods?.isCurrentSeason) return;
      setPendingAddId(pokemonId);
    },
    [goods?.isCurrentSeason],
  );

  /*
   * One stable action object for the memoized pool panel. Building it inline in
   * the JSX would give it a new identity on every render, which defeats memo and
   * puts the whole table back on the once-per-second arena clock.
   */
  const poolActions = useMemo<PoolActions>(
    () => ({ onPick: requestPick, onAddToPriority: requestPriorityAdd }),
    [requestPick, requestPriorityAdd],
  );

  async function handlePick(pokemonId: string | null) {
    if (!goods || busyPick || !goods.isCurrentSeason) return;

    /*
     * The owner can pause while a confirmation dialog is open, and the dialog
     * deliberately defers realtime refreshes. Close it and explain rather than
     * sending a pick the database will now reject.
     */
    if (goods.season?.draft_paused_at != null) {
      setPendingPickId(null);
      setError("The draft is paused. Wait for the owner to resume it.");
      flushDraftRealtime();
      return;
    }

    setBusyPick(true);
    setPendingPickId(null);
    try {
      await submitDraftPick(goods.league.id, pokemonId);
      await refreshGoods();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Pick failed.");
    } finally {
      // The draft moving (or the owner pausing) is exactly the event realtime
      // was holding while the confirmation dialog was open; apply it now.
      flushDraftRealtime();
      setBusyPick(false);
    }
  }

  async function handleResetDraft() {
    if (!goods || busyReset) return;
    const confirmed = await confirm({
      title: "Reset the draft?",
      detail:
        "This returns the season to its pre-draft state. Every pick and roster are cleared, and any matches, reported results and trades for this season are deleted with them, since they were built on the rosters being discarded. Each player's priority list is put back the way it was when the draft started",
      confirmLabel: "Reset draft",
      tone: "danger",
    });
    if (!confirmed) return;
    setBusyReset(true);
    setError(null);
    try {
      await resetDraft(goods.league.id);
      await reloadDraft();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Unable to reset the draft.",
      );
    } finally {
      setBusyReset(false);
    }
  }

  async function handleTogglePause() {
    if (!goods || busyPause) return;
    setBusyPause(true);
    setError(null);
    try {
      const resuming = goods.season?.draft_paused_at != null;
      await setDraftPaused(goods.league.id, !resuming);
      await refreshGoods();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Unable to update the draft timer.",
      );
    } finally {
      setBusyPause(false);
    }
  }

  function handleAddToPriority(pokemonId: string, roundNumber: number) {
    const key = `${roundNumber}:${pokemonId}`;
    const current = priorityEntriesRef.current;
    if (current.some((entry) => entryKey(entry) === key)) {
      return;
    }
    const poolRow = goods?.poolRows.find((row) => row.pokemon_id === pokemonId);
    const next = [
      ...current,
      {
        round_number: roundNumber,
        pokemon_id: pokemonId,
        species_name: poolRow?.species_name ?? pokemonId,
        tier_value: poolRow?.tier_value ?? 0,
        type_primary: poolRow?.type_primary ?? null,
        type_secondary: poolRow?.type_secondary ?? null,
        bst: poolRow?.bst ?? null,
        auto_pick: false,
        skip_pick: false,
        spriteId: poolRow?.spriteId ?? 0,
      },
    ];
    priorityEntriesRef.current = next;
    setPriorityEntries(next);
    priorityDirtyRef.current = true;
    void handleSave(next);
  }

  function handleMoveEntry(
    key: string,
    targetRound: number,
    targetIndex: number,
  ) {
    const current = priorityEntriesRef.current;
    const [sourceRoundText] = key.split(":");
    const sourceRound = Number(sourceRoundText);
    const group = current.filter((entry) => entry.round_number === sourceRound);
    const idx = group.findIndex((entry) => entryKey(entry) === key);
    if (idx < 0) return;

    // Build the target round's list (minus the moved entry), then splice the
    // moved entry into the target position (clamped to the list bounds).
    const moved = group[idx];
    const targetList = current.filter(
      (entry) => entry.round_number === targetRound && entryKey(entry) !== key,
    );
    targetList.splice(
      Math.max(0, Math.min(targetIndex, targetList.length)),
      0,
      {
        ...moved,
        round_number: targetRound,
      },
    );

    // Reassemble in round order so each round's cards stay contiguous and
    // ordered for the panel's grouping.
    const others = current.filter((entry) => entryKey(entry) !== key);
    const next = others
      .filter((entry) => entry.round_number !== targetRound)
      .concat(targetList);
    priorityEntriesRef.current = next;
    setPriorityEntries(next);
    priorityDirtyRef.current = true;
    void handleSave(next);
  }

  function handleRemove(key: string) {
    const next = priorityEntriesRef.current.filter(
      (entry) => entryKey(entry) !== key,
    );
    priorityEntriesRef.current = next;
    setPriorityEntries(next);
    priorityDirtyRef.current = true;
    void handleSave(next);
  }

  function handleClear() {
    const next: DraftPriorityEntry[] = [];
    priorityEntriesRef.current = next;
    setPriorityEntries(next);
    priorityDirtyRef.current = true;
    void handleSave(next);
  }

  async function handleSetRoundFlags(
    roundNumber: number,
    autoPick: boolean,
    skipPick: boolean,
  ) {
    // A finished season's priority list is a record, like its picks.
    if (!goods?.isCurrentSeason) return;

    try {
      await setPriorityRoundFlags(leagueId, roundNumber, autoPick, skipPick);
      setRoundFlags((current) => {
        const next = new Map(current);
        next.set(roundNumber, { autoPick, skipPick });
        return next;
      });
      setPriorityError(null);
    } catch (cause) {
      setPriorityError(
        cause instanceof Error ? cause.message : "Flag update failed.",
      );
    }
  }

  async function handleSave(entries?: DraftPriorityEntry[]) {
    if (!goods || !goods.isCurrentSeason) return;
    const toSave = entries ?? priorityEntriesRef.current;
    const payload = toSave.map((entry) => ({
      round_number: entry.round_number,
      pokemon_id: entry.pokemon_id,
    }));
    // Each save writes a full snapshot, and rapid edits issue overlapping
    // requests. Track a version so only the most recent save refreshes the
    // panel; earlier writes still land in order but never overwrite newer UI.
    const version = saveVersionRef.current + 1;
    saveVersionRef.current = version;

    setIsSaving(true);
    setPriorityError(null);
    let saveError: unknown = null;
    try {
      saveQueueRef.current = saveQueueRef.current
        .then(() =>
          savePriorityList(goods.league.id, payload).then(() => undefined),
        )
        .catch((cause: unknown) => {
          if (version !== saveVersionRef.current) return;
          saveError = cause;
        });
      await saveQueueRef.current;
    } catch (cause) {
      if (version === saveVersionRef.current) saveError = cause;
    }

    if (version !== saveVersionRef.current) return;
    try {
      if (saveError !== null) {
        setPriorityError(
          saveError instanceof Error
            ? saveError.message
            : "Priority save failed.",
        );
        return;
      }
      if (!sameEntries(toSave, priorityEntriesRef.current)) {
        // The user edited the list after this save's snapshot was taken, so
        // the written list is already stale. Leave the fresher local edits
        // pending instead of letting the refetch overwrite them.
        return;
      }
      priorityEntriesRef.current = toSave;
      priorityDirtyRef.current = false;
      await refreshGoods();
    } catch (cause) {
      setPriorityError(
        cause instanceof Error ? cause.message : "Priority save failed.",
      );
    } finally {
      setIsSaving(false);
    }
  }

  if (!goods) {
    return error ? (
      <PageShellError>{error}</PageShellError>
    ) : (
      <PageShellLoading label="Loading draft" />
    );
  }

  if (!goods.season) {
    return (
      <PageShell columnClassName="mx-auto max-w-[96rem]">
        <EmptyDraft leagueName={goods.league.name} />
      </PageShell>
    );
  }

  return (
    <PageShell columnClassName="mx-auto flex max-w-[96rem] flex-col gap-6">
      <DraftHeader
        goods={goods}
        now={now}
        isOwner={
          goods.league.owner_id === goods.currentUserId && goods.isCurrentSeason
        }
        onReset={() => void handleResetDraft()}
        resetting={busyReset}
        onTogglePause={() => void handleTogglePause()}
        pausing={busyPause}
      />

      {!goods.isCurrentSeason && (
        <div className="rounded-2xl border border-sky-800/60 bg-sky-950/40 px-5 py-4 text-sm text-sky-200">
          <p className="font-semibold uppercase tracking-[0.15em] text-sky-300">
            Viewing History
          </p>
          <p className="mt-1">
            This is not the league&apos;s current season, so its draft is
            read-only. The picks and pool are shown as they finished. Switch to
            the current season from the dashboard to draft.
          </p>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-800 bg-red-950/50 px-4 py-3 text-sm font-medium text-red-300">
          {error}
        </div>
      )}

      {/*
       * A paused draft freezes the clock for everyone. The banner is shown to
       * every member, not just the on-clock player, so nobody wonders why the
       * pool stopped responding.
       */}
      {goods.isCurrentSeason &&
        goods.season?.status === "draft_active" &&
        goods.season.draft_paused_at != null && (
          <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-5 py-4 text-sm text-amber-200">
            <p className="font-semibold">Draft paused</p>
            <p className="mt-0.5 text-amber-200/70">
              Picks and passes are disabled until the league owner resumes the
              draft. You can still edit your priority list.
            </p>
          </div>
        )}

      {/*
       * Only a live, unpaused draft can put someone on the clock. A pending
       * season is a preview of the order, so the computed first pick must not
       * read as an actionable turn.
       */}
      {goods.isCurrentSeason &&
        goods.season?.status === "draft_active" &&
        goods.season.draft_paused_at == null &&
        slice?.isMyTurn &&
        !slice.isOver && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-5 py-4">
            <div>
              <p className="font-semibold text-amber-200">
                You&apos;re on the clock!
              </p>
              <p className="mt-0.5 text-sm text-amber-200/70">
                Pick a Pokémon from the pool, or use the bottom-right action to
                adjust your priority list.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handlePick(null)}
              disabled={busyPick}
              className="rounded-xl border border-amber-500/50 px-4 py-2 text-sm font-bold text-amber-200 transition hover:bg-amber-500/15 disabled:opacity-40"
            >
              Pass
            </button>
          </div>
        )}

      <PickBoard goods={goods} now={now} />

      {/*
       * grid-cols-1 on mobile pins the single track to the viewport instead
       * of letting the pool table's min-content width blow the track (and
       * the page) wider than the screen. The table then scrolls inside its
       * own panel rather than expanding the nav and every sibling panel.
       */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 lg:grid-cols-[2.2fr_1fr]">
        <PoolPanel goods={goods} actions={poolActions} isTouch={isTouch} />
        {/*
         * On phones the sidebar stacks under the draft board and above the
         * pool, so the priority list stays close to the picks it plans; the
         * grid's default order restores it to the right column on desktop.
         */}
        <div className="order-first w-full min-w-0 lg:order-none lg:sticky lg:top-0 lg:max-h-screen">
          {goods.isCurrentSeason ? (
            <PriorityPanel
              goods={goods}
              now={now}
              entries={priorityEntries}
              error={priorityError}
              isSaving={isSaving}
              isTouch={isTouch}
              roundFlags={roundFlags}
              actions={{
                onAddToRound: (pokemonId, roundNumber) =>
                  handleAddToPriority(pokemonId, roundNumber),
                onMoveEntry: (key, targetRound, targetIndex) =>
                  handleMoveEntry(key, targetRound, targetIndex),
                onPick: (pokemonId) => requestPick(pokemonId),
                onSetRoundFlags: (roundNumber, autoPick, skipPick) =>
                  void handleSetRoundFlags(roundNumber, autoPick, skipPick),
                onRemove: (key) => handleRemove(key),
                onClear: () => handleClear(),
                onClearError: () => setPriorityError(null),
              }}
            />
          ) : (
            /*
             * The priority list plans a draft that has not happened. For a finished
             * season it is history, and every control in it would try to write to a
             * season that can no longer change.
             */
            <Card className="p-6 text-sm text-slate-400">
              This draft is finished, so its priority list is a record rather
              than something to edit.
            </Card>
          )}
        </div>
      </div>

      {pendingPickRow && (
        <PickConfirm
          row={pendingPickRow}
          isSaving={busyPick}
          onConfirm={() => void handlePick(pendingPickRow.pokemon_id)}
          onCancel={() => {
            setPendingPickId(null);
            // Cancelling is also a good moment to pick up anything the draft did
            // while the dialog held events back.
            flushDraftRealtime();
          }}
        />
      )}

      {pendingAddRow && (
        <RoundPicker
          row={pendingAddRow}
          totalRounds={goods.settings?.total_rounds ?? 1}
          roundCounts={priorityRoundCounts}
          existingRounds={pendingAddRounds}
          onSelect={(round) => {
            handleAddToPriority(pendingAddRow.pokemon_id, round);
            setPendingAddId(null);
          }}
          onCancel={() => setPendingAddId(null)}
        />
      )}
      {confirmDialog}
    </PageShell>
  );
}

/**
 * Parses and wires the route query string to the arena content inside a
 * Suspense boundary (required by Next.js for `useSearchParams`).
 *
 * @returns The draft page with its loading fallback.
 */
export default function DraftPage() {
  return (
    <Suspense fallback={<PageShellLoading label="Loading draft arena" />}>
      <DraftPageContent />
    </Suspense>
  );
}

/**
 * Reads the league id from the query string and renders the live arena.
 *
 * @returns The arena content.
 */
function DraftPageContent() {
  const searchParams = useSearchParams();
  const leagueId = searchParams.get("leagueId");

  if (!leagueId) {
    return (
      <PageShellCard
        widthClassName="max-w-xl"
        paddingClassName="p-8 text-center"
      >
        <p className="font-semibold text-slate-200">
          No league selected for the draft.
        </p>
        <p className="mt-2">
          Open a league from the dashboard and choose &quot;Draft Board&quot; to
          start the arena.
        </p>
      </PageShellCard>
    );
  }

  return <DraftArena leagueId={leagueId} />;
}

/*
 * Small audio helper: plays a short beep through the Web Audio API, creating
 * the AudioContext lazily on first user interaction.
 */

/**
 * Plays a short notification tone.
 *
 * @param audioRef - A ref holding the lazily-created AudioContext (or null).
 * @param frequency - The tone frequency in hertz.
 * @param duration - The tone duration in seconds.
 */
function playTone(
  audioRef: React.RefObject<AudioContext | null>,
  frequency: number,
  duration: number,
) {
  const windowRef = window;
  if (!windowRef) return;

  const AudioCtor = windowRef.AudioContext;
  if (!AudioCtor) return;

  if (!audioRef.current) {
    audioRef.current = new AudioCtor();
  }

  const context = audioRef.current;
  if (context.state === "suspended") {
    void context.resume();
  }

  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = "sine";
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0.0001, context.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.12, context.currentTime + 0.02);
  gain.gain.exponentialRampToValueAtTime(
    0.0001,
    context.currentTime + duration,
  );
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start();
  oscillator.stop(context.currentTime + duration + 0.05);
}

// The helpers above intentionally avoid a global client store; everything the
// arena needs flows from the single loadDraftData payload the page polls.
