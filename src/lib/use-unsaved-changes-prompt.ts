/*
 * Shared "leave without saving?" protection for settings pages.
 *
 * Registers the page with the app-wide unsaved-changes registry so the top
 * navigation, the league/season selectors, and any in-page button can ask
 * before discarding edits, and installs the browser's own beforeunload warning
 * for reloads and tab closes. The page still owns its confirmation dialog; this
 * hook only wires the reason and the checks.
 */
"use client";

import { useCallback, useEffect } from "react";

import type { UseConfirmResult } from "@/components/confirm-dialog";
import {
  clearUnsavedChangesGuard,
  createUnsavedChangesGuard,
  registerUnsavedChangesGuard,
} from "@/lib/unsaved-changes";

/** What the discarding confirmation says. */
export interface UnsavedChangesPromptOptions {
  /** Whether the page currently has unsaved edits. */
  isDirty: boolean;
  /** The page's `confirm` helper from `useConfirm`. */
  confirm: UseConfirmResult["confirm"];
  /** One-line description of what is discarded, e.g. "Your unsaved league settings changes are discarded." */
  detail: string;
}

/**
 * Guards navigation while a settings form has unsaved changes.
 *
 * @param options - {@link UnsavedChangesPromptOptions}
 * @returns An async check for in-page navigation: true when leaving is allowed,
 *   false when the member cancels. It is a no-op when the form is clean.
 */
export function useUnsavedChangesPrompt({
  isDirty,
  confirm,
  detail,
}: UnsavedChangesPromptOptions): () => Promise<boolean> {
  const ask = useCallback(
    () =>
      confirm({
        title: "Leave without saving?",
        detail,
        confirmLabel: "Discard changes",
        tone: "danger",
      }),
    [confirm, detail],
  );

  useEffect(() => {
    if (!isDirty) {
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
  }, [isDirty]);

  useEffect(() => {
    registerUnsavedChangesGuard(createUnsavedChangesGuard(isDirty, ask));

    return clearUnsavedChangesGuard;
  }, [isDirty, ask]);

  return useCallback(async () => (isDirty ? ask() : true), [isDirty, ask]);
}
