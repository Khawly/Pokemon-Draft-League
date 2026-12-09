# Backups

Supabase's free plan keeps **no** backups and has no point-in-time recovery:
`supabase backups list` reports `pitr_enabled: false` and an empty `backups`
array. Supabase's own guidance is to run `supabase db dump` on a schedule and
keep the result off-site. This repo does that automatically.

Every night, `.github/workflows/backup.yml`:

1. dumps the schema and data with `supabase db dump --remote`,
2. downloads every Supabase Storage object (avatars and league images),
3. records row counts and database size in a manifest,
4. gzips and encrypts each file with AES-256-GCM,
5. uploads the run to Cloudflare R2, and
6. rotates old runs.

`.github/workflows/restore-drill.yml` then reloads the newest dump into a
throwaway Supabase stack every week and compares row counts against the
manifest.

## What a backup contains

| File | Contents |
|---|---|
| `schema.sql` | Tables, functions, RPCs, triggers, and RLS policies for `public` |
| `data.sql` | All rows, including `auth.users`, `auth.identities`, and `storage.objects` metadata |
| `storage/<bucket>/...` | The actual file bytes, which do not live in Postgres |
| `manifest.json` | Row counts, sizes, per-file SHA-256, project ref, and commit |

The schema dump deliberately excludes platform-owned schemas (`auth`,
`storage`, `cron`, `supabase_functions`, and friends). Those are recreated by
Supabase when a new project starts, so a restore applies `schema.sql` and then
`data.sql` to a fresh project and keeps the same user accounts.

Local auth session rows are included, but sessions still end after a restore:
the JWT secret belongs to the project, so cookies signed by the old project do
not validate against a new one. Passwords work, because the hashes travel in
`auth.users`.

## Free-tier budget

Cloudflare R2's free plan allows 10 GB of storage, 1 million Class A
operations, and 10 million Class B operations per month, with free egress. The
production database is about 23 MB and Storage is under 50 kB, so one run is a
couple of megabytes before compression.

With the default rotation the bucket holds roughly 23 runs, which is tens of
megabytes, well under 1% of the allowance. A nightly run uses about seven
Class A operations (one list, six uploads) plus an occasional delete batch, so
under 300 operations a month.

The script refuses to exceed these budgets rather than trusting arithmetic:

| Variable | Default | Effect |
|---|---|---|
| `BACKUP_MAX_TOTAL_BYTES` | 2 GiB | Aborts before upload when the bucket would exceed this |
| `BACKUP_MAX_RUN_BYTES` | 256 MiB | Aborts when one run is implausibly large |
| `BACKUP_MAX_STORAGE_OBJECTS` | 2000 | Aborts when Storage has more objects than the run can fetch |
| `BACKUP_KEEP_DAILY` | 7 | Days of daily runs to keep |
| `BACKUP_KEEP_WEEKLY` | 4 | ISO weeks of weekly runs to keep |
| `BACKUP_KEEP_MONTHLY` | 12 | Months of monthly runs to keep |

Rotation keeps the newest run per day for a week, the newest per week for a
month, and the newest per month for a year. Only runs that finished uploading
(`manifest.json` present) count; a half-written prefix is deleted after six
hours.

## Setup

### 1. Cloudflare R2

1. In the Cloudflare dashboard, open **R2** and create a bucket, for example
   `pdl-backups`. Leave public access and custom domains off.
2. Create an **R2 API token** with **Object Read & Write**, scoped to that one
   bucket.
3. Note the account id from the R2 overview page, plus the token's access key id
   and secret access key. The secret is shown once.

### 2. Encryption passphrase

Generate a long random passphrase and store it in a password manager before it
goes anywhere else:

```powershell
# PowerShell
[Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
```

```bash
# macOS or Linux
openssl rand -base64 32
```

Losing the passphrase makes every backup unreadable. If you ever rotate it, keep
the old passphrase with the backups it unlocks; the script does not re-encrypt
old runs.

### 3. GitHub secrets

Add these under **Settings → Secrets and variables → Actions**. The nightly
workflow and the drill both read them.

