# Notes for Claude

- Plain HTML/CSS/JS app in `app/`, no build step. Netlify publishes `app/` (see netlify.toml) on every push to `main`.
- Live site: https://blanco-creek-ranch-harvest.netlify.app
- The repo is public because Netlify's free plan blocks builds from non-member contributors on private repos. Keep hunter
  names, licenses, addresses and other records out of the repo; they live only in Supabase.
- The ranch map image and blind locations are private too: they live in the `harvest-photos` bucket at `map/ranch-map.jpg` (blind
  spots are JSON appended to that JPEG). Never commit the map, the coordinates, or a screenshot showing them.
- The B&C scoring diagram is Boone and Crockett's artwork: it lives only in the same bucket at `forms/bc-diagram.jpg`
  (uploaded once in the app). Never commit it or a screenshot showing it.
- When changing app files, bump `CACHE` in `app/sw.js` so installed devices pick up the new version.
- Database schema and security rules: `supabase/schema.sql` (Supabase project ref knsavnqrqiqzdvxuxdze). Database changes are
  applied by the owner in the Supabase SQL editor; never change the hosted database without asking.
- When asked to read photos of the ranch's paper forms, follow `FORMS.md`. The readings hold hunters' details: give them in the
  chat only, never in the repo.
- `reports/morning-email.gs` holds copies of the quota rules, tag checks and blind lists from `app/app.js`. Change both together.
  Scripts in `reports/` run in the owner's Google Apps Script: merging changes nothing until the owner pastes the new file there.
