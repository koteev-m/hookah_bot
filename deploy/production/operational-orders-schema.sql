-- Use for both the first closed cutover and restores containing V155 business data.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public;
WITH constraints(relation, name, definition) AS (
    VALUES
        ('venues', 'venues_suspension_source_check',
         'CHECK (suspension_source::text = ''MANUAL_PLATFORM''::text)'),
        ('venue_subscriptions', 'venue_subscriptions_suspension_source_check',
         'CHECK (suspension_source::text = ''BILLING_RULES''::text)'),
        ('bookings', 'booking_table_interval_valid',
         'CHECK (table_id IS NULL OR agreed_end_at IS NULL OR agreed_end_at > scheduled_at)'),
        ('visits', 'visits_operational_interval',
         'CHECK (operational_ended_at IS NULL OR operational_arrived_at IS NOT NULL AND operational_ended_at >= operational_arrived_at)'),
        ('visits', 'visits_operational_party_size_check',
         'CHECK (operational_party_size >= 1 AND operational_party_size <= 1000)'),
        ('visits', 'uq_visits_venue_id', 'UNIQUE (venue_id, id)'),
        ('orders', 'fk_orders_operational_visit',
         'FOREIGN KEY (venue_id, operational_visit_id) REFERENCES visits(venue_id, id)'),
        ('orders', 'chk_orders_operational_location',
         'CHECK (table_id IS NOT NULL AND table_session_id IS NOT NULL OR table_id IS NULL AND table_session_id IS NULL AND operational_visit_id IS NOT NULL)'),
        ('staff_order_submissions', 'staff_order_submissions_pkey',
         'PRIMARY KEY (visit_id, actor_user_id, request_id)'),
        ('staff_order_submissions', 'staff_order_submissions_batch_id_key', 'UNIQUE (batch_id)'),
        ('staff_order_submissions', 'staff_order_submissions_visit_id_fkey',
         'FOREIGN KEY (visit_id) REFERENCES visits(id) ON DELETE CASCADE'),
        ('staff_order_submissions', 'staff_order_submissions_batch_id_fkey',
         'FOREIGN KEY (batch_id) REFERENCES order_batches(id) ON DELETE CASCADE')
), columns(relation, name, type_name, required, default_value) AS (
    VALUES
        ('venues', 'suspension_source', 'character varying(16)', false, NULL::text),
        ('venue_subscriptions', 'suspension_source', 'character varying(16)', false, NULL),
        ('bookings', 'open_period_agreed', 'boolean', true, 'false'),
        ('visits', 'operational_arrived_at', 'timestamp with time zone', false, NULL),
        ('visits', 'operational_ended_at', 'timestamp with time zone', false, NULL),
        ('visits', 'operational_party_size', 'integer', false, NULL),
        ('orders', 'operational_visit_id', 'bigint', false, NULL),
        ('orders', 'table_id', 'bigint', false, NULL),
        ('orders', 'table_session_id', 'bigint', false, NULL),
        ('staff_order_submissions', 'visit_id', 'bigint', true, NULL),
        ('staff_order_submissions', 'actor_user_id', 'bigint', true, NULL),
        ('staff_order_submissions', 'request_id', 'character varying(64)', true, NULL),
        ('staff_order_submissions', 'request_hash', 'character varying(64)', true, NULL),
        ('staff_order_submissions', 'batch_id', 'bigint', true, NULL)
), indexes(name, definition) AS (
    VALUES
        ('visits_operational_by_venue',
         'CREATE INDEX visits_operational_by_venue ON public.visits USING btree (venue_id, operational_ended_at, operational_arrived_at)'),
        ('uq_orders_active_operational_visit',
         'CREATE UNIQUE INDEX uq_orders_active_operational_visit ON public.orders USING btree (operational_visit_id) WHERE ((status = ''ACTIVE''::text) AND (operational_visit_id IS NOT NULL))')
)
SELECT NOT EXISTS (
    SELECT FROM constraints e WHERE NOT EXISTS (
        SELECT FROM pg_constraint c LEFT JOIN pg_index i ON i.indexrelid = c.conindid
        WHERE c.conrelid = to_regclass('public.' || e.relation) AND c.conname = e.name
          AND c.convalidated AND NOT c.condeferrable
          AND (c.conindid = 0 OR (i.indisvalid AND i.indisready))
          AND pg_get_constraintdef(c.oid, true) = e.definition
    )
) AND NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conrelid = 'public.bookings'::regclass AND conname = 'booking_table_interval'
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
    SELECT FROM indexes e WHERE NOT EXISTS (
        SELECT FROM pg_index i WHERE i.indexrelid = to_regclass('public.' || e.name)
          AND i.indisvalid AND i.indisready AND pg_get_indexdef(i.indexrelid) = e.definition
    )
);
COMMIT;
