-- Stop new custom avatar uploads
--
-- Members now choose from the bundled Pokemon and trainer sprite library, and
-- the settings page no longer offers a file upload. The avatars bucket stays
-- public and readable so a picture uploaded before this change keeps rendering,
-- but the three write policies are removed so no client can add, replace, or
-- delete an avatar object any more.
--
-- Existing objects are intentionally left in place. Removing them would be a
-- separate cleanup, and the read policy below is what keeps them visible until
-- then.

DROP POLICY IF EXISTS "Users can upload own avatar" ON storage.objects;
DROP POLICY IF EXISTS "Users can update own avatar" ON storage.objects;
DROP POLICY IF EXISTS "Users can delete own avatar" ON storage.objects;

-- The public read policy is deliberately kept.
-- "Public avatars are readable" remains on storage.objects.
