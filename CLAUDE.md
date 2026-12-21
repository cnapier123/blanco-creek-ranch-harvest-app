# Notes for Claude

- Plain HTML/CSS/JS app in `app/`, no build step. Netlify publishes `app/` (see netlify.toml) on every push to `main`.
- Live site: https://blanco-creek-ranch-harvest.netlify.app
- Netlify's plan only builds commits whose author is a member of the Netlify account. Author commits as
  `cnapier123 <41808641+cnapier123@users.noreply.github.com>` (set in this clone's git config), or the deploy is blocked
  with "Unrecognized Git contributor".
- When changing app files, bump `CACHE` in `app/sw.js` so installed devices pick up the new version.
- Database schema and security rules: `supabase/schema.sql` (Supabase project ref knsavnqrqiqzdvxuxdze). Database changes are
  applied by the owner in the Supabase SQL editor; never change the hosted database without asking.
