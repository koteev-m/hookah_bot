-- Existing venues stay in free mode. Public team visibility is not a grant.
ALTER TABLE venues ADD COLUMN duty_epoch VARCHAR(36);
ALTER TABLE venues ADD COLUMN duty_unattended_key VARCHAR(36);
ALTER TABLE venues ADD COLUMN duty_before_minutes INTEGER NOT NULL DEFAULT 30 CHECK (duty_before_minutes BETWEEN 0 AND 180);
ALTER TABLE venues ADD COLUMN duty_after_minutes INTEGER NOT NULL DEFAULT 60 CHECK (duty_after_minutes BETWEEN 0 AND 180);
ALTER TABLE venue_members ADD COLUMN duty_policy VARCHAR(8) NOT NULL DEFAULT 'SHIFT'
    CHECK (duty_policy IN ('SHIFT', 'VIEW', 'ALWAYS'));
ALTER TABLE venue_members ADD COLUMN duty_version VARCHAR(36);
-- Personal delivery is opt-in per membership and verified private Telegram address.
ALTER TABLE venue_members ADD COLUMN duty_telegram_subject BIGINT;
ALTER TABLE venue_members ADD COLUMN duty_telegram_since TIMESTAMP WITH TIME ZONE;

-- Keep the assignee when a public profile is unlinked or reassigned.
ALTER TABLE staff_shifts ADD COLUMN duty_subject_id BIGINT REFERENCES users(telegram_user_id);
ALTER TABLE staff_shifts ADD COLUMN duty_stopped_at TIMESTAMP WITH TIME ZONE;
UPDATE staff_shifts SET duty_subject_id = (
    SELECT p.linked_user_id FROM staff_profiles p
    WHERE p.venue_id = staff_shifts.venue_id AND p.id = staff_shifts.staff_profile_id
) WHERE NOT manually_marked_active AND starts_at IS NOT NULL AND ends_at IS NOT NULL;
CREATE INDEX idx_duty_plan ON staff_shifts(venue_id, duty_subject_id, shift_date);

-- Append-only. Off-plan reports use the first event as their root and never create a schedule slot.
CREATE TABLE staff_time_events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    venue_id BIGINT NOT NULL REFERENCES venues(id),
    shift_id BIGINT REFERENCES staff_shifts(id),
    extra_id BIGINT REFERENCES staff_time_events(id),
    subject_id BIGINT NOT NULL REFERENCES users(telegram_user_id),
    actor_id BIGINT NOT NULL REFERENCES users(telegram_user_id),
    actor_name VARCHAR(180) NOT NULL,
    subject_name VARCHAR(180) NOT NULL,
    kind VARCHAR(12) NOT NULL CHECK (kind IN ('ASSIGN','CHANGE','CANCEL','REPORT','CORRECT','RESOLVE','STOP')),
    occurred_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reason VARCHAR(500) NOT NULL CHECK (LENGTH(TRIM(reason)) > 0),
    previous_start TIMESTAMP WITH TIME ZONE,
    previous_end TIMESTAMP WITH TIME ZONE,
    previous_absent BOOLEAN NOT NULL DEFAULT FALSE,
    value_start TIMESTAMP WITH TIME ZONE,
    value_end TIMESTAMP WITH TIME ZONE,
    absent BOOLEAN NOT NULL DEFAULT FALSE,
    CHECK (extra_id IS NULL OR shift_id IS NULL),
    CHECK ((value_start IS NULL AND value_end IS NULL AND (absent OR kind='STOP'))
        OR (value_start IS NOT NULL AND value_end IS NOT NULL AND value_end>value_start AND NOT absent))
);
CREATE INDEX idx_time_subject ON staff_time_events(venue_id, subject_id, id);
CREATE INDEX idx_time_shift ON staff_time_events(venue_id, shift_id, id);
CREATE INDEX idx_time_extra ON staff_time_events(venue_id, extra_id, id);
