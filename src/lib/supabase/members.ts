/*
 * League member reads and writes for the members settings page.
 *
 * Assembles the roster with each member's starting salary and live token
 * balance, the league's salary defaults, the token history, and the caller's
 * role, and owns the role and membership writes the page performs.
 */
import type { MemberTitle } from "@/lib/member-titles";
import { getSelectedSeason } from "@/lib/season-selection";
import { supabase } from "@/lib/supabase/client";
import { loadSeason } from "@/lib/supabase/seasons";

/** A league member row with resolved profile fields and season token figures. */
export interface MemberRow {
  user_id: string;
  role: "owner" | "admin" | "member";
  joined_at: string | null;
  display_name: string | null;
  avatar_url: string | null;
  avatar_initials: string | null;
  name_color: string | null;
  /**
   * The season's starting salary. Every team starts from the league's total
   * token salary, so this is the same figure for every member.
   */
  total_token_salary: number | null;
  /**
   * What the member can spend right now: starting salary plus ledger credits
   * (weekly allowances, bonus tokens, released Pokémon, traded-in tokens) minus
   * spends. Null when the league does not charge tokens for Pokémon.
   */
  token_balance: number | null;
  /** The member's team in the season; null before the draft creates teams. */
  team_id: string | null;
  /** Owner-assigned title override; null inherits the automatic honor. */
  title: MemberTitle | null;
}

/** One recorded token change, enriched with both members' names. */
export interface TokenHistoryRow {
  id: string;
  user_id: string;
  previous_salary: number | null;
  new_salary: number;
  changed_by: string;
  created_at: string;
  member_name: string | null;
  member_color: string | null;
  editor_name: string | null;
  editor_color: string | null;
  /**
   * True for a league-wide credit (the weekly allowance) rather than one
   * member's salary change. The row then names "All players" and shows the
   * amount each player received.
   */
  leagueWide?: boolean;
  /**
   * Ledger source for a token movement (`token_adjustment`, `pity_bonus`,
   * `future_sight_bonus`). Used to keep the two weekly systems in separate
   * blocks when their awards share a timestamp.
   */
  source?: string;
  /** The closing week a weekly-system award belongs to. */
  awardWeek?: number;
  /**
   * The instant that week's awards were written. A later correction reuses this
   * time for sorting so it stays inside its original week's block.
   */
  awardWeekAt?: string;
}
/** Everything the members settings page needs for one league-season. */
export interface MembersPageData {
  league: { id: string; name: string; owner_id: string };
  season: {
    id: string;
    season_number: number;
    name: string | null;
    status: string;
  };
  /** Whether the league charges tokens for Pokémon, which makes a balance real. */
  enablePokemonCosts: boolean;
  defaultTotalTokenSalary: number;
  members: MemberRow[];
  tokenHistory: TokenHistoryRow[];
  currentUserRole: "owner" | "admin" | "member" | null;
}

/** Inputs for {@link computeTokenBalance}. */
export interface TokenBalanceInput {
  /** The season's league-wide starting salary. */
  defaultSalary: number;
  /** Whether the league charges tokens for Pokémon at all. */
  costsEnabled: boolean;
  /** The team's ledger sum: spends positive, credits negative. */
  spent: number;
}

/**
 * Computes a team's live token balance.
 *
 * Every team starts from the season's total token salary, matching the draft,
 * teams, and Pokémon pages. The ledger sum counts picks, pickups, fees, and token
 * trades as spends and weekly allowances, balance credits, releases, and
 * traded-in tokens as credits, so the result is what the member can spend now.
 *
 * @param input - {@link TokenBalanceInput}
 * @returns The balance, or null when the league does not use token costs.
 */
export function computeTokenBalance({
  defaultSalary,
  costsEnabled,
  spent,
}: TokenBalanceInput): number | null {
  if (!costsEnabled) {
    return null;
  }

  return defaultSalary - spent;
}

/**
 * Turns a raw membership row plus its profile and season figures into the row the
 * page renders.
 *
 * @param member - The membership row.
 * @param team - The member's team this season, or null before teams exist.
 * @param spent - The team's ledger sum: spends positive, credits negative.
 * @param defaultSalary - The season's league-wide starting salary.
 * @param costsEnabled - Whether the league charges tokens for Pokémon.
 * @returns The normalized member row.
 */
