ALTER TABLE tab DROP CONSTRAINT tab_type_check;
ALTER TABLE tab ADD CONSTRAINT chk_tab_type CHECK (
    type IN ('PERSONAL', 'SHARED') OR (type = 'ANONYMOUS' AND owner_user_id IS NULL)
);
ALTER TABLE tab ADD COLUMN split_bill_label VARCHAR(60);

CREATE TABLE split_bill_tab_requests (
    table_session_id BIGINT NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
    actor_user_id BIGINT NOT NULL,
    request_kind VARCHAR(16) NOT NULL CHECK (request_kind IN ('SHARED', 'ANONYMOUS')),
    visit_generation BIGINT NOT NULL CHECK (visit_generation >= 0),
    request_id VARCHAR(80) NOT NULL,
    requested_label VARCHAR(60),
    tab_id BIGINT NOT NULL UNIQUE REFERENCES tab(id) ON DELETE CASCADE,
    PRIMARY KEY (table_session_id, actor_user_id, request_kind, visit_generation, request_id)
);

CREATE TABLE order_tab_settlement_locks (
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    tab_id BIGINT NOT NULL REFERENCES tab(id) ON DELETE CASCADE,
    fully_paid BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (order_id, tab_id)
);

ALTER TABLE venue_accounting_events ADD COLUMN tab_id BIGINT;
