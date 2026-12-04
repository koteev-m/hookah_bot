-- A void invoice keeps its original period and leaves the live period slot available.
ALTER TABLE billing_invoices ADD COLUMN active_period_slot INTEGER
    GENERATED ALWAYS AS (CASE WHEN status <> 'VOID' THEN 1 ELSE NULL END) STORED;
ALTER TABLE billing_invoices ADD CONSTRAINT uq_billing_invoices_active_period
    UNIQUE (venue_id, period_start, period_end, active_period_slot);
ALTER TABLE billing_invoices DROP CONSTRAINT uq_billing_invoices_period;

CREATE TABLE billing_invoice_corrections (
    operation_key UUID PRIMARY KEY,
    invoice_id BIGINT NOT NULL REFERENCES billing_invoices(id) ON DELETE CASCADE,
    actor_user_id BIGINT NOT NULL,
    request_fingerprint VARCHAR(64) NOT NULL,
    replacement_invoice_id BIGINT REFERENCES billing_invoices(id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
