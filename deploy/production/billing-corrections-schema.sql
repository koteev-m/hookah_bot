-- The same catalog proof applies to an empty cutover and a populated restore.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public;
WITH expected(relation, name, definition) AS (
    VALUES
        ('public.billing_invoices', 'uq_billing_invoices_active_period',
         'UNIQUE (venue_id, period_start, period_end, active_period_slot)'),
        ('public.billing_invoice_corrections', 'billing_invoice_corrections_pkey',
         'PRIMARY KEY (operation_key)'),
        ('public.billing_invoice_corrections', 'billing_invoice_corrections_invoice_id_fkey',
         'FOREIGN KEY (invoice_id) REFERENCES billing_invoices(id) ON DELETE CASCADE'),
        ('public.billing_invoice_corrections', 'billing_invoice_corrections_replacement_invoice_id_fkey',
         'FOREIGN KEY (replacement_invoice_id) REFERENCES billing_invoices(id) ON DELETE CASCADE')
), columns(name, type_name, required) AS (
    VALUES
        ('operation_key', 'uuid', true),
        ('invoice_id', 'bigint', true),
        ('actor_user_id', 'bigint', true),
        ('request_fingerprint', 'character varying(64)', true),
        ('replacement_invoice_id', 'bigint', false),
        ('created_at', 'timestamp without time zone', true)
)
SELECT NOT EXISTS (
    SELECT FROM expected e WHERE NOT EXISTS (
        SELECT FROM pg_constraint c JOIN pg_index i ON i.indexrelid = c.conindid
        WHERE c.conrelid = to_regclass(e.relation) AND c.conname = e.name
          AND c.convalidated AND NOT c.condeferrable AND i.indisvalid AND i.indisready
          AND pg_get_constraintdef(c.oid) = e.definition
    )
) AND NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conrelid = to_regclass('public.billing_invoices') AND conname = 'uq_billing_invoices_period'
) AND NOT EXISTS (
    SELECT FROM columns e WHERE NOT EXISTS (
        SELECT FROM pg_attribute a
        WHERE a.attrelid = to_regclass('public.billing_invoice_corrections') AND a.attname = e.name
          AND format_type(a.atttypid, a.atttypmod) = e.type_name AND a.attnotnull = e.required AND NOT a.attisdropped
          AND (e.name <> 'created_at' OR a.atthasdef)
    )
) AND EXISTS (
    SELECT FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = to_regclass('public.billing_invoices') AND a.attname = 'active_period_slot'
      AND a.attgenerated = 's' AND a.atttypid = 'int4'::regtype AND NOT a.attisdropped
      AND regexp_replace(pg_get_expr(d.adbin, d.adrelid), '[[:space:]]+', '', 'g') =
          'CASEWHEN((status)::text<>''VOID''::text)THEN1ELSENULL::integerEND'
);
COMMIT;
