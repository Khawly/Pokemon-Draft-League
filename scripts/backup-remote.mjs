/*
 * Off-site backup of the production Supabase project.
 *
 * Supabase's free plan keeps no backups, so this script is the whole safety
 * net: it dumps the schema and data with `supabase db dump`, downloads every
 * Storage object, seals each file with AES-256-GCM, and uploads the result to
 * Cloudflare R2. Retention and a storage budget are enforced here so a run can
 * never leave the R2 free plan.
 *
 * Run `npm run backup:remote`, or `npm run backup:remote -- --dry-run` to build
 * and encrypt a backup under `backups/local/` without touching R2.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  formatBytes,
  loadEnvFiles,
  parseSupabaseJson,
  readGitCommit,
  readProjectRef,
  redactSecrets,
  requireEnv,
  resolveSupabaseUrl,
  runSupabase,
} from "./backup/config.mjs";
import { ENCRYPTION_INFO, MIN_PASSPHRASE_LENGTH, sealFile, sha256Hex } from "./backup/crypto.mjs";
import { createR2Client, R2_FREE_TIER } from "./backup/r2.mjs";
import { formatRunId, parseRunId, selectRunsToKeep } from "./backup/retention.mjs";

const BUDGET = {
  // Twenty percent of the 10 GB free allowance, leaving room for a mistake.
  totalBytes: Number(process.env.BACKUP_MAX_TOTAL_BYTES ?? 2 * 1024 ** 3),
  // A single run this large means something is wrong with the dump.
  runBytes: Number(process.env.BACKUP_MAX_RUN_BYTES ?? 256 * 1024 ** 2),
  storageObjects: Number(process.env.BACKUP_MAX_STORAGE_OBJECTS ?? 2000),
};

const RETENTION = {
  daily: Number(process.env.BACKUP_KEEP_DAILY ?? 7),
  weekly: Number(process.env.BACKUP_KEEP_WEEKLY ?? 4),
  monthly: Number(process.env.BACKUP_KEEP_MONTHLY ?? 12),
};

const INCOMPLETE_RUN_GRACE_MS = 6 * 60 * 60 * 1000;

/**
 * Parses the flags this script accepts.
 *
 * @param {string[]} argv Arguments after the script name.
 * @returns {{ dryRun: boolean, prune: boolean, keepWork: boolean }}
 */
function parseArgs(argv) {
  const flags = new Set(argv);

  for (const flag of flags) {
    if (!["--dry-run", "--no-prune", "--keep-work"].includes(flag)) {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }

  return {
    dryRun: flags.has("--dry-run"),
    prune: !flags.has("--no-prune"),
    keepWork: flags.has("--keep-work"),
  };
}

/** Lists every file under a directory as forward-slash relative paths. */
async function collectFiles(root) {
  const files = [];

  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        files.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  }

  await walk(root);
  return files.sort();
}

/**
 * Restricts a relative path to characters that are safe in an S3 key.
 *
 * Keys are echoed back inside XML by ListObjects, so keeping them to
 * `[A-Za-z0-9._-]` removes a whole class of escaping bugs.
 *
 * @param {string} relativePath Path inside the backup run.
 * @returns {string} Sanitized key path.
 */
