/*
 * Keeps emoji out of every text field in the app.
 *
 * The guard listens at the document level instead of on individual fields so
 * dialogs, dynamically rendered forms, and future pages are covered without
 * each input opting in. Typed, pasted, dropped, and IME-committed text keeps
 * its ordinary characters; only the emoji are removed.
 */
"use client";

import { useEffect } from "react";

import { stripEmojis } from "@/lib/emoji";

/**
 * Input types that accept free-form text a user could paste an emoji into.
 * Passwords are excluded so an existing password containing an emoji can
 * still be entered at sign-in.
 */
const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "url", "tel"]);

type TextField = HTMLInputElement | HTMLTextAreaElement;

/** Returns the text field behind an event target, or null for anything else. */
function getTextField(target: EventTarget | null): TextField | null {
  if (target instanceof HTMLTextAreaElement) {
    return target;
  }

  if (target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type)) {
    return target;
  }

  return null;
}

/**
 * Reads the text a `beforeinput` event is about to insert.
 *
 * Typing and IME commits expose it as `data`; paste and drop expose it through
 * the data transfer instead.
 */
function getInsertedText(event: InputEvent): string {
  return event.data ?? event.dataTransfer?.getData("text/plain") ?? "";
}

/**
 * Writes a field value and notifies React with a synthetic input event.
 *
 * React caches the last value through an instance `value` setter. Going
 * through the prototype setter bypasses that cache so the dispatched event
 * registers as a real change and the controlled state updates.
 */
function writeFieldValue(
  field: TextField,
  value: string,
  caret: number | null,
): void {
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;

  if (setter) {
    setter.call(field, value);
  } else {
    field.value = value;
  }

  if (caret !== null) {
    field.setSelectionRange(caret, caret);
  }

  field.dispatchEvent(
    new InputEvent("input", { bubbles: true, composed: true }),
  );
}

/**
 * Replaces a field's value with its emoji-free form, keeping the caret on the
 * same character when the field supports a selection.
 */
function cleanField(field: TextField): void {
  const raw = field.value;
  const cleaned = stripEmojis(raw);

  if (cleaned === raw) {
    return;
  }

  const caret = field.selectionStart;
  const cleanedCaret =
    caret === null ? null : stripEmojis(raw.slice(0, caret)).length;

  writeFieldValue(field, cleaned, cleanedCaret);
}

/**
 * Blocks emoji insertion in every text input and textarea.
 *
 * @returns Nothing; the component renders no markup.
 */
export function EmojiInputGuard() {
  useEffect(() => {
    function handleBeforeInput(event: Event): void {
      if (!(event instanceof InputEvent)) return;
      if (!event.cancelable || event.isComposing) return;

      const field = getTextField(event.target);
      if (!field) return;

      /*
       * Email inputs expose no selection, so the browser's own insertion is
       * left alone and the input listener cleans it afterwards.
       */
      const start = field.selectionStart;
      const end = field.selectionEnd;
      if (start === null || end === null) return;

      const inserted = getInsertedText(event);
      const cleaned = stripEmojis(inserted);
      if (cleaned === inserted) return;

      event.preventDefault();

      if (!cleaned) return;

      const next =
        field.value.slice(0, start) + cleaned + field.value.slice(end);
      writeFieldValue(field, next, start + cleaned.length);
    }

    function handleInput(event: Event): void {
      if (event instanceof InputEvent && event.isComposing) return;

      const field = getTextField(event.target);
      if (field) {
        cleanField(field);
      }
    }

    function handleCompositionEnd(event: Event): void {
      const field = getTextField(event.target);
      if (field) {
        cleanField(field);
      }
    }

    document.addEventListener("beforeinput", handleBeforeInput, true);
    document.addEventListener("input", handleInput, true);
    document.addEventListener("compositionend", handleCompositionEnd, true);

    return () => {
      document.removeEventListener("beforeinput", handleBeforeInput, true);
      document.removeEventListener("input", handleInput, true);
      document.removeEventListener(
        "compositionend",
        handleCompositionEnd,
        true,
      );
    };
  }, []);

  return null;
}
