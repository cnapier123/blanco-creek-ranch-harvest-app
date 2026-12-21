-- Adds the TPWD field log columns. Paste into Supabase > SQL Editor and Run once.
alter table public.harvests
  add column if not exists tag_no         text,
  add column if not exists points_r       smallint check (points_r >= 0),
  add column if not exists points_l       smallint check (points_l >= 0),
  add column if not exists hunter_license text,
  add column if not exists hunter_address text;
create index if not exists harvests_tag_no on public.harvests (tag_no);
