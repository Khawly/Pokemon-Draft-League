/*
 * Verifies, decrypts, and optionally restores a backup run.
 *
 * `npm run backup:verify` proves the newest R2 backup still decrypts and that
 * every file matches the checksum in its manifest. Add `--out` to write the
 * plaintext files, or `--drill` to load the data dump into a scratch database
 * and compare row counts with the manifest.
 *
 * Examples:
 *   npm run backup:verify -- --list
 *   npm run backup:verify
 *   npm run backup:verify -- --run 2026-12-03T05-17-00Z --out backups/restore
 *   DRILL_DATABASE_URL=postgresql://... npm run backup:verify -- --drill
 *   npm run backup:verify -- --local backups/local/2026-12-03T05-17-00Z
 */
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  formatBytes,
  loadEnvFiles,
  requireEnv,
} from "./backup/config.mjs";
import { MIN_PASSPHRASE_LENGTH, openFile, sha256Hex } from "./backup/crypto.mjs";
import { createR2Client } from "./backup/r2.mjs";
import { selectRunsToKeep } from "./backup/retention.mjs";

/**
 * Parses flags and their values.
 *
 * @param {string[]} argv Arguments after the script name.
 * @returns {{ list: boolean, drill: boolean, run: string | null, out: string | null, local: string | null }}
 */
function parseArgs(argv) {
  const options = {
    list: false,
    drill: false,
    latest: true,
    run: null,
    out: null,
    local: null,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];

    if (flag === "--list") {
      options.list = true;
    } else if (flag === "--drill") {
      options.drill = true;
    } else if (flag === "--latest") {
      options.latest = true;
    } else if (flag === "--run" || flag === "--out" || flag === "--local") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`${flag} needs a value`);
      }
      options[flag.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }

  return options;
}

/** Groups R2 objects by the run id that owns them. */
function groupByRun(objects, prefix) {
  const groups = new Map();
  const base = `${prefix}/`;

  for (const object of objects) {
    if (!object.key.startsWith(base)) {
      continue;
    }

    const rest = object.key.slice(base.length);
    const separator = rest.indexOf("/");
    if (separator <= 0) {
      continue;
    }

    const runId = rest.slice(0, separator);
    if (!groups.has(runId)) {
      groups.set(runId, []);
    }
    groups.get(runId).push(object);
  }

  return groups;
}

/** Returns the newest run id that has a manifest. */
function newestCompleteRun(groups) {
  return [...groups.entries()]
    .filter(([, objects]) =>
      objects.some((object) => object.key.endsWith("/manifest.json")),
    )
    .map(([runId]) => runId)
    .sort()
    .at(-1);
}

