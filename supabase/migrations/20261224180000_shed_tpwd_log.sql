-- TPWD log on the shed tablet.
-- Paste into Supabase > SQL Editor and Run once (safe to run again). Run the shed mode SQL first.
--
-- Lets the 'shed' account read this season's TPWD field log so it can be printed in the shed. That
-- includes hunters' names, license numbers and addresses, as on the paper log. It returns only the
-- log's columns: no weights, scores, photos, blinds, notes or earlier seasons. It can't change anything.
create or replace function public.shed_tpwd_log()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  -- Seasons run July 1 to June 30, the same as in the app.
  season_start date := make_date(extract(year from public.ranch_today())::int
    - case when extract(month from public.ranch_today()) < 7 then 1 else 0 end, 7, 1);
begin
  if not public.is_shed_device() then raise exception 'not allowed' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', id, 'tag_no', tag_no, 'harvest_date', harvest_date, 'species', species, 'species_other', species_other,
      'sex', sex, 'age', age, 'points_r', points_r, 'points_l', points_l, 'pasture', pasture,
      'hunter', hunter, 'hunter_license', hunter_license, 'hunter_address', hunter_address, 'created_at', created_at))
    from public.harvests
    where not deleted and harvest_date >= season_start and harvest_date < season_start + interval '1 year'), '[]');
end $$;

revoke all on function public.shed_tpwd_log() from public, anon;
grant execute on function public.shed_tpwd_log() to authenticated;
notify pgrst, 'reload schema';
