-- Row counts and database size recorded in every backup manifest.
--
-- `query_to_xml` runs one count(*) per table inside a single statement, which is
-- the only way to count every public table without naming them here. The
-- restore drill compares the same numbers against a freshly restored database,
-- so a dump that silently lost tables or rows fails the weekly check.
WITH public_tables AS (
  SELECT c.relname
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind = 'r'
    AND NOT c.relispartition
),
public_counts AS (
  SELECT jsonb_object_agg(
    'public.' || relname,
    (
      xpath(
        '/row/c/text()',
        query_to_xml(
          format('SELECT count(*) AS c FROM public.%I', relname),
          false,
          true,
          ''
        )
      )
    )[1]::text::bigint
  ) AS counts
  FROM public_tables
)
SELECT jsonb_build_object(
  'databaseBytes', pg_database_size(current_database()),
  'rowCounts', public_counts.counts || jsonb_build_object(
    'auth.users',
    (SELECT count(*) FROM auth.users)
  )
) AS result
FROM public_counts;
