-- Pre-activation only. A recovery of a serving V156 database must preserve new business state.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT NOT EXISTS (SELECT FROM public.tab WHERE type = 'ANONYMOUS' OR split_bill_label IS NOT NULL)
   AND NOT EXISTS (SELECT FROM public.venue_accounting_events WHERE tab_id IS NOT NULL)
   AND NOT EXISTS (SELECT FROM public.split_bill_tab_requests)
   AND NOT EXISTS (SELECT FROM public.order_tab_settlement_locks);
COMMIT;
