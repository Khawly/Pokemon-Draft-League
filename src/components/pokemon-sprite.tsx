/*
 * A single Pokemon sprite with a placeholder for unknown ids.
 *
 * The draft, trades, pool, teams and free-agent views all show rosters as small
 * sprites. Four of those pages carried an identical copy of this component; it
 * lives here so the placeholder and sizing rules stay the same everywhere.
 *
 * A sprite request can fail transiently while a deployment is switching. The
 * image retries once with a cache-busting query and then falls back to the
 * placeholder rather than leaving a broken image in the draft.
 */
"use client";

import { useRef, useState, type SyntheticEvent } from "react";

import { getSpriteUrl } from "@/lib/pokeapi";

/** Props for the {@link PokemonSprite} component. */
export interface PokemonSpriteProps {
  /** Sprite id used to build the sprite URL; zero or less draws the placeholder. */
  spriteId: number;
  /** Alt text for the image. */
  name: string;
  /** Square pixel dimensions. Defaults to 32. */
  size?: number;
}

/**
 * Renders a species sprite, or a neutral placeholder when the id is unknown or
 * the image cannot be loaded.
 *
 * @param props - {@link PokemonSpriteProps}
 * @returns The image or placeholder element.
 */
export function PokemonSprite({
  spriteId,
  name,
  size = 32,
}: PokemonSpriteProps) {
  // The id whose retry already failed, so a second error draws the placeholder.
  const [failedId, setFailedId] = useState<number | null>(null);
  // The id already retried, kept in a ref so a new id gets its own retry.
  const retriedId = useRef<number | null>(null);

  if (spriteId <= 0 || failedId === spriteId) {
    return (
      <div
        role="img"
        aria-label={`${name} sprite unavailable`}
        title={`${name} sprite unavailable`}
        style={{ width: size, height: size }}
        className="flex shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs text-slate-500"
      >
        ?
      </div>
    );
  }

  /**
   * Retries a failed sprite once, then swaps to the placeholder.
   *
   * The retry waits briefly because a deploy switch is often still settling.
   * The query string bypasses a cached failure and lets the service worker
   * cache a successful retry under its own key.
   *
   * @param event - The image error event.
   */
  function handleError(event: SyntheticEvent<HTMLImageElement>): void {
    const image = event.currentTarget;

    if (retriedId.current !== spriteId) {
      retriedId.current = spriteId;
      window.setTimeout(() => {
        image.src = `${getSpriteUrl(spriteId)}?retry=1`;
      }, 500);
      return;
    }

    setFailedId(spriteId);
  }

  return (
    <img
      src={getSpriteUrl(spriteId)}
      alt={name}
      width={size}
      height={size}
      loading="lazy"
      style={{ width: size, height: size }}
      className="shrink-0 object-contain"
      onError={handleError}
    />
  );
}
