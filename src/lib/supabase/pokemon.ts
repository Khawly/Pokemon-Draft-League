/*
 * Pokémon page data layer for the Pokemon Draft League.
 *
 * Implements spec section 11: loads the league, latest season, season settings
 * (including transaction-cost config), the free-agent pool (every in-pool
 * Pokémon not currently on any team's roster), the signed-in user's team and
 * salary, that team's transaction history in stack order, and — for the
 * owner-only flow — every team with its token spend so a free agent can be
 * placed on any roster. Also exposes the RPC-backed pickup mutation and the pure
 * cost/salary derivations the page renders.
 */
import { supabase } from "@/lib/supabase/client";
import { isCurrentSeason, loadSeason } from "@/lib/supabase/seasons";
import {
  getPokemonDetailsBySlug,
  getPokemonEntryBySlug,
  type PokemonAbility,
  type PokemonBaseStats,
} from "@/lib/pokeapi";

/** Lifecycle status of a season (subset used by the Pokémon page). */
type PokemonSeasonStatus =
  | "draft_pending"
  | "draft_active"
  | "draft_complete"
  | "archived";

/** Season row for the Pokémon page. */
type PokemonSeason = {
  id: string;
  season_number: number;
  status: PokemonSeasonStatus;
  name: string | null;
};

/** Per-season cost/transaction configuration read from league_settings. */
type PokemonSettings = {
  enable_pokemon_costs: boolean;
  total_token_salary: number | null;
  allow_per_team_salary: boolean;
  enable_transaction_costs: boolean;
  transaction_cost: number | null;
  /**
   * When free agent pickups close for the season, or null/absent when the owner
   * has not set a deadline. Owners keep their add override after this instant.
   */
  free_agency_deadline_at?: string | null;
};

/** The signed-in user's team slot in the current season. */
export type PokemonTeam = {
  id: string;
  /**
   * The draft-time snapshot of the owner's name. Kept only as a fallback for a
   * profile with no display name; the UI labels the member by `owner_name`.
   */
  team_name: string;
  /** The owner's live display name, which is how the member is addressed. */
  owner_name: string | null;
  /** The owner's stored name colour, passed through raw for render-time normalization. */
  owner_name_color: string | null;
  total_salary_override: number | null;
};

/**
 * A team in the season that a league owner can add a free agent to.
 *
 * Carries the fields the target `<select>` and the per-team salary projection
 * need; the roster itself is not loaded here because the pickup RPC validates
 * availability against the database anyway.
 */
export type PokemonTeamOption = {
  id: string;
  /** The draft-time team name, used as the label when the owner has no display name. */
  team_name: string;
  /** The owner's live display name. */
  owner_name: string | null;
  /** The owner's stored name colour, passed through raw for render-time normalization. */
  owner_name_color: string | null;
  total_salary_override: number | null;
};

/** A free-agent Pokémon (in-pool and not on any roster) enriched for display. */
export type PokemonPoolRow = {
  pokemon_id: string;
  species_name: string;
  tier_value: number;
  /** Display name from the catalog (falls back to species_name). */
  name: string;
  /** Typing as PokeAPI type names. */
  types: string[];
  /** Dex number for species, 10001+ for alternate forms (drives the sprite). */
  dex: number;
  spriteId: number;
  bst: number | null;
  generation: string | null;
  /** Six base stats, or null when the bundled dataset lacks the slug. */
  stats: PokemonBaseStats | null;
  /** Ability list (normal + hidden), or null when unknown. */
  abilities: PokemonAbility[] | null;
};

/**
 * Every source the ledger's `transactions_source_check` constraint allows.
 *
 * Declared here as the single source of truth for the TypeScript side of a
 * contract that actually lives in SQL. The Pokemon page filters the league feed
 * with `.neq("source", "draft_pick")`, so if the constraint and this list ever
 * disagree the feed does not error; it quietly starts showing every draft pick
 * again. Keeping the vocabulary in one greppable place makes that mismatch
 * findable, and deriving the type from it means a value added here cannot be
 * forgotten in the type.
 */
export const TRANSACTION_SOURCES = [
  /** Added by the draft engine. The league feed excludes it. */
  "draft_pick",
  /** Added from the free agent pool. */
  "free_agent_pickup",
  /** Moved by a completed trade, in either direction. */
  "trade",
  /** Dropped from a roster. */
  "release",
  /** Credited by the league's weekly allowance, which has its own history. */
  "weekly_allowance",
  /** Raised or lowered by the league owner on Members Settings. */
  "token_adjustment",
  /** Credited by the Pity System to the bottom teams on a closing week. */
  "pity_bonus",
  /** Credited by the Future Sight System to the top pickers on a closing week. */
  "future_sight_bonus",
] as const;

