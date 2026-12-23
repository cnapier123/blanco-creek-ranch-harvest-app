-- Shed mode: a limited account for the skinning shed tablet.
-- Paste into Supabase > SQL Editor and Run once (safe to run again).
--
-- A 'shed' account can log animals and fix the ones it logged today. It cannot read any other
-- record, any hunter's address or license number, the edit history, or the ranch map.
-- Everyone already on the list stays 'full' and notices no change.

-- 1. A role for each approved email.
alter table public.allowed_users
  add column if not exists role text not null default 'full';
alter table public.allowed_users drop constraint if exists allowed_users_role_check;
alter table public.allowed_users add constraint allowed_users_role_check check (role in ('full', 'shed'));

-- is_ranch_member() now means FULL access. Every rule already built on it (records, history,
-- photos, map) shuts the shed account out without being rewritten.
create or replace function public.is_ranch_member()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.allowed_users
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and role = 'full'
  );
$$;
create or replace function public.is_shed_device()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.allowed_users
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and role = 'shed'
  );
$$;
-- The app asks this to know which screens to show. Null means not on the list.
create or replace function public.my_role()
returns text language sql stable security definer set search_path = public as $$
  select case when public.is_ranch_member() then 'full' when public.is_shed_device() then 'shed' end;
$$;

-- 2. The ranch day on which the shed logged a record. Empty for records logged any other way.
--    The server sets it, so changing the tablet's clock doesn't open up older records.
alter table public.harvests add column if not exists shed_day date;
create or replace function public.ranch_today()
returns date language sql stable as $$ select (now() at time zone 'America/Chicago')::date $$;

-- 3. Saving from the shed. The shed has no direct access to the harvests table; this is its only way in.
--    Returns one {id, status} per entry: 'saved', 'closed' (not the shed's to change) or 'error'.
--    A blank license or address is filled from what the ranch has on file for that hunter. The
--    tablet is never shown the value. License numbers carry over only within a license year,
--    which runs September 1 to August 31.
create or replace function public.license_year(d date)
returns int language sql immutable as $$
  select extract(year from d)::int - case when extract(month from d) < 9 then 1 else 0 end
$$;
create or replace function public.shed_save(entries jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  e jsonb; n public.harvests; o public.harvests; same boolean; out jsonb := '[]';
begin
  if not (public.is_shed_device() or public.is_ranch_member()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  for e in select value from jsonb_array_elements(entries) loop
    begin
      n := jsonb_populate_record(null::public.harvests, e);
      n.deleted := coalesce(n.deleted, false);
      n.created_at := least(coalesce(n.created_at, now()), now());
      select * into o from public.harvests where id = n.id for update;

      -- Yesterday's entries are accepted too, so a fix made with no signal still gets in.
      if o.id is not null and (o.shed_day is null or o.shed_day < public.ranch_today() - 1 or (o.deleted and not n.deleted)) then
        out := out || jsonb_build_object('id', e ->> 'id', 'status', 'closed');
        continue;
      end if;

      same := o.id is not null and lower(btrim(coalesce(o.hunter, ''))) = lower(btrim(coalesce(n.hunter, '')));
      n.hunter_license := coalesce(nullif(btrim(n.hunter_license), ''), case when same then o.hunter_license end, (
        select h.hunter_license from public.harvests h
        where lower(btrim(h.hunter)) = lower(btrim(n.hunter)) and nullif(btrim(h.hunter_license), '') is not null
          and not h.deleted and h.id <> n.id and public.license_year(h.harvest_date) = public.license_year(n.harvest_date)
        order by h.harvest_date desc, h.created_at desc limit 1));
      n.hunter_address := coalesce(nullif(btrim(n.hunter_address), ''), case when same then o.hunter_address end, (
        select h.hunter_address from public.harvests h
        where lower(btrim(h.hunter)) = lower(btrim(n.hunter)) and nullif(btrim(h.hunter_address), '') is not null
          and not h.deleted and h.id <> n.id
        order by h.harvest_date desc, h.created_at desc limit 1));

      if o.id is null then
        n.shed_day := public.ranch_today();
        insert into public.harvests select n.*;
      else
        -- A new column on the form has to be added here too.
        update public.harvests set
          harvest_date = n.harvest_date, species = n.species, species_other = n.species_other, sex = n.sex, age = n.age,
          pasture = n.pasture, lactating = n.lactating, weight_live = n.weight_live, weight_dressed = n.weight_dressed,
          weight_estimated = n.weight_estimated, hunter = n.hunter, hunter_license = n.hunter_license,
          hunter_address = n.hunter_address, tag_no = n.tag_no, points_r = n.points_r, points_l = n.points_l, notes = n.notes,
          bc = n.bc, bc_gross = n.bc_gross, bc_net = n.bc_net, sci = n.sci, sci_score = n.sci_score, blind = n.blind,
          shot_yards = n.shot_yards, photos = n.photos, shot_time = n.shot_time, weapon = n.weapon, caliber = n.caliber,
          shot_placement = n.shot_placement, ran_yards = n.ran_yards, deleted = n.deleted
        where id = n.id;
      end if;
      out := out || jsonb_build_object('id', e ->> 'id', 'status', 'saved');
    exception when others then
      out := out || jsonb_build_object('id', e ->> 'id', 'status', 'error', 'message', sqlerrm);
    end;
  end loop;
  return out;
end $$;

-- 4. What the shed can read: today's own entries without license or address, plus the lists the
--    form needs (hunter names, used tag numbers, average weight ratio, calibers, blind names).
create or replace function public.shed_sync()
returns jsonb language plpgsql stable security definer set search_path = public as $$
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
    'ratios', coalesce((
      select jsonb_object_agg(species, jsonb_build_object('r', r, 'n', n)) from (
        select species, avg(weight_dressed / weight_live) as r, count(*) as n from public.harvests
        where not deleted and weight_live > 0 and weight_dressed > 0 and weight_estimated is null group by species) x), '{}'),
    'calibers', coalesce((select jsonb_agg(distinct caliber) from public.harvests where not deleted and caliber <> ''), '[]'),
    'blinds', coalesce((select jsonb_agg(distinct jsonb_build_object('pasture', pasture, 'blind', blind)) from public.harvests where not deleted and blind <> ''), '[]')
  );
end $$;

-- 5. Photos: the shed can add new ones, and see those on today's entries plus the B&C diagram.
create or replace function public.shed_can_see_file(path text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_shed_device() and (path = 'forms/bc-diagram.jpg' or exists (
    select 1 from public.harvests h
    where h.id::text = split_part(path, '/', 1) and h.shed_day = public.ranch_today() and not h.deleted));
$$;
drop policy if exists "shed adds photos"  on storage.objects;
drop policy if exists "shed reads photos" on storage.objects;
create policy "shed adds photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'harvest-photos' and public.is_shed_device() and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$');
create policy "shed reads photos" on storage.objects for select to authenticated
  using (bucket_id = 'harvest-photos' and public.shed_can_see_file(name));

revoke all on function public.is_ranch_member(), public.is_shed_device(), public.my_role(), public.shed_save(jsonb),
  public.shed_sync(), public.shed_can_see_file(text) from public, anon;
grant execute on function public.is_ranch_member(), public.is_shed_device(), public.my_role(), public.shed_save(jsonb),
  public.shed_sync(), public.shed_can_see_file(text) to authenticated;
notify pgrst, 'reload schema';
