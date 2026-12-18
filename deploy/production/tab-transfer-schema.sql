-- Validate both fresh and populated PostgreSQL 17 databases, including pg_restore.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public;
WITH columns(name, type_name, required, identity_kind, default_value) AS (
    VALUES
        ('id', 'bigint', true, 'd', NULL),
        ('table_session_id', 'bigint', true, '', NULL),
        ('order_id', 'bigint', true, '', NULL),
        ('personal_tab_id', 'bigint', true, '', NULL),
        ('shared_tab_id', 'bigint', true, '', NULL),
        ('requester_id', 'bigint', true, '', NULL),
        ('organizer_id', 'bigint', true, '', NULL),
        ('requester_generation', 'bigint', true, '', NULL),
        ('organizer_generation', 'bigint', true, '', NULL),
        ('request_id', 'character varying(80)', true, '', NULL),
        ('source_version', 'character varying(64)', true, '', NULL),
        ('rights_version', 'character varying(64)', true, '', NULL),
        ('expires_at', 'timestamp with time zone', true, '', NULL),
        ('status', 'character varying(16)', true, '', NULL)
), constraints(name, definition) AS (
    VALUES
        ('guest_tab_transfer_requests_check', 'CHECK (personal_tab_id <> shared_tab_id AND requester_id <> organizer_id)'),
        ('guest_tab_transfer_requests_order_id_fkey', 'FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE'),
        ('guest_tab_transfer_requests_personal_tab_id_fkey', 'FOREIGN KEY (personal_tab_id) REFERENCES tab(id) ON DELETE CASCADE'),
        ('guest_tab_transfer_requests_pkey', 'PRIMARY KEY (id)'),
        ('guest_tab_transfer_requests_shared_tab_id_fkey', 'FOREIGN KEY (shared_tab_id) REFERENCES tab(id) ON DELETE CASCADE'),
        ('guest_tab_transfer_requests_status_check', 'CHECK (status::text = ANY (ARRAY[''PENDING''::character varying, ''APPLIED''::character varying, ''DECLINED''::character varying, ''WITHDRAWN''::character varying, ''EXPIRED''::character varying, ''STALE''::character varying, ''BLOCKED''::character varying]::text[]))'),
        ('guest_tab_transfer_requests_table_session_id_fkey', 'FOREIGN KEY (table_session_id) REFERENCES table_sessions(id) ON DELETE CASCADE'),
        ('guest_tab_transfer_requests_table_session_id_requester_id_r_key', 'UNIQUE (table_session_id, requester_id, request_id)')
), indexes(name, definition) AS (
    VALUES
        ('idx_guest_tab_transfer_session', 'CREATE INDEX idx_guest_tab_transfer_session ON public.guest_tab_transfer_requests USING btree (table_session_id, status)'),
        ('idx_guest_tab_transfer_source', 'CREATE INDEX idx_guest_tab_transfer_source ON public.guest_tab_transfer_requests USING btree (personal_tab_id, status)')
)
SELECT EXISTS (
    SELECT FROM pg_class WHERE oid = 'public.guest_tab_transfer_requests'::regclass
      AND relkind = 'r' AND relpersistence = 'p'
) AND (SELECT count(*) FROM columns) = (
    SELECT count(*) FROM pg_attribute
    WHERE attrelid = 'public.guest_tab_transfer_requests'::regclass AND attnum > 0 AND NOT attisdropped
) AND NOT EXISTS (
    SELECT FROM columns e WHERE NOT EXISTS (
        SELECT FROM pg_attribute a LEFT JOIN pg_attrdef d
          ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = 'public.guest_tab_transfer_requests'::regclass AND a.attname = e.name
          AND NOT a.attisdropped AND a.attnotnull = e.required AND a.attidentity::text = e.identity_kind
          AND format_type(a.atttypid, a.atttypmod) = e.type_name
          AND pg_get_expr(d.adbin, d.adrelid) IS NOT DISTINCT FROM e.default_value
    )
) AND NOT EXISTS (
    SELECT FROM constraints e WHERE NOT EXISTS (
        SELECT FROM pg_constraint c LEFT JOIN pg_index i ON i.indexrelid = c.conindid
        WHERE c.conrelid = 'public.guest_tab_transfer_requests'::regclass AND c.conname = e.name
          AND c.convalidated AND NOT c.condeferrable
          AND (c.conindid = 0 OR i.indisvalid AND i.indisready)
          AND (pg_get_constraintdef(c.oid, true) = e.definition
               OR (e.name = 'guest_tab_transfer_requests_status_check'
                   AND pg_get_constraintdef(c.oid, true) =
                       replace(replace(e.definition, '::character varying', '::character varying::text'),
                               ']::text[]', ']')))
    )
) AND NOT EXISTS (
    SELECT FROM indexes e WHERE NOT EXISTS (
        SELECT FROM pg_index i
        WHERE i.indrelid = 'public.guest_tab_transfer_requests'::regclass
          AND i.indexrelid = to_regclass('public.' || e.name)
          AND i.indisvalid AND i.indisready AND pg_get_indexdef(i.indexrelid) = e.definition
    )
);
COMMIT;
