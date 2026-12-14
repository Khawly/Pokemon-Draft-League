/*
 * Home page data layer for the Pokemon Draft League.
 *
 * Loads everything the dashboard shell renders for a league's selected season
 * (the newest unless the member picked another): the season standings (through
 * the season_standings RPC), the open schedule, the free agent pool size, the
 * signed-in member's own team and roster, their open trade proposals, and their
 * most recent notifications from that season. Read-only - the dashboard links
 * out to the pages that own each write. The nav alert badges are loaded by the
 * shared league shell, not here.
 */
import { supabase } from "@/lib/supabase/client";
import { loadLatestSeason } from "@/lib/supabase/seasons";
import { loadWeekProgressState } from "@/lib/supabase/week-deadline";
import { getPokemonEntryBySlug } from "@/lib/pokeapi";

/** Page size used when walking the draft pool's in-pool rows past the cap. */
const POOL_PAGE_SIZE = 1000;

/** How many recent notifications the dashboard's notification list shows. */
const NOTIFICATION_LIMIT = 5;

/**
 * The notification types that describe a match time being proposed, answered, or
 * withdrawn. A match-time alert is only raised for these; everything else in the
 * notification history is informational.
 */
const MATCH_TIME_EVENT_TYPES = [
  "match_proposed",
  "match_proposal_accepted",
  "match_proposal_declined",
  "match_proposal_withdrawn",
];

/**
 * The notification types that describe a trade moving. A trade alert is only
 * raised for these; the rest of the notification history is informational.
 *
 * Kept in step with the `type` values raised by the trade RPCs in
 * supabase/migrations/20261103_trade_workflow.sql. A value added there and not here
 * would be silently omitted from the badge rather than erroring, which is the same
 * quiet-drift trap as TRANSACTION_SOURCES.
 */
const TRADE_EVENT_TYPES = [
  "trade_proposed",
  "trade_accepted",
  "trade_declined",
  "trade_withdrawn",
  "trade_pending_approval",
  "trade_rejected",
  "trade_completed",
];

/**
 * Trade statuses that can still change hands, and so can still be the subject of an
 * alert.
 *
 * An alert about a trade that has already been declined, completed, or rejected is
 * dropped rather than counted, so a badge cannot outlive the thing it is counting.
 * That is the same guarantee the match-time badge gets from being scoped to the
 * current week.
 */
const OPEN_TRADE_STATUSES = ["awaiting_response", "pending_approval", "approved"];


/**
 * Match statuses that count as still open (not yet decided).
 *
 * `unscheduled` belongs here and is the load-bearing entry. generate_schedule
 * inserts its matchups with a literal 'scheduled' but no scheduled_at, and the
 * matches_default_unscheduled trigger rewrites exactly that case to
 * 'unscheduled' (20261026_match_scheduling_agreement.sql). So every match in a
 * freshly generated schedule is unscheduled, and omitting it here made a league
 * that had just set its schedule read as having no weeks at all: the Current Week
 * card showed "Schedule not set" because the derived week had no open match to
 * point at. The list has to stay in step with matches_status_check.
 */
export const OPEN_MATCH_STATUSES = [
  "unscheduled",
  "scheduled",
  "in_progress",
] as const;

/**
 * Match statuses that mean the match is over, so its week is decided.
 *
 * The complement of {@link OPEN_MATCH_STATUSES} against matches_status_check.
 * Exported so the tests can assert the two lists still partition that
 * constraint, which is what stops a future status being added to one list and
 * forgotten in the other.
 */
export const DECIDED_MATCH_STATUSES = [
  "completed",
  "forfeit",
  "cancelled",
] as const;

/** Lifecycle status of the season the dashboard summarizes. */
type DashboardSeasonStatus =
  | "draft_pending"
  | "draft_active"
  | "draft_complete"
  | "archived";

/** The league's latest season. */
type DashboardSeason = {
  id: string;
  season_number: number;
  status: DashboardSeasonStatus;
  name: string | null;
};

/** A team slot in the season with its owner. */
type DashboardTeam = {
  id: string;
  team_name: string;
  owner_user_id: string;
  /**
   * True when the owner is no longer an active league member. The team row is
   * kept for its draft position, roster and match history, but every surface
   * that names its owner must show "No User" instead.
   */
  is_vacant: boolean;
/** The owner's live display name, which is what the UI labels them with. */
  owner_name: string | null;
  owner_avatar_url: string | null;
  /**
   * The owner's stored name colour, passed through raw and normalized at render
   * time so an unknown value degrades to the default rather than being rewritten.
   */
  owner_name_color: string | null;
  /**
   * The owner's stored avatar initials, passed through raw for the same reason as
   * the name colour, or null when they have neither an upload nor letters picked.
   */
  owner_avatar_initials: string | null;
};

/** A season match with both team names resolved. */
export type DashboardMatch = {
  id: string;
  week_number: number;
  is_playoff: boolean;
  scheduled_at: string | null;
  status:
    | "unscheduled"
    | "scheduled"
    | "in_progress"
    | "completed"
    | "forfeit"
    | "cancelled";
  player_1_team_id: string;
  player_2_team_id: string;
  player_1_name: string;
  player_2_name: string;
  /** Owner avatar for each side, or null when the owner has none set. */
  player_1_avatar_url: string | null;
  player_2_avatar_url: string | null;
  /** Each side's stored name colour, raw, or null when the owner has none set. */
  player_1_name_color: string | null;
  player_2_name_color: string | null;
  /** Each side's Pokemon Showdown handle, or null when they have not set one. */
  player_1_showdown_username: string | null;
  player_2_showdown_username: string | null;
  /** Each side's stored avatar initials, raw, or null when the owner has none set. */
  player_1_avatar_initials: string | null;
  player_2_avatar_initials: string | null;
  /** Each side's owner, so a champion's crown can follow them onto the card. */
  player_1_user_id: string | null;
  player_2_user_id: string | null;
  /**
   * Submitted games, carried only so the prediction lock can tell whether one
   * has landed. The dashboard cards do not render results.
   */
  results: { id: string }[];
  /** The team this member picked to win, or null when they have not picked. */
  my_prediction_team_id: string | null;
  /**
   * How many members picked each side to win, keyed by team id. A team nobody
   * picked is absent rather than stored as zero, so callers use `?? 0`.
   */
  prediction_counts: Record<string, number>;
};

