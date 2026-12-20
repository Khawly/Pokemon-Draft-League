/*
 * League settings page for the Pokemon Draft League.
 *
 * Lets an authorized user edit league metadata (name, image, player count), the
 * league format (6v6/4v4), transaction/trade rules, optional trade and free
 * agency deadlines for the active season, plus the recurring weekly deadline
 * that automatically closes each week and moves the league to the next week or
 * the playoffs. The weekly deadline section also enables the weekly token
 * allowance. Everything persists through Supabase (direct writes for the
 * metadata and image URL, owner RPCs for the deadline). A single Save Changes
 * button in the header saves the whole page, and that header stays pinned below
 * the app nav so the action is always reachable.
 */
"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  loadLeagueColumns,
  loadLeagueRulesSettings,
  loadOwnerMemberships,
  saveLeagueRulesSettings,
  supportsNumberOfPlayersColumn,
  updateLeagueRow,
} from "@/lib/supabase/league-settings";
import { useConfirm } from "@/components/confirm-dialog";
import { DateFieldWithCalendar } from "@/components/date-field-with-calendar";
import {
  browserTimeZone,
  formatInTimeZone,
  fromZonedInputValue,
  listTimeZones,
  formatTimeZoneLabel,
  toZonedInputValue,
  toZonedParts,
  zonedTimeToInstant,
} from "@/lib/datetime";
import {
  doubleForfeitDifferential,
  loadWeekDeadlineSettings,
  loadWeekProgressState,
  nextDeadlineInstant,
  progressLeagueWeek,
  saveLeagueFormat,
  saveWeekDeadline,
  saveWeeklyAllowance,
  setWeekDeadlinePaused,
  undoWeekProgress,
  type LeagueFormat,
  type WeekDeadlineSettings,
  type WeekProgressState,
  type WeekProgressStatus,
} from "@/lib/supabase/week-deadline";
import {
  isCurrentSeason as checkIsCurrentSeason,
  loadLatestSeason,
  loadSeason,
  saveSeasonName,
} from "@/lib/supabase/seasons";
import {
  deleteLeague,
  removeLeagueImage,
  startNewSeason,
  uploadLeagueImage,
} from "@/lib/supabase/leagues";
import { MAX_NAME_LENGTH } from "@/lib/name-limits";
import { useShellLeague } from "@/components/league-shell-context";
import {
  PageShell,
  PageShellCard,
  PageShellError,
  PageShellLoading,
} from "@/components/page-shell";
import { compressImageFile } from "@/lib/image-upload";
import { requireInteger } from "@/lib/validation";
import { clearSelectedSeason, getSelectedSeason } from "@/lib/season-selection";
import { clearSelectedLeague } from "@/lib/league-selection";
import { Card } from "@/components/card";
import { SettingInfo } from "@/components/setting-info";
import { useUnsavedChangesPrompt } from "@/lib/use-unsaved-changes-prompt";
import {
  DEFAULT_WEEKLY_TOKEN_AMOUNT,
  MAX_WEEKLY_TOKEN_AMOUNT,
  MIN_WEEKLY_TOKEN_AMOUNT,
  normalizeWeeklyTokenAmount,
} from "@/lib/weekly-token-amounts";
import {
  fieldWidthStyle,
  numberFieldWidthStyle,
  selectWidthStyle,
} from "@/lib/settings-field-widths";

/**
 * Picks a sensible first weekly deadline date: today when the chosen time is
 * still ahead, otherwise tomorrow, so enabling the deadline never closes a
 * week the moment the owner turns it on.
 *
 * @param time - `HH:MM` local deadline time.
 * @param timeZone - IANA time zone the time is expressed in.
 * @returns A `YYYY-MM-DD` calendar date in that time zone.
 */
function defaultFirstDeadlineDate(time: string, timeZone: string): string {
  const now = new Date();
  const today = toZonedParts(now, timeZone)?.date ?? "";
  const todayInstant = today ? zonedTimeToInstant(today, time, timeZone) : null;

  if (todayInstant && todayInstant.getTime() > now.getTime()) {
    return today;
  }

  return (
    toZonedParts(new Date(now.getTime() + 86_400_000), timeZone)?.date ?? today
  );
}

/**
 * Default value for a newly enabled trade or free agency deadline: one week
 * from now, in the owner's browser zone, so switching a deadline on never closes
 * the window in the same instant.
 *
 * @returns A `datetime-local` value in the browser's time zone.
 */
function defaultDeadlineInput(): string {
  return toZonedInputValue(
    new Date(Date.now() + 7 * 86_400_000).toISOString(),
    browserTimeZone(),
  );
}

/**
 * Turns a week progression status into the confirmation the settings page shows
 * once the owner has pressed the button.
 *
 * @param status - Status returned by the progression RPC.
 * @param before - Progression state read before the week moved.
 * @param currentWeek - Week that was being closed.
 * @returns A sentence describing what the progression did.
 */
function describeProgressResult(
  status: WeekProgressStatus,
  before: WeekProgressState,
  currentWeek: number,
): string {
  const settled =
    before.unreported_matches > 0
      ? ` ${before.unreported_matches} unreported match${
          before.unreported_matches === 1 ? " was" : "es were"
        } settled as a double loss.`
      : "";

  switch (status) {
    case "advanced":
      return `Week ${currentWeek} closed and the league is now on week ${
        currentWeek + 1
      }.${settled}`;
    case "playoffs_started":
      return `Week ${currentWeek} closed, the regular season is frozen, and the playoff bracket is open.${settled}`;
    case "playoffs_pending":
      return `Week ${currentWeek} closed and the regular season is frozen. The bracket opens once the draft and standings allow it.${settled}`;
    case "regular_season_complete":
      return "The regular season is already complete, so there is no week left to progress.";
    case "no_schedule":
      return "This league has no regular-season schedule to progress.";
    case "not_due":
      return "The weekly deadline has not passed yet, so the week was not closed.";
    default:
      return `Week ${currentWeek} closed.${settled}`;
  }
}

/**
 * League settings page that suspends rendering until the client-only
 * settings content has been resolved.
 */
export default function LeagueSettingsPage() {
  return (
    <Suspense fallback={<PageShellLoading label="Loading league settings" />}>
      <LeagueSettingsPageContent />
    </Suspense>
  );
}

/**
 * Client component for editing and saving league settings.
 * Loads the current league and its latest season's settings, gracefully
 * handling schemas that are missing optional columns.
 */
