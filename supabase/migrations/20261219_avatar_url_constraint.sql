-- Restrict profile avatars to the bundled sprite library.
--
-- Custom avatar uploads were removed from the UI, but the profiles UPDATE
-- policy still allows a crafted client to store any URL in avatar_url. That
-- lets a member use an external tracking pixel that loads for every league-mate
-- who views a roster. The only values the app itself writes now are bundled
-- sprite paths or null.
--
-- Existing uploaded URLs are cleared first so the constraint can be added. The
-- storage objects themselves are left in place; only the profile reference is
-- removed.

UPDATE public.profiles
SET avatar_url = NULL
WHERE avatar_url IS NOT NULL
  AND avatar_url !~ '^/sprites/[0-9]+\.png$'
  AND avatar_url !~ '^/trainers/[a-z0-9-]+\.png$';

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_avatar_url_allowed;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_avatar_url_allowed
  CHECK (
    avatar_url IS NULL
    OR avatar_url ~ '^/sprites/[0-9]+\.png$'
    OR avatar_url ~ '^/trainers/[a-z0-9-]+\.png$'
  );

NOTIFY pgrst, 'reload schema';
