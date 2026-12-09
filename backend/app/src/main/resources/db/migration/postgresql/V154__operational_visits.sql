ALTER TABLE visits ADD COLUMN operational_arrived_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE visits ADD COLUMN operational_ended_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE visits ADD CONSTRAINT visits_operational_interval CHECK (
    operational_ended_at IS NULL OR
    (operational_arrived_at IS NOT NULL AND operational_ended_at >= operational_arrived_at)
);
CREATE INDEX visits_operational_by_venue ON visits (venue_id, operational_ended_at, operational_arrived_at);