/** What caused a roster move, as classified by the ledger's source column. */
type TransactionSource = (typeof TRANSACTION_SOURCES)[number];

/** A roster move from the ledger, enriched with a display name and sprite id. */
export type PokemonTransaction = {
  id: string;
  /** Null on a token movement, which carries no Pokémon. */
  pokemon_id: string | null;
  name: string;
  /** Sprite id used to render the local sprite. Zero on a token movement. */
  spriteId: number;
  /**
   * True when the row moves tokens rather than a Pokémon. The page swaps the
   * species sprite for a token icon on these, since there is no catalog entry to
   * draw and the "?" placeholder would read as a broken record.
   */
  isTokenMovement: boolean;
  userId: string;
  /** The mover's display name, when their profile has one set. */
  playerName: string | null;
  /** The mover's stored name colour, raw, or null when they have none set. */
  playerNameColor: string | null;
  /**
   * The team this move applied to.
   *
   * Carried so the feed can name the roster the move landed on or left. When the
   * mover differs from `teamOwnerId`, a league owner is acting on somebody
   * else's team and the panel says which one.
   */
  teamId: string | null;
  /** The owner user id of the team the move applied to. */
  teamOwnerId: string | null;
  /** The team owner's live display name, when their profile has one set. */
  teamOwnerName: string | null;
  /** The team owner's stored name colour, raw, or null when they have none set. */
  teamOwnerColor: string | null;
  /** The draft-time team name, used when the owner has no display name. */
  teamName: string | null;
  action:
    | "added"
    | "dropped"
    | "trade_in"
    | "trade_out"
    | "token_transfer"
    | "weekly_allowance"
    | "token_adjustment"
    | "pity_bonus"
    | "future_sight_bonus";
  /**
   * What caused the move. Null only for a row written before the column existed
   * and read before the backfill, which the panel treats as unknown rather than
   * assuming.
   */
  source: TransactionSource | null;
  cost_delta: number;
  note: string | null;
  created_at: string;
};

/** Complete Pokémon page payload for a league. */
export type PokemonGoods = {
  league: {
    id: string;
    name: string;
    owner_id: string;
  };
  season: PokemonSeason | null;
  /**
   * Whether this is the league's newest season. Past seasons are read-only, so the page
   * uses this to disable pickups rather than offering an action that would land on the
   * season the member is not looking at.
   */
  isCurrentSeason: boolean;
  settings: PokemonSettings | null;
  /** Free agents: in-pool Pokémon not on any team's roster. */
  pool: PokemonPoolRow[];
  /** The signed-in user's team in the current season, or null. */
  myTeam: PokemonTeam | null;
  /** Every team in the season, for the owner-only target picker. */
  teams: PokemonTeamOption[];
  /** Number of Pokémon currently on my team's roster. */
  rosterCount: number;
  /** My team's token spend, including sunk transaction costs. */
  spent: number;
  /**
   * Token spend for every team, keyed by team id.
   *
   * The owner flow projects the selected target team's remaining salary, which
   * requires more than the caller's own `spent`. Teams whose history predates the
   * ledger fall back to their roster tier sum, matching the team page.
   */
  spentByTeam: Map<string, number>;
  /** My team's transaction history, newest first. Drives the salary ledger. */
  transactions: PokemonTransaction[];
  /**
   * League-wide roster moves after the draft: free agent pickups and releases,
   * and trades once any complete. Newest first, and capped, so it reads as recent
   * activity rather than a season-long audit log.
   */
  leagueActivity: PokemonTransaction[];
  currentUserId: string;
  userRole: "owner" | "admin" | "member" | null;
};

/** One pool row page; the API caps responses, so the loader pages through. */
const POKEMON_PAGE_SIZE = 1000;

/**
 * How many league-wide roster moves the Pokemon page's history panel shows.
 *
 * Capped because the panel is headed "Recent moves" and every team contributes to
 * it, so an uncapped list would grow without bound across a season and push the
 * member's own recent activity off the bottom.
 */
const LEAGUE_ACTIVITY_LIMIT = 25;

