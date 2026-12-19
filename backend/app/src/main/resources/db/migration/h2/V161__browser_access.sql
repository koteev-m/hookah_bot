-- Browser credentials refer to the existing domain PK. No legacy user is enrolled by migration.
CREATE TABLE browser_accounts (
    user_id BIGINT PRIMARY KEY REFERENCES users(telegram_user_id) ON DELETE CASCADE,
    user_handle VARCHAR(43) NOT NULL UNIQUE,
    login_name VARCHAR(64) UNIQUE,
    password_hash VARCHAR(128),
    totp_cipher VARCHAR(256),
    last_step BIGINT,
    CHECK ((login_name IS NULL AND password_hash IS NULL AND totp_cipher IS NULL AND last_step IS NULL)
        OR (login_name IS NOT NULL AND password_hash IS NOT NULL AND totp_cipher IS NOT NULL AND last_step IS NOT NULL))
);

CREATE TABLE browser_passkeys (
    credential_id VARCHAR(1400) PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES browser_accounts(user_id) ON DELETE CASCADE,
    public_key_cose TEXT NOT NULL,
    signature_count BIGINT NOT NULL CHECK (signature_count >= 0),
    backup_eligible BOOLEAN NOT NULL,
    created_epoch BIGINT NOT NULL
);
CREATE INDEX browser_passkeys_user ON browser_passkeys(user_id);

CREATE TABLE browser_recovery_codes (
    code_hash VARCHAR(64) PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES browser_accounts(user_id) ON DELETE CASCADE
);
CREATE INDEX browser_recovery_user ON browser_recovery_codes(user_id);

CREATE TABLE browser_sessions (
    device_id VARCHAR(36) PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES browser_accounts(user_id) ON DELETE CASCADE,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    trusted BOOLEAN NOT NULL,
    created_epoch BIGINT NOT NULL,
    last_seen_epoch BIGINT NOT NULL,
    expires_epoch BIGINT NOT NULL,
    verified_until BIGINT NOT NULL,
    verification_id VARCHAR(36) NOT NULL,
    CHECK (expires_epoch >= created_epoch)
);
CREATE INDEX browser_sessions_user ON browser_sessions(user_id);
CREATE INDEX browser_sessions_expiry ON browser_sessions(expires_epoch);
ALTER TABLE staff_work_sessions ADD COLUMN browser_device_id VARCHAR(36)
    REFERENCES browser_sessions(device_id) ON DELETE CASCADE;
-- Revocation by an administrator and the first explicit terminal logout can happen in either order.
ALTER TABLE staff_work_sessions ADD COLUMN browser_logged_out BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX staff_work_device ON staff_work_sessions(browser_device_id);

-- Short-lived server challenges. Only a keyed digest of any enrollment proof is retained.
CREATE TABLE browser_challenges (
    challenge_hash VARCHAR(64) PRIMARY KEY,
    expires_epoch BIGINT NOT NULL,
    state_json TEXT NOT NULL
);
CREATE INDEX browser_challenges_expiry ON browser_challenges(expires_epoch);
