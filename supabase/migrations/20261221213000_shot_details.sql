-- Adds optional shot details. Paste into Supabase > SQL Editor and Run once (safe to run again).
alter table public.harvests
  add column if not exists shot_time      time,
  add column if not exists weapon         text,
  add column if not exists caliber        text,
  add column if not exists shot_placement text,
  add column if not exists ran_yards      smallint check (ran_yards >= 0);
