-- A conflicting object or a partial installation needs investigation before cutover.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SELECT to_regclass('public.staff_today_visibility') IS NULL
   AND to_regclass('public.staff_today_visibility_id_seq') IS NULL
   AND to_regclass('public.staff_today_visibility_pkey') IS NULL
   AND to_regclass('public.staff_today_one_per_date') IS NULL
   AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.staff_shifts'::regclass
                   AND NOT attisdropped AND attname = 'legacy_today_only')
   AND EXISTS (SELECT FROM pg_constraint c JOIN pg_index i ON i.indexrelid = c.conindid
               WHERE c.conrelid = 'public.staff_shifts'::regclass AND c.conname = 'staff_shifts_one_per_profile_date'
               AND c.convalidated AND NOT c.condeferrable AND i.indisvalid AND i.indisready AND i.indislive
               AND pg_get_constraintdef(c.oid, true) = 'UNIQUE (staff_profile_id, shift_date)');
COMMIT;