type PoolRowRecord = {
  pokemon_id: string;
  species_name: string;
  tier_value: number;
};

type RosterClaimRow = {
  pokemon_id: string;
  tier_value: number;
  team_id: string;
};

type TransactionRow = {
  id: string;
  /** Null on a token movement, which has no Pokémon behind it. */
  pokemon_id: string | null;
  user_id: string;
  profiles?: {
    display_name?: string | null;
    name_color?: string | null;
  } | null;
  /** The team the move applied to, with its owner's profile for display. */
  team?: {
    id?: string;
    owner_user_id?: string;
    team_name?: string;
    owner?: {
      display_name?: string | null;
      name_color?: string | null;
    } | null;
  } | null;
  action:
    | "added"
    | "dropped"
    | "trade_in"
    | "trade_out"
    | "token_transfer"
    | "weekly_allowance"
    | "token_adjustment"
    | "pity_bonus"
    | "future_sight_bonus";
  source?: TransactionSource | null;
  cost_delta: number;
  note: string | null;
  created_at: string;
};

/**
 * Loads the complete Pokémon page state for a league for the signed-in user.
 *
 * Guards on authentication, loads the league and latest season, and when a
 * season exists resolves settings, the free-agent pool (in-pool Pokémon not on
 * any team's roster), the user's own team and salary, and that team's
 * transaction history (newest first).
 *
 * @param leagueId - The id of the league whose free agents to load.
 * @returns A Promise resolving to the assembled {@link PokemonGoods}.
 * @throws If the user is not signed in, the league is missing, or a core query
 *   fails.
 */
