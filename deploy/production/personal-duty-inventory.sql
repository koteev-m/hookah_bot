-- Reproduce the complete V162 account inventory on both sides of the migration.
-- A V163 recovery receipt includes all schedule and time history, including the next event identity.
\if :{?cutover_from}
\else
\set cutover_from 163
\endif
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL work_mem = '4MB';
SELECT format(
    'SELECT %L; SELECT encode(sha256(convert_to((%s)::text, ''UTF8'')), ''hex'') COLLATE "C" AS h FROM %I.%I AS r %s ORDER BY h',
    tablename,
    CASE WHEN :cutover_from = 162 AND tablename = 'venues'
              THEN 'to_jsonb(r) - ''duty_epoch'' - ''duty_unattended_key'' - ''duty_before_minutes'' - ''duty_after_minutes'''
         WHEN :cutover_from = 162 AND tablename = 'venue_members'
              THEN 'to_jsonb(r) - ''duty_policy'' - ''duty_version'' - ''duty_telegram_subject'' - ''duty_telegram_since'''
         WHEN :cutover_from = 162 AND tablename = 'staff_shifts'
              THEN 'to_jsonb(r) - ''duty_subject_id'' - ''duty_stopped_at'''
         ELSE 'to_jsonb(r)' END,
    schemaname, tablename,
    CASE WHEN :cutover_from = 162 AND tablename = 'flyway_schema_history'
         THEN 'WHERE version::int <= 162' ELSE '' END)
FROM pg_tables
WHERE schemaname = 'public'
  AND NOT (:cutover_from = 162 AND tablename = 'staff_time_events')
ORDER BY tablename COLLATE "C"
\gexec
SELECT :cutover_from = 163 AS duty_full
\gset
\if :duty_full
SELECT 'staff_time_events_id_seq', last_value, is_called FROM public.staff_time_events_id_seq;
\endif
COMMIT;
