-- Preserve V163 plan identity and history. Only explicit manual choices can enable publication.
CREATE TABLE staff_today_visibility (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    venue_id BIGINT NOT NULL,
    staff_profile_id BIGINT NOT NULL,
    visibility_date DATE NOT NULL,
    is_visible BOOLEAN NOT NULL DEFAULT FALSE,
    updated_by_user_id BIGINT NOT NULL REFERENCES users(telegram_user_id) ON DELETE RESTRICT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT staff_today_profile_fk FOREIGN KEY (venue_id, staff_profile_id)
        REFERENCES staff_profiles(venue_id, id) ON DELETE CASCADE,
    CONSTRAINT staff_today_one_per_date UNIQUE (venue_id, visibility_date, staff_profile_id)
);

INSERT INTO staff_today_visibility
    (venue_id, staff_profile_id, visibility_date, is_visible, updated_by_user_id, created_at, updated_at)
SELECT s.venue_id, s.staff_profile_id, s.shift_date,
       CASE WHEN s.status = 'active' AND s.manually_marked_active AND s.is_guest_visible
                 AND p.is_guest_visible AND p.published_at IS NOT NULL AND p.disabled_at IS NULL
                 AND (p.linked_user_id IS NULL OR EXISTS (
                     SELECT 1 FROM venue_members m WHERE m.venue_id = p.venue_id AND m.user_id = p.linked_user_id
                 ))
            THEN TRUE ELSE FALSE END,
       COALESCE(s.updated_by_user_id, s.created_by_user_id), s.created_at, s.updated_at
FROM staff_shifts s
JOIN staff_profiles p ON p.venue_id = s.venue_id AND p.id = s.staff_profile_id
WHERE s.manually_marked_active OR s.is_guest_visible
   OR (s.status = 'canceled' AND s.starts_at IS NULL AND s.ends_at IS NULL);

-- A legacy display-only row retains its original identity and date. It cannot occupy a plan slot.
ALTER TABLE staff_shifts ADD COLUMN legacy_today_only BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE staff_shifts
SET legacy_today_only = TRUE
WHERE starts_at IS NULL AND ends_at IS NULL
  AND ((status = 'active' AND manually_marked_active) OR status = 'canceled')
  AND duty_subject_id IS NULL AND duty_stopped_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM staff_time_events e WHERE e.shift_id = staff_shifts.id);
ALTER TABLE staff_shifts ADD CONSTRAINT staff_shifts_legacy_today_check CHECK (
    NOT legacy_today_only OR (
        starts_at IS NULL AND ends_at IS NULL AND duty_subject_id IS NULL AND duty_stopped_at IS NULL
        AND ((status = 'active' AND manually_marked_active) OR status = 'canceled')
    )
);
ALTER TABLE staff_shifts DROP CONSTRAINT staff_shifts_one_per_profile_date;
ALTER TABLE staff_shifts ADD CONSTRAINT staff_shifts_one_per_profile_date
    UNIQUE (staff_profile_id, shift_date, legacy_today_only);
