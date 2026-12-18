-- V159 adds a nullable channel address. Preserve the original actor PK and all FKs.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public;
SELECT EXISTS (
    SELECT FROM pg_attribute
    WHERE attrelid = 'public.users'::regclass AND attname = 'telegram_subject'
      AND atttypid = 'bigint'::regtype AND NOT attisdropped AND NOT attnotnull
      AND NOT atthasdef AND attidentity = '' AND attgenerated = ''
) AND NOT EXISTS (
    SELECT FROM (VALUES
        ('users_pkey', 'PRIMARY KEY (telegram_user_id)'),
        ('uq_users_telegram_subject', 'UNIQUE (telegram_subject)'),
        ('users_telegram_compat', 'CHECK (telegram_subject IS NULL OR telegram_subject = telegram_user_id)')
    ) expected(name, definition) WHERE NOT EXISTS (
        SELECT FROM pg_constraint c LEFT JOIN pg_index i ON i.indexrelid = c.conindid
        WHERE c.conrelid = 'public.users'::regclass AND c.conname = expected.name
          AND c.convalidated AND NOT c.condeferrable
          AND (c.conindid = 0 OR (i.indisvalid AND i.indisready))
          AND pg_get_constraintdef(c.oid, true) = expected.definition
    )
);
COMMIT;
