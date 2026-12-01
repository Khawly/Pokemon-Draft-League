/*
 * Generates the bundled trainer-avatar catalogue.
 *
 * Downloads the trainer sprites published at
 * https://play.pokemonshowdown.com/sprites/trainers/ into public/trainers and
 * writes src/data/pokemon-trainers.json with a display name and artist credit
 * for each one. Re-running is safe: existing images are left alone and the JSON
 * is rewritten from whatever the directory currently lists.
 *
 * Usage: node scripts/generate-trainer-avatars.mjs
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const DIRECTORY_URL = "https://play.pokemonshowdown.com/sprites/trainers/";
const IMAGE_BASE_URL = DIRECTORY_URL;
const OUTPUT_DIRECTORY = path.join(process.cwd(), "public", "trainers");
const OUTPUT_JSON = path.join(
  process.cwd(),
  "src",
  "data",
  "pokemon-trainers.json",
);
const CONCURRENCY = 12;

/** Turns a Showdown slug such as "blue-gen1champion" into a readable label. */
function displayName(slug) {
  return slug
    .replace(/([a-zA-Z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-zA-Z])/g, "$1 $2")
    .split("-")
    .map((part) =>
      part
        .trim()
        .replace(/\b\w/g, (letter) => letter.toUpperCase()),
    )
    .filter(Boolean)
    .join(" ");
}

/** Fetches the directory HTML once and extracts every figure entry. */
async function loadEntries() {
  const response = await fetch(DIRECTORY_URL);

  if (!response.ok) {
    throw new Error(`Trainer directory returned HTTP ${response.status}.`);
  }

  const html = await response.text();
  const figurePattern = /<figure id="([^"]+)\.png">([\s\S]*?)<\/figure>/g;
  const entries = new Map();

  for (const match of html.matchAll(figurePattern)) {
    const slug = match[1];

    if (!/^[a-z0-9-]+$/.test(slug)) {
      continue;
    }

    const creditMatch = /<br\s*\/?>\s*by\s+([^<]+)/i.exec(match[2]);
    const credit = creditMatch
      ? creditMatch[1].replace(/\s+/g, " ").trim()
      : null;

    entries.set(slug, {
      slug,
      name: displayName(slug),
      credit,
      url: `/trainers/${slug}.png`,
    });
  }

  return [...entries.values()].sort((left, right) =>
    left.name.localeCompare(right.name) || left.slug.localeCompare(right.slug),
  );
}

/** Downloads one image, skipping the write when the file already exists. */
async function downloadSprite(entry) {
  const filePath = path.join(
    process.cwd(),
    "public",
    "trainers",
    `${entry.slug}.png`,
  );

  try {
    await readFile(filePath);
    return true;
  } catch {
    // Missing file, download it below.
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(`${IMAGE_BASE_URL}${entry.slug}.png`);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      await writeFile(filePath, buffer);
      return true;
    } catch (error) {
      if (attempt === 1) {
        console.warn(
          `  skipped ${entry.slug}.png: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return false;
      }
    }
  }

  return false;
}

/** Runs the downloads with a small fixed concurrency limit. */
async function downloadAll(entries) {
  const downloaded = [];
  let index = 0;

  async function worker() {
    while (index < entries.length) {
      const entry = entries[index];
      index += 1;

      if (await downloadSprite(entry)) {
        downloaded.push(entry);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, entries.length) }, () =>
      worker(),
    ),
  );

  return downloaded.sort((left, right) =>
    left.name.localeCompare(right.name) || left.slug.localeCompare(right.slug),
  );
}

const entries = await loadEntries();
console.log(`Found ${entries.length} trainer sprites.`);
await mkdir(OUTPUT_DIRECTORY, { recursive: true });

const downloaded = await downloadAll(entries);
await writeFile(OUTPUT_JSON, `${JSON.stringify(downloaded, null, 2)}\n`);

console.log(
  `Wrote ${downloaded.length} trainer avatars to ${path.relative(
    process.cwd(),
    OUTPUT_JSON,
  )}.`,
);
