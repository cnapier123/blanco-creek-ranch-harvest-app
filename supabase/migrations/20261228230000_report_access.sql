-- Lets the email scripts (reports/*.gs), which use the project's secret key, read what they report on.
-- Paste into Supabase > SQL Editor and Run once (safe to run again).
-- Read only, and only for the secret key: the app, the shed tablet and the public key gain nothing.
grant select on public.harvests, public.harvest_quotas, public.tag_sets, public.form_photos to service_role;
notify pgrst, 'reload schema';
