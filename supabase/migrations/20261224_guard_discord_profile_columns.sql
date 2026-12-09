-- Protects the Discord columns added in 20261223.
--
-- The Discord-link route and the delivery worker write these columns with the
-- service role. A member can update their own profile row directly through
-- PostgREST (RLS allows it), so without this guard a member could point their
-- draft DMs at someone else's Discord id. The trigger rejects any Discord
-- column change made by a non-service role; the other profile columns are
-- untouched.

CREATE OR REPLACE FUNCTION public.guard_profile_discord_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF NEW.discord_user_id IS DISTINCT FROM OLD.discord_user_id
       OR NEW.discord_username IS DISTINCT FROM OLD.discord_username
       OR NEW.discord_dm_enabled IS DISTINCT FROM OLD.discord_dm_enabled
       OR NEW.discord_dm_channel_id IS DISTINCT FROM OLD.discord_dm_channel_id
       OR NEW.discord_dm_error IS DISTINCT FROM OLD.discord_dm_error THEN
      RAISE EXCEPTION
        'Discord settings can only be changed from User Settings.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_profile_discord_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS profiles_guard_discord_columns ON public.profiles;
CREATE TRIGGER profiles_guard_discord_columns
BEFORE UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.guard_profile_discord_columns();
