/*
 * User settings page for the Pokemon Draft League.
 *
 * Allows authenticated users to view and edit their profile (display name,
 * Showdown username, avatar initials), pick a Pokemon or trainer sprite avatar,
 * choose the color their name is shown in, pick the time zone league dates and
 * times are shown in, declare the weekly window they are available for a match,
 * connect Discord for draft-turn DMs, sign out, and delete their account.
 */
"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MAX_DISPLAY_NAME_LENGTH,
  getSession,
  loadUserProfile,
  signOut,
  updateUserProfile,
} from "@/lib/supabase/auth";
import { deleteAccount } from "@/lib/supabase/account";
import {
  connectionFromProfile,
  type DiscordConnection,
} from "@/lib/supabase/discord";
import {
  clearDiscordConnection,
  completeDiscordConnection,
  setDiscordDmEnabled,
  startDiscordLink,
  unlinkDiscordIdentity,
} from "@/lib/supabase/discord-link";
import { useConfirm } from "@/components/confirm-dialog";
import {
  browserTimeZone,
  listTimeZones,
  formatTimeZoneLabel,
} from "@/lib/datetime";
import { cacheUserTimeZone } from "@/lib/user-timezone";
import {
  isValidTimeZone,
  optionalText,
  requireClock,
  requireText,
} from "@/lib/validation";
import {
  availabilityWeeksEqual,
  defaultAvailabilityWeek,
  formatClock,
  loadOwnAvailabilityWeek,
  normalizeAvailabilityWeek,
  saveAvailabilityWeek,
  WEEKDAY_LABELS,
  type AvailabilityWeek,
} from "@/lib/supabase/availability";
import {
  NAME_COLOR_OPTIONS,
  normalizeNameColor,
  type NameColorId,
} from "@/lib/name-colors";
import {
  searchPokemonAvatars,
  searchTrainerAvatars,
} from "@/lib/pokemon-avatars";
import {
  registerUnsavedChangesGuard,
  clearUnsavedChangesGuard,
  createUnsavedChangesGuard,
} from "@/lib/unsaved-changes";
import { MemberName } from "@/components/member-name";
import { MemberAvatar } from "@/components/member-avatar";
import { resolveAvatarInitials } from "@/lib/avatar-initials";
import { PageShell, PageShellLoading } from "@/components/page-shell";
import {
  fieldWidthStyle,
  selectWidthStyle,
} from "@/lib/settings-field-widths";
import { Card } from "@/components/card";
import { SettingInfo } from "@/components/setting-info";

/** Sprites per avatar page on phones, where the picker grid has four columns. */
const MOBILE_AVATAR_PAGE_SIZE = 24;

/** Sprites per avatar page from the `sm` breakpoint up, where the grid has six. */
const DESKTOP_AVATAR_PAGE_SIZE = 36;

/**
 * The desktop layout: the `sm` width with a fine pointer. Keeping the pointer
 * check means a phone in landscape still gets the phone page size.
 */
const AVATAR_GRID_MEDIA_QUERY = "(min-width: 640px) and (pointer: fine)";

/** Upper bound used when loading the full match list for pagination. */
const AVATAR_RESULT_LIMIT = 10_000;

/**
 * Tracks whether the avatar picker is using its six-column layout.
 *
 * The server has no viewport, so it renders the desktop page size. The client
 * corrects to the phone size after mount and follows resizing or rotation.
 *
 * @returns True when the desktop layout applies.
 */
