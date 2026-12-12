-- Physical V156 contract, valid for fresh cutover and populated restores alike.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public;
WITH constraints(relation, name, definition) AS (
    VALUES
        ('order_tab_settlement_locks', 'order_tab_settlement_locks_order_id_fkey', 'FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE'),
        ('order_tab_settlement_locks', 'order_tab_settlement_locks_pkey', 'PRIMARY KEY (order_id, tab_id)'),
        ('order_tab_settlement_locks', 'order_tab_settlement_locks_tab_id_fkey', 'FOREIGN KEY (tab_id) REFERENCES tab(id) ON DELETE CASCADE'),
        ('split_bill_tab_requests', 'split_bill_tab_requests_pkey', 'PRIMARY KEY (table_session_id, actor_user_id, request_kind, visit_generation, request_id)'),
        ('split_bill_tab_requests', 'split_bill_tab_requests_request_kind_check', 'CHECK (request_kind::text = ANY (ARRAY[''SHARED''::character varying, ''ANONYMOUS''::character varying]::text[]))'),
        ('split_bill_tab_requests', 'split_bill_tab_requests_tab_id_fkey', 'FOREIGN KEY (tab_id) REFERENCES tab(id) ON DELETE CASCADE'),
        ('split_bill_tab_requests', 'split_bill_tab_requests_tab_id_key', 'UNIQUE (tab_id)'),
        ('split_bill_tab_requests', 'split_bill_tab_requests_table_session_id_fkey', 'FOREIGN KEY (table_session_id) REFERENCES table_sessions(id) ON DELETE CASCADE'),
        ('split_bill_tab_requests', 'split_bill_tab_requests_visit_generation_check', 'CHECK (visit_generation >= 0)'),
        ('tab', 'chk_tab_type', 'CHECK ((type::text = ANY (ARRAY[''PERSONAL''::character varying, ''SHARED''::character varying]::text[])) OR type::text = ''ANONYMOUS''::text AND owner_user_id IS NULL)')
), columns(relation, name, type_name, required, default_value) AS (
    VALUES
        ('tab', 'split_bill_label', 'character varying(60)', false, NULL::text),
        ('venue_accounting_events', 'tab_id', 'bigint', false, NULL::text),
        ('split_bill_tab_requests', 'table_session_id', 'bigint', true, NULL::text),
        ('split_bill_tab_requests', 'actor_user_id', 'bigint', true, NULL::text),
        ('split_bill_tab_requests', 'request_kind', 'character varying(16)', true, NULL::text),
        ('split_bill_tab_requests', 'visit_generation', 'bigint', true, NULL::text),
        ('split_bill_tab_requests', 'request_id', 'character varying(80)', true, NULL::text),
        ('split_bill_tab_requests', 'requested_label', 'character varying(60)', false, NULL::text),
        ('split_bill_tab_requests', 'tab_id', 'bigint', true, NULL::text),
        ('order_tab_settlement_locks', 'order_id', 'bigint', true, NULL::text),
        ('order_tab_settlement_locks', 'tab_id', 'bigint', true, NULL::text),
        ('order_tab_settlement_locks', 'fully_paid', 'boolean', true, 'false')
)
SELECT NOT EXISTS (
    SELECT FROM constraints e WHERE NOT EXISTS (
        SELECT FROM pg_constraint c LEFT JOIN pg_index i ON i.indexrelid = c.conindid
        WHERE c.conrelid = to_regclass('public.' || e.relation) AND c.conname = e.name
          AND c.convalidated AND NOT c.condeferrable
          AND (i.indisvalid AND i.indisready OR c.conindid = 0)
          AND (
              pg_get_constraintdef(c.oid, true) = e.definition
              OR (
                  -- pg_dump renders these two IN checks as text arrays with per-element casts.
                  e.name IN ('split_bill_tab_requests_request_kind_check', 'chk_tab_type')
                  AND pg_get_constraintdef(c.oid, true) =
                      replace(replace(e.definition, '::character varying', '::character varying::text'),
                              ']::text[]', ']')
              )
          )
    )
) AND NOT EXISTS (
    SELECT FROM columns e WHERE NOT EXISTS (
        SELECT FROM pg_attribute a
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = to_regclass('public.' || e.relation) AND a.attname = e.name
          AND NOT a.attisdropped AND a.attnotnull = e.required
          AND format_type(a.atttypid, a.atttypmod) = e.type_name
          AND pg_get_expr(d.adbin, d.adrelid) IS NOT DISTINCT FROM e.default_value
    )
) AND NOT EXISTS (
    SELECT FROM pg_constraint WHERE conrelid = 'public.tab'::regclass AND conname = 'tab_type_check'
);
COMMIT;
