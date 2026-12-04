SELECT NOT EXISTS (SELECT FROM public.venue_branding)
   AND NOT EXISTS (SELECT FROM public.venue_branding_assets);
