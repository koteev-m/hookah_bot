CREATE TABLE staff_work_sessions (
    session_id VARCHAR(36) PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(telegram_user_id) ON DELETE CASCADE,
    launch_hash VARCHAR(64) NOT NULL UNIQUE,
    membership_hash VARCHAR(64) NOT NULL,
    proof_hash VARCHAR(64) NOT NULL,
    previous_hash VARCHAR(64),
    created_epoch BIGINT NOT NULL,
    last_contact_epoch BIGINT NOT NULL,
    issued_epoch BIGINT NOT NULL,
    jwt_id VARCHAR(36) NOT NULL,
    monitor_only BOOLEAN NOT NULL DEFAULT FALSE,
    revoked BOOLEAN NOT NULL DEFAULT FALSE,
    CHECK (last_contact_epoch >= created_epoch AND issued_epoch >= created_epoch)
);

CREATE INDEX idx_staff_work_sessions_user ON staff_work_sessions (user_id);
CREATE INDEX idx_staff_work_sessions_created ON staff_work_sessions (created_epoch);
