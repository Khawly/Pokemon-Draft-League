/*
 * Unit tests for the emoji helpers.
 *
 * The input guard relies on the strip keeping ordinary characters while
 * removing every emoji form: single glyphs, skin tones, flags, keycaps, and
 * zero-width joined sequences.
 */
import { describe, expect, it } from "vitest";

import { stripEmojis } from "@/lib/emoji";

describe("stripEmojis", () => {
  it("removes a single emoji and keeps the words around it", () => {
    expect(stripEmojis("Pikachu \u{1F600}!")).toBe("Pikachu !");
  });

  it("removes skin tone modifiers with their base", () => {
    expect(stripEmojis("wave \u{1F44B}\u{1F3FD}")).toBe("wave ");
  });

  it("removes flags made of regional indicators", () => {
    expect(stripEmojis("team \u{1F1FA}\u{1F1F8}")).toBe("team ");
  });

  it("removes keycap sequences whole", () => {
    expect(stripEmojis("rank 1\uFE0F\u20E3")).toBe("rank ");
  });

  it("removes zero-width joined sequences", () => {
    expect(
      stripEmojis(
        "family \u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}",
      ),
    ).toBe("family ");
  });

  it("removes tag-encoded flag sequences", () => {
    expect(
      stripEmojis(
        "flag \u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}",
      ),
    ).toBe("flag ");
  });

  it("removes pictographs that some platforms render as text", () => {
    expect(stripEmojis("love \u2764")).toBe("love ");
  });

  it("keeps accented letters", () => {
    expect(stripEmojis("Pok\u00E9mon")).toBe("Pok\u00E9mon");
  });

  it("keeps text symbols that are not presented as emoji", () => {
    expect(stripEmojis("Rocket \u00A9 \u00AE \u2122")).toBe(
      "Rocket \u00A9 \u00AE \u2122",
    );
  });

  it("removes a text symbol when a variation selector asks for the emoji glyph", () => {
    expect(stripEmojis("Rocket \u00A9\uFE0F")).toBe("Rocket ");
  });

  it("keeps digits, letters, and punctuation", () => {
    expect(stripEmojis("A1 b2 #3 *4 - _ (x)")).toBe("A1 b2 #3 *4 - _ (x)");
  });

  it("leaves a value with no emoji untouched", () => {
    expect(stripEmojis("Team Rocket")).toBe("Team Rocket");
  });
});
