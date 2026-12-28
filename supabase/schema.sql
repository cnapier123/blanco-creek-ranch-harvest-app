-- Blanco Creek Ranch harvest log: database setup.
-- Paste this whole file into Supabase > SQL Editor > New query, then Run.
-- Safe to run more than once.

-- 1. Who is allowed in. Only these emails can use the app.
create table if not exists public.allowed_users (
  email text primary key,
  name  text,
  added_at timestamptz not null default now()
);
-- 'full' sees everything; 'shed' is the limited account for the shed tablet.
alter table public.allowed_users
  add column if not exists role text not null default 'full' check (role in ('full', 'shed'));
alter table public.allowed_users enable row level security;
-- No policies on allowed_users: the app cannot read or change it. Edit it in the Supabase dashboard only.

-- Approved emails: add each person in Supabase > Table Editor > allowed_users > Insert row.
-- (Or uncomment and edit the lines below before running.)
-- insert into public.allowed_users (email, name) values
--   ('you@example.com', 'Your name')
-- on conflict (email) do nothing;

create or replace function public.is_ranch_member()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.allowed_users
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and role = 'full'
  );
$$;
revoke all on function public.is_ranch_member() from public;
grant execute on function public.is_ranch_member() to authenticated;

-- 2. The harvest records.
create table if not exists public.harvests (
  id               uuid primary key,
  harvest_date     date not null,
  species          text not null check (species in ('whitetail','axis','other')),
  species_other    text,
  sex              text not null check (sex in ('buck','doe')),
  age              text,
  pasture          text not null check (pasture in ('River','Trophy')),
  lactating        boolean,
  weight_live      numeric(6,1) check (weight_live > 0),
  weight_dressed   numeric(6,1) check (weight_dressed > 0),
  weight_estimated text check (weight_estimated in ('live','dressed')),
  hunter           text,
  hunter_license   text,
  hunter_address   text,
  tag_no           text,
  points_r         smallint check (points_r >= 0),
  points_l         smallint check (points_l >= 0),
  notes            text,
  bc               jsonb,          -- raw B&C measurements as entered
  bc_gross         numeric(7,3),
  bc_net           numeric(7,3),
  sci              jsonb,          -- raw SCI measurements as entered
  sci_score        numeric(7,3),
  entered_by       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  updated_by       text,
  deleted          boolean not null default false
);
create index if not exists harvests_updated_at on public.harvests (updated_at);
create index if not exists harvests_date on public.harvests (harvest_date);

-- The server stamps every change, so devices with wrong clocks still sync correctly.
create or replace function public.harvests_stamp()
returns trigger language plpgsql as $$
begin
  new.updated_at := clock_timestamp();
  new.updated_by := coalesce(auth.jwt() ->> 'email', new.updated_by);
  return new;
end $$;
drop trigger if exists harvests_stamp on public.harvests;
create trigger harvests_stamp before insert or update on public.harvests
  for each row execute function public.harvests_stamp();

-- 3. History: every edit or delete keeps a copy of the old version.
create table if not exists public.harvest_history (
  hist_id    bigserial primary key,
  changed_at timestamptz not null default now(),
  changed_by text,
  old_row    jsonb not null
);
alter table public.harvest_history enable row level security;
drop policy if exists "members read history" on public.harvest_history;
create policy "members read history" on public.harvest_history
  for select to authenticated using (public.is_ranch_member());

create or replace function public.harvests_keep_history()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.harvest_history (changed_by, old_row)
  values (auth.jwt() ->> 'email', to_jsonb(old));
  return new;
end $$;
drop trigger if exists harvests_history on public.harvests;
create trigger harvests_history after update on public.harvests
  for each row execute function public.harvests_keep_history();

-- 4. Row-level security: signed in AND on the allowed list, or nothing.
alter table public.harvests enable row level security;
drop policy if exists "members read"   on public.harvests;
drop policy if exists "members add"    on public.harvests;
drop policy if exists "members change" on public.harvests;
create policy "members read"   on public.harvests for select to authenticated using (public.is_ranch_member());
create policy "members add"    on public.harvests for insert to authenticated with check (public.is_ranch_member());
create policy "members change" on public.harvests for update to authenticated using (public.is_ranch_member()) with check (public.is_ranch_member());
-- No delete policy: the app marks records deleted=true instead, so nothing is lost for good.

revoke all on public.harvests from anon;
revoke all on public.harvest_history from anon;
revoke all on public.allowed_users from anon, authenticated;

-- Harvest quotas: see supabase/migrations/20261223162000_harvest_quotas.sql (run it after this file).

-- Handy view for spreadsheets and reports (respects the same security).
create or replace view public.harvests_active with (security_invoker = true) as
  select * from public.harvests where not deleted;

-- Columns added after the first release (safe on new and existing databases).
alter table public.harvests
  add column if not exists tag_no text,
  add column if not exists points_r smallint,
  add column if not exists points_l smallint,
  add column if not exists hunter_license text,
  add column if not exists hunter_address text;

-- Pigs (species 'other') can be logged without a sex.
alter table public.harvests alter column sex drop not null;
alter table public.harvests drop constraint if exists harvests_sex_needed;
alter table public.harvests add constraint harvests_sex_needed check (sex is not null or species = 'other');

alter table public.harvests
  add column if not exists blind text,
  add column if not exists shot_yards smallint,
  add column if not exists photos jsonb;
-- Photo storage bucket and its policies: see supabase/migrations/20261221212000_blind_shot_photos.sql
alter table public.harvests
  add column if not exists shot_time time,
  add column if not exists weapon text,
  add column if not exists caliber text,
  add column if not exists shot_placement text,
  add column if not exists ran_yards smallint;
-- Shed tablet account (role 'shed'): after this file and the photo migration, run
-- supabase/migrations/20261223170000_shed_mode.sql
-- and then supabase/migrations/20261224180000_shed_tpwd_log.sql
-- and then supabase/migrations/20261224200000_tag_sets.sql (also needed for the Whitetail tags boxes in Setup)
-- Photos of paper forms: supabase/migrations/20261224213000_form_photos.sql
-- Email scripts in reports/: supabase/migrations/20261228230000_report_access.sql
