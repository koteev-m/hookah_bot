ALTER TABLE venues ADD COLUMN suspension_source VARCHAR(16)
    CHECK (suspension_source IN ('MANUAL_PLATFORM'));

ALTER TABLE venue_subscriptions ADD COLUMN suspension_source VARCHAR(16)
    CHECK (suspension_source IN ('BILLING_RULES'));