export async function loadPokemonPageData(
  leagueId: string,
  seasonId?: string | null,
): Promise<PokemonGoods> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    throw new Error("You must be signed in to view the free agent pool.");
  }

  const { data: league, error: leagueError } = await supabase
    .from("leagues")
    .select("id, name, owner_id")
    .eq("id", leagueId)
    .maybeSingle();

  if (leagueError || !league) {
    throw new Error("This league could not be loaded.");
  }

  const { data: seasonRow, error: seasonError } = await loadSeason<PokemonSeason>(
    leagueId,
    "id, season_number, status, name",
    seasonId,
  );

  if (seasonError) {
    throw new Error("This league's season could not be loaded.");
  }

  const season = (seasonRow as PokemonSeason | null) ?? null;

  const base: PokemonGoods = {
    league: {
      id: league.id,
      name: league.name,
      owner_id: league.owner_id,
    },
    season,
    isCurrentSeason: true,
    settings: null,
    pool: [],
    myTeam: null,
    teams: [],
    rosterCount: 0,
    spent: 0,
    spentByTeam: new Map<string, number>(),
    transactions: [],
    leagueActivity: [],
    currentUserId: user.id,
    userRole: null,
  };

  if (!season) {
    return base;
  }

  const viewingCurrentSeason = await isCurrentSeason(leagueId, season.id);

  const [settingsResult, teamResult, memberResult] = await Promise.all([
    supabase
      .from("league_settings")
      .select(
        "enable_pokemon_costs, total_token_salary, allow_per_team_salary, enable_transaction_costs, transaction_cost, free_agency_deadline_at",
      )
      .eq("season_id", season.id)
      .maybeSingle(),
    supabase
      .from("teams")
      .select(
        "id, owner_user_id, team_name, total_salary_override, profiles: owner_user_id (display_name, name_color)",
      )
      .eq("league_id", leagueId)
      .eq("season_id", season.id),
    supabase
      .from("league_members")
      .select("user_id, role")
      .eq("league_id", leagueId)
      .eq("is_active", true),
  ]);

  if (settingsResult.error || teamResult.error || memberResult.error) {
    throw new Error("The free agent pool could not be loaded.");
  }

  const settingsRow = settingsResult.data as {
    enable_pokemon_costs: boolean;
    total_token_salary: number | null;
    allow_per_team_salary: boolean;
    enable_transaction_costs: boolean;
    transaction_cost: number | null;
    free_agency_deadline_at: string | null;
  } | null;

  const settings: PokemonSettings | null = settingsRow
    ? {
        enable_pokemon_costs: settingsRow.enable_pokemon_costs,
        total_token_salary: settingsRow.total_token_salary,
        allow_per_team_salary: settingsRow.allow_per_team_salary,
        enable_transaction_costs: settingsRow.enable_transaction_costs,
        transaction_cost: settingsRow.transaction_cost,
        free_agency_deadline_at: settingsRow.free_agency_deadline_at ?? null,
      }
    : null;

  const teams = ((teamResult.data ?? []) as {
    id: string;
    owner_user_id: string;
    team_name: string;
    total_salary_override: number | null;
    profiles?: { display_name?: string | null; name_color?: string | null } | null;
  }[]);

  const members = (memberResult.data ?? []) as {
    user_id: string;
    role: "owner" | "admin" | "member";
  }[];

  const myTeam =
    teams.find((team) => team.owner_user_id === user.id) ?? null;

  const teamOptions: PokemonTeamOption[] = teams.map((team) => ({
    id: team.id,
    team_name: team.team_name,
    owner_name: team.profiles?.display_name ?? null,
    owner_name_color: team.profiles?.name_color ?? null,
    total_salary_override: team.total_salary_override,
  }));

  const teamIds = teams.map((team) => team.id);
  const claimedByPokemon = new Map<string, string>();
  const rosterTiersByTeam = new Map<string, number>();
  const rosterCountByTeam = new Map<string, number>();

  if (teamIds.length > 0) {
    const { data: rosterRows, error: rosterError } = await supabase
      .from("team_roster")
      .select("pokemon_id, tier_value, team_id")
      .in("team_id", teamIds);

    if (rosterError) {
      throw new Error("Team rosters could not be loaded.");
    }

    for (const row of (rosterRows ?? []) as RosterClaimRow[]) {
      claimedByPokemon.set(row.pokemon_id, row.team_id);
      rosterTiersByTeam.set(
        row.team_id,
        (rosterTiersByTeam.get(row.team_id) ?? 0) + row.tier_value,
      );
      rosterCountByTeam.set(
        row.team_id,
        (rosterCountByTeam.get(row.team_id) ?? 0) + 1,
      );
    }
  }

  /*
   * Every team's ledger sum, so the owner can preview the selected target team's
   * balance before confirming a pickup. Teams whose history predates the ledger
   * fall back to their roster tiers, which is how the team page reconciles them.
   */
  const spentByTeam = new Map<string, number>();
  if (teamIds.length > 0) {
    const { data: spendRows, error: spendError } = await supabase
      .from("transactions")
      .select("team_id, cost_delta")
      .in("team_id", teamIds);

    if (spendError) {
      throw new Error("Team token balances could not be loaded.");
    }

    const ledgerSpentByTeam = new Map<string, number>();
    for (const row of (spendRows ?? []) as {
      team_id: string;
      cost_delta: number;
    }[]) {
      ledgerSpentByTeam.set(
        row.team_id,
        (ledgerSpentByTeam.get(row.team_id) ?? 0) + row.cost_delta,
      );
    }

    for (const team of teams) {
      spentByTeam.set(
        team.id,
        ledgerSpentByTeam.get(team.id) ?? rosterTiersByTeam.get(team.id) ?? 0,
      );
    }
  }

  // Resolve pool ids (active pool when set, otherwise every pool), then page
  // through the in-pool species rows past the response cap like the pool page.
  const { data: poolResult, error: poolError } = await supabase
    .from("draft_pools")
    .select("id, is_active")
    .eq("league_id", leagueId)
    .eq("season_id", season.id);

  if (poolError) {
    throw new Error("The draft pool could not be loaded.");
  }

  const poolRows = (poolResult ?? []) as { id: string; is_active: boolean }[];
  const activePools = poolRows.filter((pool) => pool.is_active);
  const poolIds = (activePools.length > 0 ? activePools : poolRows).map(
    (pool) => pool.id,
  );

  const poolPieces: PoolRowRecord[] = [];
  if (poolIds.length > 0) {
    for (let from = 0; ; from += POKEMON_PAGE_SIZE) {
      const { data, error: rowsError } = await supabase
        .from("draft_pool_pokemon")
        .select("pokemon_id, species_name, tier_value")
        .in("draft_pool_id", poolIds)
        .eq("is_in_pool", true)
        .order("id", { ascending: true })
        .range(from, from + POKEMON_PAGE_SIZE - 1);

      if (rowsError) {
        throw new Error("The free agent pool could not be loaded.");
      }

      const page = (data ?? []) as PoolRowRecord[];
      poolPieces.push(...page);
      if (page.length < POKEMON_PAGE_SIZE) {
        break;
      }
    }
  }

  // A Pokémon that is on any team's roster is not a free agent, even though the
  // draft engine leaves is_in_pool TRUE for drafted species.
  const pool: PokemonPoolRow[] = poolPieces
    .filter((row) => !claimedByPokemon.has(row.pokemon_id))
    .map((row) => {
      const match = getPokemonEntryBySlug(row.pokemon_id);
      const details = getPokemonDetailsBySlug(row.pokemon_id);
      return {
        pokemon_id: row.pokemon_id,
        species_name: row.species_name || match?.name || row.pokemon_id,
        tier_value: row.tier_value,
        name: match?.name ?? row.species_name,
        types: match?.types ?? [],
        dex: match?.dexNumber ?? 0,
        spriteId: match?.spriteId ?? 0,
        /*
         * The pool payload stays narrow: type/BST/generation are static catalog
         * fields, so they come from the bundled snapshot instead of being sent
         * again for every free agent row.
         */
        bst: match?.bst ?? null,
        generation: match?.generation ?? null,
        stats: details?.stats ?? null,
        abilities: details?.abilities ?? null,
      };
    });

  const rosterTierSpent = myTeam
    ? (rosterTiersByTeam.get(myTeam.id) ?? 0)
    : 0;
  const rosterCount = myTeam ? (rosterCountByTeam.get(myTeam.id) ?? 0) : 0;

  let transactions: PokemonTransaction[] = [];
  /** The team's full ledger sum, including rows the panel hides. */
  let myTeamLedgerSpent = 0;
  let myTeamLedgerHasRows = false;
  if (myTeam) {
    const { data: transactionRows, error: transactionsError } = await supabase
      .from("transactions")
      .select(
        "id, pokemon_id, user_id, action, source, cost_delta, note, created_at, profiles: user_id (display_name, name_color), team: team_id (id, owner_user_id, team_name, owner: owner_user_id (display_name, name_color))",
      )
      .eq("team_id", myTeam.id)
      .order("created_at", { ascending: false });

    if (transactionsError) {
      throw new Error("Transaction history could not be loaded.");
    }

    const rows = (transactionRows ?? []) as TransactionRow[];
    myTeamLedgerHasRows = rows.length > 0;
    myTeamLedgerSpent = rows.reduce((sum, row) => sum + row.cost_delta, 0);
    /*
     * Owner balance adjustments are token-only bookkeeping. They still count
     * toward the balance above, but their history lives on Members Settings, so
     * they are left out of this roster-move panel.
     */
    transactions = mapTransactionRows(rows).filter(
      (row) => row.source !== "token_adjustment",
    );
  }

  /*
   * The league's roster moves since the draft, across every team. Held apart from
   * `transactions` above on purpose: that list is the member's whole ledger
   * including their draft picks, because summing its cost_delta is what the
   * salary is calculated from. Widening it to the league would make every member
   * rich. This one drops the draft so the panel shows what has happened to the
   * rosters since the draft finished, and the source column is what makes that
   * distinction reliable rather than a guess from the note text. Weekly
   * allowances and owner balance adjustments are also excluded: their history
   * lives on the Members Settings page, not among roster moves.
   */
  const { data: activityRows, error: activityError } = await supabase
    .from("transactions")
    .select(
      "id, pokemon_id, user_id, action, source, cost_delta, note, created_at, profiles: user_id (display_name, name_color), team: team_id (id, owner_user_id, team_name, owner: owner_user_id (display_name, name_color))",
    )
    .eq("league_id", leagueId)
    .eq("season_id", season.id)
    .neq("source", "draft_pick")
    .neq("source", "weekly_allowance")
    .neq("source", "token_adjustment")
    .neq("source", "pity_bonus")
    .neq("source", "future_sight_bonus")
    .order("created_at", { ascending: false })
    .limit(LEAGUE_ACTIVITY_LIMIT);

  if (activityError) {
    throw new Error("Transaction history could not be loaded.");
  }

  const leagueActivity = mapTransactionRows(activityRows ?? []);

  // Token spend is the ledger sum: draft/added rows carry tier + any transaction
  // fee, dropped rows carry a negative refund, and owner adjustments move it in
  // either direction, so the net equals the current roster's tiers plus every
  // sunk transaction fee. Fall back to roster tiers for teams whose history
  // predates the transaction ledger.
  const spent = myTeam
    ? myTeamLedgerHasRows
      ? myTeamLedgerSpent
      : rosterTierSpent
    : 0;

  return {
    ...base,
    isCurrentSeason: viewingCurrentSeason,
    settings,
    pool,
    myTeam: myTeam
      ? {
          id: myTeam.id,
          team_name: myTeam.team_name,
          owner_name: myTeam.profiles?.display_name ?? null,
          owner_name_color: myTeam.profiles?.name_color ?? null,
          total_salary_override: myTeam.total_salary_override,
        }
      : null,
    teams: teamOptions,
    rosterCount,
    spent,
    spentByTeam,
    transactions,
    leagueActivity,
    userRole:
      members.find((member) => member.user_id === user.id)?.role ?? null,
  };
}

