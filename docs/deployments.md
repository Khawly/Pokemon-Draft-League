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

## Automatic production deployments

Every push to `main` deploys automatically. Feature branches build previews.
There is no deploy hold and no deploy hook in the normal path.

## Static-asset service worker

`public/sw.js` keeps the immutable assets an open tab has already loaded:

- `/_next/static/*`
- `/sprites/*`
- `/trainers/*`
- `/badges/*`
- `/images/*`

It never caches HTML, RSC payloads, API routes, or Supabase requests. A refresh
still receives the newest page, while an open draft keeps its sprites and
already-loaded chunks across a deploy. If a bad asset needs to be evicted, bump
`CACHE_NAME` in `public/sw.js`; the activate handler deletes the old cache.

## Client recovery

If a chunk still fails to load, `src/lib/chunk-recovery.ts` detects the error in
the app-level error boundaries and reloads once. The guard on the reload
timestamp prevents a loop when the new deployment is itself broken. Reloading is
safe during a draft: picks, timers and priority lists live on the server, and the
draft arena reloads from the current state.

## The complete fix on Pro

Vercel's **Skew Protection** keeps each open client pinned to the deployment
that served it, so old tabs keep receiving their own chunks during and after a
rollout. It is available on Pro and Enterprise, not Hobby. If the league moves to
Pro, enable it in Project Settings → Skew Protection.

## Recommended process

1. Deploy outside scheduled draft windows when possible.
2. Keep the service worker and chunk recovery in place.
3. If a deploy misbehaves, use Vercel's instant rollback.
4. If an urgent fix is needed during a draft, expect open tabs to need a refresh.
