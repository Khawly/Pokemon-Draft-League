/*
 * Draft pool page for a league.
 *
 * Full pool management per the league onboarding flow. A new (unsaved) pool
 * defaults to the entire national dex listed by Pokédex number with every
 * species "Off Pool"; the owner toggles species into the pool, assigns integer
 * tiers, and hits Save, which creates/persists the pool. Previously saved pools
 * appear in the "Saved Draft Pools" dropdown and are loaded read-write (owner)
 * or read-only (members). The bottom "Add Pokémon" panel is intentionally
 * absent: the default state already contains every species, so no search/add is
 * needed. CSV import/export round-trips tier/status/notes while skipping
 * species it cannot resolve against the catalog. On the tier list, each card's
 * ✓ button confirms (persists) a pending tier change for that single Pokémon,
 * independent of the global Save. Tier cards flow into as many columns as the
 * viewport fits and show each typing as a colour-coded badge. The owner can
 * also delete the selected saved
 * pool, and new/renamed pool names are rejected when they would duplicate an
 * existing saved pool in the dropdown. The owner can also replace the in-pool
 * selection with a random draw of a chosen size. While a pool's rows are loading
 * -- on first open and after switching pools -- the summary, tabs, and table are
 * replaced by the app's loading animation so stale contents are never shown.
 * A closed season's pool is compacted into a draft_pool_archives snapshot when
 * the next season starts; this page reads that snapshot back into the same
 * read-only table so historical pools remain viewable.
 */
"use client";

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useShellLeague } from "@/components/league-shell-context";
import {
  FORMS_DATA,
  getPokemonDetailsBySlug,
  getPokemonRarity,
  getSpriteUrl,
  isBaseOrRegionalForm,
  matchPokemonName,
  POKEMON_DATA,
} from "@/lib/pokeapi";
import {
  deletePool,
  fetchPoolRows,
  loadPoolLeague,
  loadSavedPools,
  savePoolRows,
  setActivePool,
  updatePoolRowTier,
  upsertPoolRow,
  type PoolPokemonRow,
  type PoolSummary,
} from "@/lib/supabase/draft-pools";
import { AbilityTooltip } from "@/components/ability-tooltip";
import { useConfirm } from "@/components/confirm-dialog";
import { useUnsavedChangesPrompt } from "@/lib/use-unsaved-changes-prompt";
import { LoadingGif } from "@/components/loading-gif";
import { PageShell, PageShellError, PageShellLoading } from "@/components/page-shell";
import { TablePagination } from "@/components/table-pagination";
import { getSelectedSeason } from "@/lib/season-selection";
import { TYPE_STYLES } from "@/lib/type-styles";
import { isCurrentSeason as checkIsCurrentSeason, formatSeasonLabel, loadSeason } from "@/lib/supabase/seasons";
import { createUuid } from "@/lib/uuid";
import { requireImportFile, requireInteger } from "@/lib/validation";
import { Card } from "@/components/card";

/** Sortable table columns, including the national-dex default ordering. */
type SortKey =
  | "dex"
  | "name"
  | "type"
  | "bst"
  | "gen"
  | "status"
  | "tier"
  | "hp"
  | "attack"
  | "defense"
  | "specialAttack"
  | "specialDefense"
  | "speed";

/** Maximum tier value allowed by the tier inputs (hard cap for now). */
const MAX_TIER = 50;

/** Largest CSV import accepted, in bytes. */
const MAX_CSV_BYTES = 1024 * 1024;

/** Largest number of non-empty CSV rows accepted. */
const MAX_CSV_ROWS = 5_000;

/**
 * Labels a tier value for display; there is no upper bound, so any positive
 * integer renders as "Tier n" and 0 renders as "0" (no tier assigned).
 *
 * @param tier - The tier integer.
 * @returns The display label.
 */
function tierLabel(tier: number): string {
  return tier === 0 ? "0" : `Tier ${tier}`;
}

/**
 * Extracts just the generation number from a label like "Gen 1".
 *
 * @param generation - The stored generation label.
 * @returns The numeric generation or the original label if no number is found.
 */
function generationNumber(generation: string): string {
  const match = /\d+/.exec(generation);
  return match ? match[0] : generation;
}

/**
 * Parses a tier input value into a non-negative integer capped at {@link MAX_TIER}.
 *
 * @param value - The raw string from a number input (may be transiently empty).
 * @param fallback - The previous tier to keep when the value is not finite.
 * @returns The parsed tier, clamped to the 0..{@link MAX_TIER} range.
 */
function parseTier(value: string, fallback: number): number {
  if (value.trim() === "") {
    return 0;
  }
  const raw = Number(value);
  if (!Number.isFinite(raw)) {
    return fallback;
  }
  return Math.min(MAX_TIER, Math.max(0, Math.floor(raw)));
}

/**
 * Parses a CSV record into its fields, honoring double-quoted values per RFC 4180.
 *
 * @param line - A single CSV line.
 * @returns The unquoted field values in order.
 */
function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];

    if (char === '"') {
      if (inQuotes && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === "," && !inQuotes) {
      fields.push(current);
      current = "";
    } else {
      current += char;
    }
  }

  fields.push(current);
  return fields.map((field) => field.trim());
}

/**
 * Builds the default working-state rows: the full national dex plus every
 * distinct alternate form (regionals, Rotom appliances, Deoxys formes, etc.),
 * by number, every entry "Off Pool" and unranked. The alternate forms carry
 * their own slug, sprite id, typing, and stats so they can be toggled into the
 * pool independently of their base species.
 *
 * @returns The default rows for an unsaved pool.
 */
function buildDefaultRows(): PoolPokemonRow[] {
  const species = POKEMON_DATA.map((entry) => ({
    key: `default-${entry.slug}`,
    id: null,
    dex: entry.dexNumber,
    spriteId: entry.dexNumber,
    pokemon_id: entry.slug,
    species_name: entry.name,
    tier_value: 0,
    is_in_pool: false,
    type_primary: entry.types[0] ?? null,
    type_secondary: entry.types[1] ?? null,
    bst: entry.bst,
    generation: entry.generation,
    notes: null,
  }));
  const forms = FORMS_DATA.map((form) => ({
    key: `default-${form.slug}`,
    id: null,
    dex: form.dexNumber,
    spriteId: form.spriteId,
    pokemon_id: form.slug,
    species_name: form.name,
    tier_value: 0,
    is_in_pool: false,
    type_primary: form.types[0] ?? null,
    type_secondary: form.types[1] ?? null,
    bst: form.bst,
    generation: form.generation,
    notes: null,
  }));
  return [...species, ...forms];
}

/**
 * Entry point for the pool route.
 *
 * The league comes from the shell provider, so the page reads no search params
 * and needs no Suspense boundary of its own.
 *
 * @returns The pool page.
 */
export default function PoolPage() {
  return <PoolPageContent />;
}

/**
 * Renders a species/forme sprite, or a placeholder when the id is unknown.
 *
 * @param props - Sprite id, alt text, and pixel size.
 * @returns The image or placeholder element.
 */
