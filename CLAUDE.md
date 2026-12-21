# Notes for Claude

- Plain HTML/CSS/JS app in `app/`, no build step. Netlify publishes `app/` (see netlify.toml) on every push to `main`.
- Live site: https://blanco-creek-ranch-harvest.netlify.app
- The repo is public because Netlify's free plan blocks builds from non-member contributors on private repos. Keep hunter
  names, licenses, addresses and other records out of the repo; they live only in Supabase.
- When changing app files, bump `CACHE` in `app/sw.js` so installed devices pick up the new version.
- Database schema and security rules: `supabase/schema.sql` (Supabase project ref knsavnqrqiqzdvxuxdze). Database changes are
  applied by the owner in the Supabase SQL editor; never change the hosted database without asking.
