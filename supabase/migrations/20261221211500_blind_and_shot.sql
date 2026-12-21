-- Adds blind and shot distance. Paste into Supabase > SQL Editor and Run once.
alter table public.harvests
  add column if not exists blind      text,
  add column if not exists shot_yards smallint check (shot_yards > 0);