function toMemberRow(
  member: {
    user_id: string;
    role: string | null;
    joined_at: string | null;
    title: string | null;
    profiles: unknown;
  },
  team: { id: string } | null,
  spent: number,
  defaultSalary: number,
  costsEnabled: boolean,
): MemberRow {
  const profile = member.profiles as {
    display_name?: string | null;
    avatar_url?: string | null;
    avatar_initials?: string | null;
    name_color?: string | null;
  } | null;

  return {
    user_id: member.user_id,
    role: (member.role as "owner" | "admin" | "member") || "member",
    joined_at: member.joined_at,
    display_name: profile?.display_name || "Member",
    avatar_url: profile?.avatar_url || null,
    avatar_initials: profile?.avatar_initials ?? null,
    name_color: profile?.name_color ?? null,
    total_token_salary: defaultSalary,
    token_balance: computeTokenBalance({
      defaultSalary,
      costsEnabled,
      spent,
    }),
    team_id: team?.id ?? null,
    title:
      member.title === "champion" ||
      member.title === "elite" ||
      member.title === "toilet" ||
      member.title === "none"
        ? member.title
        : null,
  };
}

/**
 * Orders rows written at the same instant.
 *
 * A closing week's Pity and Future Sight awards share one transaction timestamp,
 * so time alone leaves them interleaved by team. This puts the Pity block first
 * and the Future Sight block next, with every other row after them.
 *
 * @param row - The history row.
 * @returns A small sort rank.
 */
function sameInstantRank(row: TokenHistoryRow): number {
  if (row.source === "pity_bonus") return 0;
  if (row.source === "future_sight_bonus") return 1;
  return 2;
}

/**
 * Loads one season's token history, newest first.
 *
 * Three kinds of change share the panel:
 *
 * - `member_salary_edits`, the legacy per-team salary edits.
 * - `weekly_allowance_awards`, recorded once per team and collapsed to one row
 *   per awarded week so the history reads as a single league-wide entry.
 * - `transactions` rows with source `token_adjustment`, the owner's raises and
 *   lowers of a member's live balance, plus `pity_bonus` and
 *   `future_sight_bonus` system awards. Each row shows the balance before and
 *   after the change, reconstructed from the season ledger. The row names the
 *   member whose balance moved and the owner (or the system) that caused it.
 *   These are deliberately kept out of the Pokémon page's league activity feed.
 *
 * Names are resolved with a second query rather than an embedded join because
 * both foreign keys point at `profiles`; the separate lookup stays readable and
 * still shows a member who has since left the league.
 *
 * @param leagueId - League whose history to read.
 * @param seasonId - Season whose changes to read.
 * @returns The changes with display names and colours attached.
 */