/**
 * Computes the signed-in user's team salary budget, spent, and remaining.
 *
 * Mirrors the team/draft pages: budget comes from a per-team override (when
 * enabled) or the league's total token salary; spent is the team's transaction
 * ledger sum, so tier costs and (when enabled) transaction fees both count
 * against the budget while drops (which refund only the tier) free salary back
 * up. When costs are disabled the salary is effectively unlimited.
 *
 * @param goods - The loaded Pokémon page state.
 * @returns Budget, spent, and remaining salary amounts.
 */
export function getPokemonSalary(goods: PokemonGoods): {
  budget: number;
  spent: number;
  remaining: number;
} {
  if (!goods.settings?.enable_pokemon_costs) {
    return { budget: 0, spent: 0, remaining: Number.POSITIVE_INFINITY };
  }

  const usesOverride =
    goods.settings.allow_per_team_salary &&
    goods.myTeam?.total_salary_override != null;
  const budget = usesOverride
    ? (goods.myTeam?.total_salary_override ?? 0)
    : (goods.settings.total_token_salary ?? 0);

  return { budget, spent: goods.spent, remaining: budget - goods.spent };
}

/**
 * Computes any team's salary budget, spent, and remaining for the owner flow.
 *
 * Mirrors {@link getPokemonSalary} but keys off the team passed in, with spend
 * coming from the payload's per-team ledger sums. A team with no ledger history
 * falls back to its roster tier total when the payload is built.
 *
 * @param goods - The loaded Pokémon page state.
 * @param teamId - The team to evaluate.
 * @returns Budget, spent, and remaining salary amounts.
 */