/** A ranked standings row, already ordered by the database. */
type DashboardStanding = {
  team_id: string;
  team_name: string;
  wins: number;
  losses: number;
  ko_diff: number;
  /** Correct winner picks made by this team's owner, worth one point each. */
  prediction_points: number;
};

/** One rostered Pokemon enriched with catalog display data. */
export type DashboardRosterPokemon = {
  id: string;
  name: string;
  spriteId: number;
  /** Typing as PokeAPI type names (one or two entries). */
  types: string[];
  tier_value: number;
  bst: number | null;
};

/**
 * The minimal shape a roster sprite needs.
 *
 * Matchup cards show pictures and nothing else, and a league's cards put every
 * team's roster on the page at once. Carrying {@link DashboardRosterPokemon}'s
 * typing and BST arrays for all of them would triple the payload for fields no
 * card reads, so the sprite map uses this instead and only the member's own
 * detailed roster uses the full shape.
 */
export type DashboardRosterSprite = {
  id: string;
  /** Used as the sprite's alt text, so a screen reader still names the Pokemon. */
  name: string;
  spriteId: number;
};

/** One of the signed-in member's notifications. */
export type DashboardNotification = {
  id: string;
  /** Notification kind, e.g. `trade_proposed`. */
  type: string;
  message: string;
  is_read: boolean;
  created_at: string;
};

/**
 * The league's rules for the current season, as the dashboard panel shows them.
 *
 * A trimmed copy of the dashboard's own {@link LeagueRules} rather than an import,
 * because this payload is consumed by a component that must not take a dependency
 * on the rules module just to render a paragraph of text.
 */
export type DashboardRules = {
  /** The rules text, or null when the owner has cleared them. */
  content: string | null;
  /** When the rules were last saved. */
  updatedAt: string;
};

/** Everything the dashboard shell renders for the selected league. */
export type DashboardGoods = {
  /** Latest season, or null when the league has not created one yet. */
  season: DashboardSeason | null;
  /** Every season in the league, oldest first, for the header's season choice. */
  seasons: DashboardSeason[];
  teamsCount: number;
  /**
   * The season's teams with their owners' live display names, so the UI can label
   * a player by the name they currently have rather than the team-name snapshot.
   */
  teams: DashboardTeam[];
  /** Pokemon currently rostered across every team in the season. */
  rosteredPokemonCount: number;
  /** Pool Pokemon not yet claimed by any roster (free agents). */
  freeAgentCount: number;
  /**
   * First regular-season week that still has an undecided match, else null.
   *
   * This is a convenience for the stat card, not the league's official week: the
   * authoritative pointer is `league_settings.current_week`, which only the
   * weekly-deadline system maintains. The schedule page reads that instead, so
   * the two can legitimately differ for a league with no deadline configured.
   */
  currentWeek: number | null;
  totalWeeks: number;
  /** True when the season has any playoff matches. */
  hasPlayoffs: boolean;
  /** League match format, used to describe the next match. */
  matchFormat: "single" | "best_of_3" | null;
  /** Member ids who should show the champion crown in this season's view. */
  crownedMemberIds: string[];
/** Open trade proposals the member sent or received. */
  pendingTradesCount: number;
  /**
   * The league's rules for the current season, or null when the owner has not set
   * any. Carried here rather than fetched by the panel because the dashboard is the
   * one page that has to render before the draft has finished, where the rules are
   * the only thing there is to show.
   */
  rules: DashboardRules | null;
  standings: DashboardStanding[];
  /**
   * PP each team earned in the most recently closed regular-season week, keyed
   * by team id. Empty until a regular-season week has fully settled.
   */
  weeklyPredictionPoints: Record<string, number>;
  /** The closed week those points belong to, or null when none has closed. */
  weeklyPredictionWeek: number | null;
  /**
   * Every open match in the current week, soonest first, backing the Schedule
   * panel. Uncapped, because the point of the panel is to show the whole week's
   * slate rather than a preview of it. Falls back to every open match once the
   * regular season is over, where playoff rounds are not in a week.
   */
  currentWeekMatches: DashboardMatch[];
  /** The member's own next open match, when they have one. */
  nextMatch: DashboardMatch | null;
  /**
   * Roster sprites for every team that appears in a matchup card on this page,
   * keyed by team id and richest Pokemon first.
   *
   * Covers the teams in {@link DashboardGoods.nextMatch} and in
   * {@link DashboardGoods.currentWeekMatches}, which is what the Next Match and
   * Schedule panels draw. Every team's roster is already read by the loader, so
   * this slices what is in hand rather than issuing another query.
   */
  rostersByTeam: Record<string, DashboardRosterSprite[]>;
  /** The member's team in this season, when they own one. */
  myTeam: DashboardTeam | null;
  /** The member's roster, richest Pokemon first. */
  myRoster: DashboardRosterPokemon[];
  /** The member's most recent notifications, newest first. */
  notifications: DashboardNotification[];
  /**
   * The league this payload describes. Exposed so a real-time refresh can scope
   * its own reads without re-resolving the league from the URL.
   */
  leagueId: string;
  /**
   * Public URL of the league's uploaded image, or null when none was uploaded.
   * The dashboard renders it beside the league name only when it exists.
   */
  leagueImageUrl: string | null;
  /**
   * Whether the signed-in member owns this league.
   *
   * Carried because the rules panel words its empty state differently for the
   * owner ("you have not set any") than for anyone else, and the shell has no other
   * way to tell: the dashboard payload carries neither the league row nor the
   * member's role.
   */
  isOwner: boolean;
};


/** The payload returned when a league has no season to summarize yet. */
function emptyGoods(): DashboardGoods {
  return {
    season: null,
    seasons: [],
    teamsCount: 0,
    teams: [],
    rosteredPokemonCount: 0,
    freeAgentCount: 0,
    currentWeek: null,
    totalWeeks: 0,
    hasPlayoffs: false,
matchFormat: null,
    pendingTradesCount: 0,
    rules: null,
standings: [],
    weeklyPredictionPoints: {},
    weeklyPredictionWeek: null,
    currentWeekMatches: [],
    nextMatch: null,
    rostersByTeam: {},
    myTeam: null,
    myRoster: [],
    notifications: [],
    isOwner: false,
    leagueId: "",
    leagueImageUrl: null,
    crownedMemberIds: [],
  };
}

