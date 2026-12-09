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

### Shipping during a draft anyway

Start the commit subject with `[deploy-anyway]`. The guard sees it and builds.
Use this only for a fix that cannot wait, and expect open draft tabs to need a
refresh. The marker is matched on the subject line only, so documenting it in a
commit body does not trigger it.

### Deploying a commit the guard skipped

The skipped commit was never deployed. Once the last draft finishes, either:

- open the canceled deployment in Vercel and use **Redeploy**, or
- push an empty commit (`git commit --allow-empty -m "Deploy after draft"`).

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

## Recommended process

1. Merge and deploy outside scheduled draft windows.
2. Let the guard skip production builds while a draft is active.
3. After the last draft, redeploy the skipped commit.
4. If an urgent fix is required during a draft, use `[deploy-anyway]` and tell
   the members to refresh if their tab misbehaves.