| Secret | Value |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | Supabase personal access token |
| `SUPABASE_PROJECT_REF` | `gxycierqhlhrlktovdsa` |
| `SUPABASE_DB_PASSWORD` | Database password, used for the IPv4 pooler connection |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://gxycierqhlhrlktovdsa.supabase.co` |
| `SUPABASE_SECRET_KEY` | New secret key (`sb_secret_...`), used to download Storage objects |
| `BACKUP_PASSPHRASE` | The passphrase from step 2 |
| `R2_ACCOUNT_ID` | Cloudflare account id |
| `R2_ACCESS_KEY_ID` | R2 token access key id |
| `R2_SECRET_ACCESS_KEY` | R2 token secret |
| `R2_BUCKET` | Bucket name, for example `pdl-backups` |

Supabase's direct database host (`db.<ref>.supabase.co`) is IPv6-only, and
GitHub-hosted runners have no IPv6. The workflow therefore connects through the
IPv4 session pooler (`aws-0-<region>.pooler.supabase.com:5432`), which is why
the database password is required. Without it the script falls back to the
direct host, which only works from a machine with IPv6.

Run the workflow once with **Run workflow → dry_run** to build and encrypt a
backup without uploading, then run it normally.

## Running locally

`supabase db dump --remote` shells out to a containerised `pg_dump`, so the
local machine needs Docker Desktop (or Podman) on `PATH`. CI runners already
have it.

```bash
# Build and encrypt without touching R2
npm run backup:remote -- --dry-run

# Upload for real
npm run backup:remote
```

A dry run writes to `backups/local/<run-id>/`, which is gitignored. That
directory is encrypted, but treat it as sensitive anyway.

## Inspecting and verifying

```bash
# What is in the bucket, and what rotation will delete next
npm run backup:verify -- --list

# Download, decrypt, and check every checksum of the newest run
npm run backup:verify

# Check a specific run
npm run backup:verify -- --run 2026-12-03T05-17-00Z

# Also write the plaintext files somewhere
npm run backup:verify -- --run 2026-12-03T05-17-00Z --out backups/restore
```

Verification fails on a wrong passphrase, a truncated file, or any checksum
mismatch.

## Restore runbook

The goal is a working project with the same data, not necessarily the same
credentials.

1. **Pick a run.** `npm run backup:verify -- --list`, then verify it.
2. **Decrypt it.** `npm run backup:verify -- --run <id> --out backups/restore`.
3. **Create a new Supabase project** with the same region. Do not point the
   existing Vercel deployment at it yet.
4. **Rebuild the schema** from the repo, so the new project's migration history
   stays correct:
   ```bash
   npx supabase link --project-ref "$NEW_PROJECT_REF"
   npx supabase db push
   ```
   `schema.sql` is the fallback when production has drift the migrations cannot
   reproduce; applying it leaves the migration history empty, and every later
   `db push` needs `supabase migration repair --status applied <version>` first.
5. **Restore the data.**
   ```bash
   psql "$NEW_DATABASE_URL" -v ON_ERROR_STOP=1 -f backups/restore/data.sql
   ```
6. **Restore Storage.** Upload every file under `backups/restore/storage/` back
   to its bucket, preserving the `<bucket>/<path>` layout.
7. **Check the data.** Run `scripts/backup/row-counts.sql` against the new
   project and compare it with `manifest.json`. The weekly drill does the same
   comparison automatically.
8. **Cut over.** Update `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
   and `SUPABASE_SECRET_KEY` in Vercel, redeploy, then update the GitHub secrets
   so the next backup points at the new project.
9. **Delete the plaintext directory.** `backups/restore` contains user data.

## Limitations

- **Recovery point is the last run.** There is no WAL stream, so a crash at
  05:00 loses everything since the previous 05:17 run. Pro adds daily backups;
  PITR is a paid add-on.
- **Deleting the Supabase project deletes everything, including their copies.**
  R2 is the only off-site copy; keep it in a different account than the one
  hosting DNS if you care about account-level disasters.
- **Storage is copied object by object.** With the current single-digit object
  count this is instant; thousands of avatars would need a batched job, which is
  why `BACKUP_MAX_STORAGE_OBJECTS` exists.
- **Auth sessions are lost on restore.** See the note above about the JWT
  secret.
- **The drill is a data check, not a full cutover rehearsal.** It proves the
  dump loads and the row counts match; it does not exercise Vercel, SMTP, or
  Storage uploads.