/** The fields {@link deriveCurrentWeek} reads from a match. */
type WeekDerivationMatch = Pick<
  DashboardMatch,
  "is_playoff" | "status" | "week_number"
>;

/**
 * The regular-season week the league is in: the earliest week that still has an
 * undecided match.
 *
 * A week is undecided while any of its regular-season matches is in
 * {@link OPEN_MATCH_STATUSES}. A freshly generated schedule counts throughout,
 * because every one of its matches is `unscheduled` until both sides agree a
 * time, and treating that as decided is what made a just-configured league read
 * as having no schedule. Playoff matches are ignored: a bracket round never
 * decides a regular-season week.
 *
 * @param matches - Every match in the season, playoff rounds included.
 * @returns The week number, or null when nothing regular is undecided.
 */
export function deriveCurrentWeek(matches: WeekDerivationMatch[]): number | null {
  let earliest: number | null = null;

  for (const match of matches) {
    if (match.is_playoff) continue;
    if (!(OPEN_MATCH_STATUSES as readonly string[]).includes(match.status)) continue;
    if (earliest === null || match.week_number < earliest) {
      earliest = match.week_number;
    }
  }

  return earliest;
}

/** The parts of the week progression state this decision reads. */
export type WeekPointerState = {
  deadline_enabled: boolean;
  current_week: number;
  regular_season_completed: boolean;
};

/**
 * Whether the league's own week pointer should stand in for the derived week.
 *
 * The pointer is authoritative during the regular season, which is the whole point of the
 * weekly-deadline system owning it: this page and the schedule page should not disagree
 * about which week the league is in.
 *
 * It stops being authoritative once the regular season is over. A five week league that
 * has closed its last week sits on a pointer value past the end of its regular season and
 * keeps counting into the postseason, and a playoff round in a later week than the pointer
 * is then filtered out of the Schedule panel. That is what made Advance Playoffs look
 * broken: it created the next round correctly and the dashboard had nowhere to show it.
 *
 * The derived week already goes null at exactly this point, and null is what tells
 * {@link selectCurrentWeekMatches} to list everything still open.
 *
 * @param progress - The league's week progression state, or null when it has none.
 * @returns True when the pointer should override the derived week.
 */
export function trustsWeekPointer(progress: WeekPointerState | null): boolean {
  if (!progress?.deadline_enabled) {
    return false;
  }

  if (progress.regular_season_completed) {
    return false;
  }

  return progress.current_week > 0;
}

/**
 * The open matches the dashboard's Schedule panel shows: the current week's whole
 * slate, in the order given.
 *
 * Filtering to the league's actual week is what keeps the panel consistent with
 * the Current Week card. A league that played through week 2 sees week 3's
 * matchups rather than the leftovers of every week, which is what an uncapped
 * "all open matches" list would show.
 *
 * Once the regular season is over `currentWeek` is null and the panel lists everything
 * still open, which is what carries it through the postseason. It has to be null rather
 * than the week pointer's value: the pointer counts on past the last regular week, so
 * trusting it there pins the panel to one playoff round and hides the next one the moment
 * Advance Playoffs creates it.
 *
 * @param openMatches - Open matches, already in display order.
 * @param currentWeek - The week the league is in, or null outside the regular season.
 * @returns The matches to render.
 */
export function selectCurrentWeekMatches(
  openMatches: DashboardMatch[],
  currentWeek: number | null,
): DashboardMatch[] {
  if (currentWeek == null) {
    return openMatches;
  }
  return openMatches.filter((match) => match.week_number === currentWeek);
}

/** The sort key for a match's scheduled time, treating an unset time as last. */
function scheduledTime(match: DashboardMatch): number {
  return match.scheduled_at
    ? new Date(match.scheduled_at).getTime()
    : Number.MAX_SAFE_INTEGER;
}

/**
 * Human label for a match's status badge.
 *
 * @param status - The stored match status.
 * @returns The label to show.
 */
export function matchStatusLabel(status: DashboardMatch["status"]): string {
  switch (status) {
    case "in_progress":
      return "Live";
    case "scheduled":
      return "Scheduled";
    case "completed":
      return "Final";
    case "forfeit":
      return "Forfeit";
    case "unscheduled":
      return "Unscheduled";
    default:
      return "Cancelled";
  }
}

/**
 * Loads the dashboard payload for a league's latest season.
 *
 * Resolves the season first, then fans out the season-scoped reads: settings,
 * teams, standings, matches, rosters, pool, trades, and notifications. A league
 * without a season returns the empty payload rather than throwing, so a freshly
 * created league still renders its shell.
 *
 * @param leagueId - The league to summarize.
 * @param userId - The signed-in member, used to scope trades, notifications,
 * and the "my team" panels.
 * @returns The dashboard payload.
 */
