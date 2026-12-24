-- Whitetail tag sets: the first and last tag number for each pasture and sex, each season.
-- Paste into Supabase > SQL Editor and Run once (safe to run again). Run the shed mode SQL first.
--
-- Also gives the shed tablet the tag sets, and the pasture and sex each used whitetail tag went to this
-- season, so it can suggest the right next tag. It adds no hunter details.

create table if not exists public.tag_sets (
  season_start smallint not null check (season_start between 2000 and 2100), -- 2026 means the 2026-27 season
  pasture      text not null check (pasture in ('River','Trophy')),
  sex          text not null check (sex in ('buck','doe')),
  first_tag    integer,            -- both empty means the set is not entered
  last_tag     integer,
  updated_at   timestamptz not null default now(),
  updated_by   text,
  primary key (season_start, pasture, sex),
  check ((first_tag is null) = (last_tag is null) and last_tag >= first_tag)
);

-- Stamp who changed a set and when (same function the harvests table uses).
drop trigger if exists tag_sets_stamp on public.tag_sets;
create trigger tag_sets_stamp before insert or update on public.tag_sets
  for each row execute function public.harvests_stamp();

-- Full accounts only. The shed reads the sets through shed_sync() and can't change them.
alter table public.tag_sets enable row level security;
drop policy if exists "members read tag sets"   on public.tag_sets;
drop policy if exists "members add tag sets"    on public.tag_sets;
drop policy if exists "members change tag sets" on public.tag_sets;
create policy "members read tag sets"   on public.tag_sets for select to authenticated using (public.is_ranch_member());
create policy "members add tag sets"    on public.tag_sets for insert to authenticated with check (public.is_ranch_member());
create policy "members change tag sets" on public.tag_sets for update to authenticated using (public.is_ranch_member()) with check (public.is_ranch_member());
revoke all on public.tag_sets from anon, authenticated;
grant select, insert, update on public.tag_sets to authenticated;

-- What the shed can read. Same as in the shed mode SQL, plus tag_use and tag_sets.
create or replace function public.shed_sync()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  -- Seasons run July 1 to June 30, the same as in the app.
  season_start date := make_date(extract(year from public.ranch_today())::int
    - case when extract(month from public.ranch_today()) < 7 then 1 else 0 end, 7, 1);
begin
  if not public.is_shed_device() then raise exception 'not allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'entries', coalesce((
      select jsonb_agg((to_jsonb(h) - 'hunter_license' - 'hunter_address' - 'updated_by') || jsonb_build_object(
        'has_license', nullif(btrim(h.hunter_license), '') is not null, 'has_address', nullif(btrim(h.hunter_address), '') is not null))
      from public.harvests h where h.shed_day = public.ranch_today() and not h.deleted), '[]'),
    'hunters', coalesce((
      select jsonb_agg(jsonb_build_object('name', x.name, 'lic', x.lic, 'addr', x.addr) order by x.name) from (
        select (array_agg(btrim(hunter) order by harvest_date desc, created_at desc))[1] as name,
          bool_or(nullif(btrim(hunter_license), '') is not null and public.license_year(harvest_date) = public.license_year(public.ranch_today())) as lic,
          bool_or(nullif(btrim(hunter_address), '') is not null) as addr
        from public.harvests where not deleted and btrim(hunter) <> '' group by lower(btrim(hunter))) x), '[]'),
    'tags', coalesce((select jsonb_agg(distinct tag_no) from public.harvests where not deleted and tag_no is not null), '[]'),
    'tag_use', coalesce((
      select jsonb_agg(jsonb_build_object('tag_no', tag_no, 'pasture', pasture, 'sex', sex)) from public.harvests
      where not deleted and tag_no is not null and species = 'whitetail'
        and harvest_date >= season_start and harvest_date < season_start + interval '1 year'), '[]'),
    'tag_sets', coalesce((
      select jsonb_agg(jsonb_build_object('season_start', t.season_start, 'pasture', t.pasture, 'sex', t.sex, 'first_tag', t.first_tag, 'last_tag', t.last_tag)
        order by t.season_start, t.pasture, t.sex) from public.tag_sets t where t.first_tag is not null), '[]'),
    'ratios', coalesce((
      select jsonb_object_agg(species, jsonb_build_object('r', r, 'n', n)) from (
        select species, avg(weight_dressed / weight_live) as r, count(*) as n from public.harvests
        where not deleted and weight_live > 0 and weight_dressed > 0 and weight_estimated is null group by species) x), '{}'),
    'calibers', coalesce((select jsonb_agg(distinct caliber) from public.harvests where not deleted and caliber <> ''), '[]'),
    'blinds', coalesce((select jsonb_agg(distinct jsonb_build_object('pasture', pasture, 'blind', blind)) from public.harvests where not deleted and blind <> ''), '[]')
  );
end $$;

revoke all on function public.shed_sync() from public, anon;
grant execute on function public.shed_sync() to authenticated;
notify pgrst, 'reload schema';
