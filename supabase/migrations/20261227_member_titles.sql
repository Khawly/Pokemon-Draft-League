-- Owner-assigned member titles.
--
-- A title is a badge beside a member's name: champion crown, E4 text, or the
-- Toilet Bowl. The column stores only an override; null means the automatic
-- previous-season honor still applies, while 'none' is an explicit N/A that
-- suppresses an inherited crown or E4.
--
-- The value is league-wide on the membership row, so a title assigned in one
-- season is still there when the next season starts.

ALTER TABLE public.league_members
  ADD COLUMN IF NOT EXISTS title TEXT;

-- Keep the stored overrides to the known vocabulary. The constraint is
-- re-runnable: a fresh database adds it, an existing one leaves it alone.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.league_members'::regclass
      AND conname = 'league_members_title_check'
  ) THEN
    ALTER TABLE public.league_members
      ADD CONSTRAINT league_members_title_check
      CHECK (title IS NULL OR title IN ('champion', 'elite', 'toilet', 'none'));
  END IF;
END;
$$;

COMMENT ON COLUMN public.league_members.title IS
  'Owner-assigned title override: champion, elite, toilet, or none. NULL inherits the automatic honor.';