export function getTeamSalary(
  goods: PokemonGoods,
  teamId: string,
): { budget: number; spent: number; remaining: number } {
  if (!goods.settings?.enable_pokemon_costs) {
    return { budget: 0, spent: 0, remaining: Number.POSITIVE_INFINITY };
  }

  const team = goods.teams.find((candidate) => candidate.id === teamId);
  const usesOverride =
    goods.settings.allow_per_team_salary && team?.total_salary_override != null;
  const budget = usesOverride
    ? (team?.total_salary_override ?? 0)
    : (goods.settings.total_token_salary ?? 0);
  const spent = goods.spentByTeam.get(teamId) ?? 0;

  return { budget, spent, remaining: budget - spent };
}

/** Options that change what a pickup charges. */
export type PickupCostOptions = {
  /**
   * Owner-only: skip the league's enabled transaction fee for this pickup.
   *
   * Ignored by the database for non-owners, and a no-op when transaction costs
   * are disabled in league settings.
   */
  waiveTransactionCost?: boolean;
};

/**
 * Computes the token cost of picking up a free agent.
 *
 * The base cost is the Pokémon's tier (only when costs are enabled) plus the
 * league's transaction cost (when enabled and not waived). Returns the breakdown
 * and total the confirmation dialog shows.
 *
 * @param goods - The loaded Pokémon page state.
 * @param row - The free-agent Pokémon being considered.
 * @param options - Optional owner-only fee waiver.
 * @returns The tier, transaction, and total token cost.
 */
export function getPickupCost(
  goods: PokemonGoods,
  row: PokemonPoolRow,
  options: PickupCostOptions = {},
): { tierCost: number; transactionCost: number; total: number } {
  const tierCost = goods.settings?.enable_pokemon_costs ? row.tier_value : 0;
  const transactionCost =
    goods.settings?.enable_transaction_costs && !options.waiveTransactionCost
      ? (goods.settings.transaction_cost ?? 0)
      : 0;
  return { tierCost, transactionCost, total: tierCost + transactionCost };
}

