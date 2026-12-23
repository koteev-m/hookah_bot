-- Keep every historical PK/FK. Only the reserved web namespace may have an unequal subject.
ALTER TABLE users DROP CONSTRAINT users_telegram_compat;
ALTER TABLE users ADD CONSTRAINT users_telegram_compat CHECK (
    telegram_subject IS NULL OR telegram_subject = telegram_user_id OR
    (telegram_user_id >= 4503599627370496 AND telegram_user_id < 9007199254740992
        AND telegram_subject > 0 AND telegram_subject < 4503599627370496)
);

-- Low-assurance credentials never mint a work or account-management capability.
ALTER TABLE browser_sessions ADD COLUMN guest_only BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE browser_identities (
    provider VARCHAR(16) NOT NULL CHECK (provider IN ('PHONE', 'EMAIL', 'YANDEX')),
    subject_hash VARCHAR(64) NOT NULL,
    link_id VARCHAR(43) NOT NULL,
    user_id BIGINT NOT NULL REFERENCES browser_accounts(user_id) ON DELETE CASCADE,
    created_epoch BIGINT NOT NULL,
    PRIMARY KEY (provider, subject_hash),
    UNIQUE (user_id, provider)
);
