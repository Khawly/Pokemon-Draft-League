# Deployments during a league draft

## What Vercel actually does

A production deploy does not shut the site down while it builds. Vercel keeps
the current deployment serving until the new build is ready, then switches
atomically. A failed build leaves the previous version in place.

The problem is **version skew** for tabs that are already open. The page was
served by the old build, and its hashed `/_next/static/...` chunks exist only in
that build. After the switch, a client-side navigation in the old tab can request
a chunk the new deployment does not have, and the tab shows an error or a blank
screen. Draft state itself is in Supabase and is not lost; the tab just cannot
load the code it needs.

## Production deploys are held while a draft is active

`vercel.json` runs `scripts/deploy-guard.mjs` as Vercel's ignored build step. For
production builds it asks Supabase whether any season is `draft_active`:

- **No active draft:** the build proceeds.
- **Active draft:** the build is skipped. The live deployment stays on the old
  version and the draft is unaffected. The Vercel deployment shows as canceled,
  with the guard's message in the build log.
- **Check cannot run** (missing credentials, Supabase error): the build proceeds
  rather than blocking a deploy on a transient problem.

Preview deployments always build, so pull requests still get previews.

## Production deploys go through a deploy hook

Automatic deployments for `main` are disabled in `vercel.json`:

```json
"git": {
  "deploymentEnabled": {
    "main": false
  }
}
```

Feature branches still build previews. A push to `main` runs CI, then the
`deploy` job checks Supabase and triggers a Vercel **Deploy Hook** only when no
season is `draft_active`. This means a draft no longer sees a production
deployment being created and canceled at all.

One-time setup:

1. Create a Vercel deploy hook for `main` under **Settings → Git → Deploy
   Hooks**.
2. Add these GitHub Actions secrets:
   - `VERCEL_DEPLOY_HOOK_URL` — the hook URL
   - `SUPABASE_URL` — the project URL
   - `SUPABASE_SECRET_KEY` — the service-role secret

The `ignoreCommand` guard remains as a second check at build time, so a draft
that starts between the GitHub check and the Vercel build still holds the
deploy.

### Shipping during a draft anyway

Start the commit subject with `[deploy-anyway]`. The deploy job skips its draft
check and triggers the hook, and the Vercel guard also builds. Use this only for
a fix that cannot wait, and expect open draft tabs to need a refresh. The marker
is matched on the subject line only, so documenting it in a commit body does not
trigger it.

### Deploying a commit the guard skipped

The skipped commit was never deployed. Once the last draft finishes, run the
**CI** workflow manually from GitHub Actions on `main` (`Run workflow`). The
verify job runs again, then the deploy job sees no active draft and triggers the
hook for the latest `main` commit. No empty commit is needed.

## The complete fix on Pro

Vercel's **Skew Protection** keeps each open client pinned to the deployment
that served it, so old tabs keep receiving their own chunks during and after a
rollout. It is available on Pro and Enterprise, not Hobby. If the league moves to
Pro, enable it in Project Settings → Skew Protection; it removes the need for a
deploy hold for this failure mode.

## Client recovery

If a chunk still fails to load (an urgent deploy, a preview, or a missed guard),
`src/lib/chunk-recovery.ts` detects the error in the app-level error boundaries
and reloads once. The guard on the reload timestamp prevents a loop when the new
deployment is itself broken. Reloading is safe during a draft: picks, timers and
priority lists live on the server, and the draft arena reloads from the current
state.

## Static-asset service worker

Vercel's free tier has no Skew Protection, so `public/sw.js` keeps the immutable
assets an open tab has already loaded:

- `/_next/static/*`
- `/sprites/*`
- `/trainers/*`
- `/badges/*`
- `/images/*`

It never caches HTML, RSC payloads, API routes, or Supabase requests. A refresh
still receives the newest page, while an open draft keeps its sprites and
already-loaded chunks across a deploy. If a bad asset needs to be evicted, bump
`CACHE_NAME` in `public/sw.js`; the activate handler deletes the old cache.

## Recommended process

1. Merge and deploy outside scheduled draft windows.
2. Let the deploy job hold production deployments while a draft is active.
3. After the last draft, run the CI workflow manually on `main` to deploy the
   held commit.
4. If an urgent fix is required during a draft, use `[deploy-anyway]` and tell
   the members to refresh if their tab misbehaves.