/** Throws when a manifest path would escape the destination directory. */
function assertInside(root, relativePath) {
  const target = path.resolve(root, relativePath);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Refusing to write outside the restore directory: ${relativePath}`);
  }
  return target;
}

/** Runs psql, failing loudly because a partial restore is worse than none. */
function runPsql(args, { capture = false } = {}) {
  const result = spawnSync("psql", args, {
    encoding: "utf8",
    stdio: capture ? "pipe" : "inherit",
  });

  if (result.error) {
    throw new Error(
      `psql is required for --drill but could not be started (${result.error.message}).`,
    );
  }

  if (result.status !== 0) {
    const detail = capture ? (result.stderr ?? "").trim() : "";
    throw new Error(
      `psql failed with exit code ${result.status}.${detail ? `\n${detail}` : ""}`,
    );
  }

  return result.stdout ?? "";
}

const DRILL_RESET_SQL = `
TRUNCATE TABLE storage.objects, storage.buckets CASCADE;
DO $$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT format('TRUNCATE TABLE public.%I CASCADE', tablename) AS statement
    FROM pg_tables
    WHERE schemaname = 'public'
  LOOP
    EXECUTE target.statement;
  END LOOP;
END;
$$;`;

/**
 * Loads the data dump into the drill database and compares row counts.
 *
 * @param {object} options Drill details.
 * @param {string} options.dataPath Path to the decrypted `data.sql`.
 * @param {object | null} options.expected Counts recorded in the manifest.
 */
function runDrill({ dataPath, expected }) {
  const databaseUrl = process.env.DRILL_DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error(
      "DRILL_DATABASE_URL is not set. The drill restores into a throwaway " +
        "database such as `supabase start` and never into production.",
    );
  }

  // Local migrations seed buckets and the type chart, which would collide with
  // the dump's own rows.
  console.log("\nClearing the drill database");
  runPsql(["-v", "ON_ERROR_STOP=1", "-q", "-c", DRILL_RESET_SQL, "-d", databaseUrl]);

  console.log(`\nRestoring data.sql into the drill database`);
  runPsql([
    "-v",
    "ON_ERROR_STOP=1",
    "-q",
    "-f",
    dataPath,
    "-d",
    databaseUrl,
  ]);

  if (!expected) {
    console.warn("Manifest has no row counts; skipped the row comparison.");
    return;
  }

  console.log("Comparing row counts");
  const stdout = runPsql(
    [
      "-t",
      "-A",
      "-f",
      path.join(process.cwd(), "scripts", "backup", "row-counts.sql"),
      "-d",
      databaseUrl,
    ],
    { capture: true },
  );

  const restored = JSON.parse(stdout.trim()).rowCounts ?? {};
  const mismatches = [];

  for (const [table, count] of Object.entries(expected)) {
    const actual = restored[table] ?? 0;
    if (actual !== count) {
      mismatches.push(`${table}: expected ${count}, restored ${actual}`);
    }
  }

  if (mismatches.length > 0) {
    throw new Error(
      `Restored data does not match the backup:\n  ${mismatches.join("\n  ")}`,
    );
  }

  console.log(`  ${Object.keys(expected).length} table(s) match the manifest`);
}

/**
 * Lists, verifies, or restores one backup run.
 */
async function main() {
  const options = parseArgs(process.argv.slice(2));
  loadEnvFiles([".env.local", ".env", ".env.backup.local"]);

  const prefix = (process.env.BACKUP_PREFIX?.trim() || "backups").replace(/\/+$/, "");

  const r2 = options.local
    ? null
    : createR2Client({
        accountId: requireEnv("R2_ACCOUNT_ID"),
        accessKeyId: requireEnv("R2_ACCESS_KEY_ID"),
        secretAccessKey: requireEnv("R2_SECRET_ACCESS_KEY"),
        bucket: requireEnv("R2_BUCKET"),
      });

  const objects = r2 ? await r2.list(`${prefix}/`) : [];
  const groups = r2 ? groupByRun(objects, prefix) : new Map();

  if (options.list) {
    if (!r2) {
      throw new Error("--list reads from R2 and cannot be combined with --local.");
    }

    const completeRuns = [...groups.keys()].filter((runId) =>
      groups.get(runId).some((object) => object.key.endsWith("/manifest.json")),
    );
    const keep = selectRunsToKeep(completeRuns, {
      daily: Number(process.env.BACKUP_KEEP_DAILY ?? 7),
      weekly: Number(process.env.BACKUP_KEEP_WEEKLY ?? 4),
      monthly: Number(process.env.BACKUP_KEEP_MONTHLY ?? 12),
    });

    console.log(`Backups under ${prefix}/`);
    for (const runId of [...completeRuns].sort().reverse()) {
      const files = groups.get(runId);
      const bytes = files.reduce((sum, object) => sum + object.size, 0);
      const created = files.find((object) => object.key.endsWith("/manifest.json"))
        ?.lastModified;
      console.log(
        `  ${runId}  ${created ?? "unknown time"}  ${String(files.length).padStart(2)} objects  ${formatBytes(bytes).padStart(8)}${keep.has(runId) ? "" : "  (due for rotation)"}`,
      );
    }

    if (completeRuns.length === 0) {
      console.log("  none");
    }
    return;
  }

  let runId = options.run;
  let readPayload;

  if (options.local) {
    const root = path.resolve(options.local);
    const manifestBytes = await readFile(path.join(root, "manifest.json"));
    const manifest = JSON.parse(manifestBytes.toString("utf8"));
    readPayload = (storedAs) => readFile(path.join(root, storedAs));
    runId = manifest.runId;

    await verifyRun({ manifest, runId, readPayload, options });
    return;
  }

  runId ??= newestCompleteRun(groups);

  if (!runId) {
    throw new Error(`No backups found under ${prefix}/. Run npm run backup:remote first.`);
  }

  if (!groups.has(runId)) {
    throw new Error(`Run ${runId} does not exist under ${prefix}/.`);
  }

  const manifestKey = `${prefix}/${runId}/manifest.json`;
  if (!groups.get(runId).some((object) => object.key === manifestKey)) {
    throw new Error(`Run ${runId} has no manifest; it never finished uploading.`);
  }

  const manifest = JSON.parse((await r2.get(manifestKey)).toString("utf8"));
  readPayload = (storedAs) => r2.get(`${prefix}/${runId}/${storedAs}`);

  await verifyRun({ manifest, runId, readPayload, options });
}

/**
 * Decrypts every file in a run, checks it against the manifest, and optionally
 * writes or drills it.
 */
async function verifyRun({ manifest, runId, readPayload, options }) {
  const passphrase = requireEnv("BACKUP_PASSPHRASE", {
    minLength: MIN_PASSPHRASE_LENGTH,
  });

  if (manifest.runId !== runId) {
    throw new Error(`Manifest belongs to ${manifest.runId}, not ${runId}.`);
  }

  console.log(`Verifying run ${runId}`);
  console.log(
    `  created ${manifest.createdAt} from project ${manifest.projectRef} (${manifest.gitCommit ?? "unknown commit"})`,
  );

  let plaintextBytes = 0;
  const decrypted = new Map();

  for (const file of manifest.files) {
    const payload = await readPayload(file.storedAs);
    const plain = openFile(payload, passphrase);

    if (plain.length !== file.bytes) {
      throw new Error(
        `${file.path}: expected ${file.bytes} bytes, got ${plain.length}.`,
      );
    }

    if (sha256Hex(plain) !== file.sha256) {
      throw new Error(`${file.path}: checksum does not match the manifest.`);
    }

    decrypted.set(file.path, plain);
    plaintextBytes += plain.length;
  }

  console.log(
    `  ${manifest.files.length} file(s) decrypted and verified, ${formatBytes(plaintextBytes)}`,
  );
  console.log(
    `  database ${manifest.database?.bytes ? formatBytes(manifest.database.bytes) : "unknown"}, ` +
      `storage ${manifest.storage?.objects ?? 0} object(s)`,
  );

  let writeRoot = options.out ? path.resolve(options.out) : null;
  let temporaryRoot = null;

  if (!writeRoot && options.drill) {
    temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "pdl-restore-"));
    writeRoot = temporaryRoot;
  }

  try {
    if (writeRoot) {
      for (const file of manifest.files) {
        const target = assertInside(writeRoot, file.path);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, decrypted.get(file.path));
      }

      console.log(`\nWrote plaintext backup to ${writeRoot}`);
      console.log("  This directory contains user data. Delete it after the restore.");
    }

    if (options.drill) {
      const dataPath = assertInside(writeRoot, "data.sql");
      runDrill({ dataPath, expected: manifest.database?.rowCounts ?? null });
      console.log("\nRestore drill passed.");
    }
  } finally {
    if (temporaryRoot) {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(`\nVerification failed: ${error.message}`);
  process.exitCode = 1;
});
