-- Lets a member delete their account without being pinned by notification history.
--
-- `notifications.actor_user_id` referenced `profiles` with the default NO ACTION
-- rule, so deleting a profile that had acted on another member's notification
-- failed with a foreign key violation. The notification itself belongs to the
-- recipient and should survive, so the actor reference becomes nullable history
-- instead of blocking the delete.

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_actor_user_id_fkey;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_actor_user_id_fkey
  FOREIGN KEY (actor_user_id)
  REFERENCES public.profiles(id)
  ON DELETE SET NULL;
