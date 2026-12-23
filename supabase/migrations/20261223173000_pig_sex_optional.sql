-- Lets a pig be logged without picking boar or sow. Whitetail and axis still need a sex.
-- Paste into Supabase > SQL Editor and Run once (safe to run again). Run it before the app version with
-- the short pig form goes live. No existing record changes.
alter table public.harvests alter column sex drop not null;
alter table public.harvests drop constraint if exists harvests_sex_needed;
alter table public.harvests add constraint harvests_sex_needed check (sex is not null or species = 'other');
