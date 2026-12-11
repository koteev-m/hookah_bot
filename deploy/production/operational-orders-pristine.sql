-- Run only before the first possible activation of the V155 writer.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT NOT EXISTS (SELECT FROM public.venues WHERE suspension_source IS NOT NULL)
   AND NOT EXISTS (SELECT FROM public.venue_subscriptions WHERE suspension_source IS NOT NULL)
   AND NOT EXISTS (SELECT FROM public.bookings WHERE open_period_agreed IS DISTINCT FROM false)
   AND NOT EXISTS (SELECT FROM public.visits WHERE operational_arrived_at IS NOT NULL
                  OR operational_ended_at IS NOT NULL OR operational_party_size IS NOT NULL)
   AND NOT EXISTS (SELECT FROM public.orders WHERE operational_visit_id IS NOT NULL
                  OR table_id IS NULL OR table_session_id IS NULL)
   AND NOT EXISTS (SELECT FROM public.staff_order_submissions);
COMMIT;
