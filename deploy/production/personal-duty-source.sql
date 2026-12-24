-- V162 may contain staff, schedules, visits, keys and financial history.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SELECT to_regclass('public.staff_time_events') IS NULL
   AND to_regclass('public.staff_time_events_id_seq') IS NULL
   AND to_regclass('public.idx_duty_plan') IS NULL
   AND NOT EXISTS (
       SELECT FROM pg_attribute
       WHERE attrelid IN ('public.venues'::regclass, 'public.venue_members'::regclass, 'public.staff_shifts'::regclass)
         AND NOT attisdropped AND starts_with(attname, 'duty_')
   );
COMMIT;
