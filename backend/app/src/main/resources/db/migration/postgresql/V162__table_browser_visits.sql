-- A browser must possess the high-entropy secret. The staff code is never a login credential.
CREATE TABLE table_browser_visits (
    key_digest VARCHAR(64) PRIMARY KEY,
    code_digest VARCHAR(64) NOT NULL,
    table_token VARCHAR(64) NOT NULL,
    table_session_id BIGINT NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
    next_token VARCHAR(64),
    access_version BIGINT NOT NULL DEFAULT 0,
    seating_id BIGINT NOT NULL REFERENCES table_seatings(id) ON DELETE CASCADE,
    movement_id BIGINT NOT NULL,
    requested_epoch BIGINT NOT NULL,
    actor_id BIGINT UNIQUE REFERENCES users(telegram_user_id),
    owner_id BIGINT REFERENCES users(telegram_user_id),
    CHECK (owner_id IS NULL OR actor_id IS NOT NULL),
    approved_by BIGINT REFERENCES users(telegram_user_id),
    approved_epoch BIGINT,
    UNIQUE (table_session_id, code_digest),
    CHECK ((actor_id IS NULL AND approved_by IS NULL AND approved_epoch IS NULL)
        OR (actor_id IS NOT NULL AND approved_by IS NOT NULL AND approved_epoch IS NOT NULL))
);
CREATE INDEX idx_browser_visit_expiry ON table_browser_visits(requested_epoch) WHERE actor_id IS NULL;
CREATE INDEX idx_browser_visit_owner ON table_browser_visits(owner_id, actor_id);