export async function loadTokenHistory(
  leagueId: string,
  seasonId: string,
): Promise<TokenHistoryRow[]> {
  const [
    editsResult,
    awardsResult,
    ledgerResult,
    settingsResult,
    bonusAwardsResult,
    leagueResult,
  ] = await Promise.all([
    supabase
      .from("member_salary_edits")
      .select(
        "id, user_id, previous_salary, new_salary, changed_by, created_at",
      )
      .eq("league_id", leagueId)
      .eq("season_id", seasonId)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("weekly_allowance_awards")
      .select("week_number, amount, created_at")
      .eq("league_id", leagueId)
      .eq("season_id", seasonId)
      .order("created_at", { ascending: false }),
    /*
     * The whole season ledger, oldest first, so each adjustment can be shown
     * against the balance it actually changed. Reading only the adjustment rows
     * would miss the picks, allowances, and fees that moved the balance between
     * them.
     */
    supabase
      .from("transactions")
      .select("id, user_id, team_id, cost_delta, source, created_at")
      .eq("league_id", leagueId)
      .eq("season_id", seasonId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true }),
    supabase
      .from("league_settings")
      .select("total_token_salary")
      .eq("league_id", leagueId)
      .eq("season_id", seasonId)
      .maybeSingle(),
    /*
     * The weekly system awards carry the PP a Future Sight winner gained that
     * week. Linked by transaction id, so the history label never has to parse a
     * note or re-derive the week's picks.
     */
    supabase
      .from("weekly_bonus_awards")
      .select("transaction_id, pp_gained, week_number, created_at")
      .eq("league_id", leagueId)
      .eq("season_id", seasonId)
      .not("transaction_id", "is", null),
    supabase
      .from("leagues")
      .select("owner_id")
      .eq("id", leagueId)
      .maybeSingle(),
  ]);

  const edits = (editsResult.data ?? []) as {
    id: string;
    user_id: string;
    previous_salary: number | null;
    new_salary: number;
    changed_by: string;
    created_at: string;
  }[];

  /*
   * Every team gets its own award row for the same closing week. Keep the
   * latest timestamp per week so the history has one entry, not one per team.
   */
  const awardsByWeek = new Map<
    number,
    { amount: number; created_at: string }
  >();

  for (const award of (awardsResult.data ?? []) as {
    week_number: number;
    amount: number;
    created_at: string;
  }[]) {
    const existing = awardsByWeek.get(award.week_number);

    if (!existing || award.created_at > existing.created_at) {
      awardsByWeek.set(award.week_number, {
        amount: award.amount,
        created_at: award.created_at,
      });
    }
  }

  const ledger = (ledgerResult.data ?? []) as {
    id: string;
    user_id: string;
    team_id: string;
    cost_delta: number;
    source: string;
    created_at: string;
  }[];

  const startingSalary = Number(
    (settingsResult.data as { total_token_salary: number | null } | null)
      ?.total_token_salary ?? 0,
  );

  /*
   * Replay each team's ledger from its starting salary. `cost_delta` is positive
   * for a spend, so the balance moves by its negative. Each adjustment's before
   * and after figures are kept for the panel.
   */
  const balanceByTeam = new Map<string, number>();
  const rowBalances = new Map<string, { previous: number; next: number }>();

  for (const row of ledger) {
    const previous = balanceByTeam.get(row.team_id) ?? startingSalary;
    const next = previous - row.cost_delta;

    balanceByTeam.set(row.team_id, next);

    if (
      row.source === "token_adjustment" ||
      row.source === "pity_bonus" ||
      row.source === "future_sight_bonus"
    ) {
      rowBalances.set(row.id, { previous, next });
    }
  }

  const balanceChanges = ledger.filter(
    (row) =>
      row.source === "token_adjustment" ||
      row.source === "pity_bonus" ||
      row.source === "future_sight_bonus",
  );

  const ownerId =
    ((leagueResult.data as { owner_id: string } | null)?.owner_id ?? null) ||
    null;

  const userIds = [
    ...new Set(
      [
        ...edits.flatMap((edit) => [edit.user_id, edit.changed_by]),
        ...balanceChanges.map((row) => row.user_id),
        ownerId,
      ].filter((id): id is string => Boolean(id)),
    ),
  ];

  const profileById = new Map<
    string,
    { display_name: string | null; name_color: string | null }
  >();

  if (userIds.length > 0) {
    const { data: profileRows } = await supabase
      .from("profiles")
      .select("id, display_name, name_color")
      .in("id", userIds);

    for (const profile of (profileRows ?? []) as {
      id: string;
      display_name: string | null;
      name_color: string | null;
    }[]) {
      profileById.set(profile.id, {
        display_name: profile.display_name,
        name_color: profile.name_color,
      });
    }
  }

  const editRows: TokenHistoryRow[] = edits.map((edit) => ({
    ...edit,
    member_name: profileById.get(edit.user_id)?.display_name ?? null,
    member_color: profileById.get(edit.user_id)?.name_color ?? null,
    editor_name: profileById.get(edit.changed_by)?.display_name ?? null,
    editor_color: profileById.get(edit.changed_by)?.name_color ?? null,
  }));

  const allowanceRows: TokenHistoryRow[] = [...awardsByWeek.entries()].map(
    ([weekNumber, award]) => ({
      id: `weekly-allowance-${weekNumber}`,
      user_id: "",
      previous_salary: null,
      new_salary: award.amount,
      changed_by: "",
      created_at: award.created_at,
      member_name: "All players",
      member_color: null,
      editor_name: `Weekly allowance · Week ${weekNumber}`,
      editor_color: null,
      leagueWide: true,
    }),
  );

  /*
   * Owner adjustments name the league owner as the editor. Pity and Future
   * Sight awards are system grants, so the editor is the system that made them.
   * The before and after figures come from the ledger replay above, matching what
   * the balance column showed at the time.
   */
  const awardByTransaction = new Map<
    string,
    { pp: number | null; week: number }
  >();
  const awardWeekAt = new Map<number, string>();

  for (const award of (bonusAwardsResult.data ?? []) as {
    transaction_id: string | null;
    pp_gained: number | null;
    week_number: number;
    created_at: string;
  }[]) {
    if (!award.transaction_id) continue;

    awardByTransaction.set(award.transaction_id, {
      pp: award.pp_gained,
      week: award.week_number,
    });

    const existing = awardWeekAt.get(award.week_number);
    if (!existing || award.created_at < existing) {
      awardWeekAt.set(award.week_number, award.created_at);
    }
  }

  const balanceChangeRows: TokenHistoryRow[] = balanceChanges.map((row) => {
    const balances = rowBalances.get(row.id);
    const award = awardByTransaction.get(row.id);
    const weeklyPp =
      row.source === "future_sight_bonus" && award?.pp != null
        ? award.pp
        : undefined;
    const systemLabel =
      row.source === "pity_bonus"
        ? "Pity System"
        : row.source === "future_sight_bonus"
          ? weeklyPp != null
            ? `Future Sight System (+${weeklyPp})`
            : "Future Sight System"
          : null;

    return {
      id: row.id,
      user_id: row.user_id,
      previous_salary: balances?.previous ?? null,
      new_salary: balances?.next ?? 0,
      changed_by: systemLabel ? "" : (ownerId ?? ""),
      created_at: row.created_at,
      source: row.source,
      awardWeek: award?.week,
      awardWeekAt: award ? awardWeekAt.get(award.week) : undefined,
      member_name: profileById.get(row.user_id)?.display_name ?? null,
      member_color: profileById.get(row.user_id)?.name_color ?? null,
      editor_name: systemLabel
        ? systemLabel
        : ownerId
          ? (profileById.get(ownerId)?.display_name ?? null)
          : null,
      editor_color: systemLabel
        ? null
        : ownerId
          ? (profileById.get(ownerId)?.name_color ?? null)
          : null,
    };
  });

  return [...editRows, ...allowanceRows, ...balanceChangeRows]
    .sort((left, right) => {
      const leftTime = left.awardWeekAt ?? left.created_at;
      const rightTime = right.awardWeekAt ?? right.created_at;
      const byTime = rightTime.localeCompare(leftTime);
      if (byTime !== 0) return byTime;
      return sameInstantRank(left) - sameInstantRank(right);
    })
    .slice(0, 100);
}

