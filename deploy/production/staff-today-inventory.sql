-- Preserve the V163 inventory byte-for-byte across the migration.
-- A V164 backup includes the current, independently mutable visibility decisions.
\if :{?cutover_from}
\else
\set cutover_from 164
\endif
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL work_mem = '4MB';
SELECT format(
    'SELECT %L; SELECT encode(sha256(convert_to((%s)::text, ''UTF8'')), ''hex'') COLLATE "C" AS h FROM %I.%I AS r %s ORDER BY h',
    tablename,
    CASE WHEN :cutover_from = 163 AND tablename = 'staff_shifts'
         THEN 'to_jsonb(r) - ''legacy_today_only''' ELSE 'to_jsonb(r)' END,
    schemaname, tablename,
    CASE WHEN :cutover_from = 163 AND tablename = 'flyway_schema_history'
         THEN 'WHERE version::int <= 163' ELSE '' END)
FROM pg_tables
WHERE schemaname = 'public'
  AND NOT (:cutover_from = 163 AND tablename = 'staff_today_visibility')
ORDER BY tablename COLLATE "C"
\gexec
SELECT 'staff_time_events_id_seq', last_value, is_called FROM public.staff_time_events_id_seq;
SELECT :cutover_from = 164 AS visibility_full
\gset
\if :visibility_full
SELECT 'staff_today_visibility_id_seq', last_value, is_called FROM public.staff_today_visibility_id_seq;
\endif
COMMIT;
