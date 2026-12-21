-- Adds blind, shot distance and antler photos.
-- Paste into Supabase > SQL Editor and Run once (safe to run again).

-- 1. New columns on each harvest record
alter table public.harvests
  add column if not exists blind      text,
  add column if not exists shot_yards smallint check (shot_yards > 0),
  add column if not exists photos     jsonb;   -- list of photo file paths in the bucket below

-- 2. Private photo bucket: not public, JPEGs only, up to 5 MB each
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('harvest-photos', 'harvest-photos', false, 5242880, array['image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg'];

-- 3. Only signed-in people on the allowed_users list can see or add photos.
--    No delete policy: photos can't be deleted from the app.
drop policy if exists "ranch members read photos"   on storage.objects;
drop policy if exists "ranch members add photos"    on storage.objects;
drop policy if exists "ranch members update photos" on storage.objects;
create policy "ranch members read photos" on storage.objects for select to authenticated
  using (bucket_id = 'harvest-photos' and public.is_ranch_member());
create policy "ranch members add photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'harvest-photos' and public.is_ranch_member());
create policy "ranch members update photos" on storage.objects for update to authenticated
  using (bucket_id = 'harvest-photos' and public.is_ranch_member())
  with check (bucket_id = 'harvest-photos' and public.is_ranch_member());
