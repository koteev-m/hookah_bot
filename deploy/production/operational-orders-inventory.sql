-- Emit only relation names and ordered row hashes. The operator streams this
-- repeatable-read inventory into SHA-256 before and after the offline migration.
\if :{?cutover_from}
\else
\set cutover_from 151
\endif
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL work_mem = '4MB';
SELECT format(
    'SELECT %L; SELECT encode(sha256(convert_to((%s)::text, ''UTF8'')), ''hex'') COLLATE "C" AS h FROM %I.%I AS r %s ORDER BY h',
    tablename,
    CASE
        WHEN :cutover_from = 151 AND tablename IN ('venues', 'venue_subscriptions') THEN
            'to_jsonb(r) - ''suspension_source'''
        WHEN :cutover_from = 151 AND tablename = 'bookings' THEN
            'to_jsonb(r) - ''open_period_agreed'''
        WHEN :cutover_from = 151 AND tablename = 'visits' THEN
            'to_jsonb(r) - ARRAY[''operational_arrived_at'', ''operational_ended_at'', ''operational_party_size'']'
        WHEN :cutover_from = 151 AND tablename = 'orders' THEN
            'to_jsonb(r) - ''operational_visit_id'''
        ELSE 'to_jsonb(r)'
    END,
    schemaname, tablename,
    CASE WHEN tablename='flyway_schema_history' THEN format('WHERE version::int <= %s', :cutover_from::int) ELSE '' END)
FROM pg_tables WHERE schemaname='public'
AND NOT (:cutover_from = 151 AND tablename = 'staff_order_submissions')
ORDER BY tablename COLLATE "C"
\gexec
COMMIT;
