-- Additional V160 preconditions. Existing website users and credentials must be retained.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SELECT to_regclass('public.browser_identities') IS NULL
   AND to_regclass('public.table_browser_visits') IS NULL
   AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.browser_sessions'::regclass
                   AND NOT attisdropped AND attname = 'guest_only');
COMMIT;