function toSafeKeyPath(relativePath) {
  return relativePath
    .split("/")
    .map((segment) => segment.replace(/[^A-Za-z0-9._-]/g, "_"))
    .join("/");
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

/**
 * Downloads every Storage object into the working directory.
 *
 * @param {object} options Source details.
 * @param {string} options.workDir Destination root.
 * @param {string} options.supabaseUrl Project URL.
 * @param {string} options.secretKey Service role key.
 * @param {Array<{ bucket: string, name: string, bytes: number }>} options.objects
 *   Inventory from `storage-inventory.sql`.
 * @returns {Promise<{ buckets: string[], bytes: number, count: number }>}
 */
async function downloadStorageObjects({
  workDir,
  supabaseUrl,
  secretKey,
  objects,
}) {
  if (objects.length > BUDGET.storageObjects) {
    throw new Error(
      `Storage has ${objects.length} objects, above the ${BUDGET.storageObjects} limit. ` +
        "Raise BACKUP_MAX_STORAGE_OBJECTS or back up Storage separately.",
    );
  }

  const buckets = new Set();
  let bytes = 0;

  for (const object of objects) {
    if (object.name.split("/").includes("..")) {
      throw new Error(`Refusing to store a Storage object with a traversal path: ${object.name}`);
    }

    const target = path.join(workDir, "storage", object.bucket, ...object.name.split("/"));
    await mkdir(path.dirname(target), { recursive: true });

    // The Storage REST API returns the file itself when called with the service
    // role key, which works for private buckets as well as public ones.
    const objectUrl = [
      supabaseUrl,
      "storage",
      "v1",
      "object",
      encodeURIComponent(object.bucket),
      object.name.split("/").map(encodeURIComponent).join("/"),
    ].join("/");

    const response = await fetch(objectUrl, {
      headers: {
        apikey: secretKey,
        authorization: `Bearer ${secretKey}`,
      },
    });

    if (!response.ok) {
      throw new Error(
        `Could not download Storage object ${object.bucket}/${object.name} (${response.status}).`,
      );
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    await writeFile(target, buffer);

    buckets.add(object.bucket);
    bytes += buffer.length;
  }

  return { buckets: [...buckets].sort(), bytes, count: objects.length };
}

/**
 * Runs one SQL file against the remote project and returns its result rows.
 *
 * @param {string} remote `--remote=<ref>` argument.
 * @param {string} fileName SQL file under `scripts/backup`.
 * @returns {Array<any>} Rows returned by the query.
 */
function queryRemote(remote, fileName) {
  const sqlPath = path.join(process.cwd(), "scripts", "backup", fileName);
  const { stdout } = runSupabase(
    ["db", "query", remote, "--read-only", "--file", sqlPath, "--output", "json"],
    { capture: true },
  );

  let document;
  try {
    document = parseSupabaseJson(stdout);
  } catch (error) {
    throw new Error(`${fileName}: ${error.message}. CLI output: ${previewOutput(stdout)}`);
  }

  const rows = Array.isArray(document) ? document : document.rows;

  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`${fileName}: query returned no rows. CLI output: ${previewOutput(stdout)}`);
  }

  return rows;
}

/** Flattens CLI output into a short single line for error messages. */
function previewOutput(stdout) {
  const text = redactSecrets(stdout).replace(/\s+/g, " ").trim();
  return text.length > 600 ? `${text.slice(0, 600)}...` : text || "(empty)";
}

/** Reads the row counts and size recorded in the manifest. */
function readDatabaseStats(remote) {
  // The restore drill compares against these counts, so a backup without them
  // cannot be verified later.
  return queryRemote(remote, "row-counts.sql")[0].result ?? null;
}

/** Reads the Storage object inventory from Postgres. */
function readStorageInventory(remote) {
  // An empty inventory would silently produce a backup without avatars, so a
  // missing result row is an error rather than an empty list.
  return queryRemote(remote, "storage-inventory.sql")[0].objects ?? [];
}

