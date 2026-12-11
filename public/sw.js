/*
 * Static-asset service worker for the Pokemon Draft League.
 *
 * Vercel's free tier has no Skew Protection, so a production deploy can leave an
 * open tab asking for sprites or hashed chunks that the new deployment no longer
 * serves. This worker keeps the immutable pieces an open tab has already loaded:
 * the hashed `/_next/static` files, sprites, trainer art, badges, and images.
 *
 * It deliberately never caches HTML, RSC payloads, API routes, or Supabase
 * requests. A refresh therefore still picks up the new page, while an open draft
 * keeps its sprites and chunks across a deploy.
 *
 * Bump CACHE_NAME when a bad asset needs to be evicted; the activate handler
 * removes every older cache.
 */
const CACHE_NAME = "pkdl-static-v1";

/** Same-origin paths whose responses are immutable enough to cache forever. */
const CACHE_PREFIXES = [
  "/_next/static/",
  "/sprites/",
  "/trainers/",
  "/badges/",
  "/images/",
];

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;

  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);

  if (url.origin !== self.location.origin) {
    return;
  }

  if (!CACHE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);

      if (cached) {
        return cached;
      }

      try {
        const response = await fetch(request);

        if (response.ok) {
          await cache.put(request, response.clone());
        }

        return response;
      } catch (error) {
        const fallback = await cache.match(request);

        if (fallback) {
          return fallback;
        }

        throw error;
      }
    })(),
  );
});