export async function loadDashboardData(
  leagueId: string,
  userId: string,
  seasonId?: string | null,
): Promise<DashboardGoods> {
  /*
   * The season list is read alongside the season itself, because the header offers them as
   * a choice and a choice needs the options even when the default is the newest.
   */
  const [seasonRowResult, seasonsResult] = await Promise.all([
    seasonId
      ? supabase
          .from("seasons")
          .select("id, season_number, status, name")
          .eq("id", seasonId)
          .eq("league_id", leagueId)
          .maybeSingle()
      : loadLatestSeason<DashboardSeason>(
          leagueId,
          "id, season_number, status, name",
        ),
    supabase
      .from("seasons")
      .select("id, season_number, status, name")
      .eq("league_id", leagueId)
      .order("season_number", { ascending: true }),
  ]);

  const seasonError = seasonRowResult.error;

  if (seasonError) {
    throw new Error("This league's season could not be loaded.");
  }

  const seasons = (seasonsResult.data ?? []) as DashboardSeason[];

  /*
   * A stored season that no longer exists -- or belongs to a league the member has since
   * left -- falls back to the newest rather than rendering an empty page.
   */
  const requested = (seasonRowResult.data as DashboardSeason | null) ?? null;
  const season =
    requested ?? (seasons.length > 0 ? seasons[seasons.length - 1] : null);

  if (!season) {
    return emptyGoods();
  }

  /*
   * Two waves instead of one eight-query burst. Shared CPU and the connection
   * pooler are the free-plan constraint, so a page load only holds three
   * queries in flight at once; the remaining five run after the first group.
   * The extra round-trip is a deliberate trade for lower peak concurrency.
   */
  const [settingsResult, teamResult, standingsResult] = await Promise.all([
    supabase
      .from("league_settings")
      .select("regular_season_weeks, match_format")
      .eq("season_id", season.id)
      .limit(1)
      .maybeSingle(),
    supabase
      .from("teams")
      .select(
        "id, team_name, owner_user_id, profiles: owner_user_id (display_name, avatar_url, name_color, avatar_initials)",
      )
      .eq("league_id", leagueId)
      .eq("season_id", season.id)
      .order("draft_position", { ascending: true, nullsFirst: false }),
    supabase.rpc("season_standings_for", {
      p_league_id: leagueId,
      p_season_id: season.id,
    }),
  ]);

  const [
    matchResult,
    predictionResult,
    rulesResult,
    leagueResult,
    crownResult,
    membersResult,
  ] = await Promise.all([
      supabase
        .from("matches")
        .select(
          "id, week_number, is_playoff, scheduled_at, status, winner_team_id, player_1_team_id, player_2_team_id, results:match_results (id), player_1: player_1_team_id (team_name, owner_user_id, owner: owner_user_id (display_name, pokemon_showdown_username, avatar_url, name_color, avatar_initials)), player_2: player_2_team_id (team_name, owner_user_id, owner: owner_user_id (display_name, pokemon_showdown_username, avatar_url, name_color, avatar_initials))",
        )
        .eq("league_id", leagueId)
        .eq("season_id", season.id)
        .order("week_number", { ascending: true }),
      /*
       * The season's winner picks, used both for the member's own selected side
       * and for the per-side counts on each prediction button. A failed read
       * leaves the panel without picks rather than blanking the dashboard,
       * which has a dozen other panels that do not depend on it.
       */
      supabase
        .from("match_predictions")
        .select("match_id, predicted_team_id, user_id")
        .eq("season_id", season.id),
      /*
       * The rules for this season. A failure here is deliberately not fatal: the
       * dashboard has a dozen other panels, and a league whose rules row is
       * unreadable should still show its standings rather than an error page. The
       * panel falls back to saying no rules are set.
       */
      supabase
        .from("rules_documents")
        .select("content, updated_at")
        .eq("league_id", leagueId)
        .eq("season_id", season.id)
        .maybeSingle(),
      /*
       * The league's owner, so the shell can tell the owner apart from everyone
       * else when wording the rules panel.
       */
      supabase
        .from("leagues")
        .select("owner_id, image_url")
        .eq("id", leagueId)
        .maybeSingle(),
      /*
       * Members wearing the champion crown this season. A failure is not fatal: the
       * dashboard is a dozen panels and a missing crown costs a decoration, not the page.
       */
      supabase.rpc("crowned_members", {
        p_league_id: leagueId,
        p_season_id: season.id,
      }),
      /*
       * Active members, so a team whose owner has left can be named "No User"
       * rather than showing the name snapshot it carried when the draft started.
       * A failed read leaves every team labelled as it was before.
       */
      supabase
        .from("league_members")
        .select("user_id")
        .eq("league_id", leagueId)
        .eq("is_active", true),
    ]);

  const settings = settingsResult.data as {
    regular_season_weeks?: number | null;
    match_format?: "single" | "best_of_3" | null;
  } | null;

  const leagueRow = leagueResult.data as {
    owner_id?: string | null;
    image_url?: string | null;
  } | null;

  const isOwner = leagueRow?.owner_id === userId;
  const leagueImageUrl = leagueRow?.image_url ?? null;

  const rulesRow = rulesResult.data as {
    content: string | null;
    updated_at: string;
  } | null;

  const rules: DashboardRules | null = rulesRow
    ? { content: rulesRow.content, updatedAt: rulesRow.updated_at }
    : null;

  const activeMemberIds = membersResult.error
    ? null
    : new Set(
        ((membersResult.data ?? []) as { user_id: string }[]).map(
          (member) => member.user_id,
        ),
      );

  const teams = ((teamResult.data ?? []) as {
    id: string;
    team_name: string;
    owner_user_id: string;
    profiles?: {
      display_name?: string | null;
      avatar_url?: string | null;
      name_color?: string | null;
      avatar_initials?: string | null;
    } | null;
  }[]).map<DashboardTeam>((row) => {
    const isVacant =
      activeMemberIds !== null && !activeMemberIds.has(row.owner_user_id);

    return {
      id: row.id,
      team_name: row.team_name,
      owner_user_id: row.owner_user_id,
      is_vacant: isVacant,
      owner_name: isVacant
        ? "No User"
        : (row.profiles?.display_name ?? null),
      owner_avatar_url: isVacant ? null : (row.profiles?.avatar_url ?? null),
      owner_name_color: isVacant ? null : (row.profiles?.name_color ?? null),
      owner_avatar_initials: isVacant
        ? null
        : (row.profiles?.avatar_initials ?? null),
    };
  });

  const vacantTeamIds = new Set(
    teams.filter((team) => team.is_vacant).map((team) => team.id),
  );

  const teamIds = teams.map((team) => team.id);
  const myTeam = teams.find((team) => team.owner_user_id === userId) ?? null;

  const predictionsByMatch = new Map<string, string>();
  const predictionCountsByMatch = new Map<string, Record<string, number>>();
  /** Every member's pick per match, used to total a closed week's PP. */
  const allPredictionsByMatch = new Map<
    string,
    { user_id: string; predicted_team_id: string }[]
  >();

  if (!predictionResult.error) {
    for (const prediction of (predictionResult.data ?? []) as {
      match_id: string;
      predicted_team_id: string;
      user_id: string;
    }[]) {
      if (prediction.user_id === userId) {
        predictionsByMatch.set(
          prediction.match_id,
          prediction.predicted_team_id,
        );
      }

      const counts = predictionCountsByMatch.get(prediction.match_id) ?? {};
      counts[prediction.predicted_team_id] =
        (counts[prediction.predicted_team_id] ?? 0) + 1;
      predictionCountsByMatch.set(prediction.match_id, counts);

      const picks = allPredictionsByMatch.get(prediction.match_id) ?? [];
      picks.push({
        user_id: prediction.user_id,
        predicted_team_id: prediction.predicted_team_id,
      });
      allPredictionsByMatch.set(prediction.match_id, picks);
    }
  }

  /*
   * PP earned in the most recently closed regular-season week. The dashboard
   * already holds every match and pick, so this is a tally rather than another
   * round trip. It is the same week the standings brackets and Future Sight use.
   */
  const rawMatches = (matchResult.data ?? []) as {
    id: string;
    week_number: number;
    is_playoff: boolean;
    status: string;
    winner_team_id: string | null;
  }[];
  const regularMatchRows = rawMatches.filter((match) => !match.is_playoff);
  const regularWeeks = [
    ...new Set(regularMatchRows.map((match) => match.week_number)),
  ].sort((a, b) => b - a);

  let weeklyPredictionWeek: number | null = null;
  for (const week of regularWeeks) {
    const weekRows = regularMatchRows.filter(
      (match) => match.week_number === week,
    );
    const settled = weekRows.every(
      (match) =>
        match.status === "completed" ||
        match.status === "forfeit" ||
        match.status === "cancelled",
    );

    if (weekRows.length > 0 && settled) {
      weeklyPredictionWeek = week;
      break;
    }
  }

  const weeklyPredictionPoints: Record<string, number> = {};
  if (weeklyPredictionWeek !== null) {
    const teamByOwner = new Map(
      teams.map((team) => [team.owner_user_id, team.id]),
    );

    for (const match of regularMatchRows) {
      if (
        match.week_number !== weeklyPredictionWeek ||
        (match.status !== "completed" && match.status !== "forfeit") ||
        !match.winner_team_id
      ) {
        continue;
      }

      for (const pick of allPredictionsByMatch.get(match.id) ?? []) {
        if (pick.predicted_team_id !== match.winner_team_id) continue;
        const teamId = teamByOwner.get(pick.user_id);
        if (teamId) {
          weeklyPredictionPoints[teamId] =
            (weeklyPredictionPoints[teamId] ?? 0) + 1;
        }
      }
    }
  }

  const matches = ((matchResult.data ?? []) as {
    id: string;
    week_number: number;
    is_playoff: boolean;
    scheduled_at: string | null;
    status: DashboardMatch["status"];
    winner_team_id: string | null;
    player_1_team_id: string;
    player_2_team_id: string;
    /** Submitted game ids, embedded by the schedule read. */
    results?: { id: string }[] | null;
    player_1?: {
      team_name?: string | null;
      owner_user_id?: string;
      owner?: {
        display_name?: string | null;
        pokemon_showdown_username?: string | null;
        avatar_url?: string | null;
        name_color?: string | null;
        avatar_initials?: string | null;
      } | null;
    } | null;
    player_2?: {
      team_name?: string | null;
      owner_user_id?: string;
      owner?: {
        display_name?: string | null;
        pokemon_showdown_username?: string | null;
        avatar_url?: string | null;
        name_color?: string | null;
        avatar_initials?: string | null;
      } | null;
    } | null;
  }[]).map<DashboardMatch>((row) => {
    const player1Vacant = vacantTeamIds.has(row.player_1_team_id);
    const player2Vacant = vacantTeamIds.has(row.player_2_team_id);

    return {
      id: row.id,
      week_number: row.week_number,
      is_playoff: row.is_playoff,
      scheduled_at: row.scheduled_at,
      status: row.status,
      player_1_team_id: row.player_1_team_id,
      player_2_team_id: row.player_2_team_id,
      /*
       * The owner's live display name; `team_name` is only a draft-time
       * snapshot. A team whose owner has left has no member to name, so it is
       * shown as "No User" rather than under the departed member's old name.
       */
      player_1_name: player1Vacant
        ? "No User"
        : (row.player_1?.owner?.display_name ??
          row.player_1?.team_name ??
          "Team 1"),
      player_2_name: player2Vacant
        ? "No User"
        : (row.player_2?.owner?.display_name ??
          row.player_2?.team_name ??
          "Team 2"),
      player_1_avatar_url: player1Vacant
        ? null
        : (row.player_1?.owner?.avatar_url ?? null),
      player_2_avatar_url: player2Vacant
        ? null
        : (row.player_2?.owner?.avatar_url ?? null),
      player_1_name_color: player1Vacant
        ? null
        : (row.player_1?.owner?.name_color ?? null),
      player_2_name_color: player2Vacant
        ? null
        : (row.player_2?.owner?.name_color ?? null),
      player_1_showdown_username: player1Vacant
        ? null
        : (row.player_1?.owner?.pokemon_showdown_username ?? null),
      player_2_showdown_username: player2Vacant
        ? null
        : (row.player_2?.owner?.pokemon_showdown_username ?? null),
      player_1_avatar_initials: player1Vacant
        ? null
        : (row.player_1?.owner?.avatar_initials ?? null),
      player_2_avatar_initials: player2Vacant
        ? null
        : (row.player_2?.owner?.avatar_initials ?? null),
      player_1_user_id: player1Vacant
        ? null
        : (row.player_1?.owner_user_id ?? null),
      player_2_user_id: player2Vacant
        ? null
        : (row.player_2?.owner_user_id ?? null),
      results: row.results ?? [],
      my_prediction_team_id: predictionsByMatch.get(row.id) ?? null,
      prediction_counts: predictionCountsByMatch.get(row.id) ?? {},
    };
  });


  const standings = ((standingsResult.data ?? []) as {
    team_id: string;
    team_name: string;
    wins: number | string | null;
    losses: number | string | null;
    ko_diff: number | string | null;
    prediction_points: number | string | null;
  }[]).map<DashboardStanding>((row) => ({
    team_id: row.team_id,
    team_name: row.team_name,
    wins: Number(row.wins ?? 0),
    losses: Number(row.losses ?? 0),
    ko_diff: Number(row.ko_diff ?? 0),
    prediction_points: Number(row.prediction_points ?? 0),
  }));

  /*
   * Byes are settled automatically so the bracket can move on, and they are real rows in
   * `matches`, but they have no opponent: listing one in the panel offers a member a game
   * against nobody. They are drawn on the bracket, which reads the season's whole match
   * list separately, so dropping them here costs nothing.
   */
  const openMatches = matches.filter(
    (match) =>
      (OPEN_MATCH_STATUSES as readonly string[]).includes(match.status) &&
      match.player_2_team_id !== null,
  );

  // The current week is the earliest regular-season week that still has an
  // undecided match; once every regular match is decided the season is either
  // in the postseason or finished.
  const derivedWeek = deriveCurrentWeek(matches);

  /*
   * The league's official week pointer, when the weekly deadline maintains it.
   * The weekly-deadline system owns that value, so trusting it keeps this page
   * and the schedule page from disagreeing about which week the league is in.
   * A league with no deadline configured has no pointer, so the derived week
   * stands in for it.
   */
  let currentWeek = derivedWeek;

  try {
    const progress = await loadWeekProgressState(leagueId);

    if (trustsWeekPointer(progress)) {
      currentWeek = progress?.current_week ?? currentWeek;
    }
  } catch {
    // No settings row, no migration, or not a member: keep the derived week.
  }

  const [rosterResult, poolResult, tradeResult, notificationResult] =
    await Promise.all([
      teamIds.length > 0
        ? supabase
            .from("team_roster")
            .select("id, team_id, pokemon_id, tier_value")
            .in("team_id", teamIds)
            .order("acquired_at", { ascending: true })
        : Promise.resolve({ data: [], error: null }),
      loadFreeAgentPokemon(leagueId, season.id),
      supabase
        .from("trades")
        .select("id")
        .eq("league_id", leagueId)
        .eq("season_id", season.id)
        .in("status", ["awaiting_response", "pending_approval"])
        .or(`proposer_user_id.eq.${userId},recipient_user_id.eq.${userId}`),
      supabase
        .from("notifications")
        .select("id, type, message, is_read, created_at")
        .eq("league_id", leagueId)
        .eq("season_id", season.id)
        .eq("recipient_user_id", userId)
        .order("created_at", { ascending: false })
        .limit(NOTIFICATION_LIMIT),
    ]);

  // Surface the member's own fixtures first, then the soonest by kickoff.
  const sortedOpen = [...openMatches].sort((a, b) => {
    const aMine =
      myTeam != null &&
      (a.player_1_team_id === myTeam.id || a.player_2_team_id === myTeam.id);
    const bMine =
      myTeam != null &&
      (b.player_1_team_id === myTeam.id || b.player_2_team_id === myTeam.id);
    if (aMine !== bMine) {
      return aMine ? -1 : 1;
    }
    return scheduledTime(a) - scheduledTime(b);
  });

  const rosterRows = (rosterResult.data ?? []) as {
    id: string;
    team_id: string;
    pokemon_id: string;
    tier_value: number;
  }[];

// A Pokemon on any roster is no longer a free agent even though the draft
  // engine leaves is_in_pool TRUE for drafted species.
  const claimedPokemon = new Set(rosterRows.map((row) => row.pokemon_id));

  /** Enriches one roster row with its catalog display data, richest first. */
  const toRosterPokemon = (
    rows: typeof rosterRows,
  ): DashboardRosterPokemon[] =>
    rows
      .map<DashboardRosterPokemon>((row) => {
        const catalog = getPokemonEntryBySlug(row.pokemon_id);
        return {
          id: row.id,
          name: catalog?.name ?? row.pokemon_id,
          spriteId: catalog?.spriteId ?? 0,
          types: catalog?.types ?? [],
          tier_value: row.tier_value,
          bst: catalog?.bst ?? null,
        };
      })
      .sort((a, b) => b.tier_value - a.tier_value);

  const myRoster =
    myTeam == null
      ? []
      : toRosterPokemon(rosterRows.filter((row) => row.team_id === myTeam.id));

  /*
   * The Schedule panel shows the current week's whole slate, not a preview of it.
   * Filtering to the week the league is actually in is what makes the panel match
   * the Current Week card: a league that played through week 2 should see week 3's
   * matchups, not the leftovers of every week.
   *
   * Once the regular season is over currentWeek is null and the playoff rounds are
   * not in a week at all, so the panel falls back to every open match rather than
   * going blank during the postseason.
   */
  const currentWeekMatches = selectCurrentWeekMatches(sortedOpen, currentWeek);

  const myNextMatch =
    sortedOpen.find(
      (match) =>
        myTeam != null &&
        (match.player_1_team_id === myTeam.id ||
          match.player_2_team_id === myTeam.id),
    ) ?? null;

  /*
   * Sprite-only roster for one team, richest Pokemon first. Deliberately a
   * narrower shape than DashboardRosterPokemon: matchup cards draw pictures, and
   * a league's cards would otherwise carry every team's typing and BST arrays for
   * fields no card reads.
   */
  const toRosterSprites = (rows: typeof rosterRows): DashboardRosterSprite[] =>
    [...rows]
      // Richest first, ordered on the row's tier so a card matches the order the
      // roster panels use, then mapped down to the sprite shape.
      .sort((a, b) => b.tier_value - a.tier_value || a.id.localeCompare(b.id))
      .map<DashboardRosterSprite>((row) => {
        const catalog = getPokemonEntryBySlug(row.pokemon_id);
        return {
          id: row.id,
          name: catalog?.name ?? row.pokemon_id,
          spriteId: catalog?.spriteId ?? 0,
        };
      });

  const rostersByTeam: Record<string, DashboardRosterSprite[]> = {};
  const cardTeamIds = new Set<string>();
  for (const match of [myNextMatch, ...currentWeekMatches]) {
    if (!match) continue;
    cardTeamIds.add(match.player_1_team_id);
    cardTeamIds.add(match.player_2_team_id);
  }
  for (const teamId of cardTeamIds) {
    rostersByTeam[teamId] = toRosterSprites(
      rosterRows.filter((row) => row.team_id === teamId),
    );
  }

  const notifications = ((notificationResult.data ?? []) as {
    id: string;
    type: string;
    message: string;
    is_read: boolean;
    created_at: string;
  }[]).map<DashboardNotification>((row) => ({
    id: row.id,
    type: row.type,
    message: row.message,
    is_read: row.is_read,
    created_at: row.created_at,
  }));

  return {
    season,
    seasons,
    teamsCount: teams.length,
    teams,
    rosteredPokemonCount: rosterRows.length,
    freeAgentCount: poolResult.filter((id) => !claimedPokemon.has(id)).length,
    currentWeek,
    totalWeeks: settings?.regular_season_weeks ?? 0,
    hasPlayoffs: matches.some((match) => match.is_playoff),
    matchFormat: settings?.match_format ?? null,
    pendingTradesCount: (tradeResult.data ?? []).length,
    rules,
standings,
    weeklyPredictionPoints,
    weeklyPredictionWeek,
    currentWeekMatches,
    nextMatch: myNextMatch,
    rostersByTeam,
    myTeam,
    myRoster,
    notifications,
    leagueId,
    leagueImageUrl,
    isOwner,
    crownedMemberIds: crownResult.error
      ? []
      : ((crownResult.data ?? []) as { user_id: string }[]).map(
          (row) => row.user_id,
        ),
  };
}

