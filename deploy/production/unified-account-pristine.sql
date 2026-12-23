-- Only for the closed transition from V160. Never apply to a populated restore.
\if :{?unified_partial_161}
\else
\set unified_partial_161 0
\endif
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SELECT NOT EXISTS (SELECT FROM public.browser_identities)
   AND NOT EXISTS (SELECT FROM public.browser_sessions WHERE guest_only IS DISTINCT FROM false)
\if :unified_partial_161
   AND to_regclass('public.table_browser_visits') IS NULL
\else
   AND NOT EXISTS (SELECT FROM public.table_browser_visits)
\endif
;
COMMIT;