function Sprite({
  spriteId,
  name,
  size,
}: {
  /** Sprite id used to build the sprite URL (dex or 10001+ form id). */
  spriteId: number;
  /** Alt text for the image. */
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
 * Renders a single typing as a colour-coded pill.
 *
 * Uses the same palette as the pool table so the tier cards and the table agree.
 *
 * @param props - The normalized type name, e.g. "fire".
 * @returns The badge, or null when no type is known.
 */
function TypeBadge({ type }: { type: string | null }) {
  if (!type) {
    return null;
  }

  return (
    <span
      className={`rounded px-1.5 py-0.5 text-[0.7rem] font-semibold leading-tight ${
        TYPE_STYLES[type] ?? "bg-slate-700 text-slate-200"
      }`}
    >
      {type.charAt(0).toUpperCase() + type.slice(1)}
    </span>
  );
}

/** Renders a sortable table header cell. */
function SortHeader({
  label,
  column,
  sortKey,
  sortDir,
  onSort,
  center,
  left,
}: {
  label: string;
  column: SortKey;
  sortKey: SortKey;
  sortDir: "asc" | "desc";
  onSort: (column: SortKey) => void;
  center?: boolean;
  left?: boolean;
}) {
  const active = sortKey === column;
  const align = center ? "text-center" : left ? "text-left" : "";
  return (
    <th
      scope="col"
      className={`cursor-pointer select-none whitespace-nowrap px-4 py-3 hover:text-slate-300 ${align}`}
      onClick={() => onSort(column)}
      title={`Sort by ${label}`}
    >
      {label}
      <span className="ml-1 text-slate-600">
        {active ? (sortDir === "asc" ? "▲" : "▼") : ""}
      </span>
    </th>
  );
}

/** Props for a single memoized `PoolTableRow`. */
type PoolTableRowProps = {
  /** The pool row to render; identity is stable until that row is edited. */
  row: PoolPokemonRow;
  isOwner: boolean;
  selected: boolean;
  onToggleSelection: (rowId: string) => void;
  onTierChange: (rowId: string, nextTier: number) => void;
  onToggleInPool: (rowId: string) => void;
};

/**
 * Renders one pool table row.
 *
 * Memoized because the table lists the entire pool (well over a thousand rows),
 * and every keystroke in the name filter re-renders this component's parent. The
 * callbacks are passed by row key rather than as per-row closures, so React can
 * skip re-rendering rows whose data did not change and only pay for the rows the
 * filter actually adds or removes.
 */
const PoolTableRow = memo(function PoolTableRow({
  row,
  isOwner,
  selected,
  onToggleSelection,
  onTierChange,
  onToggleInPool,
}: PoolTableRowProps) {
  const details = getPokemonDetailsBySlug(row.pokemon_id);
  const stats = details?.stats ?? null;
  return (
    <tr className="border-b border-slate-800/60 last:border-b-0">
      {isOwner && (
        <td className="px-4 py-3">
          <input
            type="checkbox"
            checked={selected}
            onChange={() => onToggleSelection(row.key)}
            aria-label={`Select ${row.species_name}`}
            className="h-4 w-4 accent-emerald-500"
          />
        </td>
      )}
      <td className="px-4 py-3 text-center">
        {!row.is_in_pool ? (
          <span className="text-slate-600">—</span>
        ) : isOwner ? (
          <input
            type="number"
            min={0}
            max={MAX_TIER}
            step={1}
            value={row.tier_value}
            onChange={(event) =>
              onTierChange(row.key, parseTier(event.target.value, row.tier_value))
            }
            className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-amber-400"
          />
        ) : (
          <span className="text-slate-300">
            {row.tier_value > 0 ? row.tier_value : "—"}
          </span>
        )}
      </td>
      <td className="px-4 py-3 text-slate-300">
        {row.generation ? generationNumber(row.generation) : "—"}
      </td>
      <td className="px-4 py-3 text-left">
        <div className="flex items-center justify-start gap-3">
          <Sprite spriteId={row.spriteId} name={row.species_name} size={48} />
          <span className="font-medium text-slate-100">
            {row.species_name}
          </span>
        </div>
      </td>
      <td className="px-4 py-3">
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          {row.type_primary ? (
            <>
              <TypeBadge type={row.type_primary} />
              <TypeBadge type={row.type_secondary} />
            </>
          ) : (
            <span className="text-slate-600">—</span>
          )}
        </div>
      </td>
      <td className="px-4 py-3 text-slate-500">
        {row.dex > 0 ? `#${row.dex}` : "—"}
      </td>
      <td className="max-w-[160px] px-4 py-3 text-slate-300">
        {details && details.abilities.length > 0 ? (
          <span className="flex flex-wrap items-center justify-center gap-1">
            {details.abilities.map((ability) => (
              <AbilityTooltip key={ability.name} slug={ability.name} />
            ))}
          </span>
        ) : (
          "—"
        )}
      </td>
      <td className="px-4 py-3 whitespace-nowrap text-center tabular-nums text-slate-300">
        {row.bst ?? "—"}
      </td>
      <td className="px-4 py-3 whitespace-nowrap tabular-nums text-slate-300">
        {stats?.hp ?? "—"}
      </td>
      <td className="px-4 py-3 whitespace-nowrap tabular-nums text-slate-300">
        {stats?.attack ?? "—"}
      </td>
      <td className="px-4 py-3 whitespace-nowrap tabular-nums text-slate-300">
        {stats?.defense ?? "—"}
      </td>
      <td className="px-4 py-3 whitespace-nowrap tabular-nums text-slate-300">
        {stats?.specialAttack ?? "—"}
      </td>
      <td className="px-4 py-3 whitespace-nowrap tabular-nums text-slate-300">
        {stats?.specialDefense ?? "—"}
      </td>
      <td className="px-4 py-3 whitespace-nowrap tabular-nums text-slate-300">
        {stats?.speed ?? "—"}
      </td>
      <td className="px-4 py-3">
        {isOwner ? (
          <button
            type="button"
            onClick={() => onToggleInPool(row.key)}
            className={`rounded-lg px-2 py-1 text-xs font-semibold ${
              row.is_in_pool
                ? "bg-emerald-500/10 text-emerald-200"
                : "bg-slate-800 text-slate-400"
            }`}
          >
            {row.is_in_pool ? "In" : "Off"}
          </button>
        ) : (
          <span
            className={`text-xs font-semibold ${
              row.is_in_pool ? "text-emerald-300" : "text-slate-500"
            }`}
          >
            {row.is_in_pool ? "In pool" : "Off pool"}
          </span>
        )}
      </td>
    </tr>
  );
});


/**
 * Client component that loads and renders the league's draft pools.
 *
 * Handles authentication, league/season resolution, the list of saved draft
 * pools, the default full-national-dex working state, staged inline editing,
 * CSV import/export, and the table + tier list views.
 *
 * @returns The pool page markup, loading placeholder, or error state.
 */
function PoolPageContent() {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const shellLeague = useShellLeague();
  /** The signed-in member's id; the shell resolved it before this page loaded. */
  const currentUserId = shellLeague.userId;
  /** True when the shell resolved no league for this member. */
  const shellLeagueMissing =
    !shellLeague.isResolving && !shellLeague.signedOut && !shellLeague.leagueId;

  useEffect(() => {
    if (shellLeague.signedOut) {
      router.replace("/");
    }
  }, [shellLeague.signedOut, router]);

  const [leagueId, setLeagueId] = useState<string | null>(null);
  const [leagueName, setLeagueName] = useState("");
  const [seasonId, setSeasonId] = useState<string | null>(null);
  /** Season name or "Season N", shown in the page heading. */
  const [seasonLabel, setSeasonLabel] = useState("");
  const [pools, setPools] = useState<PoolSummary[]>([]);
  const [activePoolId, setActivePoolId] = useState<string | null>(null);
  const [poolName, setPoolName] = useState("");
  const [savedPoolName, setSavedPoolName] = useState("");
  const [isOwner, setIsOwner] = useState(false);
  const [isCurrentSeason, setIsCurrentSeason] = useState(true);
  const [rows, setRows] = useState<PoolPokemonRow[]>([]);
  const [savedRows, setSavedRows] = useState<PoolPokemonRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  /**
   * Whether the active pool's rows (and therefore the totals derived from them)
   * are being loaded. The page shows the loading gif in the table area while
   * this is true, on first open and whenever the pool selection changes.
   */
  const [isPoolLoading, setIsPoolLoading] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  /** How many Pokémon the owner wants the randomizer to put in the pool. */
  const [randomizeCount, setRandomizeCount] = useState("10");

  const [selectedTab, setSelectedTab] = useState<"table" | "tiers">("table");
  const [sortKey, setSortKey] = useState<SortKey>("dex");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [filters, setFilters] = useState({
    name: "",
    type: "all",
    generation: "all",
    status: "all",
  });
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  /*
   * Table-tab paging only. The rows themselves are never paged: the tier cards,
   * CSV export/import, bulk selection and the save/diff all read the full
   * working set, so paging here limits rendering, not state.
   */
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  /** Table wrapper scrolled back to the top when pagination changes pages. */
  const poolTableRef = useRef<HTMLDivElement | null>(null);
  const nextClientKeyRef = useRef(1);
  /**
   * The pool whose rows are already in state. Saving a new pool refreshes its
   * rows before selecting it, so the selection effect can skip a second fetch
   * (and a second loading spinner) for data that is already loaded.
   */
  const loadedRowsPoolRef = useRef<string | null>(null);
  /** Whether the loaded rows are the read-only in-pool subset. */
  const loadedRowsInPoolOnlyRef = useRef(false);

  /**
   * Whether the pool can be changed. A past season's pool is a record: the owner can
   * read it, but saving would rewrite a season that is already closed.
   */
  const canEdit = isOwner && isCurrentSeason;

  const isDirty = useMemo(() => {
    if (poolName.trim() !== savedPoolName) {
      return true;
    }
    if (rows.length !== savedRows.length) {
      return true;
    }
    const savedMap = new Map(savedRows.map((row) => [row.key, row]));
    for (const row of rows) {
      const saved = savedMap.get(row.key);
      if (
        !saved ||
        saved.pokemon_id !== row.pokemon_id ||
        saved.species_name !== row.species_name ||
        saved.tier_value !== row.tier_value ||
        saved.is_in_pool !== row.is_in_pool ||
        saved.notes !== row.notes
      ) {
        return true;
      }
    }
    return false;
  }, [rows, savedRows, poolName, savedPoolName]);

  useUnsavedChangesPrompt({
    isDirty,
    confirm,
    detail: "Your unsaved draft pool changes are discarded.",
  });

  useEffect(() => {
    if (shellLeague.isResolving || shellLeague.signedOut) {
      return;
    }

    if (!shellLeague.leagueId || !currentUserId) {
      return;
    }

    const selectedLeagueId = shellLeague.leagueId;
    const userId = currentUserId;

    /** Loads the pool-related data for the selected league. */
    async function loadLeague() {
      try {
        setError(null);
        setSuccessMessage(null);

        const league = await loadPoolLeague(selectedLeagueId);

        if (!league) {
          setError("This league could not be loaded.");
          return;
        }

        const resolvedLeagueId = league.id;
        setLeagueId(resolvedLeagueId);
        setLeagueName(league.name || "");
        setIsOwner(league.owner_id === userId);

        const { data: seasonRow, error: seasonError } =
          await loadSeason<{ id: string; season_number: number; name: string | null }>(
            resolvedLeagueId,
            "id, season_number, name",
            getSelectedSeason(resolvedLeagueId),
          );

        if (seasonError || !seasonRow) {
          setError("This league has no active season.");
          return;
        }

        const resolvedSeasonId = seasonRow.id;
        setSeasonId(resolvedSeasonId);
        setSeasonLabel(formatSeasonLabel(seasonRow));
        const seasonIsCurrent = await checkIsCurrentSeason(
          resolvedLeagueId,
          resolvedSeasonId,
        );
        setIsCurrentSeason(seasonIsCurrent);

        const visiblePools = await loadSavedPools(
          resolvedLeagueId,
          resolvedSeasonId,
        );

        setPools(visiblePools);

        if (visiblePools.length === 0) {
          setActivePoolId(null);
          setPoolName("");
          setSavedPoolName("");
          return;
        }

        // Always land on the pool the season actually uses when one is set.
        setActivePoolId(
          (visiblePools.find((pool) => pool.is_active) ?? visiblePools[0]).id,
        );
      } catch (caughtError) {
        const message =
          caughtError instanceof Error
            ? caughtError.message
            : "The draft pools could not be loaded.";
        setError(message);
      } finally {
        setIsLoading(false);
      }
    }

    loadLeague();
  }, [
    router,
    shellLeague.leagueId,
    shellLeague.isResolving,
    shellLeague.signedOut,
    currentUserId,
  ]);

  // Load the rows for the active pool; an owner with no saved pool gets the
  // default full-national-dex working state. The table-area gif stays up until
  // both the rows and the totals derived from them are ready.
  useEffect(() => {
    let cancelled = false;

    /** Loads the Pokémon rows for {@link activePoolId}. */
    async function loadPoolPokemon() {
      const inPoolOnly = !isOwner || !isCurrentSeason;

      if (!activePoolId) {
        /*
         * Wait for the league/pools load to finish before deciding there is
         * nothing to show. Otherwise the first mount (no active pool chosen
         * yet) clears the loading flag early and the table flashes empty
         * between the page load and the rows effect for the selected pool.
         */
        if (isLoading) {
          return;
        }

        setIsPoolLoading(true);

        const defaultRows =
          isOwner && isCurrentSeason ? buildDefaultRows() : [];

        if (cancelled) {
          return;
        }

        setRows(defaultRows);
        setSavedRows([]);
        setSelectedIds(new Set());
        loadedRowsPoolRef.current = null;
        loadedRowsInPoolOnlyRef.current = false;
        setIsPoolLoading(false);
        return;
      }

      /*
       * Saving a brand-new pool refreshes its rows itself and then selects it.
       * The rows are already in state, so skip the fetch that the selection
       * would otherwise trigger rather than showing the gif a second time.
       */
      if (
        loadedRowsPoolRef.current === activePoolId &&
        loadedRowsInPoolOnlyRef.current === inPoolOnly
      ) {
        setIsPoolLoading(false);
        return;
      }

      setIsPoolLoading(true);
      /*
       * Drop the previous pool's rows before fetching. They are hidden by the
       * loading panel, but leaving them in state would let Export CSV or Save
       * act on the wrong pool during the gap.
       */
      loadedRowsPoolRef.current = null;
      setRows([]);
      setSavedRows([]);
      setSelectedIds(new Set());

      const pool = pools.find((candidate) => candidate.id === activePoolId);
      setPoolName(pool?.name ?? "");
      setSavedPoolName(pool?.name ?? "");

      try {
        /*
         * Read-only members only need the species actually in the pool. The
         * full table (including off-pool species) is an owner editing concern,
         * so keeping it out of their response is a direct egress saving.
         */
        const refreshed = await fetchPoolRows(activePoolId, { inPoolOnly });

        if (cancelled) {
          return;
        }

        // An owner's empty pool is "unconfigured": present it as the default
        // working set (full national dex, off pool) rather than a blank table,
        // and treat it as the saved base so nothing looks dirty on first load.
        const baseRows =
          refreshed.length === 0 && isOwner && isCurrentSeason
            ? buildDefaultRows()
            : refreshed;

        setRows(baseRows);
        setSavedRows(baseRows);
        setSelectedIds(new Set());
        loadedRowsPoolRef.current = activePoolId;
        loadedRowsInPoolOnlyRef.current = inPoolOnly;
      } catch (caughtError) {
        if (cancelled) {
          return;
        }

        setError(
          caughtError instanceof Error
            ? caughtError.message
            : "The pool could not be loaded.",
        );
        setRows([]);
        setSavedRows([]);
        loadedRowsPoolRef.current = activePoolId;
        loadedRowsInPoolOnlyRef.current = inPoolOnly;
      } finally {
        if (!cancelled) {
          setIsPoolLoading(false);
        }
      }
    }

    void loadPoolPokemon();

    return () => {
      cancelled = true;
    };
  }, [activePoolId, pools, isOwner, isCurrentSeason, isLoading]);

  /** Resets the working state to a brand-new, unsaved pool. */
  async function startNewPool() {
    if (!leagueId || !seasonId) {
      return;
    }
    if (isDirty) {
      const discard = await confirm({
        title: "Discard unsaved changes?",
        detail: "Starting a new pool clears everything you have not saved",
        confirmLabel: "Discard and start new",
        tone: "danger",
      });
      if (!discard) {
        return;
      }
    }
    setActivePoolId(null);
    setPoolName("");
    setSavedPoolName("");
    setSelectedIds(new Set());
    setPage(1);
    // A new pool starts from the full default pool so every Pokémon is
    // available to toggle, exactly as the page does before the first save.
    setRows(buildDefaultRows());
    setSavedRows([]);
    setIsPoolLoading(false);
    loadedRowsPoolRef.current = null;
    setError(null);
    setSuccessMessage(null);
  }

  /** Switches the active Saved Draft Pools selection, guarding unsaved edits. */
  async function handlePoolSwitch(nextPoolId: string) {
    if (nextPoolId === activePoolId) {
      return;
    }
    if (isDirty) {
      const discard = await confirm({
        title: "Discard unsaved changes?",
        detail: "Switching pools clears everything you have not saved",
        confirmLabel: "Discard and switch",
        tone: "danger",
      });
      if (!discard) {
        return;
      }
    }
    if (nextPoolId === "") {
      await startNewPool();
      return;
    }
    const nextPool = pools.find((pool) => pool.id === nextPoolId);

    if (!nextPool) {
      setError("Choose a saved draft pool.");
      return;
    }

    setPoolName(nextPool.name);
    setSavedPoolName(nextPool.name);
    setIsPoolLoading(true);
    setRows([]);
    setSavedRows([]);
    setSelectedIds(new Set());
    setPage(1);
    loadedRowsPoolRef.current = null;
    setActivePoolId(nextPoolId);
  }

  /** Saves staged edits, creating the pool on first save if needed. */
  async function handleSave() {
    if (!canEdit || isBusy) {
      return;
    }

    setIsBusy(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const trimmedName = poolName.trim();
      if (!trimmedName) {
        setError("Pool name cannot be empty.");
        return;
      }

      // The dropdown must never carry two pools with the same name: reject a
      // new pool or a rename that collides with another saved pool in the season.
      const duplicateName = pools.some(
        (pool) =>
          pool.id !== activePoolId &&
          pool.name.trim().toLowerCase() === trimmedName.toLowerCase(),
      );
      if (duplicateName) {
        setError(`A saved pool named "${trimmedName}" already exists.`);
        return;
      }


      if (!leagueId || !seasonId || !currentUserId) {
        throw new Error("You must be signed in to save a draft pool.");
      }

      const targetPoolId = await savePoolRows({
        poolId: activePoolId,
        name: trimmedName,
        rows,
        savedRows,
        leagueId,
        seasonId,
        userId: currentUserId,
      });

      // Refresh from the database so new rows get real ids and dirty clears.
      const refreshed = await fetchPoolRows(targetPoolId);
      setRows(refreshed);
      setSavedRows(refreshed);
      loadedRowsPoolRef.current = targetPoolId;
      loadedRowsInPoolOnlyRef.current = false;
      setPoolName(trimmedName);
      setSavedPoolName(trimmedName);
      if (activePoolId !== targetPoolId) {
        setPools((current) =>
          current.some((pool) => pool.id === targetPoolId)
            ? current
            : [...current, { id: targetPoolId, name: trimmedName, is_active: false }],
        );
        setActivePoolId(targetPoolId);
      } else {
        setPools((current) =>
          current.map((pool) =>
            pool.id === targetPoolId ? { ...pool, name: trimmedName } : pool,
          ),
        );
      }

      setSuccessMessage(`Saved "${trimmedName}".`);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to save the pool.",
      );
    } finally {
      setIsBusy(false);
    }
  }

  /** Marks the selected saved pool as the season's active draft pool. */
  async function handleSetActivePool() {
    if (!canEdit || isBusy || !activePoolId) {
      return;
    }
    if (isDirty) {
      setError("Save your changes before setting this as the active pool.");
      return;
    }

    setIsBusy(true);
    setError(null);
    setSuccessMessage(null);

    try {
      // The RPC clears any other active pool in the season and activates this
      // one in a single transaction, so the one-active-per-season index holds.
      await setActivePool(activePoolId);

      setPools((current) =>
        current.map((pool) => ({ ...pool, is_active: pool.id === activePoolId })),
      );
      setSuccessMessage(
        `"${poolName.trim() || "This pool"}" is now the active draft pool.`,
      );
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to set the active pool.",
      );
    } finally {
      setIsBusy(false);
    }
  }

  /**
   * Deletes the currently selected saved draft pool and its Pokémon rows.
   *
   * Confirms with the user first (destructive and discards unsaved changes).
   * After deletion the selection moves to the next remaining pool, or back to
   * the unsaved new-pool working state when no pools are left. Only the league
   * owner may delete.
   *
   * @returns A promise resolving once the pool is removed.
   */
  async function handleDeletePool() {
    if (!canEdit || isBusy || !activePoolId) {
      return;
    }

    const deletedPoolName = poolName.trim() || "this pool";
    const confirmed = await confirm({
      title: `Delete "${deletedPoolName}"?`,
      detail: isDirty
        ? "Your unsaved changes are discarded and the pool's Pokémon are removed"
        : "The pool and every Pokémon in it are removed",
      confirmLabel: "Delete pool",
      tone: "danger",
    });
    if (!confirmed) {
      return;
    }

    setIsBusy(true);
    setError(null);
    setSuccessMessage(null);

    try {
      await deletePool(activePoolId);

      const remaining = pools.filter((pool) => pool.id !== activePoolId);
      setPools(remaining);
      setSuccessMessage(`Deleted "${deletedPoolName}".`);

      // The loadPoolPokemon effect reacts to the new selection: the next
      // remaining pool's rows load, or the default new-pool working set when
      // nothing is left. Clear the deleted pool's rows meanwhile so the loading
      // gif replaces them and nothing can export or save stale contents.
      setIsPoolLoading(true);
      setRows([]);
      setSavedRows([]);
      setSelectedIds(new Set());
      setPage(1);
      loadedRowsPoolRef.current = null;
      const nextPool = remaining[0] ?? null;
      setPoolName(nextPool?.name ?? "");
      setSavedPoolName(nextPool?.name ?? "");
      setActivePoolId(nextPool?.id ?? null);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to delete the pool.",
      );
    } finally {
      setIsBusy(false);
    }
  }

  /**
   * Updates a row's tier value (staged until Save).
   *
   * Stable identity so the memoized table rows can skip re-rendering when an
   * unrelated control changes.
   */
  const handleTierChange = useCallback((rowId: string, nextTier: number) => {
    setRows((current) =>
      current.map((row) =>
        row.key === rowId ? { ...row, tier_value: nextTier } : row,
      ),
    );
  }, []);

  /**
   * Confirms a single Pokémon's tier change by persisting it immediately.
   *
   * Existing rows are updated by primary key; rows staged without a DB id
   * (e.g. CSV imports) are upserted on the pool's natural key and adopt the
   * generated id so they no longer read as pending. Only the owner may confirm.
   *
   * @param rowId - The client key of the row whose tier change to confirm.
   * @returns A promise resolving once the write completes.
   */
  async function handleConfirmTier(rowId: string) {
    if (!canEdit || isBusy) {
      return;
    }

    const row = rows.find((candidate) => candidate.key === rowId);
    if (!row || !activePoolId) {
      return;
    }

    setIsBusy(true);
    setError(null);
    setSuccessMessage(null);

    try {
      if (row.id) {
        await updatePoolRowTier(row.id, row.tier_value);

        setSavedRows((current) =>
          current.map((saved) =>
            saved.key === rowId
              ? { ...saved, tier_value: row.tier_value }
              : saved,
          ),
        );
      } else {
        const newId = createUuid();
        await upsertPoolRow(row, activePoolId, newId);

        setRows((current) =>
          current.map((candidate) =>
            candidate.key === rowId ? { ...candidate, id: newId } : candidate,
          ),
        );
        setSavedRows((current) => [
          ...current.filter((saved) => saved.pokemon_id !== row.pokemon_id),
          { ...row, id: newId },
        ]);
      }

      setSuccessMessage(
        `Confirmed ${row.species_name} as ${tierLabel(row.tier_value)}.`,
      );
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to confirm the tier change.",
      );
    } finally {
      setIsBusy(false);
    }
  }

  /** Toggles whether a pool row is available for drafting (staged). */
  const handleToggleInPool = useCallback((rowId: string) => {
    setRows((current) =>
      current.map((row) =>
        row.key === rowId ? { ...row, is_in_pool: !row.is_in_pool } : row,
      ),
    );
  }, []);

  /** Stages removal of a Pokémon from the pool (persisted on Save). */
  function handleRemovePokemon(rowId: string) {
    setRows((current) =>
      current.filter((row) => row.key !== rowId),
    );
  }

  /**
   * Toggles a row's selection for bulk actions.
   *
   * Stable identity so the memoized table rows can skip re-rendering when an
   * unrelated control changes.
   */
  const toggleSelection = useCallback((rowId: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(rowId)) {
        next.delete(rowId);
      } else {
        next.add(rowId);
      }
      return next;
    });
  }, []);

  /** Applies a bulk status change to all selected rows. */
  function handleBulkStatus(nextInPool: boolean) {
    setRows((current) =>
      current.map((row) =>
        selectedIds.has(row.key)
          ? { ...row, is_in_pool: nextInPool }
          : row,
      ),
    );
  }

  /**
   * Replaces the in-pool selection with the requested number of Pokémon drawn
   * uniformly at random from the full default pool.
   *
   * The shuffle is Fisher-Yates so every Pokémon is equally likely to land in
   * the chosen slice. Tiers and notes are left untouched; only `is_in_pool`
   * changes, and the result is staged until Save like every other pool edit.
   */
  function handleRandomizePool() {
    if (!canEdit || isBusy || rows.length === 0) {
      return;
    }

    setError(null);
    setSuccessMessage(null);

    let requested: number;

    try {
      requested = requireInteger(randomizeCount, "Pokémon count", 1);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Enter how many Pokémon to randomly select.",
      );
      return;
    }

    /*
     * The draw only considers base species and regional variants. Megas,
     * Gigantamax forms, cosmetic variants, and other alternate forms are not
     * separate draft choices, even when they are in the working set.
     */
    const candidates = rows.filter((row) =>
      isBaseOrRegionalForm(row.pokemon_id),
    );

    if (candidates.length === 0) {
      setError("There are no base-form Pokémon to randomize.");
      return;
    }

    const count = Math.min(Math.floor(requested), candidates.length);
    const shuffled = [...candidates];

    for (let index = shuffled.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [shuffled[index], shuffled[swapIndex]] = [
        shuffled[swapIndex],
        shuffled[index],
      ];
    }

    const chosen = new Set(shuffled.slice(0, count).map((row) => row.key));

    setRows((current) =>
      current.map((row) => ({
        ...row,
        is_in_pool: chosen.has(row.key),
      })),
    );
    setSelectedIds(new Set());
    setSuccessMessage(
      `Randomly selected ${count} Pokémon for this pool. Save to persist the result.`,
    );
  }

  /** Stages removal of all selected rows from the pool. */
  function handleBulkRemove() {
    setRows((current) =>
      current.filter((row) => !selectedIds.has(row.key)),
    );
    setSelectedIds(new Set());
  }

  /**
   * Removes one rare-species category from the current selection.
   *
   * Only the checkboxes change. The rows keep their in-pool status and tiers, so
   * this is a way to carve legendaries, mythicals or Gigantamax forms out of a
   * bulk edit without disturbing anything else.
   *
   * @param category - Which classification to uncheck.
   */
  function handleDeselectRarity(
    category: "legendary" | "mythical" | "mega" | "gmax",
  ) {
    setSelectedIds((current) => {
      const next = new Set(current);

      for (const row of rows) {
        if (!next.has(row.key)) {
          continue;
        }

        const rarity = getPokemonRarity(row.pokemon_id);
        const matches =
          (category === "legendary" && rarity.isLegendary) ||
          (category === "mythical" && rarity.isMythical) ||
          (category === "mega" && rarity.isMega) ||
          (category === "gmax" && rarity.isGigantamax);

        if (matches) {
          next.delete(row.key);
        }
      }

      return next;
    });
  }

  /** Builds and downloads a CSV export of the current staged pool. */
  function handleExportCsv() {
    const header = ["pokemon_name", "tier", "status", "notes"];
    const csvLines = rows.map((row) => {
      const status = row.is_in_pool ? "in_pool" : "off_pool";
      const tier = row.is_in_pool ? String(row.tier_value) : "0";
      const notes = row.notes ?? "";
      return [row.species_name, tier, status, notes]
        .map((cell) =>
          /[",\n]/.test(cell)
            ? `"${cell.replace(/"/g, '""')}"`
            : cell,
        )
        .join(",");
    });

    const csv = [header.join(","), ...csvLines].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeName = (poolName || "draft-pool").replace(/[^\w-]+/g, "-");
    link.href = url;
    link.download = `${safeName}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  /** Imports a CSV file, resolving names against the catalog and staging rows. */
  async function handleImportCsvFile(file: File) {
    if (!file || isBusy || !canEdit) {
      return;
    }

    setIsBusy(true);
    setError(null);
    setSuccessMessage(null);

    try {
      requireImportFile(file, "CSV file", [".csv"]);

      if (file.size > MAX_CSV_BYTES) {
        setError("CSV file must be 1 MB or smaller.");
        return;
      }

      const text = await file.text();
      const lines = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);

      if (lines.length === 0) {
        setError("CSV file is empty.");
        return;
      }

      if (lines.length > MAX_CSV_ROWS) {
        setError(
          `CSV file must have ${MAX_CSV_ROWS.toLocaleString()} rows or fewer.`,
        );
        return;
      }

      const imported: Array<{
        name: string;
        tier: number;
        inPool: boolean;
        notes: string;
      }> = [];

      for (const line of lines) {
        const cells = parseCsvLine(line);
        const name = cells[0] ?? "";
        const tier = Number(cells[1] ?? 0);
        const status = (cells[2] ?? "").toLowerCase();
        const notes = cells[3] ?? "";
        if (!name) {
          continue;
        }
        imported.push({
          name,
          tier: Number.isFinite(tier)
            ? Math.min(MAX_TIER, Math.max(0, Math.floor(tier)))
            : 0,
          inPool: status !== "off_pool",
          notes,
        });
      }

      if (imported.length === 0) {
        setError("No valid rows found in the CSV file.");
        return;
      }

      // Build the staged result in a slug-keyed map seeded with the current
      // rows so each CSV name updates its existing row (or merges into an
      // earlier import of the same slug) rather than producing duplicates.
      const importedRows = new Map<string, PoolPokemonRow>(
        rows.map((row) => [row.pokemon_id, row]),
      );
      let addedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;
      const skippedNames: string[] = [];

      for (const entry of imported) {
        // Resolve to a species or a distinct alternate form (regionals, Rotom
        // appliances, Deoxys formes, etc.); "(No Mega)" style names collapse to
        // their base species via the variant fallback.
        const match = await matchPokemonName(entry.name);
        if (!match) {
          skippedCount += 1;
          skippedNames.push(entry.name);
          continue;
        }

        const existing = importedRows.get(match.slug);
        if (existing) {
          importedRows.set(match.slug, {
            ...existing,
            tier_value: entry.tier,
            is_in_pool: entry.inPool,
            notes: entry.notes || existing.notes,
          });
          updatedCount += 1;
          continue;
        }

        importedRows.set(match.slug, {
          key: `new-${nextClientKeyRef.current++}`,
          id: null,
          dex: match.dexNumber,
          spriteId: match.spriteId,
          pokemon_id: match.slug,
          species_name: match.name,
          tier_value: entry.tier,
          is_in_pool: entry.inPool,
          type_primary: match.types[0] ?? null,
          type_secondary: match.types[1] ?? null,
          bst: match.bst,
          generation: match.generation,
          notes: entry.notes || null,
        });
        addedCount += 1;
      }

      setRows([...importedRows.values()]);

      // Report the full breakdown so a silently dropped name is visible: how many
      // rows were added, how many updated existing rows, and which names failed to
      // resolve (listing them, since an unresolved form/regional is the usual cause
      // of an "imported fewer than expected" result).
      const skippedDetail =
        skippedCount > 0
          ? ` Skipped ${skippedCount} unknown: ${skippedNames.slice(0, 12).join(", ")}${skippedCount > 12 ? ", …" : ""}.`
          : "";
      setSuccessMessage(
        `Imported ${imported.length} rows (${addedCount} new, ${updatedCount} updated).${skippedDetail}`,
      );
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to import the CSV file.",
      );
    } finally {
      setIsBusy(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  const inPoolCount = rows.filter((row) => row.is_in_pool).length;
  const tieredCount = rows.filter((row) => row.is_in_pool && row.tier_value > 0).length;
  const untieredCount = inPoolCount - tieredCount;

  // The active pool is the season's draft pool; used to badge the dropdown and
  // to disable the Set Pool button once this pool already holds that role.
  const selectedPool = pools.find((pool) => pool.id === activePoolId) ?? null;
  const selectedPoolIsActive = selectedPool?.is_active ?? false;

  /**
   * How many selected rows fall into each rare-species category.
   *
   * Derived from the selection rather than stored per row, so a button can say
   * exactly how many checkboxes it would remove and stay disabled when its
   * category has none.
   */
  const selectedRarityCounts = useMemo(() => {
    const counts = { legendary: 0, mythical: 0, mega: 0, gmax: 0 };

    for (const row of rows) {
      if (!selectedIds.has(row.key)) {
        continue;
      }

      const rarity = getPokemonRarity(row.pokemon_id);
      if (rarity.isLegendary) {
        counts.legendary += 1;
      }
      if (rarity.isMythical) {
        counts.mythical += 1;
      }
      if (rarity.isMega) {
        counts.mega += 1;
      }
      if (rarity.isGigantamax) {
        counts.gmax += 1;
      }
    }

    return counts;
  }, [rows, selectedIds]);

  const availableTypes = useMemo(() => {
    const types = new Set<string>();
    for (const row of rows) {
      if (row.type_primary) {
        types.add(row.type_primary);
      }
      if (row.type_secondary) {
        types.add(row.type_secondary);
      }
    }
    return [...types].sort();
  }, [rows]);

  const availableGenerations = useMemo(() => {
    const gens = new Set<string>();
    for (const row of rows) {
      if (row.generation) {
        gens.add(row.generation);
      }
    }
    return [...gens].sort();
  }, [rows]);

  // The name box is the only control that changes on every keystroke, so it is
  // deferred: the input stays controlled by the live value while the table
  // re-filters against the previous one at a lower priority, keeping typing
  // responsive even though the table lists the entire pool.
  const deferredNameFilter = useDeferredValue(filters.name);

  // Read-only viewers only receive in-pool rows, so the status filter has no
  // off-pool option to offer and a stale "off" choice must not blank the table.
  const effectiveStatus = canEdit ? filters.status : "all";

  const filteredRows = useMemo(() => {
    const query = deferredNameFilter.trim().toLowerCase();
    const next = rows.filter((row) => {
      if (effectiveStatus === "in" && !row.is_in_pool) {
        return false;
      }
      if (effectiveStatus === "out" && row.is_in_pool) {
        return false;
      }
      if (
        filters.type !== "all" &&
        row.type_primary !== filters.type &&
        row.type_secondary !== filters.type
      ) {
        return false;
      }
      if (
        filters.generation !== "all" &&
        row.generation !== filters.generation
      ) {
        return false;
      }
      if (query && !row.species_name.toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });

    const direction = sortDir === "asc" ? 1 : -1;
    return next.sort((a, b) => {
      switch (sortKey) {
        case "dex": {
          const byDex = (a.dex - b.dex) * direction;

          if (byDex !== 0) {
            return byDex;
          }

          /*
           * Alternate forms share their base species' dex number, and a saved
           * pool comes back in primary-key order, so without this tie-break a
           * Mega or Gigantamax row can land before the species it transforms
           * from. A base species' sprite id is its dex number while forms use
           * 10001+, so ascending sprite id keeps the original first and the
           * remaining forms in the order PokeAPI lists them. The tie-break is
           * deliberately not reversed with `direction`: the original form stays
           * first even when the dex order is descending.
           */
          return a.spriteId - b.spriteId;
        }
        case "name":
          return a.species_name.localeCompare(b.species_name) * direction;
        case "type":
          return ((a.type_primary ?? "") + (a.type_secondary ?? "")).localeCompare(
            (b.type_primary ?? "") + (b.type_secondary ?? ""),
          ) * direction;
        case "bst":
          return ((a.bst ?? -1) - (b.bst ?? -1)) * direction;
        case "gen":
          return ((a.generation ?? "")).localeCompare(b.generation ?? "") * direction;
        case "status":
          return (Number(a.is_in_pool) - Number(b.is_in_pool)) * direction;
        case "tier":
          return (a.tier_value - b.tier_value) * direction;
        case "hp":
        case "attack":
        case "defense":
        case "specialAttack":
        case "specialDefense":
        case "speed":
          return (
            (getPokemonDetailsBySlug(a.pokemon_id)?.stats?.[sortKey] ?? -1) -
            (getPokemonDetailsBySlug(b.pokemon_id)?.stats?.[sortKey] ?? -1)
          ) * direction;
      }
    });
  }, [rows, filters, deferredNameFilter, sortKey, sortDir, effectiveStatus]);

  /*
   * Clamp rather than store the page: bulk removal and a shrinking filter can
   * leave the member on a page past the end. Deriving the visible page from the
   * filtered count keeps the slice valid on the same render.
   */
  const tablePageCount = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const tablePage = Math.min(page, tablePageCount);
  const pageRows = useMemo(
    () =>
      filteredRows.slice(
        (tablePage - 1) * pageSize,
        tablePage * pageSize,
      ),
    [filteredRows, tablePage, pageSize],
  );

  // A Pokémon's persisted (saved) tier is the "known" value the tier cards
  // group by; a staged tier change does not move the card until confirmed.
  const savedTierByKey = useMemo(() => {
    const tiers = new Map<string, number>();
    for (const saved of savedRows) {
      tiers.set(saved.key, saved.tier_value);
    }
    return tiers;
  }, [savedRows]);

  const groupedByTier = useMemo(() => {
    const groups = new Map<number, PoolPokemonRow[]>();
    const poolRows = filteredRows.filter((row) => row.is_in_pool);

    for (const row of poolRows) {
      // Group by the saved tier so a card stays in place while its tier edit is
      // still pending; confirming the change moves it into the new group.
      const tier = savedTierByKey.get(row.key) ?? 0;
      const list = groups.get(tier) ?? [];
      list.push(row);
      groups.set(tier, list);
    }

    // Descending tiers, unranked (0) always last.
    const tiers = [...groups.keys()].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : b - a));
    return tiers.map((tier) => ({
      tier,
      label: tierLabel(tier),
      rows: groups.get(tier) ?? [],
    }));
  }, [filteredRows, savedTierByKey]);

  // Tier-card check marks stay disabled until a row's current tier differs
  // from the last-saved baseline; rows staged without a saved entry baseline at 0.
  const pendingTierKeys = useMemo(() => {
    const pending = new Set<string>();
    for (const row of rows) {
      if ((savedTierByKey.get(row.key) ?? 0) !== row.tier_value) {
        pending.add(row.key);
      }
    }
    return pending;
  }, [rows, savedTierByKey]);

  /** Toggles the sort key/direction when a sortable header is clicked. */
  function handleSort(key: SortKey) {
    setPage(1);
    if (key === sortKey) {
      setSortDir((current) => (current === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      // Every new column starts highest-first, including the text columns,
      // so a header's first click always orders descending.
      setSortDir("desc");
    }
  }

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

  if (shellLeagueMissing) {
    return (
      <PageShellError>
        You are not a member of any active league.
      </PageShellError>
    );
  }

  if (isLoading) {
    return <PageShellLoading label="Loading draft pool" />;
  }

  return (
    <PageShell columnClassName="mx-auto max-w-[96rem] space-y-8">
      <header className="space-y-2">
          <h1 className="text-2xl font-bold text-white">Draft Pool</h1>
          {(leagueName || seasonLabel) && (
            <p className="text-sm text-slate-400">
              {leagueName}
              {leagueName && seasonLabel ? " • " : ""}
              {seasonLabel}
            </p>
          )}
        </header>

        {error && (
          <div className="rounded-xl border border-red-800 bg-red-950/60 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        )}

        {successMessage && (
          <div className="rounded-xl border border-emerald-800 bg-emerald-950/60 px-4 py-3 text-sm text-emerald-200">
            {successMessage}
          </div>
        )}

        {isDirty && (
          <div className="rounded-xl border border-amber-800 bg-amber-950/60 px-4 py-3 text-sm text-amber-200">
            You have unsaved changes. Click Save to persist them.
          </div>
        )}

        {!canEdit && (
          <p className="rounded-xl border border-amber-800 bg-amber-950/60 px-4 py-3 text-sm text-amber-200">
            {isCurrentSeason
              ? "Read-only view: only the league owner can edit the draft pool. Only Pokémon currently in the pool are shown."
              : "Read-only history: this is not the league's current season, so its pool cannot be changed. Only Pokémon currently in the pool are shown."}
          </p>
        )}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-xl sm:p-6 shadow-slate-950/40">
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center md:justify-between">
              <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
                <label className="flex items-center gap-2 text-sm text-slate-300">
                  <span className="whitespace-nowrap">Saved Draft Pools</span>
                  <select
                    value={activePoolId ?? ""}
                    onChange={(event) => void handlePoolSwitch(event.target.value)}
                    disabled={pools.length === 0}
                    className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-amber-400"
                  >
                    {pools.length === 0 ? (
                      <option value="">Empty</option>
                    ) : (
                      pools.map((pool) => (
                        <option key={pool.id} value={pool.id}>
                          {pool.is_active ? `${pool.name} (active)` : pool.name}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                {canEdit && (
                  <label className="flex items-center gap-2 text-sm text-slate-300">
                    <span className="whitespace-nowrap">Name</span>
                    <input
                      value={poolName}
                      onChange={(event) => setPoolName(event.target.value)}
                      placeholder="Pool name"
                      maxLength={60}
                      required
                      className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-amber-400"
                    />
                    {selectedPoolIsActive && (
                      <span className="whitespace-nowrap rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-300">
                        Active
                      </span>
                    )}
                  </label>
                )}
              </div>

              {canEdit && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void startNewPool()}
                    disabled={isBusy || isPoolLoading}
                    className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-medium text-slate-300 transition hover:border-slate-600 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    New pool
                  </button>

                  {pools.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleDeletePool()}
                      disabled={isBusy || isPoolLoading || !activePoolId}
                      title={
                        activePoolId
                          ? "Delete the selected draft pool"
                          : "Select a saved pool to delete it"
                      }
                      className="rounded-xl border border-red-800 bg-red-950/60 px-4 py-2.5 text-sm font-medium text-red-200 transition hover:border-red-700 hover:bg-red-900/60 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Delete pool
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="h-px bg-slate-800/60" />
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={rows.length === 0}
                  className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-medium text-slate-300 transition hover:border-slate-600 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Export CSV
                </button>

                {canEdit && (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,text/csv"
                      className="hidden"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) {
                          void handleImportCsvFile(file);
                        }
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isBusy || isPoolLoading}
                      className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-medium text-slate-300 transition hover:border-slate-600 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Import CSV
                    </button>
                  </>
                )}

                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2">
                    <label className="flex items-center gap-2 text-xs text-slate-400">
                      <span className="whitespace-nowrap">Randomize</span>
                      <input
                        type="number"
                        min={1}
                        max={rows.length}
                        step={1}
                        value={randomizeCount}
                        onChange={(event) =>
                          setRandomizeCount(event.target.value)
                        }
                        className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100 outline-none transition focus:border-amber-400"
                      />
                      <span className="whitespace-nowrap">Pokémon</span>
                    </label>
                    <button
                      type="button"
                      onClick={handleRandomizePool}
                      disabled={isBusy || isPoolLoading || rows.length === 0}
                      title="Replace the in-pool selection with this many randomly chosen Pokémon"
                      className="rounded-lg border border-amber-500/60 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Randomize
                    </button>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => void handleSetActivePool()}
                    disabled={isBusy || isPoolLoading || !activePoolId || isDirty || selectedPoolIsActive}
                    title={
                      selectedPoolIsActive
                        ? "This pool is already the active draft pool"
                        : isDirty
                          ? "Save your changes first"
                          : "Set this pool as the one the draft uses"
                    }
                    className="rounded-xl border border-sky-500/60 bg-sky-500/10 px-4 py-2.5 text-sm font-semibold text-sky-200 transition hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {selectedPoolIsActive ? "Active Pool" : "Set Pool"}
                  </button>
                )}

                {canEdit && (
                  <button
                    type="button"
                    onClick={() => void handleSave()}
                    disabled={isBusy || !isDirty}
                    className="rounded-xl border border-emerald-500/60 bg-emerald-500/10 px-4 py-2.5 text-sm font-semibold text-emerald-200 transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {isBusy ? "Saving..." : "Save"}
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {isPoolLoading ? (
          <section className="flex min-h-[22rem] items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/80 p-8 shadow-xl shadow-slate-950/40">
            <LoadingGif label="Loading draft pool" />
          </section>
        ) : (
          <>
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-emerald-800 bg-emerald-950/40 p-5">
            <p className="text-xs uppercase tracking-wider text-emerald-300">
              In Pool
            </p>
            <p className="mt-1 text-2xl font-bold text-emerald-200">{inPoolCount}</p>
          </div>
          <div className="rounded-2xl border border-amber-800 bg-amber-950/40 p-5">
            <p className="text-xs uppercase tracking-wider text-amber-300">Tiered</p>
            <p className="mt-1 text-2xl font-bold text-amber-200">{tieredCount}</p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <p className="text-xs uppercase tracking-wider text-slate-400">
              Not Tiered
            </p>
            <p className="mt-1 text-2xl font-bold text-slate-200">{untieredCount}</p>
          </div>
        </section>
        <div className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/80 p-4 sm:flex-row sm:items-center">
          <div className="flex shrink-0 items-center gap-2 text-sm">
            {(
              [
                { key: "table", label: "Table" },
                { key: "tiers", label: "Tiers" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setSelectedTab(tab.key)}
                className={`rounded-xl border px-4 py-2 font-medium transition ${
                  selectedTab === tab.key
                    ? "border-amber-400 bg-amber-500/10 text-amber-200"
                    : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <>
              <input
                type="search"
                value={filters.name}
                onChange={(event) => {
                  setFilters((current) => ({
                    ...current,
                    name: event.target.value,
                  }));
                  setPage(1);
                }}
                placeholder="Search by name..."
                className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm text-slate-100 outline-none transition focus:border-amber-400"
              />
              <select
                value={filters.type}
                onChange={(event) => {
                  setFilters((current) => ({
                    ...current,
                    type: event.target.value,
                  }));
                  setPage(1);
                }}
                className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-amber-400"
              >
                <option value="all">All types</option>
                {availableTypes.map((type) => (
                  <option key={type} value={type}>
                    {type.charAt(0).toUpperCase() + type.slice(1)}
                  </option>
                ))}
              </select>
              <select
                value={filters.generation}
                onChange={(event) => {
                  setFilters((current) => ({
                    ...current,
                    generation: event.target.value,
                  }));
                  setPage(1);
                }}
                className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-amber-400"
              >
                <option value="all">All generations</option>
                {availableGenerations.map((gen) => (
                  <option key={gen} value={gen}>
                    {gen}
                  </option>
                ))}
              </select>
              {canEdit && (
                <select
                  value={filters.status}
                  onChange={(event) => {
                    setFilters((current) => ({
                      ...current,
                      status: event.target.value,
                    }));
                    setPage(1);
                  }}
                  className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-amber-400"
                >
                  <option value="all">All statuses</option>
                  <option value="in">In Pool</option>
                  <option value="out">Off Pool</option>
                </select>
              )}
          </>
        </div>

        {selectedTab === "table" && (
          <section className="space-y-4">
            {canEdit && selectedIds.size > 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-800 bg-amber-950/40 px-4 py-3 text-sm text-amber-200">
                <span>
                  {selectedIds.size} selected
                </span>
                <button
                  type="button"
                  onClick={() => handleBulkStatus(true)}
                  className="rounded-lg border border-emerald-700 bg-emerald-950/60 px-3 py-1.5 text-xs font-semibold text-emerald-200"
                >
                  Set in Pool
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkStatus(false)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300"
                >
                  Set Off Pool
                </button>
                <button
                  type="button"
                  onClick={handleBulkRemove}
                  className="rounded-lg border border-red-800 bg-red-950/60 px-3 py-1.5 text-xs font-semibold text-red-200"
                >
                  Remove
                </button>

                <span
                  className="mx-1 hidden h-5 w-px bg-amber-800/60 sm:block"
                  aria-hidden
                />

                {/*
                 * Category checkboxes, not pool state: these uncheck the selected
                 * Legendaries / Mythicals / Gigantamax forms so they are left out of
                 * the next bulk action. Nothing is written until Save.
                 */}
                <button
                  type="button"
                  onClick={() => handleDeselectRarity("legendary")}
                  disabled={selectedRarityCounts.legendary === 0}
                  title="Uncheck the selected Legendary Pokemon"
                  className="rounded-lg border border-amber-700 bg-amber-950/60 px-3 py-1.5 text-xs font-semibold text-amber-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Unselect Legendaries ({selectedRarityCounts.legendary})
                </button>
                <button
                  type="button"
                  onClick={() => handleDeselectRarity("mythical")}
                  disabled={selectedRarityCounts.mythical === 0}
                  title="Uncheck the selected Mythical Pokemon"
                  className="rounded-lg border border-amber-700 bg-amber-950/60 px-3 py-1.5 text-xs font-semibold text-amber-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Unselect Mythicals ({selectedRarityCounts.mythical})
                </button>
                <button
                  type="button"
                  onClick={() => handleDeselectRarity("mega")}
                  disabled={selectedRarityCounts.mega === 0}
                  title="Uncheck the selected Mega Evolutions"
                  className="rounded-lg border border-amber-700 bg-amber-950/60 px-3 py-1.5 text-xs font-semibold text-amber-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Unselect Megas ({selectedRarityCounts.mega})
                </button>
                <button
                  type="button"
                  onClick={() => handleDeselectRarity("gmax")}
                  disabled={selectedRarityCounts.gmax === 0}
                  title="Uncheck the selected Gigantamax Pokemon"
                  className="rounded-lg border border-amber-700 bg-amber-950/60 px-3 py-1.5 text-xs font-semibold text-amber-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Unselect Gigantamax ({selectedRarityCounts.gmax})
                </button>
              </div>
            )}

            <div
              ref={poolTableRef}
              className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/80 shadow-xl shadow-slate-950/40"
            >
              {filteredRows.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-400">
                  {rows.length === 0
                    ? canEdit
                      ? "No Pokémon yet. Save the pool to persist its contents."
                      : "The league owner has not set up the draft pool yet."
                    : "No Pokémon match the current filters."}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-center text-sm">
                    <thead className="border-b border-slate-800 bg-slate-950/60 text-xs uppercase tracking-wider text-slate-500">
                      <tr>
                        {canEdit && (
                          <th className="px-4 py-3" scope="col">
                            <input
                              type="checkbox"
                              checked={
                                filteredRows.length > 0 &&
                                filteredRows.every((row) =>
                                  selectedIds.has(row.key),
                                )
                              }
                              onChange={() => {
                                const allSelected = filteredRows.every((row) =>
                                  selectedIds.has(row.key),
                                );
                                setSelectedIds((current) => {
                                  const next = new Set(current);
                                  if (allSelected) {
                                    for (const row of filteredRows) {
                                      next.delete(row.key);
                                    }
                                  } else {
                                    for (const row of filteredRows) {
                                      next.add(row.key);
                                    }
                                  }
                                  return next;
                                });
                              }}
                              aria-label="Select all Pokémon in the current filtered list"
                              title="Select all Pokémon matching the current filters, across every page"
                              className="h-4 w-4 accent-emerald-500"
                            />
                          </th>
                        )}
                        <SortHeader label="Tier" column="tier" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                        <SortHeader label="Gen" column="gen" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                        <SortHeader label="Pokémon" column="name" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} left />
                        <SortHeader label="Type" column="type" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                        <SortHeader label="Dex" column="dex" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                        <th className="px-4 py-3 font-semibold">
                          Abilities
                        </th>
                        <SortHeader label="BST" column="bst" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} center />
                        <SortHeader label="HP" column="hp" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                        <SortHeader label="Atk" column="attack" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                        <SortHeader label="Def" column="defense" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                        <SortHeader label="SpA" column="specialAttack" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                        <SortHeader label="SpD" column="specialDefense" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                        <SortHeader label="Spe" column="speed" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                        <SortHeader label="Status" column="status" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                      </tr>
                    </thead>
                    <tbody>
                      {pageRows.map((row) => (
                        <PoolTableRow
                          key={row.key}
                          row={row}
                          isOwner={canEdit}
                          selected={selectedIds.has(row.key)}
                          onToggleSelection={toggleSelection}
                          onTierChange={handleTierChange}
                          onToggleInPool={handleToggleInPool}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <TablePagination
              page={tablePage}
              pageSize={pageSize}
              total={filteredRows.length}
              onPageChange={setPage}
              onPageSizeChange={handlePageSizeChange}
              scrollTargetRef={poolTableRef}
            />
          </section>
        )}
        {selectedTab === "tiers" && (
          <div className="space-y-6">
            {groupedByTier.length === 0 ? (
              <Card className="p-8 text-center text-sm text-slate-400">
                {rows.some((row) => row.is_in_pool)
                  ? "No in-pool Pokémon match the current filters."
                  : "No in-pool Pokémon to tier yet."}
              </Card>
            ) : (
              groupedByTier.map((group) => (
                <section
                  key={group.tier}
                  className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-xl sm:p-6 shadow-slate-950/40"
                >
                  <h2 className="mb-4 text-lg font-semibold text-white">
                    {group.label}
                    <span className="ml-2 text-sm font-normal text-slate-500">
                      {group.rows.length} Pokémon
                    </span>
                  </h2>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(13.5rem,1fr))] gap-2.5">
                    {group.rows.map((row) => (
                      <div
                        key={row.key}
                        className="rounded-xl border border-slate-800 bg-slate-950/60 p-2.5"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <Sprite spriteId={row.spriteId} name={row.species_name} size={56} />
                          <div className="min-w-0 flex-1">
                            <p
                              className="truncate text-sm font-medium text-slate-100"
                              title={row.species_name}
                            >
                              {row.species_name}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-1">
                              {row.type_primary ? (
                                <>
                                  <TypeBadge type={row.type_primary} />
                                  <TypeBadge type={row.type_secondary} />
                                </>
                              ) : (
                                <span className="text-xs text-slate-600">No data</span>
                              )}
                            </div>
                          </div>
                        </div>
                        {canEdit && (
                          <div className="mt-2 flex items-center gap-1.5">
                            <input
                              type="number"
                              min={0}
                              max={MAX_TIER}
                              step={1}
                              value={row.tier_value}
                              onChange={(event) =>
                                handleTierChange(
                                  row.key,
                                  parseTier(event.target.value, row.tier_value),
                                )
                              }
                              aria-label={`Tier for ${row.species_name}`}
                              className="w-14 shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 outline-none focus:border-amber-400"
                            />
                            <div className="ml-auto flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleConfirmTier(row.key)}
                                disabled={!pendingTierKeys.has(row.key) || isBusy}
                                title={
                                  pendingTierKeys.has(row.key)
                                    ? `Confirm tier ${tierLabel(row.tier_value)}`
                                    : "Change the tier to enable confirmation"
                                }
                                aria-label={`Confirm tier for ${row.species_name}`}
                                className="shrink-0 rounded-lg border border-emerald-500/60 bg-emerald-500/10 px-2 py-1 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-emerald-500/10"
                              >
                                ✓
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemovePokemon(row.key)}
                                aria-label={`Remove ${row.species_name}`}
                                className="shrink-0 rounded-lg border border-red-800 bg-red-950/60 px-2 py-1 text-xs font-bold text-red-200 transition hover:bg-red-900/60"
                              >
                                X
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              ))
            )}
          </div>
        )}
          </>
        )}

      {confirmDialog}
    </PageShell>
  );
}
