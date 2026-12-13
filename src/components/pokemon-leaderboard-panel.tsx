/*
 * Replay-stat leaderboard panel.
 *
 * Loads the season's aggregated per-Pokemon stats and renders the shared table.
 * Used on the Schedule Leaderboard tab, the Teams page (filtered to one roster),
 * and the Dashboard (capped after week one).
 */
"use client";

import { useEffect, useState } from "react";
import { PokemonLeaderboardTable } from "@/components/pokemon-leaderboard-table";
import {
  loadPokemonLeaderboard,
  mergeRosterRows,
  type LeaderboardRosterEntry,
  type PokemonLeaderboardResponse,
  type PokemonLeaderboardScope,
} from "@/lib/pokemon-leaderboard";

/** Props for {@link PokemonLeaderboardPanel}. */
export interface PokemonLeaderboardPanelProps {
  leagueId: string;
  seasonId: string | null;
  title?: string;
  description?: string;
  /** Cap the table after sorting by KD (the dashboard shows ten). */
  limit?: number;
  /** Whether to rank regular-season or playoff replays. */
  scope?: PokemonLeaderboardScope;
  /** Whether the table headers can re-sort the rows. */
  sortable?: boolean;
  /** When provided, only these roster Pokemon are shown, in roster order. */
  roster?: LeaderboardRosterEntry[];
  className?: string;
  emptyMessage?: string;
}

/** The settled result for one league-season key. */
type LeaderboardResult = {
  key: string;
  data?: PokemonLeaderboardResponse;
  error?: string;
};

/**
 * Loads and renders the replay leaderboard.
 *
 * @param props - {@link PokemonLeaderboardPanelProps}
 * @returns The leaderboard card, a loading line, or an error note.
 */
export function PokemonLeaderboardPanel({
  leagueId,
  seasonId,
  title = "Pokémon Leaderboard",
  description = "Replay stats for this season's games.",
  limit,
  scope = "regular",
  sortable = false,
  roster,
  className = "",
  emptyMessage,
}: PokemonLeaderboardPanelProps) {
  const key = seasonId ? `${leagueId}:${seasonId}:${scope}` : null;
  const [result, setResult] = useState<LeaderboardResult | null>(null);

  useEffect(() => {
    if (!key || !seasonId) return;

    let active = true;

    loadPokemonLeaderboard(leagueId, seasonId, scope)
      .then((data) => {
        if (active) setResult({ key, data });
      })
      .catch((caughtError: unknown) => {
        if (active) {
          setResult({
            key,
            error:
              caughtError instanceof Error
                ? caughtError.message
                : "The Pokémon leaderboard could not be loaded.",
          });
        }
      });

    return () => {
      active = false;
    };
  }, [key, leagueId, seasonId, scope]);

  const current = result?.key === key ? result : null;
  const data = current?.data ?? null;
  const error = current?.error ?? null;
  const isLoading = Boolean(key) && current === null;

  const rows = roster ? mergeRosterRows(data?.rows ?? [], roster) : (data?.rows ?? []);

  return (
    <section
      className={`rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-lg shadow-slate-950/30 sm:p-6 ${className}`}
    >
      <h2 className="text-2xl font-bold text-white">{title}</h2>
      <p className="mt-1 text-sm text-slate-400">{description}</p>

      {data && data.replays.total > 0 && (
        <p className="mt-2 text-xs text-slate-500">
          Based on {data.replays.parsed} of {data.replays.total} submitted{" "}
          {data.replays.total === 1 ? "replay" : "replays"}
          {data.replays.failed > 0
            ? `; ${data.replays.failed} could not be read.`
            : "."}
        </p>
      )}

      {!key ? (
        <p className="mt-4 rounded-xl border border-slate-800 bg-slate-950/50 px-4 py-3 text-sm text-slate-400">
          Select a season to see replay stats.
        </p>
      ) : isLoading ? (
        <p className="mt-4 text-sm text-slate-500">Loading replay stats...</p>
      ) : error ? (
        <p className="mt-4 rounded-xl border border-amber-800/60 bg-amber-950/30 px-4 py-3 text-sm text-amber-200">
          {error}
        </p>
      ) : (
        <PokemonLeaderboardTable
          rows={rows}
          limit={limit}
          sortable={sortable}
          emptyMessage={emptyMessage}
        />
      )}
    </section>
  );
}
