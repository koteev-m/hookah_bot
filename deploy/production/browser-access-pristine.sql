-- Closed cutover only. Legacy work sessions may exist, but migration never enrolls a browser.
\if :{?browser_partial_159}
\else
\set browser_partial_159 0
\endif
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SELECT NOT EXISTS (SELECT FROM public.users WHERE telegram_subject IS DISTINCT FROM telegram_user_id)
\if :browser_partial_159
   AND to_regclass('public.browser_accounts') IS NULL
   AND to_regclass('public.browser_passkeys') IS NULL
   AND to_regclass('public.browser_recovery_codes') IS NULL
   AND to_regclass('public.browser_sessions') IS NULL
   AND to_regclass('public.browser_challenges') IS NULL
   AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.staff_work_sessions'::regclass
                   AND NOT attisdropped AND attname IN ('browser_device_id', 'browser_logged_out'))
\else
   AND NOT EXISTS (SELECT FROM public.browser_accounts)
   AND NOT EXISTS (SELECT FROM public.browser_passkeys)
   AND NOT EXISTS (SELECT FROM public.browser_recovery_codes)
   AND NOT EXISTS (SELECT FROM public.browser_sessions)
   AND NOT EXISTS (SELECT FROM public.browser_challenges)
   AND NOT EXISTS (SELECT FROM public.staff_work_sessions
                   WHERE browser_device_id IS NOT NULL OR browser_logged_out IS DISTINCT FROM false)
\endif
;
COMMIT;