/**
 * Loads the roster, salary defaults, edit history, and caller role.
 *
 * @param leagueId - The league whose members to load.
 * @param requestedSeasonId - The season on screen, or null to use the stored one.
 * @param currentUserId - The signed-in member whose role is returned.
 * @returns The page payload.
 * @throws When the league or its season cannot be read.
 */
export async function loadMembersPageData(
  leagueId: string,
  requestedSeasonId: string | null,
  currentUserId: string,
): Promise<MembersPageData> {
  const { data: league, error: leagueError } = await supabase
    .from("leagues")
    .select("id, name, owner_id")
    .eq("id", leagueId)
    .maybeSingle();

  if (leagueError || !league) {
    throw new Error("This league could not be loaded.");
  }

  const { data: seasonData, error: seasonError } = await loadSeason<{
    id: string;
    season_number: number;
    name: string | null;
    status: string;
  }>(
    league.id,
    "id, season_number, name, status",
    requestedSeasonId ?? getSelectedSeason(league.id),
  );

  if (seasonError || !seasonData) {
    throw new Error("This league's season could not be loaded.");
  }

  const { data: settingsData, error: settingsError } = await supabase
    .from("league_settings")
    .select("total_token_salary, enable_pokemon_costs")
    .eq("league_id", league.id)
    .eq("season_id", seasonData.id)
    .maybeSingle();

  const seasonDefaultSalary = Number(settingsData?.total_token_salary ?? 0);
  const enablePokemonCosts =
    !settingsError && settingsData
      ? Boolean(settingsData.enable_pokemon_costs)
      : false;
  const defaultTotalTokenSalary =
    !settingsError && settingsData ? seasonDefaultSalary : 0;

  /*
   * Every team starts from the season's total token salary, so the team rows only
   * identify which team a member owns for the ledger sum below.
   */
  const [teamResult, ledgerResult] = await Promise.all([
    supabase
      .from("teams")
      .select("id, owner_user_id")
      .eq("league_id", league.id)
      .eq("season_id", seasonData.id),
    /*
     * The season's whole token ledger, because a balance is the starting salary
     * minus this sum. Read even when costs are off so turning them on does not
     * need a second round trip; the balance stays null until then.
     */
    supabase
      .from("transactions")
      .select("team_id, cost_delta")
      .eq("league_id", league.id)
      .eq("season_id", seasonData.id),
  ]);

  if (teamResult.error) {
    throw teamResult.error;
  }

  if (ledgerResult.error) {
    throw ledgerResult.error;
  }

  const teamByOwner = new Map(
    (
      (teamResult.data ?? []) as {
        id: string;
        owner_user_id: string;
      }[]
    ).map((row) => [row.owner_user_id, row]),
  );

  const spentByTeam = new Map<string, number>();

  for (const row of (ledgerResult.data ?? []) as {
    team_id: string;
    cost_delta: number;
  }[]) {
    spentByTeam.set(
      row.team_id,
      (spentByTeam.get(row.team_id) ?? 0) + row.cost_delta,
    );
  }

  const { data: memberships, error: membershipsError } = await supabase
    .from("league_members")
    .select(
      "user_id, role, joined_at, is_active, title, profiles: user_id (display_name, avatar_url, avatar_initials, name_color)",
    )
    .eq("league_id", league.id)
    .eq("is_active", true)
    .order("joined_at", { ascending: true });

  if (membershipsError) {
    throw membershipsError;
  }

  const members = (memberships ?? []).map((member) => {
    const team = teamByOwner.get(member.user_id) ?? null;
    const spent = team ? (spentByTeam.get(team.id) ?? 0) : 0;

    return toMemberRow(
      member,
      team,
      spent,
      seasonDefaultSalary,
      enablePokemonCosts,
    );
  });

  return {
    league: { id: league.id, name: league.name || "", owner_id: league.owner_id },
    season: seasonData,
    enablePokemonCosts,
    defaultTotalTokenSalary,
    members,
    tokenHistory: await loadTokenHistory(league.id, seasonData.id),
    currentUserRole:
      members.find((member) => member.user_id === currentUserId)?.role ?? null,
  };
}