/**
 * Resolves a raw ledger row into a displayable roster move.
 *
 * Shared by the member's own ledger and the league-wide feed so a Pokémon is
 * named and sprited identically wherever it appears, rather than the two lists
 * drifting apart on the catalog lookup.
 *
 * @param rows - Raw rows as returned by the transactions table.
 * @returns The rows enriched with a display name and sprite id.
 */
function mapTransactionRows(rows: unknown[]): PokemonTransaction[] {
  /*
   * The `profiles: user_id (...)` embed is inferred as an array even though the
   * relationship is to-one, so the cast is unavoidable. It lives here rather than
   * at each call site so there is one place that knows the shape.
   */
  return (rows as TransactionRow[]).map((row) => {
    /*
     * A token movement carries no Pokémon, so there is no slug to look up in the
     * catalog. It still belongs in the ledger feed because it moved the member's
     * budget, which is what the panel is for, so it is labelled as the tokens it was
     * rather than dropped or rendered as a blank row.
     */
    const slug = row.pokemon_id;
    const entry = slug == null ? undefined : getPokemonEntryBySlug(slug);

    return {
      id: row.id,
      pokemon_id: slug,
      name: slug == null ? "Tokens" : (entry?.name ?? slug),
      spriteId: entry?.spriteId ?? 0,
      isTokenMovement: slug == null,
      userId: row.user_id,
      playerName: row.profiles?.display_name ?? null,
      playerNameColor: row.profiles?.name_color ?? null,
      teamId: row.team?.id ?? null,
      teamOwnerId: row.team?.owner_user_id ?? null,
      teamOwnerName: row.team?.owner?.display_name ?? null,
      teamOwnerColor: row.team?.owner?.name_color ?? null,
      teamName: row.team?.team_name ?? null,
      action: row.action,
      source: row.source ?? null,
      cost_delta: row.cost_delta,
      note: row.note,
      created_at: row.created_at,
    };
  });
}

/**
 * Reports whether a feed entry should name the team it affected.
 *
 * Only an `added` or `dropped` move has a roster destination worth naming, and
 * only when the mover is not that team's owner — which is exactly the league
 * owner acting on somebody else's roster. Member moves and trades stay terse.
 *
 * @param entry - The ledger row being rendered.
 * @returns True when the feed should append "to/from <team>".
 */
export function transactionNamesTeam(
  entry: Pick<PokemonTransaction, "action" | "teamOwnerId" | "userId">,
): boolean {
  return (
    (entry.action === "added" || entry.action === "dropped") &&
    entry.teamOwnerId != null &&
    entry.teamOwnerId !== entry.userId
  );
}

/**
 * The dropdown value meaning "do not group by type".
 *
 * A real type name rather than an empty string, so the select has a value on
 * every option and the change handler never has to treat "" as special.
 */
export const ALL_POKEMON_TYPES = "all";

/**
 * Counts how many rows carry each type, for the type filter chips' labels.
 *
 * A member picking a type wants to know whether the pool has any before they
 * select it. Without a count, choosing a type with no rows in the pool silently
 * empties the table and reads as a control that did nothing.
 *
 * Types are matched case-insensitively and a dual-typed Pokémon counts once per
 * type it carries, which is what a member scanning for a Water Pokémon expects
 * even when it is also Ice.
 *
 * @param rows - The free-agent rows to count.
 * @returns Type name to row count. Only types actually present appear as keys.
 */
