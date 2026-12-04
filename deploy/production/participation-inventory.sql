-- Emit only relation names and ordered row hashes. The operator streams this
-- repeatable-read inventory into SHA-256 before and after the offline migration.
\if :{?cutover_from}
\else
\set cutover_from 143
\endif
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL work_mem = '4MB';
SELECT format(
    'SELECT %L; SELECT encode(sha256(convert_to((%s)::text, ''UTF8'')), ''hex'') COLLATE "C" AS h FROM %I.%I AS r %s ORDER BY h',
    tablename,
    CASE
        WHEN :cutover_from = 143 AND tablename='guest_batch_idempotency' THEN 'to_jsonb(r) - ''rejected_table_id'''
        WHEN :cutover_from = 147 AND tablename='venues' THEN 'to_jsonb(r) - ''location_region'''
        WHEN :cutover_from = 150 AND tablename='billing_invoices' THEN 'to_jsonb(r) - ''active_period_slot'''
        ELSE 'to_jsonb(r)'
    END,
    schemaname, tablename,
    CASE WHEN tablename='flyway_schema_history' THEN format('WHERE version::int <= %s', :cutover_from::int) ELSE '' END)
FROM pg_tables WHERE schemaname='public' AND NOT (:cutover_from = 143 AND tablename IN
    ('guest_visit_generations', 'bot_prepared_checkouts', 'shift_extension_request_keys'))
AND NOT (:cutover_from = 147 AND tablename IN ('menu_item_photos', 'menu_item_photo_cleanup'))
AND NOT (:cutover_from = 149 AND tablename IN ('venue_branding', 'venue_branding_assets'))
AND NOT (:cutover_from = 150 AND tablename = 'billing_invoice_corrections')
ORDER BY tablename COLLATE "C"
\gexec
COMMIT;
