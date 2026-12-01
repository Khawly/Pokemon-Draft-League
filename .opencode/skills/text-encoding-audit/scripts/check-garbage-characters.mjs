/*
 * Scans text files for mojibake and encoding damage.
 *
 * Usage:
 *   node .opencode/skills/text-encoding-audit/scripts/check-garbage-characters.mjs [root]
 *
 * Exit code 1 when a suspicious sequence is found, 0 when the tree is clean.
 * Binary assets and build output are skipped. The skill's own directory is
 * skipped so its examples do not report themselves.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? process.cwd());
const selfDirectory = path.resolve(
  root,
  ".opencode/skills/text-encoding-audit",
);

const SKIP_DIRECTORIES = new Set([
  ".git",
  ".next",
  ".turbo",
  ".vercel",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
]);

const BINARY_EXTENSIONS = new Set([
  ".avif",
  ".bmp",
  ".db",
  ".eot",
  ".gif",
  ".gz",
  ".ico",
  ".jpeg",
  ".jpg",
  ".lockb",
  ".mp3",
  ".mp4",
  ".otf",
  ".pdf",
  ".png",
  ".sqlite",
  ".tar",
  ".ttf",
  ".wasm",
  ".webp",
  ".woff",
  ".woff2",
  ".zip",
]);

/*
 * The sequences are written as escapes so this file does not match itself.
 * They are the common forms produced when UTF-8 bytes are read as CP1252.
 */
const PATTERNS = [
  {
    regex: /\uFFFD/g,
    label: "replacement character (U+FFFD)",
  },
  {
    regex: /\u00C3[\u0080-\u00BF]/g,
    label: "UTF-8 text decoded as CP1252 (Ã…)",
  },
  {
    regex: /\u00C2[\u0080-\u00BF]/g,
    label: "UTF-8 text decoded as CP1252 (Â…)",
  },
  {
    regex: /\u00E2\u20AC/g,
    label: "UTF-8 punctuation decoded as CP1252 (â€…)",
  },
  {
    regex: /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,
    label: "control character",
  },
];

/** Collects every text file under a directory, skipping build and binary data. */
async function collectFiles(directory, files = []) {
  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name)) {
        continue;
      }

      if (
        fullPath === selfDirectory ||
        fullPath.startsWith(`${selfDirectory}${path.sep}`)
      ) {
        continue;
      }

      await collectFiles(fullPath, files);
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    if (BINARY_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      continue;
    }

    files.push(fullPath);
  }

  return files;
}

/** Converts a character offset into a 1-based line and column. */
function lineAndColumn(content, offset) {
  const before = content.slice(0, offset);
  const lines = before.split(/\r?\n/);
  return { line: lines.length, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
}

/** Returns a short single-line excerpt around a match. */
function excerpt(content, offset, length) {
  const start = Math.max(0, offset - 28);
  const end = Math.min(content.length, offset + length + 28);
  return content
    .slice(start, end)
    .replace(/[\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const files = await collectFiles(root);
const findings = [];

for (const file of files) {
  const content = await readFile(file, "utf8");

  if (content.includes("\u0000")) {
    continue;
  }

  for (const { regex, label } of PATTERNS) {
    regex.lastIndex = 0;

    for (const match of content.matchAll(regex)) {
      const offset = match.index ?? 0;
      const position = lineAndColumn(content, offset);

      findings.push({
        file: path.relative(root, file),
        ...position,
        label,
        excerpt: excerpt(content, offset, match[0].length),
      });
    }
  }
}

if (findings.length === 0) {
  console.log(`No garbage characters found in ${files.length} text files.`);
  process.exit(0);
}

for (const finding of findings) {
  console.error(
    `${finding.file}:${finding.line}:${finding.column} [${finding.label}] ${finding.excerpt}`,
  );
}

console.error(`\n${findings.length} suspicious sequence(s) found.`);
process.exit(1);
