-- Cutover compares the V158 projection on both sides of V159 and V160.
-- For a populated V160 restore, include every persisted field and history row.
\if :{?cutover_from}
\else
\set cutover_from 158
\endif
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL work_mem = '4MB';
SELECT format(
    'SELECT %L; SELECT encode(sha256(convert_to((%s)::text, ''UTF8'')), ''hex'') COLLATE "C" AS h FROM %I.%I AS r %s ORDER BY h',
    tablename,
    CASE
        WHEN :cutover_from = 158 AND tablename = 'users' THEN 'to_jsonb(r) - ''telegram_subject'''
        WHEN :cutover_from < 160 AND tablename = 'staff_work_sessions'
            THEN 'to_jsonb(r) - ''browser_device_id'' - ''browser_logged_out'''
        ELSE 'to_jsonb(r)'
    END,
    schemaname, tablename,
    CASE WHEN :cutover_from < 160 AND tablename = 'flyway_schema_history'
        THEN format('WHERE version::int <= %s', :cutover_from::int) ELSE '' END)
FROM pg_tables
WHERE schemaname = 'public'
  AND NOT (:cutover_from < 160 AND tablename IN ('browser_accounts', 'browser_passkeys', 'browser_recovery_codes',
                                                 'browser_sessions', 'browser_challenges'))
ORDER BY tablename COLLATE "C"
\gexec
COMMIT;