export function poolTypeCounts(rows: PokemonPoolRow[]): Map<string, number> {
  const counts = new Map<string, number>();

  for (const row of rows) {
    for (const type of row.types) {
      const key = type.trim().toLowerCase();

      if (key) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }

  return counts;
}

/**
 * Orders the free-agent table so the chosen type leads, best tier first.
 *
 * The dropdown sorts rather than filters, so the row set never changes: a
 * Pokémon carrying the selected type moves to the top and everything else
 * follows, each group ordered by tier. A Pokémon whose slug is missing from the
 * bundled catalog has no types at all and therefore always lands in the second
 * group, which is the honest outcome rather than dropping it.
 *
 * The tier order is fixed at best first with unranked last, matching the Tiers
 * tab, rather than following the table's own sort direction. A member reversing
 * the Tier column expects the whole table to reverse; having the dropdown's
 * grouping silently follow along would make the two controls contradict each
 * other. Ties fall back to name so the order is stable between renders.
 *
 * @param rows - The free-agent rows to order.
 * @param type - The selected type, or {@link ALL_POKEMON_TYPES} for no grouping.
 * @returns A new array ordered by the selected type. The input is not mutated.
 */
export function sortPoolByType(
  rows: PokemonPoolRow[],
  type: string,
): PokemonPoolRow[] {
  const selected = type.trim().toLowerCase();

  if (!selected || selected === ALL_POKEMON_TYPES) {
    return rows.slice();
  }

  const byTierThenName = (a: PokemonPoolRow, b: PokemonPoolRow): number => {
    // An unranked Pokémon (0) is not a better pick than a tier 1, so it sinks
    // either way instead of riding the numeric order.
    if (a.tier_value === 0 || b.tier_value === 0) {
      if (a.tier_value === 0 && b.tier_value === 0) {
        return a.name.localeCompare(b.name);
      }
      return a.tier_value === 0 ? 1 : -1;
    }

    return b.tier_value - a.tier_value || a.name.localeCompare(b.name);
  };

  const matches = (row: PokemonPoolRow): boolean =>
    row.types.some((entry) => entry.trim().toLowerCase() === selected);

  return rows
    .filter(matches)
    .sort(byTierThenName)
    .concat(rows.filter((row) => !matches(row)).sort(byTierThenName));
}

/**
 * Reports whether a team can pay the full cost of a pickup.
 *
 * The tier plus any transaction cost (unless waived) must leave the team's
 * remaining token balance at zero or above. Without a target team the member's
 * own team is checked, which is the original free-agent flow. When Pokemon costs
 * are disabled the balance is effectively unlimited, so every pickup is
 * affordable.
 *
 * @param goods - The loaded Pokémon page state.
 * @param row - The free-agent Pokémon being considered.
 * @param options - Optional target team and owner-only fee waiver.
 * @returns True when the pickup is within the team's remaining balance.
 */
export function canAffordPickup(
  goods: PokemonGoods,
  row: PokemonPoolRow,
  options: PickupCostOptions & { teamId?: string | null } = {},
): boolean {
  const salary = options.teamId
    ? getTeamSalary(goods, options.teamId)
    : getPokemonSalary(goods);
  if (salary.remaining === Number.POSITIVE_INFINITY) {
    return true;
  }
  return salary.remaining >= getPickupCost(goods, row, options).total;
}

/** Options for {@link pickupRosterPokemon}. */
export type PickupRosterOptions = {
  /**
   * Target team. Omitted for the original member flow (the caller's own team);
   * a non-owner naming a team they do not own is rejected by the database.
   */
  teamId?: string | null;
  /** Owner-only: skip the enabled transaction fee for this pickup. */
  waiveTransactionCost?: boolean;
};

/**
 * Picks up a free-agent Pokémon from the league's active pool for a team in the
 * current season.
 *
 * Delegates to the `pickup_roster_pokemon` SECURITY DEFINER RPC, which
 * validates membership, team ownership (league owners may target any team in
 * the season), pool availability, and salary affordability, charges the tier
 * (plus any transaction cost unless the owner waived it) as an 'added' ledger
 * row, and adds the roster row with source 'pickup'.
 *
 * Free agent pickups normally unlock once the draft is complete. League owners
 * may also pick up while the season is still `draft_pending`, but not during the
 * draft itself.
 *
 * @param leagueId - The league whose season roster is being changed.
 * @param pokemonId - The free-agent Pokémon slug to pick up.
 * @param options - Optional target team and owner-only fee waiver.
 * @returns The roster id, team id, tier, and total tokens charged.
 * @throws If the database rejects the pickup (not your team, fee waiver by a
 *   non-owner, draft in progress, not in the free agent pool, or salary would
 *   go below 0).
 */
export async function pickupRosterPokemon(
  leagueId: string,
  pokemonId: string,
  options: PickupRosterOptions = {},
): Promise<{
  roster_id: string;
  team_id: string;
  tier_value: number;
  charged_tokens: number;
}> {
  const { data, error } = await supabase.rpc("pickup_roster_pokemon", {
    p_league_id: leagueId,
    p_pokemon_id: pokemonId,
    ...(options.teamId ? { p_team_id: options.teamId } : {}),
    ...(options.waiveTransactionCost
      ? { p_waive_transaction_cost: true }
      : {}),
  });

  if (error) {
    throw new Error(error.message || "Unable to pick up that Pokémon.");
  }

  return (data as {
    roster_id: string;
    team_id: string;
    tier_value: number;
    charged_tokens: number;
  }[])[0];
}