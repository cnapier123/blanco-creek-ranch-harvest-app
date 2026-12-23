-- Adds harvest quotas: how many animals to take per pasture each season.
-- Paste into Supabase > SQL Editor and Run once (safe to run again).
-- Run supabase/schema.sql first on a brand new database.

create table if not exists public.harvest_quotas (
  season_start smallint not null check (season_start between 2000 and 2100), -- 2026 means the 2026-27 season
  pasture      text not null check (pasture in ('River','Trophy')),
  grp          text not null,      -- which animals, e.g. 'whitetail-buck'; the list is QUOTA_GROUPS in app/app.js
  target       smallint check (target between 0 and 999), -- empty means no quota set
  updated_at   timestamptz not null default now(),
  updated_by   text,
  primary key (season_start, pasture, grp)
);

-- Stamp who changed a quota and when (same function the harvests table uses).
drop trigger if exists harvest_quotas_stamp on public.harvest_quotas;
create trigger harvest_quotas_stamp before insert or update on public.harvest_quotas
  for each row execute function public.harvests_stamp();

-- Signed in AND on the allowed list, or nothing. There is no delete: the app clears a quota by emptying it.
alter table public.harvest_quotas enable row level security;
drop policy if exists "members read quotas"   on public.harvest_quotas;
drop policy if exists "members add quotas"    on public.harvest_quotas;
drop policy if exists "members change quotas" on public.harvest_quotas;
create policy "members read quotas"   on public.harvest_quotas for select to authenticated using (public.is_ranch_member());
create policy "members add quotas"    on public.harvest_quotas for insert to authenticated with check (public.is_ranch_member());
create policy "members change quotas" on public.harvest_quotas for update to authenticated using (public.is_ranch_member()) with check (public.is_ranch_member());
revoke all on public.harvest_quotas from anon, authenticated;
grant select, insert, update on public.harvest_quotas to authenticated;
