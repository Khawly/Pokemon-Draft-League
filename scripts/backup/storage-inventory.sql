-- Lists every Storage object so the backup can copy the bytes that live outside
-- Postgres. `supabase db dump` only captures the rows in storage.objects, not
-- the files themselves, which is why avatars need their own download pass.
SELECT coalesce(
  json_agg(
    json_build_object(
      'bucket', bucket_id,
      'name', name,
      'bytes', (metadata->>'size')::bigint
    )
    ORDER BY bucket_id, name
  ),
  '[]'::json
) AS objects
FROM storage.objects;