/** Returns the installed Supabase CLI version, or null when unavailable. */
function readCliVersion() {
  try {
    const { stdout } = runSupabase(["--version"], { capture: true });
    return /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Throws when the credentials cannot reach the bucket at all. */
async function assertBucketAccess(r2) {
  try {
    await r2.checkAccess();
  } catch (error) {
    throw new Error(
      `Cannot reach the R2 bucket: ${error.message}\n` +
        "Check R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_BUCKET.",
    );
  }
}

/**
 * Builds the `--remote` target used by every Supabase CLI database command.
 *
 * The direct database host is IPv6-only, and GitHub-hosted runners have no
 * IPv6, so CI must go through the IPv4 session pooler. That needs the database
 * password; without it the command falls back to the project ref, which still
 * works from a machine with IPv6.
 *
 * @param {string} projectRef Linked project reference.
 * @returns {string} Argument for the CLI.
 */
function buildRemoteTarget(projectRef) {
  const password = process.env.SUPABASE_DB_PASSWORD?.trim();
  const poolerHost = process.env.SUPABASE_POOLER_HOST?.trim();

  if (!password || !poolerHost) {
    return `--remote=${projectRef}`;
  }

  const user = encodeURIComponent(`postgres.${projectRef}`);
  const secret = encodeURIComponent(password);
  return `--remote=postgresql://${user}:${secret}@${poolerHost}:5432/postgres`;
}

/**
 * Builds, seals, uploads, and rotates one backup run.
 */
async function main() {
  const options = parseArgs(process.argv.slice(2));
  loadEnvFiles([".env.local", ".env", ".env.backup.local"]);

  const supabaseUrl = resolveSupabaseUrl();
  const secretKey = requireEnv("SUPABASE_SECRET_KEY");
  const passphrase = requireEnv("BACKUP_PASSPHRASE", {
    minLength: MIN_PASSPHRASE_LENGTH,
  });
  const projectRef = readProjectRef();
  const prefix = (process.env.BACKUP_PREFIX?.trim() || "backups").replace(/\/+$/, "");
  const runId = formatRunId();
  const startedAt = Date.now();

  if (!projectRef) {
    throw new Error(
      "No Supabase project ref. Set SUPABASE_PROJECT_REF or run `npm run db:link`.",
    );
  }

  // Passing the ref explicitly means CI never has to `supabase link`. The
  // pooler URL is used when the database password is configured, because the
  // direct host is IPv6-only and the runners are IPv4-only.
  const remote = buildRemoteTarget(projectRef);

  const r2 = options.dryRun
    ? null
    : createR2Client({
        accountId: requireEnv("R2_ACCOUNT_ID"),
        accessKeyId: requireEnv("R2_ACCESS_KEY_ID"),
        secretAccessKey: requireEnv("R2_SECRET_ACCESS_KEY"),
        bucket: requireEnv("R2_BUCKET"),
      });

  const workDir = await mkdtemp(path.join(os.tmpdir(), "pdl-backup-"));
  const sealedDir = path.join(workDir, "sealed");

  try {
    console.log(`Backup run ${runId} for ${projectRef}`);

    if (r2) {
      await assertBucketAccess(r2);
    }

    console.log("  dumping schema and data");
    runSupabase([
      "db",
      "dump",
      remote,
      "--file",
      path.join(workDir, "schema.sql"),
    ]);
    runSupabase([
      "db",
      "dump",
      remote,
      "--data-only",
      "--file",
      path.join(workDir, "data.sql"),
    ]);

    const database = readDatabaseStats(remote);
    const inventory = readStorageInventory(remote);

    console.log(`  downloading ${inventory.length} Storage object(s)`);
    const storage = await downloadStorageObjects({
      workDir,
      supabaseUrl,
      secretKey,
      objects: inventory,
    });

    const relativePaths = await collectFiles(workDir);
    await mkdir(sealedDir, { recursive: true });

    const outputDir = options.dryRun
      ? path.join(process.cwd(), "backups", "local", runId)
      : sealedDir;
    await mkdir(outputDir, { recursive: true });

    const files = [];
    let plaintextBytes = 0;
    let storedBytes = 0;
    const usedKeyPaths = new Set();

    for (const relativePath of relativePaths) {
      const storedAs = `${toSafeKeyPath(relativePath)}.enc`;
      if (usedKeyPaths.has(storedAs)) {
        throw new Error(`Two backup files map to the same R2 key: ${storedAs}`);
      }
      usedKeyPaths.add(storedAs);

      const plain = await readFile(path.join(workDir, relativePath));
      const payload = sealFile(plain, passphrase);
      const sealedPath = path.join(outputDir, storedAs);
      await mkdir(path.dirname(sealedPath), { recursive: true });
      await writeFile(sealedPath, payload);

      files.push({
        path: relativePath,
        bytes: plain.length,
        sha256: sha256Hex(plain),
        storedAs,
        storedBytes: payload.length,
      });

      plaintextBytes += plain.length;
      storedBytes += payload.length;
    }

    if (storedBytes > BUDGET.runBytes) {
      throw new Error(
        `This backup is ${formatBytes(storedBytes)}, above the ${formatBytes(BUDGET.runBytes)} per-run limit. ` +
          "Raise BACKUP_MAX_RUN_BYTES only after checking what grew.",
      );
    }

    const manifest = {
      format: "pdl-backup",
      schemaVersion: 1,
      runId,
      createdAt: new Date().toISOString(),
      projectRef,
      supabaseCliVersion: readCliVersion(),
      gitCommit: readGitCommit(),
      encryption: ENCRYPTION_INFO,
      database: {
        bytes: database?.databaseBytes ?? null,
        rowCounts: database?.rowCounts ?? null,
      },
      storage: {
        buckets: storage.buckets,
        objects: storage.count,
        bytes: storage.bytes,
      },
      retention: RETENTION,
      files,
      totals: { plaintextBytes, storedBytes },
    };

    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    const manifestPath = path.join(outputDir, "manifest.json");
    await writeFile(manifestPath, manifestBytes);

    console.log(
      `  ${files.length} file(s): ${formatBytes(plaintextBytes)} plaintext, ${formatBytes(storedBytes)} sealed`,
    );

    if (!r2) {
      console.log("");
      console.log(`Dry run complete. Encrypted backup written to:`);
      console.log(`  ${path.relative(process.cwd(), outputDir)}`);
      console.log("Nothing was uploaded to R2.");
      return;
    }

    const existing = await r2.list(`${prefix}/`);
    const existingBytes = existing.reduce((sum, object) => sum + object.size, 0);

    if (existingBytes + storedBytes > BUDGET.totalBytes) {
      throw new Error(
        `This run would store ${formatBytes(existingBytes + storedBytes)}, above the ` +
          `${formatBytes(BUDGET.totalBytes)} budget. Lower BACKUP_KEEP_* or raise ` +
          "BACKUP_MAX_TOTAL_BYTES while staying under the 10 GB R2 free tier.",
      );
    }

    console.log(`  uploading to ${prefix}/${runId}/`);
    for (const file of files) {
      const payload = await readFile(path.join(outputDir, file.storedAs));
      await r2.put(`${prefix}/${runId}/${file.storedAs}`, payload);
    }

    const manifestKey = `${prefix}/${runId}/manifest.json`;
    await r2.put(manifestKey, manifestBytes, "application/json");

    let pruned = 0;
    if (options.prune) {
      const byRun = groupByRun(
        [
          ...existing,
          ...files.map((file) => ({
            key: `${prefix}/${runId}/${file.storedAs}`,
            size: file.storedBytes,
          })),
          { key: manifestKey, size: manifestBytes.length },
        ],
        prefix,
      );

      const completeRuns = [...byRun.keys()].filter((id) =>
        byRun.get(id).some((object) => object.key === `${prefix}/${id}/manifest.json`),
      );
      const keep = selectRunsToKeep(completeRuns, RETENTION);
      const cutoff = Date.now() - INCOMPLETE_RUN_GRACE_MS;
      const doomed = [];

      for (const [id, objects] of byRun) {
        if (keep.has(id)) {
          continue;
        }

        if (!completeRuns.includes(id)) {
          const date = parseRunId(id);
          if (!date || date.getTime() > cutoff) {
            continue;
          }
        }

        doomed.push(...objects.map((object) => object.key));
      }

      if (doomed.length > 0) {
        const result = await r2.deleteMany(doomed);
        pruned = result.deleted;
        for (const error of result.errors) {
          console.warn(`  warning: could not delete ${error.key}: ${error.message ?? error.code}`);
        }
      }
    }

    const totalStored = existingBytes + storedBytes;
    const percentOfFree = ((totalStored / R2_FREE_TIER.storageBytes) * 100).toFixed(1);

    console.log("");
    console.log("Backup complete");
    console.log(`  run:       ${runId}`);
    console.log(
      `  database:  ${database?.databaseBytes ? formatBytes(database.databaseBytes) : "unknown size"}, ` +
        `${Object.keys(database?.rowCounts ?? {}).length} tables`,
    );
    console.log(
      `  storage:   ${storage.count} object(s), ${formatBytes(storage.bytes)}`,
    );
    console.log(`  uploaded:  ${files.length + 1} object(s)`);
    console.log(`  pruned:    ${pruned}`);
    console.log(
      `  R2 usage:  ${formatBytes(totalStored)} (${percentOfFree}% of the 10 GB free tier)`,
    );
    console.log(`  elapsed:   ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  } finally {
    if (options.keepWork) {
      console.log(`  work dir kept at ${workDir}`);
    } else {
      await rm(workDir, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(`\nBackup failed: ${error.message}`);
  process.exitCode = 1;
});
