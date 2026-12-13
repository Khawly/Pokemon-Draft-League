/*
 * Emoji detection helpers for text fields.
 *
 * The global input guard strips emoji from anything typed, pasted, or dropped
 * into a text field. Ordinary characters next to an emoji are kept, and text
 * symbols such as (c) and (tm) stay usable so team and member names are not
 * mangled.
 */

/**
 * Emoji characters and the invisible code points that join multi-part emoji.
 *
 * Keycap sequences are matched whole so the base digit does not survive.
 * Pictographs eat a following variation selector, but a bare pictograph is
 * still matched so hearts and stars are removed even when a platform renders
 * them as text.
 */
const EMOJI_SEQUENCE =
  /(?:[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}\uFE0F?|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\u200D\uFE0F\u20E3\u{E0020}-\u{E007F}])/gu;

/**
 * Symbols that render as text by default and have a legitimate non-emoji use.
 * They are only removed when a variation selector asks for the emoji glyph.
 */
const TEXT_SYMBOLS = new Set([
  "\u00A9",
  "\u00AE",
  "\u2122",
  "\u203C",
  "\u2049",
  "\u2194",
  "\u2195",
  "\u21A9",
  "\u21AA",
]);

/**
 * Removes every emoji from a value without disturbing the surrounding text.
 *
 * @param value - Raw text from an input, textarea, paste, or drop.
 * @returns The value with emoji characters and sequences removed.
 */
export function stripEmojis(value: string): string {
  return value.replace(EMOJI_SEQUENCE, (match) =>
    TEXT_SYMBOLS.has(match) ? match : "",
  );
}