/** The unread match-time alerts backing the Schedule nav badge. */
export type MatchTimeAlerts = {
  /** Notification ids, for clearing exactly these when the schedule is opened. */
  ids: string[];
  count: number;
};

/**
 * Deletes every notification addressed to the member in one season of a league.
 *
 * This is the panel's "clear all", so it removes the member's whole backlog for
 * the season rather than only the handful the panel lists, and it deletes rather
 * than marks read: the panel shows read rows too, so marking them read would
 * leave the list looking untouched.
 *
 * Scoped by league and season because that is the panel's scope. The dashboard
 * lists one season at a time, so clearing while an older season is selected must
 * not wipe the current season's history as well. A member who plays in two
 * leagues, or who is browsing a past season, clears one and keeps the other.
 *
 * The match-time and trade alerts behind the nav badges are notifications too,
 * so clearing a season removes the ones raised in it. The caller announces the
 * change (`nav-alerts.ts`) so the shared league shell re-reads its badges instead
 * of showing a count for rows that no longer exist.
 *
 * @param leagueId - The league to clear the member's notifications in.
 * @param seasonId - The season whose notifications are being cleared.
 * @returns How many notifications were removed.
 * @throws If the delete fails. The delete is all-or-nothing from the member's
 *   point of view: a failure leaves the panel exactly as it was.
 */
