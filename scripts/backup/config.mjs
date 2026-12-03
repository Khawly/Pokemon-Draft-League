/*
 * Shared configuration and process helpers for the backup scripts.
 *
 * The scripts run outside Next.js, so they read `.env.local` themselves, locate
 * the Supabase CLI from `node_modules`, and print sizes in a consistent format.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Loads KEY=VALUE pairs from dotenv files without overriding real environment
 * variables, so CI secrets always win over a checked-out file.
 *
 * @param {string[]} [files] Candidate files, first one to define a key wins.
 */
export function loadEnvFiles(files = [".env.local", ".env"]) {
  for (const file of files) {
    const fullPath = path.join(process.cwd(), file);
    if (!existsSync(fullPath)) {
      continue;
    }

    for (const line of readFileSync(fullPath, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }

      const separator = trimmed.indexOf("=");
      if (separator <= 0) {
        continue;
      }

      const key = trimmed.slice(0, separator).trim();
      if (process.env[key] !== undefined) {
        continue;
      }

      let value = trimmed.slice(separator + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }

      process.env[key] = value;
    }
  }
}

/**
 * Reads a required environment variable.
 *
 * @param {string} name Variable name.
 * @param {{ minLength?: number }} [options] Extra validation.
 * @returns {string} The trimmed value.
 */
export function requireEnv(name, { minLength = 0 } = {}) {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`${name} is not set. See docs/backups.md for the setup.`);
  }

  if (value.length < minLength) {
    throw new Error(`${name} must be at least ${minLength} characters long.`);
  }

  return value;
}

/**
 * Resolves the project URL used for the Storage REST API.
 *
 * @returns {string} Base URL without a trailing slash.
 */
export function resolveSupabaseUrl() {
  const value =
    process.env.SUPABASE_URL?.trim() ??
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();

  if (!value) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_URL is not set. See docs/backups.md for the setup.",
    );
  }

  return value.replace(/\/+$/, "");
}

/**
 * Finds the production project ref.
 *
 * `SUPABASE_PROJECT_REF` wins so CI can target a project without linking first;
 * otherwise the CLI's `supabase/.temp/project-ref` file is used locally.
 *
 * @returns {string | null} Project ref, or null when the project is unknown.
 */
export function readProjectRef() {
  const fromEnv = process.env.SUPABASE_PROJECT_REF?.trim();
  if (fromEnv) {
    return fromEnv;
  }

  const refFile = path.join(process.cwd(), "supabase", ".temp", "project-ref");

  if (existsSync(refFile)) {
    return readFileSync(refFile, "utf8").trim() || null;
  }

  return null;
}

/**
 * Runs the Supabase CLI with this Node binary, which avoids the `npx`
 * shell-quoting problems on Windows.
 *
 * @param {string[]} args CLI arguments.
 * @param {{ capture?: boolean }} [options] Capture stdout instead of inheriting.
 * @returns {{ stdout: string, stderr: string }}
 */
export function runSupabase(args, { capture = false } = {}) {
  const cliPath = path.join(
    process.cwd(),
    "node_modules",
    "supabase",
    "dist",
    "supabase.js",
  );

  if (!existsSync(cliPath)) {
    throw new Error("Supabase CLI is missing. Run `npm install` first.");
  }

  const result = spawnSync(process.execPath, [cliPath, ...args], {
    encoding: "utf8",
    stdio: capture ? "pipe" : "inherit",
    env: process.env,
  });

  if (result.status !== 0) {
    const detail = capture ? (result.stderr ?? "").trim() : "";
    throw new Error(
      `supabase ${args.join(" ")} failed with exit code ${result.status}.${detail ? `\n${detail}` : ""}`,
    );
  }

  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/**
 * Parses the JSON document `supabase db query --output json` prints.
 *
 * The CLI writes status lines such as "Initialising login role..." to stdout
 * when it has no terminal, so the document is not necessarily the whole stream.
 * This returns the first complete JSON object and ignores anything around it.
 *
 * @param {string} stdout Raw command output.
 * @returns {any} Parsed value.
 */
export function parseSupabaseJson(stdout) {
  const text = stdout.trim();

  try {
    return JSON.parse(text);
  } catch {
    // Fall through to extracting the first complete object.
  }

  const start = text.indexOf("{");
  if (start === -1) {
    throw new Error("database query did not return JSON");
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < text.length; index += 1) {
    const character = text[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }

    if (character === '"') {
      inString = true;
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return JSON.parse(text.slice(start, index + 1));
      }
    }
  }

  throw new Error("database query returned an incomplete JSON document");
}

/**
 * Returns the commit being backed up, for the manifest.
 *
 * @returns {string | null} Full SHA, or null outside a git checkout.
 */
export function readGitCommit() {
  if (process.env.GIT_COMMIT) {
    return process.env.GIT_COMMIT.slice(0, 40);
  }

  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
    stdio: "pipe",
  });

  return result.status === 0 ? (result.stdout ?? "").trim() || null : null;
}

/**
 * Formats a byte count for logs.
 *
 * @param {number} bytes Size in bytes.
 * @returns {string} Human readable size such as `1.4 MB`.
 */
export function formatBytes(bytes) {
  const units = ["B", "kB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;

  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }

  return `${value >= 100 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}