/**
 * Re-reads the owner and active roster after a change that can move roles.
 *
 * @param leagueId - The league whose roster to read.
 * @returns The current owner id and normalized members without season figures.
 */
export async function loadMembersRoster(
  leagueId: string,
): Promise<{ ownerId: string | null; members: MemberRow[] }> {
  const { data: league } = await supabase
    .from("leagues")
    .select("owner_id")
    .eq("id", leagueId)
    .maybeSingle();

  const { data: freshMembers } = await supabase
    .from("league_members")
    .select("user_id, role, joined_at, title")
    .eq("league_id", leagueId)
    .eq("is_active", true);

  if (!freshMembers) {
    return { ownerId: league?.owner_id ?? null, members: [] };
  }

  const userIds = freshMembers.map((member) => member.user_id);
  const { data: freshProfiles } = await supabase
    .from("profiles")
    .select("id, display_name, avatar_url, avatar_initials, name_color")
    .in("id", userIds);

  const profileById = new Map(
    (freshProfiles ?? []).map((profile) => [profile.id, profile]),
  );

  const members: MemberRow[] = freshMembers.map((member) => {
    const profile = profileById.get(member.user_id);

    return {
      user_id: member.user_id,
      role: (member.role as "owner" | "admin" | "member") || "member",
      joined_at: member.joined_at,
      display_name: profile?.display_name || "Member",
      avatar_url: profile?.avatar_url || null,
      avatar_initials: profile?.avatar_initials ?? null,
      name_color: profile?.name_color ?? null,
      total_token_salary: null,
      token_balance: null,
      team_id: null,
      title:
        member.title === "champion" ||
        member.title === "elite" ||
        member.title === "toilet" ||
        member.title === "none"
          ? member.title
          : null,
    };
  });

  return { ownerId: league?.owner_id ?? null, members };
}

/**
 * Updates a member's role.
 *
 * @param leagueId - The league the member belongs to.
 * @param userId - The member whose role changes.
 * @param role - The new role.
 * @throws When the write is rejected.
 */
export async function updateMemberRole(
  leagueId: string,
  userId: string,
  role: "admin" | "member",
): Promise<void> {
  const { error } = await supabase
    .from("league_members")
    .update({ role })
    .eq("league_id", leagueId)
    .eq("user_id", userId);

  if (error) {
    throw new Error(error.message);
  }
}

/**
 * Stores or clears a member's title override.
 *
 * The caller must be the league owner; the membership update policy enforces
 * that. A stored preset (Crown, E4, Toilet Bowl) overrides the automatic honor
 * from the previous season. `"none"` is the N/A option: it clears the preset,
 * so the automatic honor applies again.
 *
 * @param leagueId - The league the member belongs to.
 * @param userId - The member whose title changes.
 * @param title - The title to store.
 * @throws When the write is rejected.
 */
export async function updateMemberTitle(
  leagueId: string,
  userId: string,
  title: MemberTitle,
): Promise<void> {
  const { error } = await supabase
    .from("league_members")
    .update({ title })
    .eq("league_id", leagueId)
    .eq("user_id", userId);

  if (error) {
    throw new Error(error.message);
  }
}

/**
 * Removes a member from the league by clearing their membership.
 *
 * @param leagueId - The league the member belongs to.
 * @param userId - The member to remove.
 * @throws When the write is rejected.
 */
export async function removeMember(
  leagueId: string,
  userId: string,
): Promise<void> {
  const { error } = await supabase
    .from("league_members")
    .update({ is_active: false })
    .eq("league_id", leagueId)
    .eq("user_id", userId);

  if (error) {
    throw new Error(error.message);
  }
}
