-- Verify the private, venue-scoped source of current visibility, including populated restores.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public, pg_temp;
WITH cols AS (
    SELECT array_agg(a.attname || ':' || format_type(a.atttypid,a.atttypmod)
                     || ':' || a.attidentity::text || ':' || coalesce(pg_get_expr(d.adbin,d.adrelid),'')
                     ORDER BY a.attnum) AS names, bool_and(a.attnotnull) AS required
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON (d.adrelid, d.adnum) = (a.attrelid, a.attnum)
    WHERE a.attrelid = 'public.staff_today_visibility'::regclass AND NOT a.attisdropped AND a.attnum > 0
), constraints AS (
    SELECT count(*) AS n, bool_and(c.convalidated AND NOT c.condeferrable) AS valid,
           array_agg(pg_get_constraintdef(c.oid, true)) AS defs
    FROM pg_constraint c
    WHERE c.conrelid = 'public.staff_today_visibility'::regclass
), seq AS (
    SELECT last_value, is_called FROM public.staff_today_visibility_id_seq
)
SELECT cols.required AND cols.names = ARRAY[
       'id:bigint:a:', 'venue_id:bigint::', 'staff_profile_id:bigint::', 'visibility_date:date::',
       'is_visible:boolean::false', 'updated_by_user_id:bigint::',
       'created_at:timestamp with time zone::CURRENT_TIMESTAMP',
       'updated_at:timestamp with time zone::CURRENT_TIMESTAMP']
   AND constraints.valid AND constraints.n = 4 AND constraints.defs @> ARRAY[
       'PRIMARY KEY (id)', 'UNIQUE (venue_id, visibility_date, staff_profile_id)',
       'FOREIGN KEY (venue_id, staff_profile_id) REFERENCES staff_profiles(venue_id, id) ON DELETE CASCADE',
       'FOREIGN KEY (updated_by_user_id) REFERENCES users(telegram_user_id) ON DELETE RESTRICT']
   AND NOT EXISTS (SELECT FROM pg_trigger t JOIN pg_constraint c ON t.tgconstraint = c.oid
                   WHERE c.conrelid = 'public.staff_today_visibility'::regclass AND t.tgenabled <> 'O')
   AND (SELECT count(*) = 2 AND bool_and(indisunique AND indisvalid AND indisready)
        FROM pg_index WHERE indrelid = 'public.staff_today_visibility'::regclass)
   AND pg_get_serial_sequence('public.staff_today_visibility','id')::regclass = 'public.staff_today_visibility_id_seq'::regclass
   AND (SELECT seqincrement = 1 AND NOT seqcycle AND seqcache = 1 FROM pg_sequence
        WHERE seqrelid = 'public.staff_today_visibility_id_seq'::regclass)
   AND NOT EXISTS (SELECT FROM public.staff_today_visibility WHERE id > seq.last_value OR (id = seq.last_value AND NOT seq.is_called))
   AND EXISTS (
       SELECT FROM pg_attribute a JOIN pg_attrdef d ON (d.adrelid,d.adnum) = (a.attrelid,a.attnum)
       WHERE a.attrelid = 'public.staff_shifts'::regclass AND a.attname = 'legacy_today_only'
         AND a.atttypid = 'boolean'::regtype AND a.attnotnull AND NOT a.attisdropped
         AND a.attgenerated = '' AND pg_get_expr(d.adbin, d.adrelid) = 'false'
   )
   AND EXISTS (
       SELECT FROM pg_constraint c JOIN pg_index i ON i.indexrelid = c.conindid
       WHERE c.conrelid = 'public.staff_shifts'::regclass AND c.conname = 'staff_shifts_one_per_profile_date'
         AND c.convalidated AND NOT c.condeferrable AND i.indisvalid AND i.indisready AND i.indislive
         AND pg_get_constraintdef(c.oid, true) = 'UNIQUE (staff_profile_id, shift_date, legacy_today_only)'
   )
   AND EXISTS (
       SELECT FROM pg_constraint c
       WHERE c.conrelid = 'public.staff_shifts'::regclass AND c.conname = 'staff_shifts_legacy_today_check'
         AND c.convalidated AND NOT c.condeferrable
         AND pg_get_constraintdef(c.oid, true) = $$CHECK (NOT legacy_today_only OR starts_at IS NULL AND ends_at IS NULL AND duty_subject_id IS NULL AND duty_stopped_at IS NULL AND (status::text = 'active'::text AND manually_marked_active OR status::text = 'canceled'::text))$$
   )
   AND NOT EXISTS (SELECT FROM public.staff_shifts s JOIN public.staff_time_events e ON e.shift_id = s.id
                   WHERE s.legacy_today_only)
FROM cols, constraints, seq;
COMMIT;