export async function clearAllNotifications(
  leagueId: string,
  seasonId: string,
): Promise<number> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    throw new Error("You must be signed in to clear notifications.");
  }

  const { count, error } = await supabase
    .from("notifications")
    .delete({ count: "exact" })
    .eq("league_id", leagueId)
    .eq("season_id", seasonId)
    .eq("recipient_user_id", user.id);

  if (error) {
    throw new Error(error.message || "Notifications could not be cleared.");
  }

  return count ?? 0;
}

/** An empty result, used whenever a league has nothing to report. */
const NO_ALERTS: MatchTimeAlerts = { ids: [], count: 0 };

/**
 * Loads the unread match-time alerts the member's opponent has raised about the
 * member's matchup in the league's current week.
 *
 * Self-contained on purpose: a notification arriving in real time has to be able
 * to refresh just the badge, and the dashboard payload does not carry the member's
 * full set of matchups. Resolving the week and the matchup here costs three small
 * index-backed reads, against re-running the whole dashboard load to redraw one
 * number, which pages the entire draft pool and reads every roster.
 *
 * The calls are also the ones the full load would make anyway, so both routes
 * share one implementation and the rules about what counts as an alert live in
 * one place.
 *
 * @param leagueId - League whose alerts to read.
 * @param userId - The signed-in member, who is the recipient.
 * @returns The alert ids and count; empty when there is nothing to show.
 */
