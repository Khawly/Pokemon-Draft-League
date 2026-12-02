/*
 * Gives every test-bot profile a random bundled sprite avatar.
 *
 * The draft bots are ordinary auth users whose profiles are created by the
 * `handle_new_user` trigger, so they start with no avatar and render as initials.
 * This assigns each one a random Pokemon or trainer sprite from the same bundled
 * directories the avatar picker uses, without overwriting a profile that already
 * has a picture.
 *
 * Safe to re-run: only profiles whose `avatar_url` is still null are updated.
 *
 * Usage:
 *   node --env-file=.env.local scripts/assign-test-bot-avatars.mjs
 *
 * The service key is read from the environment and never written anywhere.
 */

import { loadAvatarPool, pickAvatar } from "./avatar-pool.mjs";

const supabaseUrl =
  process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SECRET_KEY;

if (!supabaseUrl || !serviceKey) {
  console.error(
    "Set SUPABASE_URL and SUPABASE_SECRET_KEY before running this script.",
  );
  process.exit(1);
}

/** Headers for the Supabase REST API, which needs the service key. */
function restHeaders() {
  return {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
    Prefer: "return=representation",
  };
}

/**
 * Calls PostgREST and returns the parsed body, failing loudly on a non-2xx.
 *
 * @param path - Path and query below `/rest/v1/`.
 * @param init - Fetch options.
 * @returns The parsed JSON body, or null when the response is empty.
 */
async function rest(path, init = {}) {
  const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      ...restHeaders(),
      ...init.headers,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new Error(
      `PostgREST ${path} failed: HTTP ${response.status} ${text}`,
    );
  }

  return text ? JSON.parse(text) : null;
}

async function main() {
  const avatarPool = await loadAvatarPool();

  const profiles = await rest(
    "profiles?select=id,display_name,avatar_url&display_name=ilike.Test%20Bot*&order=display_name.asc",
  );

  if (!profiles?.length) {
    console.log("No test bot profiles found.");
    return;
  }

  // Sprites already in use are skipped so the bots stay visually distinct.
  const assignedAvatars = new Set(
    profiles
      .map((profile) => profile.avatar_url)
      .filter((avatarUrl) => typeof avatarUrl === "string" && avatarUrl),
  );

  const missing = profiles.filter((profile) => !profile.avatar_url);
  console.log(
    `${profiles.length} test bot(s): ${missing.length} need an avatar, ` +
      `${profiles.length - missing.length} already have one.`,
  );

  for (const profile of missing) {
    const avatarUrl = pickAvatar(avatarPool, assignedAvatars);

    await rest(`profiles?id=eq.${profile.id}&avatar_url=is.null`, {
      method: "PATCH",
      body: JSON.stringify({ avatar_url: avatarUrl }),
    });

    assignedAvatars.add(avatarUrl);
    console.log(`  ${profile.display_name}: ${avatarUrl}`);
  }
}

main().catch((error) => {
  console.error(`\nAvatar assignment failed: ${error.message}`);
  process.exit(1);
});
