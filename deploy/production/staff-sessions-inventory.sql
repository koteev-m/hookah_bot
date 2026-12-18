-- Cutover compares the V155 projection. Restore at V158 compares every persisted field.
\if :{?cutover_from}
\else
\set cutover_from 155
\endif
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL work_mem = '4MB';
SELECT format(
    'SELECT %L; SELECT encode(sha256(convert_to((%s)::text, ''UTF8'')), ''hex'') COLLATE "C" AS h FROM %I.%I AS r %s ORDER BY h',
    tablename,
    CASE
        WHEN :cutover_from = 155 AND tablename = 'tab' THEN 'to_jsonb(r) - ''split_bill_label'''
        WHEN :cutover_from = 155 AND tablename = 'venue_accounting_events' THEN 'to_jsonb(r) - ''tab_id'''
        ELSE 'to_jsonb(r)'
    END,
    schemaname, tablename,
    CASE WHEN tablename = 'flyway_schema_history' THEN format('WHERE version::int <= %s', :cutover_from::int) ELSE '' END)
FROM pg_tables
WHERE schemaname = 'public'
  AND NOT (:cutover_from = 155 AND tablename IN ('split_bill_tab_requests', 'order_tab_settlement_locks',
                                                 'guest_tab_transfer_requests', 'staff_work_sessions'))
ORDER BY tablename COLLATE "C"
\gexec
COMMIT;
