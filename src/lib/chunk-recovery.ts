/*
 * One-shot recovery from a stale client build.
 *
 * A deploy replaces the hashed chunks an open tab is running against, so a
 * client-side navigation can fail to fetch one. The member then sees an error
 * boundary even though a reload would pick up the current build. Reload once,
 * and remember it briefly so a genuinely broken deploy cannot loop.
 */

/** How long to wait before another automatic recovery attempt. */
const RELOAD_GUARD_MS = 60_000;

/** Session key holding the last automatic reload, when storage is available. */
const RELOAD_GUARD_KEY = "pokemon-draft-league:chunk-reload-at";

/** Last automatic reload in this module, for browsers where storage throws. */
let lastReloadAt = 0;

/**
 * Reports whether an error is a failed chunk or dynamic import.
 *
 * @param error - The thrown value.
 * @returns True for the errors a stale deployment produces.
 */
export function isChunkLoadError(error: unknown): boolean {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error ?? "");

  return (
    name === "ChunkLoadError" ||
    /chunkloaderror/i.test(message) ||
    /loading chunk [\w-]+ failed/i.test(message) ||
    /failed to fetch dynamically imported module/i.test(message) ||
    /importing a module script failed/i.test(message) ||
    /error loading dynamically imported module/i.test(message)
  );
}

/**
 * Reloads the page once when a stale build fails to load a chunk.
 *
 * @param error - The error the boundary caught.
 * @returns True when a reload was started, so the caller can stop reporting.
 */
export function recoverFromChunkError(error: unknown): boolean {
  if (!isChunkLoadError(error) || typeof window === "undefined") {
    return false;
  }

  let storedAt = 0;

  try {
    storedAt = Number(window.sessionStorage.getItem(RELOAD_GUARD_KEY) ?? 0);
  } catch {
    // Storage can be unavailable; the module timer still prevents a loop.
  }

  if (Date.now() - Math.max(storedAt, lastReloadAt) < RELOAD_GUARD_MS) {
    return false;
  }

  lastReloadAt = Date.now();

  try {
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(lastReloadAt));
  } catch {
    // A reload is still better than a page that cannot fetch its own code.
  }

  window.location.reload();
  return true;
}
