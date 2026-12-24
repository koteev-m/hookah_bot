-- PostgreSQL 17. Verify the same constraints on a closed migration and a populated restore.
-- pg_dump can distribute a text[] cast onto each literal. Only the two exact equivalent forms are valid.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public, pg_temp;
WITH columns(rel, name, type_name, required, default_value, identity_type) AS (
    VALUES
        ('staff_shifts', 'duty_subject_id', 'bigint', false, NULL, ''),
        ('staff_shifts', 'duty_stopped_at', 'timestamp with time zone', false, NULL, ''),
        ('staff_time_events', 'id', 'bigint', true, NULL, 'a'),
        ('staff_time_events', 'venue_id', 'bigint', true, NULL, ''),
        ('staff_time_events', 'shift_id', 'bigint', false, NULL, ''),
        ('staff_time_events', 'extra_id', 'bigint', false, NULL, ''),
        ('staff_time_events', 'subject_id', 'bigint', true, NULL, ''),
        ('staff_time_events', 'actor_id', 'bigint', true, NULL, ''),
        ('staff_time_events', 'actor_name', 'character varying(180)', true, NULL, ''),
        ('staff_time_events', 'subject_name', 'character varying(180)', true, NULL, ''),
        ('staff_time_events', 'kind', 'character varying(12)', true, NULL, ''),
        ('staff_time_events', 'occurred_at', 'timestamp with time zone', true, 'CURRENT_TIMESTAMP', ''),
        ('staff_time_events', 'reason', 'character varying(500)', true, NULL, ''),
        ('staff_time_events', 'previous_start', 'timestamp with time zone', false, NULL, ''),
        ('staff_time_events', 'previous_end', 'timestamp with time zone', false, NULL, ''),
        ('staff_time_events', 'previous_absent', 'boolean', true, 'false', ''),
        ('staff_time_events', 'value_start', 'timestamp with time zone', false, NULL, ''),
        ('staff_time_events', 'value_end', 'timestamp with time zone', false, NULL, ''),
        ('staff_time_events', 'absent', 'boolean', true, 'false', ''),
        ('venue_members', 'duty_policy', 'character varying(8)', true, '''SHIFT''::character varying', ''),
        ('venue_members', 'duty_version', 'character varying(36)', false, NULL, ''),
        ('venue_members', 'duty_telegram_subject', 'bigint', false, NULL, ''),
        ('venue_members', 'duty_telegram_since', 'timestamp with time zone', false, NULL, ''),
        ('venues', 'duty_epoch', 'character varying(36)', false, NULL, ''),
        ('venues', 'duty_unattended_key', 'character varying(36)', false, NULL, ''),
        ('venues', 'duty_before_minutes', 'integer', true, '30', ''),
        ('venues', 'duty_after_minutes', 'integer', true, '60', '')
), constraints(rel, name, definition, restored_definition) AS (
    VALUES
        ('staff_shifts', 'staff_shifts_duty_subject_id_fkey', $$FOREIGN KEY (duty_subject_id) REFERENCES users(telegram_user_id)$$, NULL),
        ('staff_time_events', 'staff_time_events_actor_id_fkey', $$FOREIGN KEY (actor_id) REFERENCES users(telegram_user_id)$$, NULL),
        ('staff_time_events', 'staff_time_events_check', $$CHECK (extra_id IS NULL OR shift_id IS NULL)$$, NULL),
        ('staff_time_events', 'staff_time_events_check1', $$CHECK (value_start IS NULL AND value_end IS NULL AND (absent OR kind::text = 'STOP'::text) OR value_start IS NOT NULL AND value_end IS NOT NULL AND value_end > value_start AND NOT absent)$$, NULL),
        ('staff_time_events', 'staff_time_events_extra_id_fkey', $$FOREIGN KEY (extra_id) REFERENCES staff_time_events(id)$$, NULL),
        ('staff_time_events', 'staff_time_events_kind_check', $$CHECK (kind::text = ANY (ARRAY['ASSIGN'::character varying, 'CHANGE'::character varying, 'CANCEL'::character varying, 'REPORT'::character varying, 'CORRECT'::character varying, 'RESOLVE'::character varying, 'STOP'::character varying]::text[]))$$, $$CHECK (kind::text = ANY (ARRAY['ASSIGN'::character varying::text, 'CHANGE'::character varying::text, 'CANCEL'::character varying::text, 'REPORT'::character varying::text, 'CORRECT'::character varying::text, 'RESOLVE'::character varying::text, 'STOP'::character varying::text]))$$),
        ('staff_time_events', 'staff_time_events_pkey', $$PRIMARY KEY (id)$$, NULL),
        ('staff_time_events', 'staff_time_events_reason_check', $$CHECK (length(TRIM(BOTH FROM reason)) > 0)$$, NULL),
        ('staff_time_events', 'staff_time_events_shift_id_fkey', $$FOREIGN KEY (shift_id) REFERENCES staff_shifts(id)$$, NULL),
        ('staff_time_events', 'staff_time_events_subject_id_fkey', $$FOREIGN KEY (subject_id) REFERENCES users(telegram_user_id)$$, NULL),
        ('staff_time_events', 'staff_time_events_venue_id_fkey', $$FOREIGN KEY (venue_id) REFERENCES venues(id)$$, NULL),
        ('venue_members', 'venue_members_duty_policy_check', $$CHECK (duty_policy::text = ANY (ARRAY['SHIFT'::character varying, 'VIEW'::character varying, 'ALWAYS'::character varying]::text[]))$$, $$CHECK (duty_policy::text = ANY (ARRAY['SHIFT'::character varying::text, 'VIEW'::character varying::text, 'ALWAYS'::character varying::text]))$$),
        ('venues', 'venues_duty_after_minutes_check', $$CHECK (duty_after_minutes >= 0 AND duty_after_minutes <= 180)$$, NULL),
        ('venues', 'venues_duty_before_minutes_check', $$CHECK (duty_before_minutes >= 0 AND duty_before_minutes <= 180)$$, NULL)
), indexes(definition) AS (
    VALUES
        ('CREATE INDEX idx_duty_plan ON public.staff_shifts USING btree (venue_id, duty_subject_id, shift_date)'),
        ('CREATE UNIQUE INDEX staff_time_events_pkey ON public.staff_time_events USING btree (id)'),
        ('CREATE INDEX idx_time_subject ON public.staff_time_events USING btree (venue_id, subject_id, id)'),
        ('CREATE INDEX idx_time_shift ON public.staff_time_events USING btree (venue_id, shift_id, id)'),
        ('CREATE INDEX idx_time_extra ON public.staff_time_events USING btree (venue_id, extra_id, id)')
), tables AS (
    SELECT DISTINCT rel, to_regclass('public.' || rel) AS id FROM columns
), actual_columns AS (
    SELECT t.rel, a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type_name,
           a.attnotnull AS required, pg_get_expr(d.adbin, d.adrelid) AS default_value,
           a.attidentity::text AS identity_type, a.attgenerated = '' AND a.attcollation = ty.typcollation AS valid
    FROM tables t JOIN pg_attribute a ON a.attrelid = t.id
    JOIN pg_type ty ON ty.oid = a.atttypid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attnum > 0 AND NOT a.attisdropped
      AND (t.rel = 'staff_time_events' OR starts_with(a.attname, 'duty_'))
), actual_constraints AS (
    SELECT t.rel, c.conname::text AS name, pg_get_constraintdef(c.oid, true) AS definition,
           c.convalidated AND NOT c.condeferrable
           AND (c.conindid = 0 OR i.indisvalid AND i.indisready)
           AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgconstraint = c.oid AND tgenabled <> 'O') AS valid
    FROM tables t JOIN pg_constraint c ON c.conrelid = t.id
    LEFT JOIN pg_index i ON i.indexrelid = c.conindid
    WHERE t.rel = 'staff_time_events' OR strpos(c.conname, '_duty_') > 0
), actual_indexes AS (
    SELECT pg_get_indexdef(i.indexrelid) AS definition, i.indisvalid AND i.indisready AND i.indislive AS valid
    FROM tables t JOIN pg_index i ON i.indrelid = t.id
    WHERE t.rel = 'staff_time_events' OR i.indexrelid = to_regclass('public.idx_duty_plan')
)
SELECT NOT EXISTS (
    SELECT FROM tables t WHERE NOT EXISTS (
        SELECT FROM pg_class WHERE oid = t.id AND relkind = 'r' AND relpersistence = 'p'
          AND NOT relispartition AND NOT relrowsecurity
          AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent = t.id OR inhrelid = t.id)
    )
) AND NOT EXISTS (
    SELECT FROM columns e FULL JOIN actual_columns a USING (rel, name)
    WHERE a.valid IS NOT TRUE OR a.type_name IS DISTINCT FROM e.type_name
       OR a.required IS DISTINCT FROM e.required OR a.default_value IS DISTINCT FROM e.default_value
       OR a.identity_type IS DISTINCT FROM e.identity_type
) AND NOT EXISTS (
    SELECT FROM constraints e FULL JOIN actual_constraints a USING (rel, name)
    WHERE a.valid IS NOT TRUE OR (a.definition IS DISTINCT FROM e.definition
       AND a.definition IS DISTINCT FROM e.restored_definition)
) AND NOT EXISTS (
    SELECT FROM indexes e FULL JOIN actual_indexes a ON a.definition = e.definition
    WHERE a.valid IS NOT TRUE OR e.definition IS NULL
);
COMMIT;