export async function loadMatchTimeAlerts(
  leagueId: string,
  userId: string,
): Promise<MatchTimeAlerts> {
  const [progressResult, teamResult] = await Promise.all([
    // The weekly-deadline system owns the week pointer, so it is preferred. A
    // league without a deadline configured has none, and falls back below.
    loadWeekProgressState(leagueId).catch(() => null),
    supabase
      .from("teams")
      .select("id, season_id")
      .eq("league_id", leagueId)
      .eq("owner_user_id", userId)
      .maybeSingle(),
  ]);

  const teamId = teamResult.data?.id ?? null;
  const seasonId = teamResult.data?.season_id ?? null;

  if (!teamId || !seasonId) {
    return NO_ALERTS;
  }

  const { data: matchRows } = await supabase
    .from("matches")
    .select("id, week_number")
    .eq("season_id", seasonId)
    .eq("is_playoff", false)
    .or(`player_1_team_id.eq.${teamId},player_2_team_id.eq.${teamId}`);

  const matchups = (matchRows ?? []) as { id: string; week_number: number }[];

  if (matchups.length === 0) {
    return NO_ALERTS;
  }

  const week =
    progressResult?.deadline_enabled && progressResult.current_week > 0
      ? progressResult.current_week
      : (matchups
          .map((match) => match.week_number)
          .sort((a, b) => a - b)[0] ?? null);

  if (week == null) {
    return NO_ALERTS;
  }

  const myMatchIds = matchups
    .filter((match) => match.week_number === week)
    .map((match) => match.id);

  if (myMatchIds.length === 0) {
    return NO_ALERTS;
  }

  const { data, error } = await supabase
    .from("notifications")
    .select("id, actor_user_id")
    .eq("league_id", leagueId)
    .eq("recipient_user_id", userId)
    .eq("is_read", false)
    .in("type", MATCH_TIME_EVENT_TYPES)
    .in("related_entity_id", myMatchIds);

  if (error || !data) {
    return NO_ALERTS;
  }

  /*
   * The actor is compared here rather than with a `neq` filter: a null actor would
   * be dropped by SQL comparison, and more importantly a member's own actions -
   * answering a proposal, withdrawing their own - must never count as an alert
   * about themselves.
   */
  const ids = (data as { id: string; actor_user_id: string | null }[])
    .filter((row) => row.actor_user_id !== userId)
    .map((row) => row.id);

  return { ids, count: ids.length };
}

