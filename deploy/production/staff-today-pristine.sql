-- Closed cutover only, before any new decisions. Never replay this projection on recovery.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
WITH expected AS (
    SELECT s.venue_id, s.staff_profile_id, s.shift_date,
           (s.status = 'active' AND s.manually_marked_active AND s.is_guest_visible
            AND p.is_guest_visible AND p.published_at IS NOT NULL AND p.disabled_at IS NULL
            AND (p.linked_user_id IS NULL OR EXISTS (
                SELECT FROM public.venue_members m
                WHERE m.venue_id = p.venue_id AND m.user_id = p.linked_user_id))) IS TRUE AS visible,
           coalesce(s.updated_by_user_id, s.created_by_user_id), s.created_at, s.updated_at
    FROM public.staff_shifts s
    JOIN public.staff_profiles p ON (p.venue_id, p.id) = (s.venue_id, s.staff_profile_id)
    WHERE s.is_guest_visible OR s.manually_marked_active
       OR (s.starts_at IS NULL AND s.ends_at IS NULL AND s.status = 'canceled')
), actual AS (
    SELECT venue_id, staff_profile_id, visibility_date, is_visible, updated_by_user_id, created_at, updated_at
    FROM public.staff_today_visibility
)
SELECT NOT EXISTS ((TABLE expected EXCEPT ALL TABLE actual) UNION ALL (TABLE actual EXCEPT ALL TABLE expected))
   AND NOT EXISTS (
       SELECT FROM public.staff_shifts s
       WHERE s.legacy_today_only IS DISTINCT FROM (
           s.starts_at IS NULL AND s.ends_at IS NULL AND s.duty_subject_id IS NULL AND s.duty_stopped_at IS NULL
           AND ((s.status = 'active' AND s.manually_marked_active) OR s.status = 'canceled')
           AND NOT EXISTS (SELECT FROM public.staff_time_events e WHERE e.shift_id = s.id)
       )
   );
COMMIT;
