/*
 * Random bundled sprite picker for scripted members.
 *
 * The app stores a bundled sprite's local path in `profiles.avatar_url`, the
 * same column an uploaded picture uses, so a bot can be given a trainer or
 * Pokemon sprite without touching any other table. Both sprite directories are
 * read from `public/` so the picks always match what the avatar picker offers.
 */

import { randomInt } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";

/**
 * Lists every bundled avatar path under `public/sprites` and `public/trainers`.
 *
 * @returns Local avatar URLs such as `/sprites/25.png` and `/trainers/red.png`.
 * @throws When neither directory contains any PNG files.
 */
export async function loadAvatarPool() {
  const avatars = [];

  for (const [directory, prefix] of [
    ["sprites", "/sprites/"],
    ["trainers", "/trainers/"],
  ]) {
    const entries = await readdir(path.join(process.cwd(), "public", directory), {
      withFileTypes: true,
    });

    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".png")) {
        avatars.push(`${prefix}${entry.name}`);
      }
    }
  }

  if (avatars.length === 0) {
    throw new Error(
      "No bundled sprites found under public/sprites or public/trainers.",
    );
  }

  return avatars;
}

/**
 * Picks one avatar path at random, preferring one that is not already in use.
 *
 * @param pool - The paths from {@link loadAvatarPool}.
 * @param exclude - Avatars already assigned to other members.
 * @returns A randomly chosen local avatar path.
 */
export function pickAvatar(pool, exclude = new Set()) {
  const available = pool.filter((url) => !exclude.has(url));

  // Falling back to the full pool keeps the picker working once every sprite is
  // taken, which is preferable to failing a seed for a cosmetic clash.
  const source = available.length > 0 ? available : pool;

  return source[randomInt(source.length)];
}
