-- Photos of the ranch's paper forms, waiting to be entered.
-- Paste into Supabase > SQL Editor and Run once (safe to run again). Run the shed mode SQL first.
--
-- The photos go in the private harvest-photos bucket as paper/<id>.jpg, with a row here for each. They show hunters'
-- names, licenses and addresses, so the shed tablet can add them but can't list or open any.
create table if not exists public.form_photos (
  id          uuid primary key,
  taken_at    timestamptz not null,
  uploaded_at timestamptz not null default now(),
  uploaded_by text default (auth.jwt() ->> 'email'),
  entered_at  timestamptz             -- empty until the animals on it are in the records
);

alter table public.form_photos enable row level security;
drop policy if exists "ranch adds form photos"     on public.form_photos;
drop policy if exists "members read form photos"   on public.form_photos;
drop policy if exists "members change form photos" on public.form_photos;
create policy "ranch adds form photos"     on public.form_photos for insert to authenticated
  with check (public.is_ranch_member() or public.is_shed_device());
create policy "members read form photos"   on public.form_photos for select to authenticated using (public.is_ranch_member());
create policy "members change form photos" on public.form_photos for update to authenticated
  using (public.is_ranch_member()) with check (public.is_ranch_member());
revoke all on public.form_photos from anon, authenticated;
grant select, insert (id, taken_at), update (entered_at) on public.form_photos to authenticated;

-- Full accounts can already add and open anything in the bucket. This lets the shed add to paper/, and nothing more.
drop policy if exists "shed adds form photos" on storage.objects;
create policy "shed adds form photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'harvest-photos' and public.is_shed_device() and name ~ '^paper/[0-9a-f-]{36}\.jpg$');
notify pgrst, 'reload schema';
