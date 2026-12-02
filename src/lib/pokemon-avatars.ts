/*
 * Searchable Pokemon and trainer sprite avatars for member profiles.
 *
 * Members can use any bundled Pokemon sprite or trainer sprite as their avatar.
 * The sprite's local path is stored in the same `avatar_url` column every avatar
 * surface reads, so pages show the sprite without a schema change. This module
 * builds the search indexes once and recognises a bundled path when one needs
 * validating.
 */

import formsJson from "@/data/pokemon-forms.json";
import pokemonJson from "@/data/pokemon.json";
import trainersJson from "@/data/pokemon-trainers.json";
import type { PokemonDataEntry, PokemonFormEntry } from "@/lib/pokeapi";

/*
 * The picker needs only names, slugs, and dex/sprite ids. Importing the raw
 * data files directly keeps the much larger details and abilities datasets out
 * of the settings page bundle; the type-only import from pokeapi is erased at
 * compile time and pulls in no runtime module.
 */
const POKEMON_AVATAR_DATA = pokemonJson as PokemonDataEntry[];
const FORM_AVATAR_DATA = formsJson as PokemonFormEntry[];

/**
 * Local sprite path for an avatar option.
 *
 * @param spriteId - The sprite id.
 * @returns The bundled sprite URL.
 */
function spriteUrl(spriteId: number): string {
  return `/sprites/${spriteId}.png`;
}

/** One selectable Pokemon sprite in the avatar picker. */
export interface PokemonAvatarOption {
  /** Sprite id used to build the local sprite path. */
  spriteId: number;
  /** Display name, e.g. "Pikachu" or "Mega Venusaur". */
  name: string;
  /** National Pokedex number, also matched when a member types a number. */
  dexNumber: number;
  /** Local sprite path, stored as the profile's avatar URL. */
  url: string;
}

/**
 * How many matches the picker renders at once.
 *
 * The full national dex plus alternate forms is over a thousand sprites, so the
 * grid is capped rather than dumping every image into the page.
 */
export const MAX_POKEMON_AVATAR_RESULTS = 36;

/** One selectable trainer sprite in the avatar picker. */
export interface TrainerAvatarOption {
  /** Showdown slug, e.g. "blue-gen1champion". */
  slug: string;
  /** Display name, e.g. "Blue Gen 1 Champion". */
  name: string;
  /** Artist credit from the sprite index, when one was supplied. */
  credit: string | null;
  /** Local sprite path, stored as the profile's avatar URL. */
  url: string;
}

/**
 * How many trainer matches the picker renders at once.
 *
 * The trainer index is over a thousand entries, so the grid is capped like the
 * Pokemon one and members narrow it with the search box.
 */
export const MAX_TRAINER_AVATAR_RESULTS = 36;

/** An avatar option plus the pre-normalized text its search matches against. */
type IndexedOption = PokemonAvatarOption & { searchText: string };

/** A trainer option plus the pre-normalized text its search matches against. */
type IndexedTrainerOption = TrainerAvatarOption & { searchText: string };

/**
 * Normalizes a name or query so punctuation, accents, and spacing cannot stop a
 * reasonable search from matching: "flabebe" finds "Flabébé", and "mega venusaur"
 * finds "Mega Venusaur" or its slug.
 *
 * @param value - The text to normalize.
 * @returns Lowercase letters and digits only.
 */
function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/** Every selectable sprite, ordered by dex number with base species before forms. */
const POKEMON_AVATAR_OPTIONS: IndexedOption[] = [
  ...POKEMON_AVATAR_DATA.map((entry) => ({
    spriteId: entry.dexNumber,
    name: entry.name,
    dexNumber: entry.dexNumber,
    url: spriteUrl(entry.dexNumber),
    searchText: normalizeSearch(`${entry.name} ${entry.slug}`),
  })),
  ...FORM_AVATAR_DATA.map((form) => ({
    spriteId: form.spriteId,
    name: form.name,
    dexNumber: form.dexNumber,
    url: spriteUrl(form.spriteId),
    searchText: normalizeSearch(`${form.name} ${form.slug}`),
  })),
].sort(
  (left, right) =>
    left.dexNumber - right.dexNumber || left.spriteId - right.spriteId,
);

/** Every bundled trainer sprite, ordered by display name. */
const TRAINER_AVATAR_OPTIONS: IndexedTrainerOption[] = (
  trainersJson as TrainerAvatarOption[]
)
  .map((trainer) => ({
    ...trainer,
    searchText: normalizeSearch(
      `${trainer.name} ${trainer.slug} ${trainer.credit ?? ""}`,
    ),
  }))
  .sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      left.slug.localeCompare(right.slug),
  );

/**
 * Searches the bundled sprites by name, slug, or exact dex number.
 *
 * An empty query returns the start of the dex so the picker still offers a
 * browsable starting point instead of an empty grid.
 *
 * @param query - What the member typed into the search box.
 * @param limit - Maximum number of options to return.
 * @returns Matching avatar options, in dex order.
 */
export function searchPokemonAvatars(
  query: string,
  limit: number = MAX_POKEMON_AVATAR_RESULTS,
): PokemonAvatarOption[] {
  const normalized = normalizeSearch(query);
  const matches = normalized
    ? POKEMON_AVATAR_OPTIONS.filter(
        (option) =>
          option.searchText.includes(normalized) ||
          String(option.dexNumber) === normalized,
      )
    : POKEMON_AVATAR_OPTIONS;

  return matches.slice(0, Math.max(0, limit)).map((option) => ({
    spriteId: option.spriteId,
    name: option.name,
    dexNumber: option.dexNumber,
    url: option.url,
  }));
}

/**
 * Searches the bundled trainer sprites by name, slug, or artist credit.
 *
 * An empty query returns the start of the alphabetical list so the picker still
 * offers a browsable starting point.
 *
 * @param query - What the member typed into the search box.
 * @param limit - Maximum number of options to return.
 * @returns Matching trainer options, in display-name order.
 */
export function searchTrainerAvatars(
  query: string,
  limit: number = MAX_TRAINER_AVATAR_RESULTS,
): TrainerAvatarOption[] {
  const normalized = normalizeSearch(query);
  const matches = normalized
    ? TRAINER_AVATAR_OPTIONS.filter((option) =>
        option.searchText.includes(normalized),
      )
    : TRAINER_AVATAR_OPTIONS;

  return matches.slice(0, Math.max(0, limit)).map((option) => ({
    slug: option.slug,
    name: option.name,
    credit: option.credit,
    url: option.url,
  }));
}

/**
 * Reports whether a profile avatar URL points at a bundled sprite.
 *
 * A bundled Pokemon or trainer sprite has no object in the avatars storage
 * bucket, so callers can tell it apart from an uploaded avatar.
 *
 * @param avatarUrl - The profile's stored avatar URL, if any.
 * @returns True when the URL is one of the local bundled sprite paths.
 */
export function isPokemonSpriteAvatarUrl(
  avatarUrl: string | null | undefined,
): boolean {
  return (
    typeof avatarUrl === "string" &&
    (/^\/sprites\/\d+\.png$/.test(avatarUrl) ||
      /^\/trainers\/[a-z0-9-]+\.png$/.test(avatarUrl))
  );
}
