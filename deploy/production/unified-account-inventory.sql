-- Compare all V160 business data and every credential across the cutover.
-- The separate closed-only check covers the two new tables and guest_only default.
-- At V162 restore, include all fields, all relations and the full Flyway history.
\if :{?cutover_from}
\else
\set cutover_from 162
\endif
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL work_mem = '4MB';
SELECT format(
    'SELECT %L; SELECT encode(sha256(convert_to((%s)::text, ''UTF8'')), ''hex'') COLLATE "C" AS h FROM %I.%I AS r %s ORDER BY h',
    tablename,
    CASE WHEN :cutover_from = 160 AND tablename = 'browser_sessions' THEN 'to_jsonb(r) - ''guest_only'''
         ELSE 'to_jsonb(r)' END,
    schemaname, tablename,
    CASE WHEN :cutover_from = 160 AND tablename = 'flyway_schema_history'
         THEN 'WHERE version::int <= 160' ELSE '' END)
FROM pg_tables
WHERE schemaname = 'public'
  AND NOT (:cutover_from = 160 AND tablename IN ('browser_identities', 'table_browser_visits'))
ORDER BY tablename COLLATE "C"
\gexec
COMMIT;
