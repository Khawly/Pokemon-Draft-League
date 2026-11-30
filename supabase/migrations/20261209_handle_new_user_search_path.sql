-- Pins the search_path on the signup trigger.
--
-- `handle_new_user` runs as its owner, so a caller-controlled search_path could
-- change what an unqualified name resolves to. The body already schema-qualifies
-- `profiles` and calls only pg_catalog functions, which is why an empty
-- search_path is safe here.

-- Creates a profile row for a new auth user, clamping the display name.
-- Runs as the function owner from the auth signup trigger; API roles cannot
-- execute it (revoked in 20261207_permissions_hardening.sql).
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name)
  VALUES (
    NEW.id,
    LEFT(
      COALESCE(
        NEW.raw_user_meta_data->>'display_name',
        split_part(NEW.email, '@', 1)
      ),
      32
    )
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

-- CREATE OR REPLACE keeps the existing ACL, but restating it keeps a fresh
-- database replaying this file last in the same state.
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
