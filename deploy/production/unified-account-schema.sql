-- PostgreSQL 17, populated V161. Includes the V160 browser and staff invariants.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public, pg_temp;
WITH columns(rel, name, type_name, required, default_value) AS (
    VALUES
        ('staff_work_sessions', 'session_id', 'character varying(36)', true, NULL),
        ('staff_work_sessions', 'user_id', 'bigint', true, NULL),
        ('staff_work_sessions', 'launch_hash', 'character varying(64)', true, NULL),
        ('staff_work_sessions', 'membership_hash', 'character varying(64)', true, NULL),
        ('staff_work_sessions', 'proof_hash', 'character varying(64)', true, NULL),
        ('staff_work_sessions', 'previous_hash', 'character varying(64)', false, NULL),
        ('staff_work_sessions', 'created_epoch', 'bigint', true, NULL),
        ('staff_work_sessions', 'last_contact_epoch', 'bigint', true, NULL),
        ('staff_work_sessions', 'issued_epoch', 'bigint', true, NULL),
        ('staff_work_sessions', 'jwt_id', 'character varying(36)', true, NULL),
        ('staff_work_sessions', 'monitor_only', 'boolean', true, 'false'),
        ('staff_work_sessions', 'revoked', 'boolean', true, 'false'),
        ('staff_work_sessions', 'browser_device_id', 'character varying(36)', false, NULL),
        ('staff_work_sessions', 'browser_logged_out', 'boolean', true, 'false'),
        ('browser_accounts', 'user_id', 'bigint', true, NULL),
        ('browser_accounts', 'user_handle', 'character varying(43)', true, NULL),
        ('browser_accounts', 'login_name', 'character varying(64)', false, NULL),
        ('browser_accounts', 'password_hash', 'character varying(128)', false, NULL),
        ('browser_accounts', 'totp_cipher', 'character varying(256)', false, NULL),
        ('browser_accounts', 'last_step', 'bigint', false, NULL),
        ('browser_passkeys', 'credential_id', 'character varying(1400)', true, NULL),
        ('browser_passkeys', 'user_id', 'bigint', true, NULL),
        ('browser_passkeys', 'public_key_cose', 'text', true, NULL),
        ('browser_passkeys', 'signature_count', 'bigint', true, NULL),
        ('browser_passkeys', 'backup_eligible', 'boolean', true, NULL),
        ('browser_passkeys', 'created_epoch', 'bigint', true, NULL),
        ('browser_recovery_codes', 'code_hash', 'character varying(64)', true, NULL),
        ('browser_recovery_codes', 'user_id', 'bigint', true, NULL),
        ('browser_sessions', 'device_id', 'character varying(36)', true, NULL),
        ('browser_sessions', 'user_id', 'bigint', true, NULL),
        ('browser_sessions', 'token_hash', 'character varying(64)', true, NULL),
        ('browser_sessions', 'trusted', 'boolean', true, NULL),
        ('browser_sessions', 'created_epoch', 'bigint', true, NULL),
        ('browser_sessions', 'last_seen_epoch', 'bigint', true, NULL),
        ('browser_sessions', 'expires_epoch', 'bigint', true, NULL),
        ('browser_sessions', 'verified_until', 'bigint', true, NULL),
        ('browser_sessions', 'verification_id', 'character varying(36)', true, NULL),
        ('browser_challenges', 'challenge_hash', 'character varying(64)', true, NULL),
        ('browser_challenges', 'expires_epoch', 'bigint', true, NULL),
        ('browser_challenges', 'state_json', 'text', true, NULL),
        ('browser_sessions', 'guest_only', 'boolean', true, 'false'),
        ('browser_identities', 'provider', 'character varying(16)', true, NULL),
        ('browser_identities', 'subject_hash', 'character varying(64)', true, NULL),
        ('browser_identities', 'link_id', 'character varying(43)', true, NULL),
        ('browser_identities', 'user_id', 'bigint', true, NULL),
        ('browser_identities', 'created_epoch', 'bigint', true, NULL)
), constraints(rel, name, definition) AS (
    VALUES
        ('staff_work_sessions', 'staff_work_sessions_check', 'CHECK (last_contact_epoch >= created_epoch AND issued_epoch >= created_epoch)'),
        ('staff_work_sessions', 'staff_work_sessions_launch_hash_key', 'UNIQUE (launch_hash)'),
        ('staff_work_sessions', 'staff_work_sessions_pkey', 'PRIMARY KEY (session_id)'),
        ('staff_work_sessions', 'staff_work_sessions_user_id_fkey', 'FOREIGN KEY (user_id) REFERENCES users(telegram_user_id) ON DELETE CASCADE'),
        ('staff_work_sessions', 'staff_work_sessions_browser_device_id_fkey', 'FOREIGN KEY (browser_device_id) REFERENCES browser_sessions(device_id) ON DELETE CASCADE'),
        ('browser_accounts', 'browser_accounts_check', 'CHECK (login_name IS NULL AND password_hash IS NULL AND totp_cipher IS NULL AND last_step IS NULL OR login_name IS NOT NULL AND password_hash IS NOT NULL AND totp_cipher IS NOT NULL AND last_step IS NOT NULL)'),
        ('browser_accounts', 'browser_accounts_login_name_key', 'UNIQUE (login_name)'),
        ('browser_accounts', 'browser_accounts_pkey', 'PRIMARY KEY (user_id)'),
        ('browser_accounts', 'browser_accounts_user_handle_key', 'UNIQUE (user_handle)'),
        ('browser_accounts', 'browser_accounts_user_id_fkey', 'FOREIGN KEY (user_id) REFERENCES users(telegram_user_id) ON DELETE CASCADE'),
        ('browser_passkeys', 'browser_passkeys_pkey', 'PRIMARY KEY (credential_id)'),
        ('browser_passkeys', 'browser_passkeys_signature_count_check', 'CHECK (signature_count >= 0)'),
        ('browser_passkeys', 'browser_passkeys_user_id_fkey', 'FOREIGN KEY (user_id) REFERENCES browser_accounts(user_id) ON DELETE CASCADE'),
        ('browser_recovery_codes', 'browser_recovery_codes_pkey', 'PRIMARY KEY (code_hash)'),
        ('browser_recovery_codes', 'browser_recovery_codes_user_id_fkey', 'FOREIGN KEY (user_id) REFERENCES browser_accounts(user_id) ON DELETE CASCADE'),
        ('browser_sessions', 'browser_sessions_check', 'CHECK (expires_epoch >= created_epoch)'),
        ('browser_sessions', 'browser_sessions_pkey', 'PRIMARY KEY (device_id)'),
        ('browser_sessions', 'browser_sessions_token_hash_key', 'UNIQUE (token_hash)'),
        ('browser_sessions', 'browser_sessions_user_id_fkey', 'FOREIGN KEY (user_id) REFERENCES browser_accounts(user_id) ON DELETE CASCADE'),
        ('browser_challenges', 'browser_challenges_pkey', 'PRIMARY KEY (challenge_hash)'),
        ('browser_identities', 'browser_identities_pkey', 'PRIMARY KEY (provider, subject_hash)'),
        ('browser_identities', 'browser_identities_user_id_provider_key', 'UNIQUE (user_id, provider)'),
        ('browser_identities', 'browser_identities_user_id_fkey', 'FOREIGN KEY (user_id) REFERENCES browser_accounts(user_id) ON DELETE CASCADE'),
        ('browser_identities', 'browser_identities_provider_check', $$CHECK (provider::text = ANY (ARRAY['PHONE'::character varying, 'EMAIL'::character varying, 'YANDEX'::character varying]::text[]))$$)
), indexes(rel, name, key_name, is_unique) AS (
    VALUES
        ('staff_work_sessions', 'idx_staff_work_sessions_created', 'created_epoch', false),
        ('staff_work_sessions', 'idx_staff_work_sessions_user', 'user_id', false),
        ('staff_work_sessions', 'staff_work_device', 'browser_device_id', false),
        ('staff_work_sessions', 'staff_work_sessions_launch_hash_key', 'launch_hash', true),
        ('staff_work_sessions', 'staff_work_sessions_pkey', 'session_id', true),
        ('browser_accounts', 'browser_accounts_login_name_key', 'login_name', true),
        ('browser_accounts', 'browser_accounts_pkey', 'user_id', true),
        ('browser_accounts', 'browser_accounts_user_handle_key', 'user_handle', true),
        ('browser_passkeys', 'browser_passkeys_pkey', 'credential_id', true),
        ('browser_passkeys', 'browser_passkeys_user', 'user_id', false),
        ('browser_recovery_codes', 'browser_recovery_codes_pkey', 'code_hash', true),
        ('browser_recovery_codes', 'browser_recovery_user', 'user_id', false),
        ('browser_sessions', 'browser_sessions_expiry', 'expires_epoch', false),
        ('browser_sessions', 'browser_sessions_pkey', 'device_id', true),
        ('browser_sessions', 'browser_sessions_token_hash_key', 'token_hash', true),
        ('browser_sessions', 'browser_sessions_user', 'user_id', false),
        ('browser_challenges', 'browser_challenges_expiry', 'expires_epoch', false),
        ('browser_challenges', 'browser_challenges_pkey', 'challenge_hash', true),
        ('browser_identities', 'browser_identities_pkey', 'provider, subject_hash', true),
        ('browser_identities', 'browser_identities_user_id_provider_key', 'user_id, provider', true)
), tables AS (
    SELECT DISTINCT rel, to_regclass('public.' || rel) AS id FROM columns
), actual_columns AS (
    SELECT t.rel, a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type_name,
           a.attnotnull AS required, pg_get_expr(d.adbin, d.adrelid) AS default_value,
           a.attidentity = '' AND a.attgenerated = '' AND a.attcollation = ty.typcollation AS valid
    FROM tables t JOIN pg_attribute a ON a.attrelid = t.id
    JOIN pg_type ty ON ty.oid = a.atttypid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attnum > 0 AND NOT a.attisdropped
), actual_constraints AS (
    SELECT t.rel, c.conname::text AS name, pg_get_constraintdef(c.oid, true) AS definition,
           c.convalidated AND NOT c.condeferrable
           AND (c.conindid = 0 OR i.indisvalid AND i.indisready)
           AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgconstraint = c.oid AND tgenabled <> 'O') AS valid
    FROM tables t JOIN pg_constraint c ON c.conrelid = t.id
    LEFT JOIN pg_index i ON i.indexrelid = c.conindid
), actual_indexes AS (
    SELECT t.rel, c.relname::text AS name, pg_get_indexdef(i.indexrelid) AS definition,
           i.indisvalid AND i.indisready AND i.indislive AS valid
    FROM tables t JOIN pg_index i ON i.indrelid = t.id
    JOIN pg_class c ON c.oid = i.indexrelid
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
) AND NOT EXISTS (
    SELECT FROM constraints e FULL JOIN actual_constraints a USING (rel, name)
    WHERE a.valid IS NOT TRUE OR (a.definition IS DISTINCT FROM e.definition
       -- pg_restore on PG17 distributes the text[] coercion over each literal.
       AND (e.rel = 'browser_identities' AND e.name = 'browser_identities_provider_check'
           AND a.definition = $$CHECK (provider::text = ANY (ARRAY['PHONE'::character varying::text, 'EMAIL'::character varying::text, 'YANDEX'::character varying::text]))$$) IS NOT TRUE)
) AND NOT EXISTS (
    SELECT FROM indexes e FULL JOIN actual_indexes a USING (rel, name)
    WHERE a.valid IS NOT TRUE OR a.definition IS DISTINCT FROM
        format('CREATE %sINDEX %s ON public.%s USING btree (%s)',
               CASE WHEN e.is_unique THEN 'UNIQUE ' ELSE '' END, e.name, e.rel, e.key_name)
) AND EXISTS (
    SELECT FROM pg_attribute
    WHERE attrelid = 'public.users'::regclass AND attname = 'telegram_subject'
      AND atttypid = 'bigint'::regtype AND NOT attisdropped AND NOT attnotnull
      AND NOT atthasdef AND attidentity = '' AND attgenerated = ''
) AND NOT EXISTS (
    SELECT FROM (VALUES
        ('users_pkey', 'PRIMARY KEY (telegram_user_id)'),
        ('uq_users_telegram_subject', 'UNIQUE (telegram_subject)'),
        ('users_telegram_compat', $$CHECK (telegram_subject IS NULL OR telegram_subject = telegram_user_id OR telegram_user_id >= '4503599627370496'::bigint AND telegram_user_id < '9007199254740992'::bigint AND telegram_subject > 0 AND telegram_subject < '4503599627370496'::bigint)$$)
    ) expected(name, definition) WHERE NOT EXISTS (
        SELECT FROM pg_constraint c LEFT JOIN pg_index i ON i.indexrelid = c.conindid
        WHERE c.conrelid = 'public.users'::regclass AND c.conname = expected.name
          AND c.convalidated AND NOT c.condeferrable
          AND (c.conindid = 0 OR (i.indisvalid AND i.indisready))
          AND pg_get_constraintdef(c.oid, true) = expected.definition
    )
);
COMMIT;
