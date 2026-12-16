/*
 * Width helpers for settings form fields.
 *
 * Settings forms read better when each input is only as wide as the longest
 * value it accepts. These helpers size inputs in character units and include
 * the standard horizontal padding and border so no accepted character is
 * clipped.
 */
import type { CSSProperties } from "react";

/** Horizontal padding and border of the standard settings input, in rem. */
const STANDARD_INPUT_CHROME_REM = 2;

/** Extra horizontal room taken by native number spinners, in rem. */
const NUMBER_INPUT_SPINNER_REM = 1;

/** Extra horizontal room for the native dropdown arrow, in rem. */
const SELECT_ARROW_REM = 0.75;

/**
 * Builds an inline width that fits a fixed number of characters in a settings
 * input.
 *
 * @param maxCharacters - Longest value the input accepts, in characters.
 * @param extraRem - Additional width beyond padding and border.
 * @returns A style object that sets a viewport-safe input width.
 */
export function fieldWidthStyle(
  maxCharacters: number,
  extraRem = 0,
): CSSProperties {
  return {
    width: `calc(${maxCharacters}ch + ${STANDARD_INPUT_CHROME_REM + extraRem}rem)`,
  };
}

/**
 * Builds the width for a numeric settings input.
 *
 * @param maxDigits - Longest number the input accepts, in digits.
 * @returns A style object with room for the native number spinners.
 */
export function numberFieldWidthStyle(maxDigits: number): CSSProperties {
  return fieldWidthStyle(maxDigits, NUMBER_INPUT_SPINNER_REM);
}

/**
 * Builds the width for a dropdown sized to its longest option label.
 *
 * @param maxCharacters - Longest option label, in characters.
 * @returns A style object with room for the native dropdown arrow.
 */
export function selectWidthStyle(maxCharacters: number): CSSProperties {
  return fieldWidthStyle(maxCharacters, SELECT_ARROW_REM);
}
