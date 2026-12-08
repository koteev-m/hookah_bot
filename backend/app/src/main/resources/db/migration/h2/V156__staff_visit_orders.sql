ALTER TABLE visits ADD COLUMN operational_party_size INTEGER
    CHECK (operational_party_size BETWEEN 1 AND 1000);
ALTER TABLE visits ADD CONSTRAINT uq_visits_venue_id UNIQUE (venue_id, id);

ALTER TABLE orders ADD COLUMN operational_visit_id BIGINT;
ALTER TABLE orders ADD CONSTRAINT fk_orders_operational_visit
    FOREIGN KEY (venue_id, operational_visit_id) REFERENCES visits(venue_id, id);
ALTER TABLE orders ADD COLUMN active_operational_visit_id BIGINT
    GENERATED ALWAYS AS (CASE WHEN status = 'ACTIVE' THEN operational_visit_id ELSE NULL END);
CREATE UNIQUE INDEX uq_orders_active_operational_visit ON orders(active_operational_visit_id);
ALTER TABLE orders ALTER COLUMN table_id DROP NOT NULL;
ALTER TABLE orders ALTER COLUMN table_session_id DROP NOT NULL;
ALTER TABLE orders ADD CONSTRAINT chk_orders_operational_location CHECK (
    (table_id IS NOT NULL AND table_session_id IS NOT NULL) OR
    (table_id IS NULL AND table_session_id IS NULL AND operational_visit_id IS NOT NULL)
);

CREATE TABLE staff_order_submissions (
    visit_id BIGINT NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
    actor_user_id BIGINT NOT NULL,
    request_id VARCHAR(64) NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    batch_id BIGINT NOT NULL REFERENCES order_batches(id) ON DELETE CASCADE,
    PRIMARY KEY (visit_id, actor_user_id, request_id),
    UNIQUE (batch_id)
);
