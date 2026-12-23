-- PostgreSQL 17. Run alongside unified-account-schema.sql on both closed and populated V162.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public, pg_temp;
WITH target AS (
    SELECT to_regclass('public.table_browser_visits') AS id
), columns(name, type_name, required, default_value) AS (
    VALUES
        ('key_digest', 'character varying(64)', true, NULL),
        ('code_digest', 'character varying(64)', true, NULL),
        ('table_token', 'character varying(64)', true, NULL),
        ('table_session_id', 'bigint', true, NULL),
        ('next_token', 'character varying(64)', false, NULL),
        ('access_version', 'bigint', true, '0'),
        ('seating_id', 'bigint', true, NULL),
        ('movement_id', 'bigint', true, NULL),
        ('requested_epoch', 'bigint', true, NULL),
        ('actor_id', 'bigint', false, NULL),
        ('owner_id', 'bigint', false, NULL),
        ('approved_by', 'bigint', false, NULL),
        ('approved_epoch', 'bigint', false, NULL)
), constraints(suffix, definition) AS (
    VALUES
        ('pkey', 'PRIMARY KEY (key_digest)'),
        ('actor_id_key', 'UNIQUE (actor_id)'),
        ('table_session_id_code_digest_key', 'UNIQUE (table_session_id, code_digest)'),
        ('table_session_id_fkey', 'FOREIGN KEY (table_session_id) REFERENCES table_sessions(id) ON DELETE CASCADE'),
        ('seating_id_fkey', 'FOREIGN KEY (seating_id) REFERENCES table_seatings(id) ON DELETE CASCADE'),
        ('actor_id_fkey', 'FOREIGN KEY (actor_id) REFERENCES users(telegram_user_id)'),
        ('owner_id_fkey', 'FOREIGN KEY (owner_id) REFERENCES users(telegram_user_id)'),
        ('approved_by_fkey', 'FOREIGN KEY (approved_by) REFERENCES users(telegram_user_id)'),
        ('check', 'CHECK (owner_id IS NULL OR actor_id IS NOT NULL)'),
        ('check1', 'CHECK (actor_id IS NULL AND approved_by IS NULL AND approved_epoch IS NULL OR actor_id IS NOT NULL AND approved_by IS NOT NULL AND approved_epoch IS NOT NULL)')
), indexes(definition) AS (
    VALUES
        ('CREATE UNIQUE INDEX table_browser_visits_pkey ON public.table_browser_visits USING btree (key_digest)'),
        ('CREATE UNIQUE INDEX table_browser_visits_actor_id_key ON public.table_browser_visits USING btree (actor_id)'),
        ('CREATE UNIQUE INDEX table_browser_visits_table_session_id_code_digest_key ON public.table_browser_visits USING btree (table_session_id, code_digest)'),
        ('CREATE INDEX idx_browser_visit_expiry ON public.table_browser_visits USING btree (requested_epoch) WHERE (actor_id IS NULL)'),
        ('CREATE INDEX idx_browser_visit_owner ON public.table_browser_visits USING btree (owner_id, actor_id)')
), actual_columns AS (
    SELECT a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type_name,
           a.attnotnull AS required, pg_get_expr(d.adbin, d.adrelid) AS default_value,
           a.attidentity = '' AND a.attgenerated = '' AND a.attcollation = ty.typcollation AS valid
    FROM target t JOIN pg_attribute a ON a.attrelid = t.id
    JOIN pg_type ty ON ty.oid = a.atttypid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attnum > 0 AND NOT a.attisdropped
), actual_constraints AS (
    SELECT c.conname::text AS name, pg_get_constraintdef(c.oid, true) AS definition,
           c.convalidated AND NOT c.condeferrable
           AND (c.conindid = 0 OR i.indisvalid AND i.indisready)
           AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgconstraint = c.oid AND tgenabled <> 'O') AS valid
    FROM target t JOIN pg_constraint c ON c.conrelid = t.id
    LEFT JOIN pg_index i ON i.indexrelid = c.conindid
), actual_indexes AS (
    SELECT pg_get_indexdef(i.indexrelid) AS definition, i.indisvalid AND i.indisready AND i.indislive AS valid
    FROM target t JOIN pg_index i ON i.indrelid = t.id
)
SELECT EXISTS (
    SELECT FROM target t JOIN pg_class c ON c.oid = t.id
    WHERE c.relkind = 'r' AND c.relpersistence = 'p' AND NOT c.relispartition AND NOT c.relrowsecurity
      AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent = t.id OR inhrelid = t.id)
) AND NOT EXISTS (
    SELECT FROM columns e FULL JOIN actual_columns a USING (name)
    WHERE a.valid IS NOT TRUE OR a.type_name IS DISTINCT FROM e.type_name
       OR a.required IS DISTINCT FROM e.required OR a.default_value IS DISTINCT FROM e.default_value
) AND NOT EXISTS (
    SELECT FROM constraints e FULL JOIN actual_constraints a ON a.name = 'table_browser_visits_' || e.suffix
    WHERE a.valid IS NOT TRUE OR a.definition IS DISTINCT FROM e.definition
) AND NOT EXISTS (
    SELECT FROM indexes e FULL JOIN actual_indexes a ON a.definition = e.definition
    WHERE a.valid IS NOT TRUE OR e.definition IS NULL
);
COMMIT;
