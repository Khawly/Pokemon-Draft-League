/*
 * The Pokemon replay leaderboard table.
 *
 * Shared by the Schedule Leaderboard tab, the Teams page, and the Dashboard so
 * the columns, KD rule, and per-game formatting cannot drift between pages. The
 * Schedule and Teams placements let the reader sort by any column; the Dashboard
 * keeps the fixed KD ordering so its ten-row cap means the top ten by KD.
 */
"use client";

import { useMemo, useState, type ReactNode } from "react";
import { PokemonSprite } from "@/components/pokemon-sprite";
import {
  formatKd,
  kdValue,
  sortLeaderboardRows,
  type PokemonLeaderboardRow,
} from "@/lib/pokemon-leaderboard";

/** Columns the table can sort by. */
type SortKey =
  | "name"
  | "games"
  | "kos"
  | "assists"
  | "deaths"
  | "kd"
  | "kosPerGame"
  | "assistsPerGame"
  | "deathsPerGame";

/** Current sort selection. */
type SortState = {
  key: SortKey;
  dir: "asc" | "desc";
};

/** Props for {@link PokemonLeaderboardTable}. */
export interface PokemonLeaderboardTableProps {
  rows: PokemonLeaderboardRow[];
  /** Optional cap after sorting. */
  limit?: number;
  /** Whether the headers can re-sort the table. */
  sortable?: boolean;
  /** Copy shown when there is nothing to rank. */
  emptyMessage?: string;
}

/**
 * Reads a row's value for one sort column.
 *
 * @param row - The leaderboard row.
 * @param key - The column to read.
 * @returns A comparable value.
 */
function sortValue(
  row: PokemonLeaderboardRow,
  key: SortKey,
): string | number {
  switch (key) {
    case "name":
      return row.name;
    case "games":
      return row.games;
    case "kos":
      return row.kos;
    case "assists":
      return row.assists;
    case "deaths":
      return row.deaths;
    case "kd":
      return kdValue(row);
    case "kosPerGame":
      return row.games > 0 ? row.kos / row.games : 0;
    case "assistsPerGame":
      return row.games > 0 ? row.assists / row.games : 0;
    case "deathsPerGame":
      return row.games > 0 ? row.deaths / row.games : 0;
  }
}

/**
 * Renders a Pokemon's aggregate replay stats.
 *
 * @param value - The total to average.
 * @param games - Games brought.
 * @returns The per-game figure, two decimals.
 */
function perGame(value: number, games: number): string {
  return games > 0 ? (value / games).toFixed(2) : "0.00";
}

/**
 * Renders the leaderboard table.
 *
 * @param props - {@link PokemonLeaderboardTableProps}
 * @returns The ranked table, or an empty-state line.
 */
export function PokemonLeaderboardTable({
  rows,
  limit,
  sortable = false,
  emptyMessage = "No replay stats yet. Submit results with replay links to build this table.",
}: PokemonLeaderboardTableProps) {
  const [sort, setSort] = useState<SortState>({ key: "kd", dir: "desc" });

  const ranked = useMemo(() => {
    if (!sortable) return sortLeaderboardRows(rows, limit);

    const direction = sort.dir === "asc" ? 1 : -1;
    const sorted = [...rows].sort((a, b) => {
      const left = sortValue(a, sort.key);
      const right = sortValue(b, sort.key);

      if (typeof left === "string" || typeof right === "string") {
        return String(left).localeCompare(String(right)) * direction;
      }

      if (left !== right) return (left - right) * direction;

      // KD ties keep the same KOs-first, fewer-deaths rule as the default sort.
      if (b.kos !== a.kos) return b.kos - a.kos;
      if (a.deaths !== b.deaths) return a.deaths - b.deaths;
      return a.name.localeCompare(b.name);
    });

    return typeof limit === "number" ? sorted.slice(0, limit) : sorted;
  }, [rows, sortable, sort, limit]);

  function toggleSort(key: SortKey) {
    setSort((current) => {
      if (current.key === key) {
        return { key, dir: current.dir === "asc" ? "desc" : "asc" };
      }
      return { key, dir: key === "name" ? "asc" : "desc" };
    });
  }

  if (ranked.length === 0) {
    return (
      <p className="mt-4 rounded-xl border border-slate-800 bg-slate-950/50 px-4 py-3 text-sm text-slate-400">
        {emptyMessage}
      </p>
    );
  }

  const header = (
    label: ReactNode,
    key: SortKey,
    centered = false,
  ) => {
    const active = sortable && sort.key === key;
    const ariaSort = !sortable
      ? undefined
      : active
        ? sort.dir === "asc"
          ? "ascending"
          : "descending"
        : "none";

    return (
      <th
        scope="col"
        aria-sort={ariaSort}
        className={`px-2 py-2 font-medium ${
          centered ? "text-center" : "text-left"
        }`}
      >
        {sortable ? (
          <button
            type="button"
            onClick={() => toggleSort(key)}
            className={`inline-flex items-center gap-1 uppercase tracking-wider transition hover:text-slate-300 ${
              active ? "text-slate-200" : "text-slate-500"
            }`}
          >
            {label}
            <span aria-hidden="true" className="text-[9px]">
              {active ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}
            </span>
          </button>
        ) : (
          label
        )}
      </th>
    );
  };

  return (
    <div className="mt-4 overflow-x-auto">
      <table className="min-w-full text-left text-sm">
        <thead>
          <tr className="border-b border-slate-800 text-xs uppercase tracking-wider text-slate-500">
            {header("Pokémon", "name")}
            {header("GP", "games", true)}
            {header(<span className="normal-case">KOs</span>, "kos", true)}
            {header("Assists", "assists", true)}
            {header("Deaths", "deaths", true)}
            {header("KD", "kd", true)}
            {header(<span className="normal-case">KOs/G</span>, "kosPerGame", true)}
            {header("Assists/G", "assistsPerGame", true)}
            {header("Deaths/G", "deathsPerGame", true)}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/70">
          {ranked.map((row) => (
            <tr key={row.slug} className="text-slate-200">
              <td className="px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <PokemonSprite
                    spriteId={row.spriteId}
                    name={row.name}
                    size={32}
                  />
                  <span className="whitespace-nowrap font-medium text-slate-100">
                    {row.name}
                  </span>
                </div>
              </td>
              <td className="px-2 py-2.5 text-center tabular-nums text-slate-400">
                {row.games}
              </td>
              <td className="px-2 py-2.5 text-center font-semibold tabular-nums text-slate-100">
                {row.kos}
              </td>
              <td className="px-2 py-2.5 text-center tabular-nums text-slate-300">
                {row.assists}
              </td>
              <td className="px-2 py-2.5 text-center tabular-nums text-slate-300">
                {row.deaths}
              </td>
              <td className="px-2 py-2.5 text-center font-semibold tabular-nums text-amber-200">
                {formatKd(row)}
              </td>
              <td className="px-2 py-2.5 text-center tabular-nums text-slate-300">
                {perGame(row.kos, row.games)}
              </td>
              <td className="px-2 py-2.5 text-center tabular-nums text-slate-300">
                {perGame(row.assists, row.games)}
              </td>
              <td className="px-2 py-2.5 text-center tabular-nums text-slate-300">
                {perGame(row.deaths, row.games)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
