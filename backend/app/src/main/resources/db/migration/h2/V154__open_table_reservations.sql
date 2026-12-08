ALTER TABLE bookings ADD COLUMN IF NOT EXISTS open_period_agreed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE bookings ADD CONSTRAINT booking_table_interval_valid CHECK (
    table_id IS NULL OR agreed_end_at IS NULL OR agreed_end_at > scheduled_at
);
ALTER TABLE bookings DROP CONSTRAINT booking_table_interval;