/**
 * Loads the unread trade alerts the other party has raised against the member in
 * the league's current season.
 *
 * Deliberately the same shape as {@link loadMatchTimeAlerts}: unread, addressed to
 * the member, restricted to a trade that can still change hands, with the member's
 * own actions excluded. Sharing that shape is what makes the two badges behave
 * identically rather than merely look alike -- both are cleared by a visit, both
 * drop on the same "Clear all", and neither ever counts something the member did.
 *
 * Self-contained for the same reason as its match-time counterpart: a notification
 * arriving in real time has to refresh just the badge, and that must not cost a full
 * dashboard load, which pages the entire draft pool and reads every roster. Two
 * small index-backed reads are enough.
 *
 * @param leagueId - League whose alerts to read.
 * @param userId - The signed-in member, who is the recipient.
 * @returns The alert ids and count; empty when there is nothing to show.
 */
export async function loadTradeAlerts(
  leagueId: string,
  userId: string,
): Promise<MatchTimeAlerts> {
  const { data: seasonRow } = await loadLatestSeason<DashboardSeason>(
    leagueId,
    "id, season_number, status, name",
  );

  const seasonId = seasonRow?.id ?? null;

  if (!seasonId) {
    return NO_ALERTS;
  }

  /*
   * Scoped to trades that are still open. The member is a party to these, either as
   * the sender or the one asked, so this is the set of trades whose outcome they are
   * actually waiting on.
   */
  const { data: tradeRows } = await supabase
    .from("trades")
    .select("id")
    .eq("league_id", leagueId)
    .eq("season_id", seasonId)
    .in("status", OPEN_TRADE_STATUSES)
    .or(`proposer_user_id.eq.${userId},recipient_user_id.eq.${userId}`);

  const openTradeIds = ((tradeRows ?? []) as { id: string }[]).map(
    (row) => row.id,
  );

  if (openTradeIds.length === 0) {
    return NO_ALERTS;
  }

  const { data, error } = await supabase
    .from("notifications")
    .select("id, actor_user_id")
    .eq("league_id", leagueId)
    .eq("recipient_user_id", userId)
    .eq("is_read", false)
    .in("type", TRADE_EVENT_TYPES)
    .in("related_entity_id", openTradeIds);

  if (error || !data) {
    return NO_ALERTS;
  }

  /*
   * The same self-exclusion the match-time alerts apply, and for the same reason: a
   * member answering their own proposal, or voting on a trade they are party to,
   * must never see the badge go up as a result of acting.
   */
  const ids = (data as { id: string; actor_user_id: string | null }[])
    .filter((row) => row.actor_user_id !== userId)
    .map((row) => row.id);

  return { ids, count: ids.length };
}

/**
 * Collects the ids of every pool Pokemon still flagged in-pool for the season.
 *
 * Scoped to the active pool when the owner has set one, otherwise every pool in
 * the season, and paged past the response cap like the pool page.
 *
 * @param leagueId - The league owning the pools.
 * @param seasonId - The season the pools belong to.
 * @returns The in-pool Pokemon ids.
 */
async function loadFreeAgentPokemon(
  leagueId: string,
  seasonId: string,
): Promise<string[]> {
  const { data: poolRows, error: poolError } = await supabase
    .from("draft_pools")
    .select("id, is_active")
    .eq("league_id", leagueId)
    .eq("season_id", seasonId);

  if (poolError || !poolRows || poolRows.length === 0) {
    return [];
  }

  const pools = poolRows as { id: string; is_active: boolean }[];
  const active = pools.filter((pool) => pool.is_active);
  const poolIds = (active.length > 0 ? active : pools).map((pool) => pool.id);

  const ids: string[] = [];

  for (let from = 0; ; from += POOL_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("draft_pool_pokemon")
      .select("pokemon_id")
      .in("draft_pool_id", poolIds)
      .eq("is_in_pool", true)
      .order("id", { ascending: true })
      .range(from, from + POOL_PAGE_SIZE - 1);

    if (error) {
      return ids;
    }

    const page = (data ?? []) as { pokemon_id: string }[];
    ids.push(...page.map((row) => row.pokemon_id));

    if (page.length < POOL_PAGE_SIZE) {
      break;
    }
  }

  return ids;
}

/**
 * Formats a scheduled match time as a short date/time, or an empty string when
 * the match has no valid time set. Callers omit the segment rather than showing
 * a placeholder.
 *
 * The zone is passed in rather than read from the browser so the dashboard reads
 * times the same way the rest of the league pages do: in the zone the member
 * picked in user settings.
 *
 * @param value - An ISO timestamp, or null.
 * @param timeZone - IANA time zone to render the timestamp in.
 * @returns The formatted date/time, or "" when there is no valid time.
 */
export function formatMatchTime(value: string | null, timeZone: string): string {
  if (!value) {
    return "";
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/**
 * Formats a notification's creation time as a short relative age such as
 * "just now", "3h ago", or "Sep 24".
 *
 * The relative labels are zone independent; only the calendar-date fallback
 * after a week depends on the reader's zone.
 *
 * @param value - An ISO timestamp.
 * @param timeZone - IANA time zone used for the calendar-date fallback.
 * @returns The relative age label.
 */
export function formatNotificationAge(
  value: string,
  timeZone: string,
): string {
  const timestamp = new Date(value).getTime();

  if (Number.isNaN(timestamp)) {
    return "";
  }

  const minutes = Math.round((Date.now() - timestamp) / 60000);

  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }

  const hours = Math.round(minutes / 60);

  if (hours < 24) {
    return `${hours}h ago`;
  }

  const days = Math.round(hours / 24);

  if (days < 7) {
    return `${days}d ago`;
  }

  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    month: "short",
    day: "numeric",
  }).format(new Date(value));
}
