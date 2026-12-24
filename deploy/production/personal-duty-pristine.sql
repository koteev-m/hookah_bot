-- Closed acceptance only. A populated V163 restore must retain its own settings and history.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SELECT NOT EXISTS (SELECT FROM public.staff_time_events)
   AND NOT EXISTS (
       SELECT FROM public.venues
       WHERE duty_epoch IS NOT NULL OR duty_unattended_key IS NOT NULL
          OR duty_before_minutes <> 30 OR duty_after_minutes <> 60
   )
   AND NOT EXISTS (
       SELECT FROM public.venue_members
       WHERE duty_version IS NOT NULL OR duty_policy <> 'SHIFT'
          OR duty_telegram_subject IS NOT NULL OR duty_telegram_since IS NOT NULL
   )
   AND NOT EXISTS (
       SELECT FROM public.staff_shifts s
       LEFT JOIN public.staff_profiles p ON p.venue_id = s.venue_id AND p.id = s.staff_profile_id
       WHERE p.id IS NULL OR s.duty_stopped_at IS NOT NULL OR s.duty_subject_id IS DISTINCT FROM
           CASE WHEN NOT s.manually_marked_active AND s.starts_at IS NOT NULL AND s.ends_at IS NOT NULL
                THEN p.linked_user_id END
   );
COMMIT;
