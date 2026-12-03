-- Restores the `updated_at` columns that the hosted project has but no migration
-- creates.
--
-- The restore drill caught this: production stores `leagues.updated_at` and
-- `seasons.updated_at`, yet a database built from `supabase/migrations` has
-- neither, so loading a data dump failed on the first insert. Both columns are
-- nullable with no default, and `IF NOT EXISTS` keeps this a no-op on the
-- hosted project where they already exist.

ALTER TABLE public.leagues
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

ALTER TABLE public.seasons
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