function useDesktopAvatarGrid(): boolean {
  const [isDesktop, setIsDesktop] = useState(true);

  useEffect(() => {
    const query = window.matchMedia(AVATAR_GRID_MEDIA_QUERY);
    const update = () => setIsDesktop(query.matches);

    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  return isDesktop;
}

/**
 * Picks the zone to show in the settings form for a stored profile value.
 *
 * A profile that predates the preference carries the column's 'UTC' default, and
 * a member who has never chosen a zone is far better served by their own device's
 * zone than by UTC. The value is only persisted when they save, so merely opening
 * the page never records a preference they did not pick.
 *
 * @param stored - The profile's saved time zone, if any.
 * @returns The IANA time zone to preselect.
 */
function resolveInitialTimeZone(stored: string | null | undefined): string {
  const trimmed = stored?.trim();
  return trimmed && trimmed !== "UTC" ? trimmed : browserTimeZone();
}

/** User settings page component with profile editing, avatar management, availability, and sign-out. */
export default function SettingsPage() {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [displayName, setDisplayName] = useState("Trainer");
  const [showdownUsername, setShowdownUsername] = useState("");
  const [avatarInitials, setAvatarInitials] = useState("T");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [avatarRefreshKey, setAvatarRefreshKey] = useState(0);
  /** Which bundled sprite index the avatar picker is showing. */
  const [avatarSource, setAvatarSource] = useState<"pokemon" | "trainers">(
    "trainers",
  );
  const [avatarSearch, setAvatarSearch] = useState("");
  const [avatarPage, setAvatarPage] = useState(1);
  /** Scroll container for the avatar grid, reset when the page changes. */
  const avatarResultsRef = useRef<HTMLDivElement | null>(null);
  const isDesktopAvatarGrid = useDesktopAvatarGrid();
  const avatarPageSize = isDesktopAvatarGrid
    ? DESKTOP_AVATAR_PAGE_SIZE
    : MOBILE_AVATAR_PAGE_SIZE;
  const [timeZone, setTimeZone] = useState("UTC");
  const [nameColor, setNameColor] = useState<NameColorId>("default");
  const [availability, setAvailability] = useState<AvailabilityWeek>(
    defaultAvailabilityWeek,
  );
  /*
   * The last-saved availability week. Held in state rather than a ref because the
   * unsaved-changes hint reads it while rendering, which a ref cannot be read for.
   */
  const [savedAvailability, setSavedAvailability] = useState<AvailabilityWeek>(
    defaultAvailabilityWeek,
  );
  const [hasChanges, setHasChanges] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  /** True while the account deletion request is in flight. */
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  /** Avatar-specific "save to confirm" text, shown beside the avatar controls. */
  const [avatarNotice, setAvatarNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  /** The member's linked Discord account and draft-DM preference. */
  const [discord, setDiscord] = useState<DiscordConnection>(() =>
    connectionFromProfile(null),
  );
  /** Which Discord action is in flight, so the card cannot double-submit. */
  const [discordBusy, setDiscordBusy] = useState<
    "idle" | "connecting" | "saving"
  >("idle");
  const [discordNotice, setDiscordNotice] = useState<string | null>(null);
  const [discordError, setDiscordError] = useState<string | null>(null);
  /** Guards the one-time handling of the OAuth return query string. */
  const discordReturnHandledRef = useRef(false);
  const originalProfileRef = useRef({
    displayName: "Trainer",
    showdownUsername: "",
    avatarUrl: null as string | null,
    avatarInitials: "T",
    timeZone: "UTC",
    nameColor: "default" as NameColorId,
  });

  /**
   * The zone list only depends on the runtime's ICU data, so it is built once
   * rather than on every render of a page that re-renders on each keystroke.
   */
  const timeZoneOptions = useMemo(() => listTimeZones(), []);

  /** Width for the time zone dropdown, sized to its longest option label. */
  const timeZoneSelectWidth = useMemo(() => {
    const longestLabel = timeZoneOptions.reduce(
      (longest, zone) =>
        Math.max(longest, formatTimeZoneLabel(zone).length),
      0,
    );
    return selectWidthStyle(longestLabel);
  }, [timeZoneOptions]);

  /**
   * Re-running the search on each keystroke is cheap because the sprite index is
   * built once at module load, but the memo keeps the page from rebuilding the
   * result array when an unrelated field re-renders the form.
   */
  const pokemonAvatarResults = useMemo(
    () => searchPokemonAvatars(avatarSearch, AVATAR_RESULT_LIMIT),
    [avatarSearch],
  );
  const trainerAvatarResults = useMemo(
    () => searchTrainerAvatars(avatarSearch, AVATAR_RESULT_LIMIT),
    [avatarSearch],
  );
  const allAvatarResults =
    avatarSource === "trainers" ? trainerAvatarResults : pokemonAvatarResults;
  const avatarPageCount = Math.max(
    1,
    Math.ceil(allAvatarResults.length / avatarPageSize),
  );
  const currentAvatarPage = Math.min(avatarPage, avatarPageCount);
  const avatarPageStart = (currentAvatarPage - 1) * avatarPageSize;
  const avatarResults = allAvatarResults.slice(
    avatarPageStart,
    avatarPageStart + avatarPageSize,
  );

  /** Changes the avatar page and returns its scroll container to the top. */
  function changeAvatarPage(nextPage: number) {
    setAvatarPage(nextPage);
    avatarResultsRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }

  useEffect(() => {
    async function loadProfile() {
      try {
        const session = await getSession();

        if (!session?.user) {
          router.replace("/");
          return;
        }

        const currentUser = session.user;
        setUserId(currentUser.id);

        const [data, availabilityWeek] = await Promise.all([
          loadUserProfile(currentUser.id),
          loadOwnAvailabilityWeek(currentUser.id),
        ]);

        setDiscord(connectionFromProfile(data));

        const nextDisplayName =
          data?.display_name ||
          (currentUser.user_metadata?.display_name as string | undefined) ||
          currentUser.email?.split("@")[0] ||
          "Trainer";
        const nextShowdownUsername =
          (data?.pokemon_showdown_username as string | undefined) || "";
        const nextAvatarUrl = (data?.avatar_url as string | undefined) || null;
        const nextTimeZone = resolveInitialTimeZone(
          data?.timezone as string | undefined,
        );
        const nextNameColor = normalizeNameColor(
          data?.name_color as string | undefined,
        );
        /*
         * The member's stored initials, falling back to the shared derivation. The box is
         * seeded with the derived value rather than left blank so the field shows what will
         * actually be used; clearing it is how a member goes back to the derivation, and
         * that is saved as NULL.
         */
        const initials = resolveAvatarInitials(
          data?.avatar_initials as string | undefined,
          nextDisplayName,
        );

        const nextProfile = {
          displayName: nextDisplayName,
          showdownUsername: nextShowdownUsername,
          avatarUrl: nextAvatarUrl,
          avatarInitials: initials,
          timeZone: nextTimeZone,
          nameColor: nextNameColor,
        };

        originalProfileRef.current = nextProfile;
        setSavedAvailability(availabilityWeek);
        setDisplayName(nextDisplayName);
        setShowdownUsername(nextShowdownUsername);
        setAvatarInitials(initials);
        setAvatarUrl(nextAvatarUrl);
        setTimeZone(nextTimeZone);
        setNameColor(nextNameColor);
        setAvailability(availabilityWeek);
      } catch (caughtError) {
        const message =
          caughtError instanceof Error
            ? caughtError.message
            : "Your profile could not be loaded.";
        setError(message);
      } finally {
        setIsLoading(false);
      }
    }

    loadProfile();
  }, [router]);

  /*
   * Finishes the Discord link after Supabase redirects back here. The OAuth
   * code exchange can complete just after the page mounts, so the server call
   * is retried briefly while the identity is still missing. The guard is a ref
   * rather than state because Strict Mode runs the effect twice and the second
   * run must not restart the completion.
   */
  useEffect(() => {
    if (isLoading || discordReturnHandledRef.current) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const linked = params.get("discord") === "linked";
    const oauthError = params.get("error_description") ?? params.get("error");

    if (!linked && !oauthError) {
      return;
    }

    discordReturnHandledRef.current = true;

    async function finishDiscordLink() {
      try {
        if (oauthError) {
          setDiscordError(
            oauthError === "access_denied"
              ? "Discord connection was cancelled."
              : oauthError,
          );
          return;
        }

        setDiscordBusy("connecting");

        for (let attempt = 0; attempt < 8; attempt += 1) {
          try {
            const connection = await completeDiscordConnection();

            setDiscord(connection);
            setDiscordNotice(
              connection.username
                ? `Connected as @${connection.username}.`
                : "Discord connected.",
            );
            if (connection.dmError) {
              setDiscordError(connection.dmError);
            }
            setDiscordBusy("idle");
            return;
          } catch (caughtError) {
            const message =
              caughtError instanceof Error
                ? caughtError.message
                : "Discord could not be connected.";

            // The identity is attached a moment after the redirect; retry that
            // case, but stop on a configuration or permission error.
            if (!/not linked/i.test(message) || attempt === 7) {
              setDiscordError(message);
              setDiscordBusy("idle");
              return;
            }

            await new Promise((resolve) => setTimeout(resolve, 750));
          }
        }

        setDiscordBusy("idle");
      } finally {
        /*
         * Remove the OAuth code only after the exchange had time to finish.
         * Stripping it before Supabase reads it would make the link fail.
         */
        window.history.replaceState({}, "", window.location.pathname);
      }
    }

    void finishDiscordLink();
  }, [isLoading]);

  useEffect(() => {
    if (!hasChanges) {
      return;
    }

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [hasChanges]);

  /**
   * Resets all form fields and pending avatar actions to the last-saved snapshot.
   *
   * Memoized so it can sit in the unsaved-changes guard's dependency list. As a
   * plain function it was a new reference on every render, which would have
   * re-registered the guard on every keystroke for no benefit.
   */
  const revertUnsavedChanges = useCallback(() => {
    const snapshot = originalProfileRef.current;

    setDisplayName(snapshot.displayName);
    setShowdownUsername(snapshot.showdownUsername);
    setAvatarInitials(snapshot.avatarInitials);
    setAvatarUrl(snapshot.avatarUrl);
    setTimeZone(snapshot.timeZone);
    setNameColor(snapshot.nameColor);
    setAvailability(savedAvailability);
    setAvatarRefreshKey((prev) => prev + 1);
    setHasChanges(false);
    setAvatarNotice(null);
    setSuccessMessage(null);
    setError(null);
  }, [savedAvailability]);

  /*
   * In-app navigation is the gap `beforeunload` cannot close: a Next.js link or
   * `router.push` transitions without unloading the document, so the browser's dialog
   * never fires. Registering here lets the top navigation ask this page before it
   * leaves. Both `confirm` and `revertUnsavedChanges` are memoized, so the guard is
   * rebuilt only when the state it depends on actually changes rather than on every
   * keystroke.
   *
   * Declared after `revertUnsavedChanges` because the guard calls it, and a `const`
   * arrow function cannot be referenced from above its own declaration.
   */
  useEffect(() => {
    /*
     * The rule that a save must not leave a guard behind lives in
     * `createUnsavedChangesGuard`: it returns null once `hasChanges` is false, so
     * this effect clears the registration rather than reinstalling it over the clean
     * page. Passing the null straight through is what stops the dialog appearing
     * after a successful save.
     */
    registerUnsavedChangesGuard(
      createUnsavedChangesGuard(
        hasChanges,
        () =>
          confirm({
            title: "Leave without saving?",
            detail:
              "Your unsaved changes to your profile, time zone, and availability are discarded.",
            confirmLabel: "Discard changes",
            tone: "danger",
          }),
        revertUnsavedChanges,
      ),
    );

    return clearUnsavedChangesGuard;
  }, [hasChanges, confirm, revertUnsavedChanges]);

  /**
   * Updates a form field and marks the page as having unsaved changes.
   * @param setter - The state setter function to call with the new value.
   * @param value - The new field value.
   */
  function handleFieldChange(setter: (value: string) => void, value: string) {
    setter(value);
    setHasChanges(true);
    setSuccessMessage(null);
    setError(null);
  }

  /**
   * Records a name color choice.
   *
   * Its own handler rather than `handleFieldChange`, whose setter parameter is typed
   * for the plain text inputs: a color is a closed id, and widening the setter to
   * accept `string` would let any text through as a color.
   *
   * @param value - The palette id the member tapped.
   */
  function handleNameColorChange(value: NameColorId) {
    setNameColor(value);
    setHasChanges(true);
    setSuccessMessage(null);
    setError(null);
  }

  /**
   * Stages a chosen Pokemon or trainer sprite as the avatar preview.
   *
   * The sprite path is stored in the same `avatar_url` column every avatar
   * surface already reads, so saving needs no special case.
   *
   * @param option - The sprite the member picked.
   */
  function handleAvatarSpriteSelect(option: { name: string; url: string }) {
    setAvatarUrl(option.url);
    setAvatarRefreshKey((prev) => prev + 1);
    setHasChanges(true);
    setAvatarNotice(`${option.name} selected. Save changes to confirm.`);
    setSuccessMessage(null);
    setError(null);
  }

  /** Clears the chosen avatar so the member's initials are shown instead. */
  function handleAvatarClear() {
    setAvatarUrl(null);
    setAvatarRefreshKey((prev) => prev + 1);
    setHasChanges(true);
    setAvatarNotice("Avatar cleared. Save changes to confirm.");
    setSuccessMessage(null);
    setError(null);
  }

  /**
   * Applies an edit to one weekday of the availability section.
   *
   * @param dayOfWeek - Weekday index to change (0 = Sunday).
   * @param patch - The fields to change on that day.
   */
  function handleAvailabilityChange(
    dayOfWeek: number,
    patch: Partial<{
      is_unavailable: boolean;
      start_time: string;
      end_time: string;
    }>,
  ) {
    setAvailability((current) =>
      normalizeAvailabilityWeek(
        current.map((day) =>
          day.day_of_week === dayOfWeek ? { ...day, ...patch } : day,
        ),
      ),
    );
    setHasChanges(true);
    setSuccessMessage(null);
    setError(null);
  }

  /**
   * Prompts the user if there are unsaved changes before executing the next action.
   * Reverts changes if the user confirms leaving.
   * @param nextAction - Optional callback to execute if the user chooses to leave.
   */
  async function confirmLeaveWithoutSaving(nextAction?: () => void) {
    if (!hasChanges) {
      nextAction?.();
      return;
    }

    const shouldLeave = await confirm({
      title: "Leave without saving?",
      detail:
        "Your unsaved changes to your profile, time zone, and availability are discarded",
      confirmLabel: "Discard changes",
      tone: "danger",
    });

    if (!shouldLeave) {
      return;
    }

    revertUnsavedChanges();
    nextAction?.();
  }

  /**
   * Persists profile changes (avatar selection, display name, Showdown
   * username, display time zone) and the weekly availability window to the
   * database.
   */
  async function handleSaveChanges() {
    if (!userId) {
      setError("You must be signed in before saving your profile.");
      return;
    }

    let validDisplayName: string;
    let validShowdownUsername: string;
    let validAvatarInitials: string;

    try {
      validDisplayName = requireText(
        displayName,
        "Display name",
        MAX_DISPLAY_NAME_LENGTH,
      );
      validShowdownUsername =
        optionalText(showdownUsername, "Showdown username", 32) ?? "";
      validAvatarInitials = avatarInitials.trim();

      if (
        validAvatarInitials &&
        !/^[A-Za-z0-9]{1,2}$/.test(validAvatarInitials)
      ) {
        throw new Error(
          "Avatar initials must be one or two letters or numbers.",
        );
      }

      if (!isValidTimeZone(timeZone)) {
        throw new Error("Choose a valid time zone.");
      }

      for (const day of availability) {
        if (day.is_unavailable) {
          continue;
        }

        const label = WEEKDAY_LABELS[day.day_of_week];
        requireClock(day.start_time, `${label} availability start`);
        requireClock(day.end_time, `${label} availability end`);

        if (day.start_time === day.end_time) {
          throw new Error(
            `${label} availability needs different start and end times.`,
          );
        }
      }
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Check the highlighted fields before saving.",
      );
      return;
    }

    setIsSaving(true);
    setError(null);
    setSuccessMessage(null);

    try {
      await updateUserProfile({
        userId,
        displayName: validDisplayName,
        showdownUsername: validShowdownUsername,
        avatarUrl,
        avatarInitials: validAvatarInitials,
        timeZone,
        nameColor,
      });

      // Saved after the profile so a failure here cannot leave the two views of
      // the same settings disagreeing about what is stored.
      await saveAvailabilityWeek(userId, availability);

      // Refresh the cache so every other league page renders in the new zone on
      // its next load rather than the one it happened to cache.
      cacheUserTimeZone(timeZone);

      originalProfileRef.current = {
        displayName: validDisplayName,
        showdownUsername: validShowdownUsername,
        avatarUrl,
        avatarInitials: validAvatarInitials,
        timeZone,
        nameColor,
      };
      setDisplayName(validDisplayName);
      setShowdownUsername(validShowdownUsername);
      setAvatarInitials(validAvatarInitials);
      setSavedAvailability(availability);
      setHasChanges(false);
      setAvatarNotice(null);
      setSuccessMessage("Your profile was saved.");
    } catch (caughtError) {
      const message =
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to save changes.";
      setError(message);
    } finally {
      setIsSaving(false);
    }
  }

  /** Signs the user out of Supabase and redirects to the home page. */
  async function handleSignOut() {
    await signOut();
    router.push("/");
    router.refresh();
  }

  /**
   * Permanently deletes the member's account after a typed confirmation.
   *
   * The dialog spells out what happens to their leagues: ownership passes to
   * another member, and only a league they are alone in is deleted. The typed
   * word guards against a stray click, while the route itself verifies the
   * caller from their access token. Unsaved form edits are irrelevant at this
   * point, so the delete is not routed through the leave-without-saving prompt.
   */
  async function handleDeleteAccount() {
    if (isDeletingAccount) {
      return;
    }

    const confirmed = await confirm({
      title: "Delete your account?",
      detail:
        "This permanently closes your account and removes your personal details. You leave every league, and a league you own passes to another admin or member (a league where you are the only member is deleted). Your team name and league history stay with the league, your personal profile details are anonymized, and you will not be able to sign in again. Type DELETE to confirm.",
      confirmLabel: "Delete account",
      tone: "danger",
      requireText: "DELETE",
    });

    if (!confirmed) {
      return;
    }

    setIsDeletingAccount(true);
    setError(null);
    setSuccessMessage(null);

    try {
      await deleteAccount();
      router.push("/");
      router.refresh();
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Your account could not be deleted.",
      );
      setIsDeletingAccount(false);
    }
  }

  /**
   * Starts the Discord OAuth link, or re-stores a still-linked identity after a
   * previous disconnect failed to unlink it.
   */
  async function handleConnectDiscord() {
    if (discordBusy !== "idle") {
      return;
    }

    setDiscordError(null);
    setDiscordNotice(null);

    await confirmLeaveWithoutSaving(async () => {
      setDiscordBusy("connecting");

      try {
        await startDiscordLink();

        // Only reached when the browser did not navigate to Discord.
        setDiscordBusy("idle");
      } catch (caughtError) {
        const message =
          caughtError instanceof Error
            ? caughtError.message
            : "Discord could not be connected.";

        /*
         * A disconnect clears the DM preference even if unlinking the auth
         * identity failed. Re-running the server check restores the card
         * instead of telling the member their own Discord is already linked.
         */
        if (/already linked|identity.*linked/i.test(message)) {
          try {
            const connection = await completeDiscordConnection();
            setDiscord(connection);
            setDiscordNotice(
              connection.username
                ? `Connected as @${connection.username}.`
                : "Discord connected.",
            );
            if (connection.dmError) {
              setDiscordError(connection.dmError);
            }
          } catch (retryError) {
            setDiscordError(
              retryError instanceof Error
                ? retryError.message
                : "Discord could not be connected.",
            );
          }
        } else {
          setDiscordError(message);
        }

        setDiscordBusy("idle");
      }
    });
  }

  /**
   * Re-runs the server-side bot check for an already-linked account, used after
   * the member joins the league Discord server.
   */
  async function handleRetryDiscordConnection() {
    if (discordBusy !== "idle") {
      return;
    }

    setDiscordBusy("connecting");
    setDiscordError(null);
    setDiscordNotice(null);

    try {
      const connection = await completeDiscordConnection();
      setDiscord(connection);
      setDiscordNotice(
        connection.username
          ? `Connected as @${connection.username}.`
          : "Discord connected.",
      );
      if (connection.dmError) {
        setDiscordError(connection.dmError);
      }
    } catch (caughtError) {
      setDiscordError(
        caughtError instanceof Error
          ? caughtError.message
          : "Discord could not be checked.",
      );
    } finally {
      setDiscordBusy("idle");
    }
  }

  /**
   * Saves the draft-DM preference immediately rather than through the form's
   * Save changes button, so a member can turn DMs off without editing anything
   * else.
   *
   * @param enabled - Whether the member wants draft DMs.
   */
  async function handleDiscordDmToggle(enabled: boolean) {
    if (discordBusy === "saving") {
      return;
    }

    setDiscordBusy("saving");
    setDiscordError(null);
    setDiscordNotice(null);

    try {
      setDiscord(await setDiscordDmEnabled(enabled));
      setDiscordNotice(enabled ? "Draft DMs are on." : "Draft DMs are off.");
    } catch (caughtError) {
      setDiscordError(
        caughtError instanceof Error
          ? caughtError.message
          : "Your Discord preference could not be saved.",
      );
    } finally {
      setDiscordBusy("idle");
    }
  }

  /** Stops draft DMs and clears the stored Discord link. */
  async function handleDisconnectDiscord() {
    if (discordBusy === "saving") {
      return;
    }

    const confirmed = await confirm({
      title: "Disconnect Discord?",
      detail:
        "You will stop getting a Discord DM when it is your turn to draft. You can connect again at any time.",
      confirmLabel: "Disconnect",
      tone: "danger",
    });

    if (!confirmed) {
      return;
    }

    setDiscordBusy("saving");
    setDiscordError(null);
    setDiscordNotice(null);

    try {
      // Clear the preference first: if unlinking the auth identity fails, the
      // outbox must still stop sending to this account.
      await clearDiscordConnection();

      try {
        await unlinkDiscordIdentity();
      } catch {
        // The DM preference is already off; the identity can be reused by a
        // later connect, and a retry is not worth blocking the disconnect.
      }

      setDiscord(connectionFromProfile(null));
      setDiscordNotice("Discord disconnected. You will not get draft DMs.");
    } catch (caughtError) {
      setDiscordError(
        caughtError instanceof Error
          ? caughtError.message
          : "Discord could not be disconnected.",
      );
    } finally {
      setDiscordBusy("idle");
    }
  }

  if (isLoading) {
    return <PageShellLoading label="Loading your profile" />;
  }

  return (
    <PageShell columnClassName="mx-auto max-w-6xl space-y-6">
      <header className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-2xl sm:p-6 shadow-slate-950/40 backdrop-blur-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-bold text-white">User Settings</h1>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() =>
                void confirmLeaveWithoutSaving(() => router.push("/dashboard"))
              }
              className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-100 transition hover:border-slate-500 hover:bg-slate-700"
            >
              Back to Dashboard
            </button>

            {/*
                Kept at the top of the page rather than at the foot of the form. The
                form runs to several screens once the availability grid is included, so
                a save button pinned to the bottom meant scrolling past everything to
                commit an edit made near the top. Its disabled state still doubles as
                the at-a-glance answer to "have I got unsaved changes?".
              */}
            <button
              type="button"
              disabled={!hasChanges || isSaving}
              onClick={handleSaveChanges}
              className="rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {isSaving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </div>
      </header>

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-[0.9fr_1.5fr]">
        <aside className="flex h-full min-w-0 flex-col rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-lg sm:p-6 shadow-slate-950/30">
          <div className="flex flex-col items-center">
            <MemberAvatar
              name={displayName}
              color={nameColor}
              avatarUrl={avatarUrl}
              initials={avatarInitials}
              size={80}
              textClassName="text-xl"
              imageKey={avatarRefreshKey}
              onImageError={() => setAvatarUrl(null)}
              className="shadow-md"
            />

            <p className="mt-4 text-lg font-semibold">
              <MemberName
                name={displayName}
                color={nameColor}
                fallback="Trainer"
              />
            </p>
            <button
              type="button"
              onClick={handleAvatarClear}
              disabled={!avatarUrl}
              className="mt-3 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Reset
            </button>
          </div>

          <div className="mt-6 flex min-h-0 flex-1 flex-col space-y-3">
            {avatarNotice && (
              <p
                role="status"
                className="rounded-lg border border-emerald-800 bg-emerald-950/60 px-3 py-2 text-xs text-emerald-200"
              >
                {avatarNotice}
              </p>
            )}

            <div className="flex min-h-0 flex-1 flex-col">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <label
                    htmlFor="avatar-sprite-search"
                    className="text-sm font-medium text-slate-300"
                  >
                    Avatar Sprite
                  </label>
                  <SettingInfo label="Avatar Sprite">
                    Choose a Trainer or Pokemon sprite to use as your avatar.
                  </SettingInfo>
                </span>
                <div className="flex gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
                  <button
                    type="button"
                    aria-pressed={avatarSource === "trainers"}
                    onClick={() => {
                      setAvatarSource("trainers");
                      setAvatarPage(1);
                    }}
                    className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                      avatarSource === "trainers"
                        ? "bg-amber-500 text-slate-950"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Trainers
                  </button>
                  <button
                    type="button"
                    aria-pressed={avatarSource === "pokemon"}
                    onClick={() => {
                      setAvatarSource("pokemon");
                      setAvatarPage(1);
                    }}
                    className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                      avatarSource === "pokemon"
                        ? "bg-amber-500 text-slate-950"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Pokémon
                  </button>
                </div>
              </div>
              <input
                id="avatar-sprite-search"
                type="search"
                value={avatarSearch}
                onChange={(event) => {
                  setAvatarSearch(event.target.value);
                  setAvatarPage(1);
                }}
                placeholder={
                  avatarSource === "trainers"
                    ? "Search trainer name"
                    : "Search by name or Dex number"
                }
                autoComplete="off"
                spellCheck={false}
                style={fieldWidthStyle(28)}
                className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400"
              />

              <div
                ref={avatarResultsRef}
                className="mt-3 min-h-[18rem] flex-1 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/40 p-2"
              >
                {avatarResults.length === 0 ? (
                  <p className="px-1 py-2 text-xs text-slate-400">
                    {avatarSource === "trainers"
                      ? "No trainers match that search."
                      : "No Pokémon match that search."}
                  </p>
                ) : (
                  <div
                    aria-label={
                      avatarSource === "trainers"
                        ? "Trainer avatar sprites"
                        : "Pokémon avatar sprites"
                    }
                    className="grid grid-cols-4 gap-2 sm:grid-cols-6"
                  >
                    {avatarResults.map((option) => {
                      const isSelected = option.url === avatarUrl;
                      const credit = "credit" in option ? option.credit : null;

                      return (
                        <button
                          key={option.url}
                          type="button"
                          aria-pressed={isSelected}
                          aria-label={`Use ${option.name} as your avatar`}
                          title={
                            credit ? `${option.name} — ${credit}` : option.name
                          }
                          onClick={() => handleAvatarSpriteSelect(option)}
                          className={`flex aspect-square items-center justify-center rounded-xl border p-1 transition ${
                            isSelected
                              ? "border-amber-400 bg-amber-500/10 ring-1 ring-amber-400/60"
                              : "border-slate-800 bg-slate-900/60 hover:border-slate-600 hover:bg-slate-800"
                          }`}
                        >
                          <img
                            src={option.url}
                            alt=""
                            width={40}
                            height={40}
                            loading="lazy"
                            className="h-full w-full object-contain"
                          />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {allAvatarResults.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                  <span>
                    Showing {avatarPageStart + 1}-
                    {Math.min(
                      avatarPageStart + avatarPageSize,
                      allAvatarResults.length,
                    )}{" "}
                    of {allAvatarResults.length}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => changeAvatarPage(currentAvatarPage - 1)}
                      disabled={currentAvatarPage <= 1}
                      className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Previous
                    </button>
                    <span className="whitespace-nowrap">
                      Page {currentAvatarPage} of {avatarPageCount}
                    </span>
                    <button
                      type="button"
                      onClick={() => changeAvatarPage(currentAvatarPage + 1)}
                      disabled={currentAvatarPage >= avatarPageCount}
                      className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <button
                type="button"
                className="w-full rounded-xl border border-red-800 bg-red-950/60 px-4 py-2.5 text-sm font-medium text-red-200 transition hover:bg-red-900/80"
                onClick={() =>
                  void confirmLeaveWithoutSaving(async () => {
                    await handleSignOut();
                  })
                }
              >
                Sign Out
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteAccount()}
                disabled={isDeletingAccount}
                className="w-full rounded-xl border border-red-800 bg-red-950/60 px-4 py-2.5 text-sm font-medium text-red-200 transition hover:bg-red-900/80 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isDeletingAccount ? "Deleting account..." : "Delete Account"}
              </button>
            </div>
          </div>
        </aside>

        <Card className="min-w-0 p-4 shadow-lg sm:p-6 shadow-slate-950/30">
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 [&>*]:min-w-0">
              <div className="order-1">
                <label className="mb-2 block text-sm font-medium text-slate-300">
                  Display Name
                </label>
              <input
                type="text"
                value={displayName}
                onChange={(event) =>
                  handleFieldChange(setDisplayName, event.target.value)
                }
                maxLength={MAX_DISPLAY_NAME_LENGTH}
                autoComplete="nickname"
                style={fieldWidthStyle(MAX_DISPLAY_NAME_LENGTH)}
                className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400 focus:bg-slate-950"
                required
              />
            </div>

            {/*
                Directly under the name it colors, and above the showdown username,
                so the pair reads together. The preview is live rather than
                save-then-see: a member choosing a color needs to judge it against
                the dark surfaces the name will actually appear on, and the only
                honest way to judge that is to see it here.
              */}
              <div className="order-3">
                <span className="mb-2 block text-sm font-medium text-slate-300">
                  Name Color
                </span>
              <div
                role="radiogroup"
                aria-label="Name Color"
                className="flex flex-wrap gap-1.5"
              >
                {NAME_COLOR_OPTIONS.map((option) => {
                  const isSelected = option.id === nameColor;

                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      aria-label={option.label}
                      title={option.label}
                      onClick={() => handleNameColorChange(option.id)}
                      className={`h-8 w-8 rounded-full border-2 transition ${
                        isSelected
                          ? "border-white ring-2 ring-amber-500/60"
                          : "border-slate-700 hover:border-slate-500"
                      } ${option.swatchClassName}`}
                    />
                  );
                })}
              </div>
            </div>

              <div className="order-2">
                <label className="mb-2 block text-sm font-medium text-slate-300">
                  Pokémon Showdown Username
                </label>
              <input
                type="text"
                value={showdownUsername}
                onChange={(event) =>
                  handleFieldChange(setShowdownUsername, event.target.value)
                }
                maxLength={32}
                autoComplete="username"
                style={fieldWidthStyle(32)}
                className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400 focus:bg-slate-950"
              />
            </div>

              <div className="order-4">
                <div className="mb-2 flex items-center gap-1.5">
                  <label className="text-sm font-medium text-slate-300">
                    Time Zone
                  </label>
                <SettingInfo label="Time Zone">
                  Every date and time on league pages, including match times and
                  the weekly deadline, is shown in this zone.
                </SettingInfo>
              </div>
              <select
                value={timeZone}
                onChange={(event) =>
                  handleFieldChange(setTimeZone, event.target.value)
                }
                style={timeZoneSelectWidth}
                className="max-w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400"
              >
                {/* A zone outside the runtime's list would otherwise be unselectable. */}
                {!timeZoneOptions.includes(timeZone) && (
                  <option value={timeZone}>
                    {formatTimeZoneLabel(timeZone)}
                  </option>
                )}
                {timeZoneOptions.map((zone) => (
                  <option key={zone} value={zone}>
                    {formatTimeZoneLabel(zone)}
                  </option>
                ))}
              </select>
              </div>
            </div>

            <div>
              <div className="mb-2 flex items-center gap-1.5">
                <label className="text-sm font-medium text-slate-300">
                  Availability
                </label>
                <SettingInfo label="Availability">
                  The window you are free to play each day, in{" "}
                  {formatTimeZoneLabel(timeZone)}. Your opponent sees this on
                  the schedule page when they pick a match time.
                </SettingInfo>
              </div>

              <div className="grid w-full grid-cols-1 gap-2">
                {availability.map((day) => (
                  <div
                    key={day.day_of_week}
                    className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2.5"
                  >
                    <label className="flex min-w-32 flex-1 items-center gap-2 text-sm text-slate-200">
                      <input
                        type="checkbox"
                        checked={day.is_unavailable}
                        onChange={(event) =>
                          handleAvailabilityChange(day.day_of_week, {
                            is_unavailable: event.target.checked,
                          })
                        }
                        className="size-4 accent-rose-500"
                      />
                      <span>{WEEKDAY_LABELS[day.day_of_week]}</span>
                    </label>

                    {day.is_unavailable ? (
                      <span className="text-sm text-slate-500">
                        Unavailable
                      </span>
                    ) : (
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <input
                          type="time"
                          value={day.start_time}
                          onChange={(event) =>
                            handleAvailabilityChange(day.day_of_week, {
                              start_time: event.target.value,
                            })
                          }
                          aria-label={`${WEEKDAY_LABELS[day.day_of_week]} availability start`}
                          required
                          className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100 outline-none focus:border-amber-400"
                        />
                        <span className="text-sm text-slate-500">to</span>
                        <input
                          type="time"
                          value={day.end_time}
                          onChange={(event) =>
                            handleAvailabilityChange(day.day_of_week, {
                              end_time: event.target.value,
                            })
                          }
                          aria-label={`${WEEKDAY_LABELS[day.day_of_week]} availability end`}
                          required
                          className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100 outline-none focus:border-amber-400"
                        />
                        <span className="hidden whitespace-nowrap text-xs text-slate-500 sm:inline">
                          {formatClock(day.start_time)} –{" "}
                          {formatClock(day.end_time)}
                        </span>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {!availabilityWeeksEqual(savedAvailability, availability) && (
                <p className="mt-2 text-xs text-amber-300">
                  Availability has unsaved changes.
                </p>
              )}
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-950/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <h2 className="text-sm font-semibold uppercase tracking-[0.2em] text-slate-400">
                    Discord Notifications
                  </h2>
                  <SettingInfo label="Discord notifications">
                    The league bot sends you a direct message when your draft
                    pick clock starts. The bot must share a Discord server with
                    you; joining the league server is usually enough.
                  </SettingInfo>
                </div>
                {discord.connected && (
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-300">
                    Connected
                  </span>
                )}
              </div>

              {discord.connected ? (
                <div className="mt-3 space-y-3">
                  <p className="text-sm text-slate-300">
                    {discord.username
                      ? `Connected as @${discord.username}.`
                      : "Discord is connected."}
                  </p>

                  <label className="flex items-center gap-2 text-sm text-slate-200">
                    <input
                      type="checkbox"
                      checked={discord.dmEnabled}
                      disabled={discordBusy !== "idle"}
                      onChange={(event) =>
                        void handleDiscordDmToggle(event.target.checked)
                      }
                      className="size-4 accent-amber-500"
                    />
                    DM me when it is my turn to draft
                  </label>

                  <div className="flex flex-wrap gap-2">
                    {discord.dmError && (
                      <button
                        type="button"
                        onClick={() => void handleRetryDiscordConnection()}
                        disabled={discordBusy !== "idle"}
                        className="rounded-xl border border-amber-700 bg-amber-950/40 px-3 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-900/60 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {discordBusy === "connecting"
                          ? "Checking..."
                          : "Retry connection"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDisconnectDiscord()}
                      disabled={discordBusy !== "idle"}
                      className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {discordBusy === "saving"
                        ? "Disconnecting..."
                        : "Disconnect"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 space-y-3">
                  <p className="text-sm text-slate-400">
                    Connect your Discord account to get a direct message when
                    your pick clock starts.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleConnectDiscord()}
                    disabled={discordBusy !== "idle"}
                    className="rounded-xl bg-[#5865F2] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {discordBusy === "connecting"
                      ? "Connecting..."
                      : "Connect Discord"}
                  </button>
                </div>
              )}

              {discord.dmError && (
                <p
                  role="status"
                  className="mt-3 rounded-lg border border-amber-800 bg-amber-950/50 px-3 py-2 text-xs text-amber-200"
                >
                  {discord.dmError}
                </p>
              )}

              {discordError && (
                <p
                  role="alert"
                  className="mt-2 rounded-lg border border-red-800 bg-red-950/60 px-3 py-2 text-xs text-red-200"
                >
                  {discordError}
                </p>
              )}

              {discordNotice && (
                <p
                  role="status"
                  className="mt-2 rounded-lg border border-emerald-800 bg-emerald-950/60 px-3 py-2 text-xs text-emerald-200"
                >
                  {discordNotice}
                </p>
              )}
            </div>

            {error && (
              <div className="rounded-lg border border-red-800 bg-red-950/60 px-3 py-2 text-sm text-red-200">
                {error}
              </div>
            )}

            {successMessage && (
              <div className="rounded-lg border border-emerald-800 bg-emerald-950/60 px-3 py-2 text-sm text-emerald-200">
                {successMessage}
              </div>
            )}
          </div>
        </Card>
      </section>

      {confirmDialog}
    </PageShell>
  );
}