function LeagueSettingsPageContent() {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const searchParams = useSearchParams();
  const shellLeague = useShellLeague();
  /** True when the shell resolved no league for this member. */
  const shellLeagueMissing =
    !shellLeague.isResolving && !shellLeague.signedOut && !shellLeague.leagueId;

  useEffect(() => {
    if (shellLeague.signedOut) {
      router.replace("/");
    }
  }, [shellLeague.signedOut, router]);
  const [leagueId, setLeagueId] = useState<string | null>(null);
  const [seasonId, setSeasonId] = useState<string | null>(null);
  /** False when the page is showing a finished season, which cannot be changed. */
  const [isCurrentSeason, setIsCurrentSeason] = useState(true);
  const [seasonNumber, setSeasonNumber] = useState<number | null>(null);
  const [accessAllowed, setAccessAllowed] = useState<boolean | null>(null);
  const [leagueName, setLeagueName] = useState("");
  const [seasonName, setSeasonName] = useState("");
  const [numberOfPlayers, setNumberOfPlayers] = useState(10);
  const [isLoading, setIsLoading] = useState(true);
  const [supportsNumberOfPlayers, setSupportsNumberOfPlayers] = useState(false);
  const [supportsSeasonName, setSupportsSeasonName] = useState(true);
  const [supportsLeagueSettingsColumns, setSupportsLeagueSettingsColumns] =
    useState(false);
  const [enableTransactionCosts, setEnableTransactionCosts] = useState(false);
  const [transactionCost, setTransactionCost] = useState(0);
  const [adminsApproveTrades, setAdminsApproveTrades] = useState(false);
  /** Whether admins get the owner's matchup-card actions (results, forfeits, reverts). */
  const [adminsEditMatchups, setAdminsEditMatchups] = useState(false);
  const [ownersAdminsVoteOnTrades, setOwnersAdminsVoteOnTrades] =
    useState(false);
  /*
   * Whether members may attach tokens to a trade proposal. Only surfaced when the
   * league has Pokémon costs on, which is set on the Draft Settings page; both
   * flags live on the same league_settings row, so this page reads the other one
   * purely to decide whether to render the control at all.
   */
  const [allowTokenTrades, setAllowTokenTrades] = useState(false);
  const [pokemonCostsEnabled, setPokemonCostsEnabled] = useState(false);
  /*
   * Weekly token systems. Both award once per closing regular-season week:
   * Pity to the bottom five of the standings, Future Sight to the top five in
   * prediction points.
   */
  const [pitySystemEnabled, setPitySystemEnabled] = useState(false);
  const [futureSightEnabled, setFutureSightEnabled] = useState(false);
  const [pitySystemAmount, setPitySystemAmount] = useState(
    DEFAULT_WEEKLY_TOKEN_AMOUNT,
  );
  const [futureSightAmount, setFutureSightAmount] = useState(
    DEFAULT_WEEKLY_TOKEN_AMOUNT,
  );
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  /** True briefly after the league id is copied, for button feedback. */
  const [copiedLeagueId, setCopiedLeagueId] = useState(false);
  const confirmLeaveSettings = useUnsavedChangesPrompt({
    isDirty: hasUnsavedChanges,
    confirm,
    detail: "Your unsaved league settings changes are discarded.",
  });
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [deadlineSettings, setDeadlineSettings] =
    useState<WeekDeadlineSettings | null>(null);
  const [leagueFormat, setLeagueFormat] = useState<LeagueFormat>("6v6");
  const [deadlineEnabled, setDeadlineEnabled] = useState(false);
  const [weeklyAllowanceEnabled, setWeeklyAllowanceEnabled] = useState(false);
  const [weeklyAllowanceAmount, setWeeklyAllowanceAmount] = useState(
    DEFAULT_WEEKLY_TOKEN_AMOUNT,
  );
  const [deadlineDate, setDeadlineDate] = useState("");
  const [deadlineTime, setDeadlineTime] = useState("20:00");
  const [deadlineTimeZone, setDeadlineTimeZone] = useState("UTC");
  const [isDeadlineSaving, setIsDeadlineSaving] = useState(false);
  const [isStartingSeason, setIsStartingSeason] = useState(false);
  const [isDeletingLeague, setIsDeletingLeague] = useState(false);
  const [leagueImageUrl, setLeagueImageUrl] = useState<string | null>(null);
  const [leagueImagePreview, setLeagueImagePreview] = useState<string | null>(
    null,
  );
  const [isUploadingLeagueImage, setIsUploadingLeagueImage] = useState(false);
  const leagueImageFileRef = useRef<File | null>(null);
  const leagueImageActionRef = useRef<"none" | "upload" | "remove">("none");
  const leagueImageInputRef = useRef<HTMLInputElement>(null);
  const [tradeDeadlineEnabled, setTradeDeadlineEnabled] = useState(false);
  const [tradeDeadlineInput, setTradeDeadlineInput] = useState("");
  const [freeAgencyDeadlineEnabled, setFreeAgencyDeadlineEnabled] =
    useState(false);
  const [freeAgencyDeadlineInput, setFreeAgencyDeadlineInput] = useState("");
  /** Zone the deadline inputs are expressed in, shown beside the fields. */
  const [deadlineEntryZone, setDeadlineEntryZone] = useState("UTC");
  const [isProgressing, setIsProgressing] = useState(false);
  const [progressState, setProgressState] = useState<WeekProgressState | null>(
    null,
  );
  const [deadlineError, setDeadlineError] = useState<string | null>(null);
  const [deadlineMessage, setDeadlineMessage] = useState<string | null>(null);
  const originalSettingsRef = useRef({
    leagueName: "",
    seasonName: "",
    numberOfPlayers: 10,
    enableTransactionCosts: false,
    transactionCost: 0,
    adminsApproveTrades: false,
    ownersAdminsVoteOnTrades: false,
    allowTokenTrades: false,
    adminsEditMatchups: false,
    pitySystemEnabled: false,
    futureSightEnabled: false,
    pitySystemAmount: DEFAULT_WEEKLY_TOKEN_AMOUNT,
    futureSightAmount: DEFAULT_WEEKLY_TOKEN_AMOUNT,
  });

  useEffect(() => {
    if (
      shellLeague.isResolving ||
      shellLeague.signedOut ||
      !shellLeague.leagueId ||
      !shellLeague.userId
    ) {
      return;
    }

    const selectedLeagueId = shellLeague.leagueId;
    const currentUserId = shellLeague.userId;

    /** Loads league metadata and the latest season's settings for the selected league. */
    async function loadLeagueSettings() {
      try {
        let leagueData: {
          name?: string | null;
          number_of_players?: number | null;
        } | null = null;
        let activeLeagueId = selectedLeagueId;

        const { memberships: membershipData, error: membershipError } =
          await loadOwnerMemberships(currentUserId);

        if (membershipError || membershipData.length === 0) {
          setError("You are not a member of any active league.");
          setLeagueId(null);
          setSeasonId(null);
          return;
        }

        const selectedMembership = selectedLeagueId
          ? membershipData.find(
              (membership) => membership.league_id === selectedLeagueId,
            )
          : null;

        if (selectedMembership) {
          activeLeagueId = selectedLeagueId;
        } else {
          activeLeagueId = membershipData[0].league_id;
        }

        const resolvedMembership = membershipData.find(
          (membership) => membership.league_id === activeLeagueId,
        );

        // League settings are owner-only: block non-owners from viewing or editing.
        const isOwner =
          resolvedMembership &&
          (resolvedMembership as { role?: string | null }).role === "owner";

        if (!resolvedMembership || !isOwner) {
          router.replace("/dashboard");
          setAccessAllowed(false);
          setLeagueId(null);
          setSeasonId(null);
          setError("Only the league owner can manage league settings.");
          return;
        }

        setAccessAllowed(true);

        leagueData = resolvedMembership?.leagues as {
          name?: string | null;
          number_of_players?: number | null;
        } | null;

        if (!leagueData) {
          setError("This league could not be loaded.");
          return;
        }

        let resolvedNumberOfPlayers = 10;

        const columns = await loadLeagueColumns(activeLeagueId);

        if (columns.number_of_players !== null) {
          resolvedNumberOfPlayers = columns.number_of_players;
        }

        setLeagueImageUrl(columns.image_url);
        setLeagueImagePreview(columns.image_url);
        setSupportsNumberOfPlayers(columns.supported);

        setLeagueId(activeLeagueId);
        setLeagueName(leagueData.name || "");
        setNumberOfPlayers(resolvedNumberOfPlayers);

        const { data: seasonData, error: seasonError } = await loadSeason<{
          id: string;
          season_number: number;
          name?: string | null;
        }>(
          activeLeagueId,
          "id, season_number, name",
          // The settings menu links carry the season on screen; direct visits fall back
          // to the last season the member chose, and then to the newest.
          searchParams.get("seasonId") ?? getSelectedSeason(activeLeagueId),
        );

        if (seasonError || !seasonData) {
          setSeasonId(null);
          return;
        }

        setSeasonId(seasonData.id);
        const seasonIsCurrent = await checkIsCurrentSeason(
          activeLeagueId,
          seasonData.id,
        );
        setIsCurrentSeason(seasonIsCurrent);
        setSeasonNumber(seasonData.season_number);
        // An undefined name means the database predates the season name column,
        // so the field stays hidden rather than failing the save.
        setSupportsSeasonName(seasonData.name !== undefined);
        setSeasonName(seasonData.name ?? "");

        // Weekly deadline + league format live in their own columns; a null
        // result means the migration has not been applied yet.
        const loadedDeadline = await loadWeekDeadlineSettings(
          activeLeagueId,
          seasonData.id,
        );

        setDeadlineSettings(loadedDeadline);
        setLeagueFormat(loadedDeadline?.league_format ?? "6v6");
        setDeadlineEnabled(loadedDeadline?.week_deadline_enabled ?? false);
        setWeeklyAllowanceEnabled(
          loadedDeadline?.weekly_allowance_enabled ?? false,
        );
        setWeeklyAllowanceAmount(
          normalizeWeeklyTokenAmount(loadedDeadline?.weekly_allowance_amount),
        );
        setDeadlineTime(loadedDeadline?.week_deadline_time ?? "20:00");
        setProgressState(
          // The week pointer belongs to the current season; showing it while a past
          // season is on screen would label history with the live calendar.
          seasonIsCurrent
            ? await loadWeekProgressState(activeLeagueId).catch(() => null)
            : null,
        );

        const initialTimeZone =
          loadedDeadline?.week_deadline_timezone ?? browserTimeZone();
        const initialTime = loadedDeadline?.week_deadline_time ?? "20:00";
        setDeadlineTimeZone(initialTimeZone);
        setDeadlineEntryZone(browserTimeZone());
        setDeadlineDate(
          loadedDeadline?.week_deadline_anchor_date ??
            defaultFirstDeadlineDate(initialTime, initialTimeZone),
        );

        let settingsData: {
          enable_transaction_costs?: boolean | null;
          transaction_cost?: number | null;
          admins_approve_trades?: boolean | null;
          admins_edit_matchups?: boolean | null;
          owners_admins_vote_on_trades?: boolean | null;
          allow_token_trades?: boolean | null;
          enable_pokemon_costs?: boolean | null;
          pity_system_enabled?: boolean | null;
          future_sight_enabled?: boolean | null;
          pity_system_amount?: number | null;
          future_sight_amount?: number | null;
          trade_deadline_at?: string | null;
          free_agency_deadline_at?: string | null;
        } | null = null;

        const loadedRulesSettings = await loadLeagueRulesSettings(
          activeLeagueId,
          seasonData.id,
        );

        settingsData = loadedRulesSettings.data;
        setSupportsLeagueSettingsColumns(loadedRulesSettings.supported);

        if (!settingsData) {
          setError(null);
          originalSettingsRef.current = {
            leagueName: leagueData.name || "",
            seasonName: seasonData.name ?? "",
            numberOfPlayers: resolvedNumberOfPlayers,
            enableTransactionCosts: false,
            transactionCost: 0,
            adminsApproveTrades: false,
            ownersAdminsVoteOnTrades: false,
            allowTokenTrades: false,
            adminsEditMatchups: false,
            pitySystemEnabled: false,
            futureSightEnabled: false,
            pitySystemAmount: DEFAULT_WEEKLY_TOKEN_AMOUNT,
            futureSightAmount: DEFAULT_WEEKLY_TOKEN_AMOUNT,
          };
          setLeagueName(leagueData.name || "");
          setNumberOfPlayers(resolvedNumberOfPlayers);
          setEnableTransactionCosts(false);
          setTransactionCost(0);
          setAdminsApproveTrades(false);
          setOwnersAdminsVoteOnTrades(false);
          setAllowTokenTrades(false);
          setAdminsEditMatchups(false);
          setPitySystemEnabled(false);
          setFutureSightEnabled(false);
          setPitySystemAmount(DEFAULT_WEEKLY_TOKEN_AMOUNT);
          setFutureSightAmount(DEFAULT_WEEKLY_TOKEN_AMOUNT);
          setPokemonCostsEnabled(false);
          setTradeDeadlineEnabled(false);
          setTradeDeadlineInput("");
          setFreeAgencyDeadlineEnabled(false);
          setFreeAgencyDeadlineInput("");
          setHasUnsavedChanges(false);
          return;
        }

        const nextSettings = {
          leagueName: leagueData.name || "",
          seasonName: seasonData.name ?? "",
          numberOfPlayers: resolvedNumberOfPlayers,
          enableTransactionCosts: Boolean(
            settingsData.enable_transaction_costs,
          ),
          transactionCost: settingsData.transaction_cost ?? 0,
          adminsApproveTrades:
            Boolean(settingsData.admins_approve_trades) ||
            Boolean(settingsData.owners_admins_vote_on_trades),
          /*
           * Approval is one mode or the other: owner-only, or an owner/admin
           * vote. A stored vote flag always counts as approval, so the two
           * checkboxes never disagree with what a save would write.
           */
          ownersAdminsVoteOnTrades: Boolean(
            settingsData.owners_admins_vote_on_trades,
          ),
          allowTokenTrades: Boolean(settingsData.allow_token_trades),
          adminsEditMatchups: Boolean(settingsData.admins_edit_matchups),
          pitySystemEnabled: Boolean(settingsData.pity_system_enabled),
          futureSightEnabled: Boolean(settingsData.future_sight_enabled),
          pitySystemAmount: normalizeWeeklyTokenAmount(
            settingsData.pity_system_amount,
          ),
          futureSightAmount: normalizeWeeklyTokenAmount(
            settingsData.future_sight_amount,
          ),
        };

        originalSettingsRef.current = nextSettings;
        setLeagueName(nextSettings.leagueName);
        setNumberOfPlayers(nextSettings.numberOfPlayers);
        setEnableTransactionCosts(nextSettings.enableTransactionCosts);
        setTransactionCost(nextSettings.transactionCost);
        setAdminsApproveTrades(nextSettings.adminsApproveTrades);
        setOwnersAdminsVoteOnTrades(nextSettings.ownersAdminsVoteOnTrades);
        setAllowTokenTrades(nextSettings.allowTokenTrades);
        setAdminsEditMatchups(nextSettings.adminsEditMatchups);
        setPitySystemEnabled(nextSettings.pitySystemEnabled);
        setFutureSightEnabled(nextSettings.futureSightEnabled);
        setPitySystemAmount(nextSettings.pitySystemAmount);
        setFutureSightAmount(nextSettings.futureSightAmount);
        setPokemonCostsEnabled(Boolean(settingsData.enable_pokemon_costs));

        const deadlineZone = browserTimeZone();
        const tradeDeadlineAt = settingsData.trade_deadline_at ?? null;
        const freeAgencyDeadlineAt =
          settingsData.free_agency_deadline_at ?? null;

        setTradeDeadlineEnabled(Boolean(tradeDeadlineAt));
        setTradeDeadlineInput(toZonedInputValue(tradeDeadlineAt, deadlineZone));
        setFreeAgencyDeadlineEnabled(Boolean(freeAgencyDeadlineAt));
        setFreeAgencyDeadlineInput(
          toZonedInputValue(freeAgencyDeadlineAt, deadlineZone),
        );
        setHasUnsavedChanges(false);
      } finally {
        setIsLoading(false);
      }
    }

    loadLeagueSettings();
  }, [
    router,
    searchParams,
    shellLeague.leagueId,
    shellLeague.userId,
    shellLeague.isResolving,
    shellLeague.signedOut,
  ]);

  const timeZoneOptions = useMemo(() => listTimeZones(), []);

  /**
   * Time zone dropdown options, built once instead of on every render.
   *
   * Each label resolves a UTC offset, and with every zone in the list that is
   * expensive enough to be felt as input lag. Holding the elements in a stable
   * array also lets React skip re-rendering the option list entirely when
   * unrelated state such as the season name changes.
   */
  const timeZoneOptionElements = useMemo(
    () =>
      timeZoneOptions.map((zone) => (
        <option key={zone} value={zone}>
          {formatTimeZoneLabel(zone)}
        </option>
      )),
    [timeZoneOptions],
  );

  /** Width for the time zone dropdown, sized to its longest option label. */
  const timeZoneSelectWidth = useMemo(() => {
    const longestLabel = timeZoneOptions.reduce(
      (longest, zone) =>
        Math.max(longest, formatTimeZoneLabel(zone).length),
      0,
    );
    return selectWidthStyle(longestLabel);
  }, [timeZoneOptions]);

  /** The first deadline the owner has typed, resolved to an absolute instant. */
  const deadlinePreview = useMemo(() => {
    if (!deadlineDate || !deadlineTime || !deadlineTimeZone) {
      return null;
    }
    return zonedTimeToInstant(deadlineDate, deadlineTime, deadlineTimeZone);
  }, [deadlineDate, deadlineTime, deadlineTimeZone]);

  /** The next weekly deadline already stored for this league. */
  const nextDeadline = useMemo(
    () => (deadlineSettings ? nextDeadlineInstant(deadlineSettings) : null),
    [deadlineSettings],
  );

  /** The differential a double forfeit charges each side of a lost match. */
  const forfeitDifferential = useMemo(
    () =>
      doubleForfeitDifferential(
        leagueFormat,
        deadlineSettings?.match_format ?? "best_of_3",
      ),
    [leagueFormat, deadlineSettings?.match_format],
  );

  /** Re-reads the deadline row after a mutation. */
  const refreshDeadlineSettings = useCallback(async () => {
    if (!leagueId || !seasonId) {
      return;
    }
    const loaded = await loadWeekDeadlineSettings(leagueId, seasonId);
    setDeadlineSettings(loaded);
    setWeeklyAllowanceEnabled(loaded?.weekly_allowance_enabled ?? false);
    setWeeklyAllowanceAmount(
      normalizeWeeklyTokenAmount(loaded?.weekly_allowance_amount),
    );
  }, [leagueId, seasonId]);

  /**
   * Re-reads the week progression state, which the Progress/Undo controls and
   * their confirmations are built from. A league on a database that predates the
   * weekly deadline migration simply has no controls to show.
   */
  const refreshProgressState = useCallback(async () => {
    if (!leagueId) {
      setProgressState(null);
      return;
    }

    try {
      setProgressState(await loadWeekProgressState(leagueId));
    } catch {
      setProgressState(null);
    }
  }, [leagueId]);

  /** Re-reads both the deadline row and the week progression state. */
  const refreshDeadlineState = useCallback(async () => {
    await Promise.all([refreshDeadlineSettings(), refreshProgressState()]);
  }, [refreshDeadlineSettings, refreshProgressState]);

  /**
   * Pauses or resumes the weekly deadline. Resuming evaluates the deadline
   * immediately, so an already-overdue week closes right away.
   *
   * @param paused - True to pause, false to resume.
   */
  async function handleToggleDeadlinePause(paused: boolean) {
    if (!isCurrentSeason) {
      return;
    }

    if (!leagueId) {
      return;
    }

    setIsDeadlineSaving(true);
    setDeadlineError(null);
    setDeadlineMessage(null);

    try {
      await setWeekDeadlinePaused(leagueId, paused);
      await refreshDeadlineState();
      setDeadlineMessage(
        paused
          ? "Deadline paused. The countdown is stopped until you resume it."
          : "Deadline resumed. If it had already passed, the league moved on one week.",
      );
    } catch (caughtError) {
      setDeadlineError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to change the deadline pause state.",
      );
    } finally {
      setIsDeadlineSaving(false);
    }
  }

  /**
   * Closes the current week and moves the league on by hand, after the owner
   * confirms what the unreported matches will be charged.
   *
   * @throws If the owner-only progression RPC rejects the request.
   */
  async function handleProgressWeek() {
    if (!isCurrentSeason) {
      return;
    }

    if (!leagueId || !progressState) {
      return;
    }

    const { current_week: currentWeek, total_weeks: totalWeeks } =
      progressState;
    const unreported = progressState.unreported_matches;
    const isFinalWeek = currentWeek >= totalWeeks;

    /*
     * During the playoffs this button advances the bracket rather than a week, so the
     * copy changes with it. The action is the same RPC either way; only what it moves
     * differs, and saying "Progress week" over a finished season would be a lie.
     */
    const inPlayoffs = progressState.playoffs_active;

    const settlementWarning = inPlayoffs
      ? unreported > 0
        ? `${unreported} playoff match${
            unreported === 1 ? "" : "es"
          } still unplayed will be settled as a forfeit.`
        : "Every playoff game played so far has been reported."
      : unreported > 0
        ? `${unreported} unreported match${
            unreported === 1 ? "" : "es"
          } in week ${currentWeek} will be settled as a double loss, charging each team ${forfeitDifferential} KO diff.`
        : `Every match in week ${currentWeek} has been reported, so nothing will be settled.`;

    const shouldProgress = await confirm({
      title: inPlayoffs
        ? "Advance the playoff bracket?"
        : isFinalWeek
          ? `Close week ${currentWeek} and open the playoffs?`
          : `Close week ${currentWeek} and move to week ${currentWeek + 1}?`,
      detail: `${settlementWarning}${
        inPlayoffs
          ? " The next round is only created once every game in this one is reported."
          : isFinalWeek
            ? " Closing the final regular week also freezes the regular season."
            : " Your saved weekly deadline is not changed."
      }`,
      confirmLabel: inPlayoffs
        ? "Advance bracket"
        : isFinalWeek
          ? "Close and open playoffs"
          : "Progress week",
    });

    if (!shouldProgress) {
      return;
    }

    setIsProgressing(true);
    setDeadlineError(null);
    setDeadlineMessage(null);

    try {
      const status: WeekProgressStatus = await progressLeagueWeek(leagueId);
      await refreshDeadlineState();
      setDeadlineMessage(
        describeProgressResult(status, progressState, currentWeek),
      );
    } catch (caughtError) {
      setDeadlineError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to progress the week.",
      );
    } finally {
      setIsProgressing(false);
    }
  }

  /**
   * Reverts the most recent week progression after the owner confirms, reopening
   * the matches it settled and restoring the week pointer.
   *
   * @throws If the owner-only undo RPC rejects the request.
   */
  async function handleUndoProgressWeek() {
    if (!isCurrentSeason) {
      return;
    }

    if (!leagueId || !progressState?.latest_progress) {
      return;
    }

    const entry = progressState.latest_progress;
    const reverted =
      entry.settled_count > 0
        ? `Week ${entry.to_week} reopens: ${
            entry.settled_count
          } match(es) go back to unreported and the notifications about those losses are removed.`
        : `Week ${entry.to_week} reopens.`;

    const bracketNote =
      entry.playoff_matches > 0
        ? `\n\nThe ${entry.playoff_matches} playoff match(es) that progression created are removed again.`
        : "";

    const shouldUndo = await confirm({
      title: "Undo the last week progression?",
      detail: `Week ${entry.from_week} to ${entry.to_week}, run ${
        entry.source === "manual" ? "manually" : "by the weekly deadline"
      }. ${reverted}${bracketNote} The league returns to week ${entry.from_week}.`,
      confirmLabel: "Undo progression",
      tone: "danger",
    });

    if (!shouldUndo) {
      return;
    }

    setIsProgressing(true);
    setDeadlineError(null);
    setDeadlineMessage(null);

    try {
      const result = await undoWeekProgress(leagueId);
      await refreshDeadlineState();

      if (result.status === "nothing_to_undo") {
        setDeadlineMessage("There is no week progression left to undo.");
        return;
      }

      if (result.status === "stale") {
        setDeadlineError(
          result.message ??
            "The league has moved on since that week was progressed, so it can no longer be undone.",
        );
        return;
      }

      const reopened = result.matches_reopened ?? 0;
      const playoffRemoved = result.playoff_matches_deleted ?? 0;
      const parts = [
        `Back to week ${result.to_week}.`,
        reopened > 0
          ? `${reopened} match(es) are open again.`
          : "No matches needed reopening.",
      ];

      if (playoffRemoved > 0) {
        parts.push(`${playoffRemoved} playoff match(es) removed.`);
      }

      if (result.will_resettle) {
        parts.push(
          "The weekly deadline has already passed, so it will settle this week again unless you pause it first.",
        );
      }

      setDeadlineMessage(parts.join(" "));
    } catch (caughtError) {
      setDeadlineError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to undo the week progression.",
      );
    } finally {
      setIsProgressing(false);
    }
  }

  /**
   * Validates, compresses, and stages a league image for upload.
   *
   * @param event - The file input change event.
   */
  async function handleLeagueImageUpload(
    event: React.ChangeEvent<HTMLInputElement>,
  ) {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    setIsUploadingLeagueImage(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const normalizedFile = await compressImageFile(file, "league");
      leagueImageActionRef.current = "upload";
      leagueImageFileRef.current = normalizedFile;
      setLeagueImagePreview(URL.createObjectURL(normalizedFile));
      setHasUnsavedChanges(true);
      setSuccessMessage("League image selected. Save changes to confirm.");
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to upload league image.",
      );
    } finally {
      setIsUploadingLeagueImage(false);
      if (event.target) {
        event.target.value = "";
      }
    }
  }

  /** Stages the current league image for removal; the delete happens on save. */
  function stageRemoveLeagueImage() {
    leagueImageActionRef.current = "remove";
    leagueImageFileRef.current = null;
    setLeagueImagePreview(null);
    setHasUnsavedChanges(true);
    setSuccessMessage("League image removed. Save changes to confirm.");
  }

  /**
   * Saves league metadata to the leagues table and settings to the league_settings table.
   * Re-probes schema support before saving and throws if required columns are missing.
   */
  async function handleSaveChanges() {
    if (!isCurrentSeason) {
      setError("This is a past season, so its settings cannot be changed.");
      return;
    }

    if (!leagueId || !seasonId) {
      setError("Select a league before saving settings.");
      return;
    }

    const trimmedLeagueName = leagueName.trim();
    if (!trimmedLeagueName) {
      setError("League name is required.");
      return;
    }

    if (trimmedLeagueName.length > MAX_NAME_LENGTH) {
      setError(`League name must be ${MAX_NAME_LENGTH} characters or fewer.`);
      return;
    }

    const trimmedSeasonName = seasonName.trim();
    if (trimmedSeasonName.length > MAX_NAME_LENGTH) {
      setError(`Season name must be ${MAX_NAME_LENGTH} characters or fewer.`);
      return;
    }

    const originalLeagueName = originalSettingsRef.current.leagueName.trim();
    const originalSeasonName = originalSettingsRef.current.seasonName.trim();

    let normalizedPlayers: number;
    let normalizedTransactionCost: number | null;
    let normalizedWeeklyAllowanceAmount: number;
    let normalizedPitySystemAmount: number;
    let normalizedFutureSightAmount: number;

    try {
      normalizedPlayers = requireInteger(
        numberOfPlayers,
        "Number of players",
        2,
        50,
      );
      normalizedTransactionCost = enableTransactionCosts
        ? requireInteger(transactionCost, "Transaction cost", 0)
        : null;
      normalizedWeeklyAllowanceAmount = requireInteger(
        weeklyAllowanceAmount,
        "Weekly allowance tokens",
        MIN_WEEKLY_TOKEN_AMOUNT,
        MAX_WEEKLY_TOKEN_AMOUNT,
      );
      normalizedPitySystemAmount = requireInteger(
        pitySystemAmount,
        "Pity System tokens",
        MIN_WEEKLY_TOKEN_AMOUNT,
        MAX_WEEKLY_TOKEN_AMOUNT,
      );
      normalizedFutureSightAmount = requireInteger(
        futureSightAmount,
        "Future Sight System tokens",
        MIN_WEEKLY_TOKEN_AMOUNT,
        MAX_WEEKLY_TOKEN_AMOUNT,
      );
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Check the league settings before saving.",
      );
      return;
    }
    const normalizedOwnersAdminsVoteOnTrades =
      adminsApproveTrades && ownersAdminsVoteOnTrades;

    const deadlineZone = deadlineEntryZone;
    const tradeDeadlineAt = tradeDeadlineEnabled
      ? fromZonedInputValue(tradeDeadlineInput, deadlineZone)
      : null;
    const freeAgencyDeadlineAt = freeAgencyDeadlineEnabled
      ? fromZonedInputValue(freeAgencyDeadlineInput, deadlineZone)
      : null;

    if (tradeDeadlineEnabled && !tradeDeadlineAt) {
      setError("Choose a valid date and time for the trade deadline.");
      return;
    }

    if (freeAgencyDeadlineEnabled && !freeAgencyDeadlineAt) {
      setError("Choose a valid date and time for the free agency deadline.");
      return;
    }

    if (deadlineEnabled && (!deadlineDate.trim() || !deadlineTime.trim())) {
      setError("Choose a weekly deadline date and time.");
      return;
    }

    if (deadlineEnabled && !deadlinePreview) {
      setError(
        "That weekly deadline does not exist in the selected time zone (daylight-saving gap). Pick another time or date.",
      );
      return;
    }

    /*
     * Only call the deadline RPCs when their fields actually moved. In
     * particular, `set_week_deadline` seeds `current_week` and clears the paused
     * flag, so replaying it on every settings save would be a side effect the
     * owner never asked for.
     */
    const initialDeadlineDate = deadlineSettings
      ? (deadlineSettings.week_deadline_anchor_date ??
        defaultFirstDeadlineDate(
          deadlineSettings.week_deadline_time,
          deadlineSettings.week_deadline_timezone,
        ))
      : "";
    const formatChanged =
      deadlineSettings != null &&
      leagueFormat !== deadlineSettings.league_format;
    const allowanceChanged =
      deadlineSettings != null &&
      (weeklyAllowanceEnabled !== deadlineSettings.weekly_allowance_enabled ||
        normalizedWeeklyAllowanceAmount !==
          deadlineSettings.weekly_allowance_amount);
    const weekDeadlineChanged =
      deadlineSettings != null &&
      (deadlineEnabled !== deadlineSettings.week_deadline_enabled ||
        deadlineDate !== initialDeadlineDate ||
        deadlineTime !== deadlineSettings.week_deadline_time ||
        deadlineTimeZone !== deadlineSettings.week_deadline_timezone);
    const deadlineChanged =
      formatChanged || allowanceChanged || weekDeadlineChanged;

    setIsSaving(true);
    setError(null);
    setSuccessMessage(null);
    setDeadlineError(null);
    setDeadlineMessage(null);

    try {
      let latestSupportsNumberOfPlayers = supportsNumberOfPlayers;
      let latestSupportsLeagueSettingsColumns = supportsLeagueSettingsColumns;
      let latestSupportsSeasonName = supportsSeasonName;

      try {
        // Re-probe the optional season name column before saving, so a league
        // whose migration landed after page load saves the name too.
        const { data: seasonProbe, error: seasonProbeError } =
          await loadLatestSeason<{ id: string; name?: string | null }>(
            leagueId,
            "id, name",
          );

        latestSupportsSeasonName =
          !seasonProbeError && seasonProbe?.name !== undefined;
      } catch {
        latestSupportsSeasonName = false;
      }

      latestSupportsNumberOfPlayers =
        await supportsNumberOfPlayersColumn(leagueId);

      const settingsProbe = await loadLeagueRulesSettings(
        leagueId,
        seasonId,
        true,
      );
      latestSupportsLeagueSettingsColumns = settingsProbe.supported;

      setSupportsNumberOfPlayers(latestSupportsNumberOfPlayers);
      setSupportsLeagueSettingsColumns(latestSupportsLeagueSettingsColumns);
      setSupportsSeasonName(latestSupportsSeasonName);

      if (
        // Guard against saving settings when the required migration hasn't run.
        !latestSupportsLeagueSettingsColumns &&
        !supportsLeagueSettingsColumns
      ) {
        throw new Error(
          "The database is missing the league settings columns. Run the Supabase migration before saving.",
        );
      }

      /*
       * Storage runs before the database write so a failed upload leaves the
       * league's previous image in place rather than a URL that points nowhere.
       */
      let nextLeagueImageUrl = leagueImageUrl;

      if (leagueImageActionRef.current === "remove") {
        await removeLeagueImage(leagueId);
        nextLeagueImageUrl = null;
      }

      if (leagueImageActionRef.current === "upload") {
        const fileToPersist = leagueImageFileRef.current;

        if (!fileToPersist) {
          throw new Error("No pending league image upload found.");
        }

        nextLeagueImageUrl = await uploadLeagueImage(leagueId, fileToPersist);
      }

      const leagueUpdatePayload: {
        name: string;
        number_of_players?: number;
        image_url?: string | null;
      } = {
        name: trimmedLeagueName,
      };

      /*
       * Only write image_url when there is an image to preserve or a pending
       * change. A transient failure to read the existing image must not clear it
       * as a side effect of saving an unrelated setting.
       */
      if (leagueImageActionRef.current !== "none" || leagueImageUrl !== null) {
        leagueUpdatePayload.image_url = nextLeagueImageUrl;
      }

      if (latestSupportsNumberOfPlayers) {
        leagueUpdatePayload.number_of_players = normalizedPlayers;
      }

      await updateLeagueRow(leagueId, leagueUpdatePayload);

      const settingsPayload: {
        league_id: string;
        season_id: string;
        enable_transaction_costs?: boolean;
        transaction_cost?: number | null;
        admins_approve_trades?: boolean;
        owners_admins_vote_on_trades?: boolean;
        allow_token_trades?: boolean;
        admins_edit_matchups?: boolean;
        pity_system_enabled?: boolean;
        future_sight_enabled?: boolean;
        pity_system_amount?: number;
        future_sight_amount?: number;
        trade_deadline_at?: string | null;
        free_agency_deadline_at?: string | null;
      } = {
        league_id: leagueId,
        season_id: seasonId,
      };

      if (latestSupportsLeagueSettingsColumns) {
        settingsPayload.enable_transaction_costs = enableTransactionCosts;
        settingsPayload.transaction_cost = normalizedTransactionCost;
        settingsPayload.admins_approve_trades = adminsApproveTrades;
        settingsPayload.owners_admins_vote_on_trades =
          normalizedOwnersAdminsVoteOnTrades;
        /*
         * Forced off rather than saved as-is when the league has no Pokémon costs,
         * so a stale "on" cannot survive costs being switched off and then back on.
         */
        settingsPayload.allow_token_trades =
          pokemonCostsEnabled && allowTokenTrades;
        settingsPayload.admins_edit_matchups = adminsEditMatchups;
        settingsPayload.pity_system_enabled = pitySystemEnabled;
        settingsPayload.future_sight_enabled = futureSightEnabled;
        settingsPayload.pity_system_amount = normalizedPitySystemAmount;
        settingsPayload.future_sight_amount = normalizedFutureSightAmount;
        settingsPayload.trade_deadline_at = tradeDeadlineAt;
        settingsPayload.free_agency_deadline_at = freeAgencyDeadlineAt;
      } else {
        throw new Error(
          "League settings columns are not present in the live database. Please apply the required schema migration first.",
        );
      }

      await saveLeagueRulesSettings(
        settingsPayload as unknown as Record<string, unknown>,
      );

      /*
       * Format and weekly deadline live behind owner RPCs rather than the
       * league_settings upsert above. Saving them here keeps one Save Changes
       * button responsible for the whole page; the RPCs remain the authority on
       * ordering and week progression. The deadline section is absent on a
       * database that predates those columns, so skip it rather than failing the
       * unrelated settings.
       */
      if (formatChanged && deadlineSettings) {
        await saveLeagueFormat(leagueId, leagueFormat);
      }

      if (weekDeadlineChanged && deadlineSettings) {
        await saveWeekDeadline(leagueId, {
          enabled: deadlineEnabled,
          firstDeadlineDate: deadlineDate,
          time: deadlineTime,
          timeZone: deadlineTimeZone,
        });
      }

      if (allowanceChanged && deadlineSettings) {
        await saveWeeklyAllowance(
          leagueId,
          weeklyAllowanceEnabled,
          normalizedWeeklyAllowanceAmount,
        );
      }

      if (deadlineChanged) {
        await refreshDeadlineState();
      }

      if (latestSupportsSeasonName) {
        await saveSeasonName(leagueId, trimmedSeasonName);
      }

      const leagueNameChanged = trimmedLeagueName !== originalLeagueName;
      const seasonNameChanged =
        latestSupportsSeasonName && trimmedSeasonName !== originalSeasonName;

      originalSettingsRef.current = {
        leagueName: trimmedLeagueName,
        seasonName: latestSupportsSeasonName
          ? trimmedSeasonName
          : originalSettingsRef.current.seasonName,
        numberOfPlayers: normalizedPlayers,
        enableTransactionCosts,
        transactionCost: normalizedTransactionCost ?? 0,
        adminsApproveTrades,
        ownersAdminsVoteOnTrades: normalizedOwnersAdminsVoteOnTrades,
        allowTokenTrades: pokemonCostsEnabled && allowTokenTrades,
        adminsEditMatchups,
        pitySystemEnabled,
        futureSightEnabled,
        pitySystemAmount: normalizedPitySystemAmount,
        futureSightAmount: normalizedFutureSightAmount,
      };

      setHasUnsavedChanges(false);
      // Kept in step with what was actually written, so a save that forced the flag
      // off does not leave the checkbox showing the state that was refused.
      setAllowTokenTrades(pokemonCostsEnabled && allowTokenTrades);
      leagueImageActionRef.current = "none";
      leagueImageFileRef.current = null;
      setLeagueImageUrl(nextLeagueImageUrl);
      setLeagueImagePreview(nextLeagueImageUrl);
      setSuccessMessage("League settings saved successfully.");

      /*
       * The league selector and dashboard hold their own cached copies of the
       * league and season names, so a name change only propagates after a full
       * page load. Reload only when one of those names actually changed.
       */
      if (leagueNameChanged || seasonNameChanged) {
        window.location.reload();
      }
    } catch (caughtError) {
      const message =
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to save league settings.";
      setError(message);
      setHasUnsavedChanges(true);
    } finally {
      setIsSaving(false);
    }
  }

  if (shellLeagueMissing) {
    return (
      <PageShellError>
        You are not a member of any active league.
      </PageShellError>
    );
  }

  if (isLoading) {
    return <PageShellLoading label="Loading league settings" />;
  }

  if (accessAllowed === false) {
    return (
      <PageShellCard tone="error">
        <h1 className="mb-2 text-2xl font-bold text-white">Access Denied</h1>
        <p>
          Only the league owner can manage league settings. Returning to your
          dashboard...
        </p>
      </PageShellCard>
    );
  }

  /**
   * Starts the next season.
   *
   * Confirmed first, and worded in terms of what the owner keeps and what they lose: the
   * rules carry forward and last season stays readable, but the new one has no Pokemon,
   * no results and no draft pool, which is not obvious from a button labelled "start".
   * The dialog also says the closing season's pool is archived, because that is a visible
   * change to an old season's pool page even though no league history is lost.
   *
   * The page reloads afterwards rather than patching its own state. The season pointer,
   * team ids and every season-scoped value change at once, and a reload is the one way to
   * be sure nothing is left holding the old season.
   */
  async function handleStartNewSeason() {
    if (!isCurrentSeason) {
      setError("A new season can only be started from the current season.");
      return;
    }

    if (!leagueId) {
      setError("Select a league before starting a season.");
      return;
    }

    const confirmed = await confirm({
      title: "Start a new season?",
      detail:
        "This season's rules are copied into a new season. Every member gets a fresh team with no Pokemon and no results, and no draft pool is carried over. This season is kept and can be selected again from the dashboard, and its draft pool is archived so it stays readable while its per-Pokemon rows are compacted.",
      confirmLabel: "Start new season",
    });

    if (!confirmed) {
      return;
    }

    setIsStartingSeason(true);
    setError(null);

    try {
      await startNewSeason(leagueId);

      window.location.reload();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The new season could not be started.",
      );
      setIsStartingSeason(false);
    }
  }

  /**
   * Permanently deletes the league after a typed confirmation.
   *
   * The RPC verifies ownership again; the browser-side typed prompt protects
   * against a stray click, not against an unauthorized caller. Local league and
   * season choices are cleared before returning to the dashboard so the shell
   * does not keep pointing at a league that no longer exists.
   */
  async function handleDeleteLeague() {
    if (!leagueId || isDeletingLeague) {
      return;
    }

    const confirmed = await confirm({
      title: `Delete ${leagueName || "this league"}?`,
      detail:
        "This permanently deletes every season, team, roster, draft pick, trade, match, transaction, rule, notification, and invite for this league. This cannot be undone. Type DELETE to confirm.",
      confirmLabel: "Delete league",
      tone: "danger",
      requireText: "DELETE",
    });

    if (!confirmed) {
      return;
    }

    setIsDeletingLeague(true);
    setError(null);
    setSuccessMessage(null);

    try {
      await deleteLeague(leagueId);
      clearSelectedSeason(leagueId);
      clearSelectedLeague(leagueId);
      router.replace("/dashboard");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The league could not be deleted.",
      );
      setIsDeletingLeague(false);
    }
  }

  /** Copies the league's UUID to the clipboard with brief button feedback. */
  async function handleCopyLeagueId() {
    if (!leagueId) {
      return;
    }

    try {
      await navigator.clipboard.writeText(leagueId);
      setCopiedLeagueId(true);
      setTimeout(() => setCopiedLeagueId(false), 1600);
    } catch {
      setError("Unable to copy the league ID.");
    }
  }

  return (
    <PageShell columnClassName="mx-auto max-w-7xl space-y-6">
      <header
        className="sticky z-30 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-2xl backdrop-blur-md sm:p-6 shadow-slate-950/40"
        style={{ top: "calc(var(--app-nav-height, 4rem) + 1rem)" }}
      >
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-3xl font-bold text-white">League Settings</h1>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() =>
                void confirmLeaveSettings().then((allowed) => {
                  if (!allowed) {
                    return;
                  }

                  router.push(
                    leagueId ? `/dashboard?leagueId=${leagueId}` : "/dashboard",
                  );
                })
              }
              className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-100 transition hover:border-slate-500 hover:bg-slate-700"
            >
              Back to Dashboard
            </button>

            <button
              type="button"
              disabled={!isCurrentSeason || !hasUnsavedChanges || isSaving}
              onClick={handleSaveChanges}
              className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSaving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </div>
      </header>

      {!isCurrentSeason && (
        <div className="rounded-2xl border border-sky-800/60 bg-sky-950/40 px-5 py-4 text-sm text-sky-200">
          <p className="font-semibold uppercase tracking-[0.15em] text-sky-300">
            Viewing History
          </p>
          <p className="mt-1">
            This is not the league&apos;s current season, so its settings are
            read-only. Switch to the current season from the dashboard to edit
            them.
          </p>
        </div>
      )}

      {hasUnsavedChanges && (
        <div className="rounded-xl border border-amber-700 bg-amber-950/40 px-4 py-3 text-sm text-amber-200">
          You have unsaved changes.
        </div>
      )}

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

      <fieldset disabled={!isCurrentSeason} className="min-w-0 border-0 p-0">
        <section className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1.25fr_1fr]">
          <Card className="min-w-0 p-4 shadow-lg sm:p-6 shadow-slate-950/30">
            <div className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2 [&>*]:min-w-0">
              <div className="order-1">
                <label className="mb-2 block text-sm font-medium text-slate-300">
                  League Name
                </label>
                <input
                  type="text"
                  maxLength={MAX_NAME_LENGTH}
                  value={leagueName}
                  onChange={(event) => {
                    setLeagueName(event.target.value);
                    setHasUnsavedChanges(true);
                  }}
                  required
                  style={fieldWidthStyle(MAX_NAME_LENGTH)}
                  className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400"
                />
              </div>

              <div className="order-3">
                <div className="mb-2 flex items-center gap-1.5">
                  <label className="text-sm font-medium text-slate-300">
                    League Image
                  </label>
                  <SettingInfo label="League Image">
                    PNG, JPG, or WebP, 100 KB max. Shown to the left of the
                    league name on the dashboard.
                  </SettingInfo>
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <input
                    ref={leagueImageInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={handleLeagueImageUpload}
                  />
                  {leagueImagePreview ? (
                    <img
                      src={leagueImagePreview}
                      alt="League"
                      className="h-16 w-16 rounded-xl border border-slate-700 object-cover"
                    />
                  ) : (
                    <p className="text-sm text-slate-500">
                      No league image uploaded.
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => leagueImageInputRef.current?.click()}
                      disabled={isUploadingLeagueImage}
                      className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-100 transition hover:border-slate-500 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isUploadingLeagueImage ? "Uploading..." : "Upload Image"}
                    </button>
                    <button
                      type="button"
                      onClick={stageRemoveLeagueImage}
                      disabled={isUploadingLeagueImage || !leagueImagePreview}
                      className="rounded-xl border border-red-800 bg-red-950/60 px-4 py-2 text-sm font-medium text-red-200 transition hover:bg-red-900/80 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              </div>

              {supportsSeasonName && (
                <div className="order-2">
                  <div className="mb-2 flex items-center gap-1.5">
                    <label className="text-sm font-medium text-slate-300">
                      Season Name
                    </label>
                    <SettingInfo label="Season Name">
                      Optional. Replaces &quot;Season {seasonNumber ?? "N"}
                      &quot; across the league for the current season. Leave
                      blank to keep the numbered label.
                    </SettingInfo>
                  </div>
                  <input
                    type="text"
                    maxLength={MAX_NAME_LENGTH}
                    value={seasonName}
                    onChange={(event) => {
                      setSeasonName(event.target.value);
                      setHasUnsavedChanges(true);
                    }}
                    style={fieldWidthStyle(MAX_NAME_LENGTH)}
                    className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400"
                  />
                </div>
              )}

              <div className="order-4">
                <label className="mb-2 block text-sm font-medium text-slate-300">
                  Number of Players
                </label>
                <input
                  type="number"
                  min={2}
                  max={50}
                  step={1}
                  value={numberOfPlayers}
                  onChange={(event) => {
                    setNumberOfPlayers(Number(event.target.value) || 1);
                    setHasUnsavedChanges(true);
                  }}
                  style={numberFieldWidthStyle(2)}
                  className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400"
                />
              </div>

              <div
                className={`order-5 flex w-full max-w-full items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-200 sm:col-span-2 sm:w-fit sm:flex-nowrap ${
                  enableTransactionCosts ? "flex-wrap" : "flex-nowrap"
                }`}
              >
                <span
                  className={`flex items-center gap-1.5 sm:w-52 sm:shrink-0 ${
                    enableTransactionCosts
                      ? "w-full"
                      : "min-w-0 flex-1 sm:flex-none"
                  }`}
                >
                  <label
                    htmlFor="enable-transaction-costs"
                    className="cursor-pointer"
                  >
                    Enable Transaction Costs
                  </label>
                  <SettingInfo label="Enable Transaction Costs">
                    Applies to free agent acquisitions only. Trades do not
                    incur this cost.
                  </SettingInfo>
                </span>
                <div
                  aria-hidden={!enableTransactionCosts}
                  className={
                    enableTransactionCosts
                      ? "flex shrink-0 items-center gap-2"
                      : "invisible hidden shrink-0 items-center gap-2 sm:flex"
                  }
                >
                  <label
                    htmlFor="transaction-cost"
                    className="w-12 text-right text-xs font-medium text-slate-400"
                  >
                    Cost
                  </label>
                  <input
                    id="transaction-cost"
                    type="number"
                    min={0}
                    step={1}
                    value={transactionCost}
                    disabled={!enableTransactionCosts}
                    onChange={(event) => {
                      setTransactionCost(Number(event.target.value) || 0);
                      setHasUnsavedChanges(true);
                    }}
                    style={numberFieldWidthStyle(3)}
                    className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-2 py-2 text-center text-slate-100 outline-none transition focus:border-amber-400 disabled:opacity-50"
                  />
                </div>
                <input
                  id="enable-transaction-costs"
                  type="checkbox"
                  checked={enableTransactionCosts}
                  onChange={(event) => {
                    setEnableTransactionCosts(event.target.checked);
                    setHasUnsavedChanges(true);
                  }}
                  className="h-4 w-4 shrink-0 accent-amber-500"
                />
              </div>
            </div>
          </Card>

          <Card className="min-w-0 p-4 shadow-lg sm:p-6 shadow-slate-950/30">
            <div className="flex flex-wrap items-start gap-4">
              <div className="grid w-fit max-w-full grid-cols-1 gap-4">
                {/*
                  One approval mode at a time: owner-only, or an owner/admin vote.
                  Checking one clears the other; clearing the checked one turns
                  approval off entirely. Voting always implies approval, so its
                  checkbox also switches approval on.
                */}
                <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-200">
                  <span>Owner Has to Approve Trades</span>
                  <input
                    type="checkbox"
                    checked={adminsApproveTrades && !ownersAdminsVoteOnTrades}
                    onChange={(event) => {
                      setAdminsApproveTrades(event.target.checked);
                      setOwnersAdminsVoteOnTrades(false);
                      setHasUnsavedChanges(true);
                    }}
                    className="h-4 w-4 accent-amber-500"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-200">
                  <span>Owners/Admins Vote on Approving Trades</span>
                  <input
                    type="checkbox"
                    checked={ownersAdminsVoteOnTrades}
                    onChange={(event) => {
                      const nextValue = event.target.checked;
                      setOwnersAdminsVoteOnTrades(nextValue);
                      setAdminsApproveTrades(nextValue);
                      setHasUnsavedChanges(true);
                    }}
                    className="h-4 w-4 accent-amber-500"
                  />
                </label>
                {/*
                  Hidden outright rather than shown disabled. The setting is
                  meaningless without a token economy, so rendering it greyed out
                  would offer the owner a control that cannot do anything, and the
                  reason it is unavailable lives on a different page.
                */}
                {pokemonCostsEnabled && (
                  <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-200">
                    <span>Allow Tokens to Be Traded</span>
                    <input
                      type="checkbox"
                      checked={allowTokenTrades}
                      onChange={(event) => {
                        setAllowTokenTrades(event.target.checked);
                        setHasUnsavedChanges(true);
                      }}
                      className="h-4 w-4 accent-amber-500"
                    />
                  </label>
                )}

                {/*
                  Owner-only, like every control on this page. When on, admins can
                  submit results, forfeit, revert forfeits and read replays on any
                  matchup card, the same as the owner.
                */}
                <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-200">
                  <span>Admins Can Edit All Matchup Cards</span>
                  <input
                    type="checkbox"
                    checked={adminsEditMatchups}
                    onChange={(event) => {
                      setAdminsEditMatchups(event.target.checked);
                      setHasUnsavedChanges(true);
                    }}
                    className="h-4 w-4 accent-amber-500"
                  />
                </label>
              </div>

              <div className="min-w-40 flex-1 rounded-xl border border-slate-800 bg-slate-950/40 p-4 text-sm text-slate-300">
                <p className="font-medium text-slate-200">Approval Logic</p>
                <p className="mt-2 text-slate-400">
                  {!adminsApproveTrades
                    ? "Trade approval is currently disabled for this league."
                    : ownersAdminsVoteOnTrades
                      ? "Trade approval is enabled. The owner and admins vote, and a majority decides; the owner can still override to settle a trade immediately."
                      : "Trade approval is enabled. Only the league owner approves or rejects trades."}
                </p>
              </div>
            </div>
          </Card>
        </section>

        <section className="w-fit max-w-full rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-lg sm:p-6 shadow-slate-950/30">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="text-xl font-bold text-white">Season Deadlines</h2>
            <SettingInfo label="Season deadlines">
              Optional cut-off times for trading and free agent pickups. Leave a
              checkbox off to keep that window open for the season. These are
              saved with the Save Changes button at the top of the page.
              Deadline times are entered in your device time zone (
              {formatTimeZoneLabel(deadlineEntryZone)}).
            </SettingInfo>
          </div>

          <div className="mt-5 flex flex-wrap items-start gap-6">
            <div className="w-fit max-w-full rounded-xl border border-slate-800 bg-slate-950/40 p-4">
              <div className="flex items-center justify-between gap-3 text-sm text-slate-200">
                <span className="flex min-w-0 items-center gap-1.5">
                  <label
                    htmlFor="trade-deadline-enabled"
                    className="cursor-pointer"
                  >
                    Trade Deadline
                  </label>
                  <SettingInfo label="Trade Deadline">
                    After this time, members cannot propose, accept, or approve
                    trades.
                  </SettingInfo>
                </span>
                <input
                  id="trade-deadline-enabled"
                  type="checkbox"
                  checked={tradeDeadlineEnabled}
                  onChange={(event) => {
                    const next = event.target.checked;
                    setTradeDeadlineEnabled(next);
                    if (next && !tradeDeadlineInput) {
                      setTradeDeadlineInput(defaultDeadlineInput());
                    }
                    setHasUnsavedChanges(true);
                  }}
                  className="h-4 w-4 accent-amber-500"
                />
              </div>

              {tradeDeadlineEnabled && (
                <div className="mt-3">
                  <label className="mb-2 block text-xs font-semibold uppercase tracking-[0.15em] text-slate-400">
                    Trades Close
                  </label>
                  <DateFieldWithCalendar
                    type="datetime-local"
                    value={tradeDeadlineInput}
                    onChange={(value) => {
                      setTradeDeadlineInput(value);
                      setHasUnsavedChanges(true);
                    }}
                    ariaLabel="Trades close"
                    disabled={isSaving}
                  />
                </div>
              )}
            </div>

            <div className="w-fit max-w-full rounded-xl border border-slate-800 bg-slate-950/40 p-4">
              <div className="flex items-center justify-between gap-3 text-sm text-slate-200">
                <span className="flex min-w-0 items-center gap-1.5">
                  <label
                    htmlFor="free-agency-deadline-enabled"
                    className="cursor-pointer"
                  >
                    Free Agency Deadline
                  </label>
                  <SettingInfo label="Free Agency Deadline">
                    After this time, members cannot pick up free agents. The
                    league owner can still add or drop Pokémon on any team.
                  </SettingInfo>
                </span>
                <input
                  id="free-agency-deadline-enabled"
                  type="checkbox"
                  checked={freeAgencyDeadlineEnabled}
                  onChange={(event) => {
                    const next = event.target.checked;
                    setFreeAgencyDeadlineEnabled(next);
                    if (next && !freeAgencyDeadlineInput) {
                      setFreeAgencyDeadlineInput(defaultDeadlineInput());
                    }
                    setHasUnsavedChanges(true);
                  }}
                  className="h-4 w-4 accent-amber-500"
                />
              </div>

              {freeAgencyDeadlineEnabled && (
                <div className="mt-3">
                  <label className="mb-2 block text-xs font-semibold uppercase tracking-[0.15em] text-slate-400">
                    Pickups Close
                  </label>
                  <DateFieldWithCalendar
                    type="datetime-local"
                    value={freeAgencyDeadlineInput}
                    onChange={(value) => {
                      setFreeAgencyDeadlineInput(value);
                      setHasUnsavedChanges(true);
                    }}
                    ariaLabel="Pickups close"
                    disabled={isSaving}
                  />
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-lg sm:p-6 shadow-slate-950/30">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="text-xl font-bold text-white">
              League Format &amp; Weekly Deadline
            </h2>
            <SettingInfo label="League format and weekly deadline">
              When the deadline passes, unreported matches are settled and the
              league moves on to the next week automatically.
            </SettingInfo>
          </div>

          {!deadlineSettings && (
            <div className="mt-4 rounded-xl border border-amber-700 bg-amber-950/40 px-4 py-3 text-sm text-amber-200">
              This section needs the weekly deadline migration. Run supabase db
              push, then reload.
            </div>
          )}

          {deadlineSettings?.regular_season_completed_at && (
            <div className="mt-4 rounded-xl border border-emerald-800 bg-emerald-950/40 px-4 py-3 text-sm text-emerald-200">
              The regular season is complete, so the weekly deadline no longer
              advances weeks. The playoff bracket is managed from the schedule
              page.
            </div>
          )}

          {deadlineError && (
            <div className="mt-4 rounded-xl border border-red-800 bg-red-950/60 px-4 py-3 text-sm text-red-200">
              {deadlineError}
            </div>
          )}

          {deadlineMessage && (
            <div className="mt-4 rounded-xl border border-emerald-800 bg-emerald-950/60 px-4 py-3 text-sm text-emerald-200">
              {deadlineMessage}
            </div>
          )}

          <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-[auto_minmax(0,1fr)]">
            <div className="min-w-0 space-y-5">
              <div>
                <div className="mb-2 flex items-center gap-1.5">
                  <label className="text-sm font-medium text-slate-300">
                    League Format
                  </label>
                  <SettingInfo label="League Format">
                    Pokemon per side. A match nobody reports by the deadline is
                    a double loss: both teams take the loss and{" "}
                    {forfeitDifferential} KO differential
                    {deadlineSettings?.match_format === "single"
                      ? " (single game)."
                      : "."}
                  </SettingInfo>
                </div>
                <select
                  value={leagueFormat}
                  disabled={isDeadlineSaving || isSaving}
                  onChange={(event) => {
                    setLeagueFormat(event.target.value as LeagueFormat);
                    setHasUnsavedChanges(true);
                  }}
                  style={selectWidthStyle(3)}
                  className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400 disabled:opacity-50"
                >
                  <option value="6v6">6v6</option>
                  <option value="4v4">4v4</option>
                </select>
              </div>

              <label className="flex w-fit max-w-full items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-200">
                <span>Set a Weekly Deadline</span>
                <input
                  type="checkbox"
                  checked={deadlineEnabled}
                  disabled={isDeadlineSaving || isSaving}
                  onChange={(event) => {
                    setDeadlineEnabled(event.target.checked);
                    setHasUnsavedChanges(true);
                  }}
                  className="h-4 w-4 accent-amber-500 disabled:opacity-50"
                />
              </label>

              {deadlineEnabled && (
                <>
                  <div>
                    <div className="mb-2 flex items-center gap-1.5">
                      <label className="text-sm font-medium text-slate-300">
                        First Deadline Date
                      </label>
                      <SettingInfo label="First Deadline Date">
                        The deadline repeats every 7 days from this date.
                      </SettingInfo>
                    </div>
                    <DateFieldWithCalendar
                      type="date"
                      value={deadlineDate}
                      onChange={(value) => {
                        setDeadlineDate(value);
                        setHasUnsavedChanges(true);
                      }}
                      ariaLabel="First deadline date"
                      disabled={isDeadlineSaving || isSaving}
                    />
                  </div>

                  <div>
                    <label className="mb-2 block text-sm font-medium text-slate-300">
                      Deadline Time
                    </label>
                    <input
                      type="time"
                      value={deadlineTime}
                      disabled={isDeadlineSaving || isSaving}
                      onChange={(event) => {
                        setDeadlineTime(event.target.value);
                        setHasUnsavedChanges(true);
                      }}
                      required
                      className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400 disabled:opacity-50"
                    />
                  </div>

                  <div>
                    <label className="mb-2 block text-sm font-medium text-slate-300">
                      Time Zone
                    </label>
                    <select
                      value={deadlineTimeZone}
                      disabled={isDeadlineSaving || isSaving}
                      onChange={(event) => {
                        setDeadlineTimeZone(event.target.value);
                        setHasUnsavedChanges(true);
                      }}
                      style={timeZoneSelectWidth}
                      className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400 disabled:opacity-50"
                    >
                      {timeZoneOptionElements}
                    </select>
                  </div>
                </>
              )}

              <div className="flex w-full max-w-full flex-wrap items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-200 sm:w-fit sm:flex-nowrap">
                <span className="flex w-full items-center gap-1.5 sm:w-52 sm:shrink-0">
                  <label
                    htmlFor="weekly-allowance-enabled"
                    className="cursor-pointer"
                  >
                    Weekly Allowance
                  </label>
                  <SettingInfo label="Weekly Allowance">
                    When on, every team is credited the number of tokens set
                    here (1-20) when a week closes: either at the weekly
                    deadline or when the owner closes the week by hand. Settling
                    the week&apos;s last match does not credit it by itself. Use
                    Save Changes above to apply.
                  </SettingInfo>
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <label
                    htmlFor="weekly-allowance-amount"
                    className="w-12 text-right text-xs font-medium text-slate-400"
                  >
                    Tokens
                  </label>
                  <input
                    id="weekly-allowance-amount"
                    type="number"
                    min={MIN_WEEKLY_TOKEN_AMOUNT}
                    max={MAX_WEEKLY_TOKEN_AMOUNT}
                    step={1}
                    value={weeklyAllowanceAmount}
                    disabled={isDeadlineSaving || isSaving || !isCurrentSeason}
                    onChange={(event) => {
                      setWeeklyAllowanceAmount(
                        normalizeWeeklyTokenAmount(event.target.value),
                      );
                      setHasUnsavedChanges(true);
                    }}
                    style={numberFieldWidthStyle(3)}
                    className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-2 py-2 text-center text-slate-100 outline-none transition focus:border-amber-400 disabled:opacity-50"
                  />
                </div>
                <input
                  id="weekly-allowance-enabled"
                  type="checkbox"
                  checked={weeklyAllowanceEnabled}
                  disabled={isDeadlineSaving || isSaving || !isCurrentSeason}
                  onChange={(event) => {
                    setWeeklyAllowanceEnabled(event.target.checked);
                    setHasUnsavedChanges(true);
                  }}
                  className="h-4 w-4 shrink-0 accent-amber-500 disabled:opacity-50"
                />
              </div>

              <div className="flex w-full max-w-full flex-wrap items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-200 sm:w-fit sm:flex-nowrap">
                <span className="flex w-full items-center gap-1.5 sm:w-52 sm:shrink-0">
                  <label
                    htmlFor="pity-system-enabled"
                    className="cursor-pointer"
                  >
                    Pity System
                  </label>
                  <SettingInfo label="Pity System">
                    When on, the bottom five teams in the standings each receive
                    the number of tokens set here (1-20) when a week closes.
                    Ties are settled by wins, losses, and KO diff, and every
                    team tied at the fifth-worst record is rewarded, so more
                    than five can qualify. The final regular week counts;
                    playoff weeks do not. Use Save Changes above to apply the
                    setting.
                  </SettingInfo>
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <label
                    htmlFor="pity-system-amount"
                    className="w-12 text-right text-xs font-medium text-slate-400"
                  >
                    Tokens
                  </label>
                  <input
                    id="pity-system-amount"
                    type="number"
                    min={MIN_WEEKLY_TOKEN_AMOUNT}
                    max={MAX_WEEKLY_TOKEN_AMOUNT}
                    step={1}
                    value={pitySystemAmount}
                    disabled={isDeadlineSaving || isSaving || !isCurrentSeason}
                    onChange={(event) => {
                      setPitySystemAmount(
                        normalizeWeeklyTokenAmount(event.target.value),
                      );
                      setHasUnsavedChanges(true);
                    }}
                    style={numberFieldWidthStyle(3)}
                    className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-2 py-2 text-center text-slate-100 outline-none transition focus:border-amber-400 disabled:opacity-50"
                  />
                </div>
                <input
                  id="pity-system-enabled"
                  type="checkbox"
                  checked={pitySystemEnabled}
                  disabled={isDeadlineSaving || isSaving || !isCurrentSeason}
                  onChange={(event) => {
                    setPitySystemEnabled(event.target.checked);
                    setHasUnsavedChanges(true);
                  }}
                  className="h-4 w-4 shrink-0 accent-amber-500 disabled:opacity-50"
                />
              </div>

              <div className="flex w-full max-w-full flex-wrap items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-200 sm:w-fit sm:flex-nowrap">
                <span className="flex w-full items-center gap-1.5 sm:w-52 sm:shrink-0">
                  <label
                    htmlFor="future-sight-enabled"
                    className="cursor-pointer"
                  >
                    Future Sight System
                  </label>
                  <SettingInfo label="Future Sight System">
                    When on, the top five teams in prediction points (PP) each
                    receive the number of tokens set here (1-20) when a week
                    closes. Ties are settled by wins, losses, and KO diff, and
                    every team tied at the fifth spot is rewarded, so more than
                    five can qualify. The final regular week counts; playoff
                    weeks do not. Use Save Changes above to apply the setting.
                  </SettingInfo>
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <label
                    htmlFor="future-sight-amount"
                    className="w-12 text-right text-xs font-medium text-slate-400"
                  >
                    Tokens
                  </label>
                  <input
                    id="future-sight-amount"
                    type="number"
                    min={MIN_WEEKLY_TOKEN_AMOUNT}
                    max={MAX_WEEKLY_TOKEN_AMOUNT}
                    step={1}
                    value={futureSightAmount}
                    disabled={isDeadlineSaving || isSaving || !isCurrentSeason}
                    onChange={(event) => {
                      setFutureSightAmount(
                        normalizeWeeklyTokenAmount(event.target.value),
                      );
                      setHasUnsavedChanges(true);
                    }}
                    style={numberFieldWidthStyle(3)}
                    className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-2 py-2 text-center text-slate-100 outline-none transition focus:border-amber-400 disabled:opacity-50"
                  />
                </div>
                <input
                  id="future-sight-enabled"
                  type="checkbox"
                  checked={futureSightEnabled}
                  disabled={isDeadlineSaving || isSaving || !isCurrentSeason}
                  onChange={(event) => {
                    setFutureSightEnabled(event.target.checked);
                    setHasUnsavedChanges(true);
                  }}
                  className="h-4 w-4 shrink-0 accent-amber-500 disabled:opacity-50"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 content-start items-start gap-4 xl:grid-cols-2">
              <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-4 text-sm text-slate-300">
                <p className="font-medium text-slate-200">Deadline Preview</p>
                {deadlineEnabled && deadlinePreview ? (
                  <p className="mt-2 text-slate-400">
                    First deadline:{" "}
                    <span className="text-slate-200">
                      {formatInTimeZone(deadlinePreview, deadlineTimeZone)}
                    </span>
                    , then every 7 days at {deadlineTime} (
                    {formatTimeZoneLabel(deadlineTimeZone)}).
                  </p>
                ) : (
                  <p className="mt-2 text-slate-400">
                    Automatic week closing is off. Matches stay open until they
                    are reported.
                  </p>
                )}
              </div>

              {deadlineSettings?.week_deadline_enabled && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-4 text-sm text-slate-300">
                  <p className="font-medium text-slate-200">Current State</p>
                  <ul className="mt-2 space-y-1 text-slate-400">
                    <li>
                      Week {Math.max(deadlineSettings.current_week, 1)} of{" "}
                      {deadlineSettings.regular_season_weeks || "?"}
                    </li>
                    <li>
                      Next saved deadline:{" "}
                      {nextDeadline
                        ? formatInTimeZone(nextDeadline, deadlineTimeZone)
                        : "not scheduled"}
                    </li>
                    {deadlineSettings.week_deadline_last_advanced_at && (
                      <li>
                        Last advanced:{" "}
                        {formatInTimeZone(
                          new Date(
                            deadlineSettings.week_deadline_last_advanced_at,
                          ),
                          deadlineTimeZone,
                        )}
                        {deadlineSettings.week_deadline_settled_matches > 0
                          ? `, settling ${deadlineSettings.week_deadline_settled_matches} unreported match(es)`
                          : ""}
                      </li>
                    )}
                  </ul>
                </div>
              )}

              {progressState && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-4 text-sm text-slate-300">
                  <p className="font-medium text-slate-200">Week Progression</p>
                  <p className="mt-1 text-slate-400">
                    Progress the week yourself instead of waiting for the
                    deadline. Unreported matches of the closing week are settled
                    as double losses, exactly as they would be automatically.
                  </p>

                  <ul className="mt-2 space-y-1 text-slate-400">
                    <li>
                      Week {progressState.current_week} of{" "}
                      {progressState.total_weeks || "?"}
                      {progressState.unreported_matches > 0
                        ? `, ${progressState.unreported_matches} unreported match(es)`
                        : ", every match reported"}
                    </li>
                    {progressState.regular_season_completed && (
                      <li>
                        The regular season is complete
                        {progressState.playoffs_started
                          ? " and the playoffs have started."
                          : "; the bracket is waiting to open."}
                      </li>
                    )}
                    {progressState.latest_progress && (
                      <li>
                        Last progression: week{" "}
                        {progressState.latest_progress.from_week} to{" "}
                        {progressState.latest_progress.to_week}
                        {progressState.latest_progress.source === "manual"
                          ? " (manual)"
                          : " (weekly deadline)"}
                        {progressState.latest_progress.settled_count > 0
                          ? `, settling ${progressState.latest_progress.settled_count} unreported match(es)`
                          : ""}
                      </li>
                    )}
                  </ul>

                  <div className="mt-4 flex flex-wrap gap-3">
                    <button
                      type="button"
                      disabled={
                        isProgressing ||
                        isDeadlineSaving ||
                        !progressState.can_progress
                      }
                      onClick={handleProgressWeek}
                      className="rounded-xl border border-sky-700 bg-sky-900/40 px-4 py-2 text-sm font-medium text-sky-100 transition hover:border-sky-500 hover:bg-sky-800/50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isProgressing
                        ? "Working..."
                        : progressState.playoffs_active
                          ? "Advance Bracket"
                          : "Progress Week"}
                    </button>
                    <button
                      type="button"
                      disabled={
                        isProgressing ||
                        isDeadlineSaving ||
                        !progressState.can_undo
                      }
                      onClick={handleUndoProgressWeek}
                      className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-100 transition hover:border-slate-500 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Undo Week Progression
                    </button>
                  </div>

                  {progressState.regular_season_completed && (
                    <p className="mt-2 text-slate-400">
                      The regular season is frozen, so there is no week left to
                      progress. Later playoff rounds are moved by hand.
                    </p>
                  )}

                  {!progressState.can_undo &&
                    progressState.latest_progress === null && (
                      <p className="mt-2 text-slate-400">
                        Nothing to undo yet. Undo becomes available after the
                        first week progression.
                      </p>
                    )}
                </div>
              )}

              {deadlineSettings?.week_deadline_paused && (
                <div className="rounded-xl border border-amber-700 bg-amber-950/40 p-4 text-sm text-amber-200">
                  The deadline is paused, so no week closes while it stays
                  paused. Resuming after the deadline has already passed closes
                  the current week.
                </div>
              )}

              {deadlineSettings?.week_deadline_enabled && (
                <button
                  type="button"
                  disabled={isDeadlineSaving || isSaving}
                  onClick={() =>
                    handleToggleDeadlinePause(
                      !deadlineSettings.week_deadline_paused,
                    )
                  }
                  className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-100 transition hover:border-slate-500 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {deadlineSettings.week_deadline_paused
                    ? "Resume deadline"
                    : "Pause deadline"}
                </button>
              )}
            </div>
          </div>
        </section>
      </fieldset>

      {/*
          The two league-wide, irreversible actions share one footer panel. They
          sit outside the settings fieldset so the league can still be deleted
          while viewing a past season; Start new season keeps that restriction on
          its own disabled state instead.
        */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-lg sm:p-6 shadow-slate-950/30">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={isStartingSeason || !isCurrentSeason || !leagueId}
            onClick={() => void handleStartNewSeason()}
            className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isStartingSeason ? "Starting season..." : "Start new season"}
          </button>

          <button
            type="button"
            disabled={
              isDeletingLeague ||
              isSaving ||
              isDeadlineSaving ||
              isStartingSeason ||
              !leagueId
            }
            onClick={() => void handleDeleteLeague()}
            className="rounded-xl border border-red-700 bg-red-950/60 px-4 py-2 text-sm font-semibold text-red-200 transition hover:border-red-500 hover:bg-red-900/60 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isDeletingLeague ? "Deleting league..." : "Delete League"}
          </button>

          <button
            type="button"
            disabled={!leagueId}
            onClick={() => void handleCopyLeagueId()}
            className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-100 transition hover:border-slate-500 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {copiedLeagueId ? "Copied!" : "Copy League ID"}
          </button>
        </div>
      </section>

      {confirmDialog}
    </PageShell>
  );
}
