-- Validate both fresh and populated PostgreSQL 17 databases, including pg_restore.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public;
WITH columns(name, type_name, required, identity_kind, default_value) AS (
    VALUES
        ('session_id', 'character varying(36)', true, '', NULL),
        ('user_id', 'bigint', true, '', NULL),
        ('launch_hash', 'character varying(64)', true, '', NULL),
        ('membership_hash', 'character varying(64)', true, '', NULL),
        ('proof_hash', 'character varying(64)', true, '', NULL),
        ('previous_hash', 'character varying(64)', false, '', NULL),
        ('created_epoch', 'bigint', true, '', NULL),
        ('last_contact_epoch', 'bigint', true, '', NULL),
        ('issued_epoch', 'bigint', true, '', NULL),
        ('jwt_id', 'character varying(36)', true, '', NULL),
        ('monitor_only', 'boolean', true, '', 'false'),
        ('revoked', 'boolean', true, '', 'false')
), constraints(name, definition) AS (
    VALUES
        ('staff_work_sessions_check', 'CHECK (last_contact_epoch >= created_epoch AND issued_epoch >= created_epoch)'),
        ('staff_work_sessions_launch_hash_key', 'UNIQUE (launch_hash)'),
        ('staff_work_sessions_pkey', 'PRIMARY KEY (session_id)'),
        ('staff_work_sessions_user_id_fkey', 'FOREIGN KEY (user_id) REFERENCES users(telegram_user_id) ON DELETE CASCADE')
), indexes(name, definition) AS (
    VALUES
        ('idx_staff_work_sessions_created', 'CREATE INDEX idx_staff_work_sessions_created ON public.staff_work_sessions USING btree (created_epoch)'),
        ('idx_staff_work_sessions_user', 'CREATE INDEX idx_staff_work_sessions_user ON public.staff_work_sessions USING btree (user_id)')
)
SELECT EXISTS (
    SELECT FROM pg_class WHERE oid = 'public.staff_work_sessions'::regclass
      AND relkind = 'r' AND relpersistence = 'p'
) AND (SELECT count(*) FROM columns) = (
    SELECT count(*) FROM pg_attribute
    WHERE attrelid = 'public.staff_work_sessions'::regclass AND attnum > 0 AND NOT attisdropped
) AND NOT EXISTS (
    SELECT FROM columns e WHERE NOT EXISTS (
        SELECT FROM pg_attribute a LEFT JOIN pg_attrdef d
          ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = 'public.staff_work_sessions'::regclass AND a.attname = e.name
          AND NOT a.attisdropped AND a.attnotnull = e.required AND a.attidentity::text = e.identity_kind
          AND format_type(a.atttypid, a.atttypmod) = e.type_name
          AND pg_get_expr(d.adbin, d.adrelid) IS NOT DISTINCT FROM e.default_value
    )
) AND NOT EXISTS (
    SELECT FROM constraints e WHERE NOT EXISTS (
        SELECT FROM pg_constraint c LEFT JOIN pg_index i ON i.indexrelid = c.conindid
        WHERE c.conrelid = 'public.staff_work_sessions'::regclass AND c.conname = e.name
          AND c.convalidated AND NOT c.condeferrable
          AND (c.conindid = 0 OR i.indisvalid AND i.indisready)
          AND pg_get_constraintdef(c.oid, true) = e.definition
    )
) AND NOT EXISTS (
    SELECT FROM indexes e WHERE NOT EXISTS (
        SELECT FROM pg_index i
        WHERE i.indrelid = 'public.staff_work_sessions'::regclass
          AND i.indexrelid = to_regclass('public.' || e.name)
          AND i.indisvalid AND i.indisready AND pg_get_indexdef(i.indexrelid) = e.definition
    )
);
COMMIT;
