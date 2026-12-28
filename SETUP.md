# Blanco Creek Ranch harvest log: setup guide

Live app: https://blanco-creek-ranch-harvest.netlify.app
Code: https://github.com/cnapier123/blanco-creek-ranch-harvest-app (pushing to main deploys automatically)

The app is a website that installs like an app. One copy works on the shed tablet (Android), iPhones, and any computer.

```
deer-tracker/
  app/                 the website (upload this folder to the host)
    index.html, app.js, styles.css, config.js, sw.js, manifest.webmanifest, icons
  supabase/schema.sql  database + security setup (paste into Supabase once)
```

## 1. Create the database (about 10 minutes)

1. Sign up at https://supabase.com (free plan) and create a project, for example "blanco-creek". Save the database password somewhere safe.
2. Open **SQL Editor > New query** and paste all of `supabase/schema.sql`.
   - Before you click **Run**, change the two example emails near the top (`shed@example.com`, `dad@example.com`) to the real ones. The shed account can be any email you control, such as a Gmail you make for the ranch.
3. **Authentication > Sign In / Providers**: turn **off** "Allow new users to sign up". Keep Email turned on.
4. **Authentication > Users > Add user > Create new user**: create the shed account and your dad's account, each with a strong password, and tick "Auto confirm user".
5. **Project Settings > API**: copy the **Project URL** and the **anon public** key into `app/config.js`.

To add someone later, create their user (step 4) and add their email in **Table Editor > allowed_users**.
Leave `role` as `full` for people. Use `shed` only for the shed tablet's account (see section 5).
To remove someone, delete their row in allowed_users. They lose access immediately.

## 2. Put the website online (about 5 minutes)

The easiest option is Netlify Drop:
1. Go to https://app.netlify.com/drop and sign up (free).
2. Drag the `app` folder onto the page. You get a link like `https://something.netlify.app`. You can rename the site in Site settings.
3. To update the app later, drag the new `app` folder onto the site's **Deploys** page.

GitHub Pages or Cloudflare Pages also work. The site must use https, or the offline mode won't turn on.

## 3. Set up the devices

- **Shed tablet (Android, Chrome):** open the link, go to **Setup**, and sign in with the shed account. Then use the Chrome menu and choose **Add to Home screen / Install app**. It stays signed in. In Setup, set the device name to "Skinning shed".
- **iPhone (Safari):** open the link, tap Share, then **Add to Home Screen**, and sign in from the installed icon.
- **Computer:** just open the link and sign in. The Records tab has **Download CSV** for Excel.

## 4. Add the ranch map

On a computer, sign in, open the **Map** tab and choose the map file. This is needed once; every signed-in device then gets it.
Use **Place** or **Move on map** to set a blind's spot. To swap the map later, use **Setup > Ranch map**.

## 5. Shed mode for the tablet

The shed account can log animals, fix the ones it logged that day, and print this season's TPWD log. Nothing else.

1. In **SQL Editor > New query**, paste all of `supabase/migrations/20261223170000_shed_mode.sql` and click **Run**.
2. **Authentication > Users > Add user > Create new user**: create the shed account with its own email and password, and tick "Auto confirm user".
3. **Table Editor > allowed_users > Insert row**: add that email and set `role` to `shed`.
4. In the **SQL Editor**, run `supabase/migrations/20261224180000_shed_tpwd_log.sql` the same way, so the tablet can open the TPWD log.
5. On the tablet, sign in with the shed account. The tabs should read Log animal, Today's entries and Setup.

How it behaves:
- Returning hunters' names are suggested, and their license and address show as "On file". The database fills them in, and the form never shows them. They do appear on the TPWD log. A license number carries over within a license year (September 1 to August 31), so each hunter's number is entered once a season.
- At midnight the day's entries leave the tablet. A fix made with no signal still goes through if it uploads by the end of the next day.
- **Today's entries > Print TPWD log** opens this season's log for each pasture, with hunters' licenses and addresses. It needs a signal, and is not saved on the tablet.
- If you sign in on the tablet with a full account, it goes back to shed mode when you sign out.
- If the tablet is lost, delete the shed row in `allowed_users` and it loses access immediately.

## 6. Enter harvest quotas

Run `supabase/migrations/20261223162000_harvest_quotas.sql` once in the Supabase SQL Editor. Then, once a season, type the
biologist's numbers into **Setup > Harvest quotas**. Summary shows how many are left in each pasture. Enter 0 for "none" and
leave a box blank for "no limit". Whitetail does count whatever their age. Whitetail bucks are sorted into management, trophy
and super trophy from age, main frame points and gross B&C score (the rules are `buckClass` in `app/app.js`). A buck that
fits both management and trophy counts as management. Every other buck from 3.5 up counts as management, with one color in
the bar for bucks under 150 and another for 150 and up. Bucks younger than 3.5 aren't counted, and bucks missing something
are listed with what they need. Axis bucks and does have quotas in River. Pigs have one quota, for the River pasture, with
boars and sows counted together.

Pigs are logged with the **Pig** button. Only the date is required. Boar or sow, age, blind, weight and hunter are optional.
They are saved to the River pasture and left off the TPWD field log. Run `supabase/migrations/20261223173000_pig_sex_optional.sql`
once first, so a pig can be saved without picking boar or sow.

## How security works

- Without signing in, nobody can read or change anything, even with the link and the key in config.js.
- Being signed in isn't enough by itself: the email also has to be in `allowed_users` (enforced by row-level security in the database).
- The shed account's limits are enforced by the database too, not just by hiding tabs.
- Public sign-ups are off, so only you can create accounts.
- Supabase encrypts data on its servers and in transit (https).
- "Delete" in the app only hides a record. Every edit and delete also keeps the previous version in `harvest_history`.

## Good to know

- **No signal?** Entries save on the tablet and upload automatically when the signal returns. The pill at the top right shows "All synced" or how many entries are waiting.
- **Free plan pause:** Supabase pauses a free project after about a week with no activity. In the off-season, open the dashboard and click **Restore**; no data is lost. Upgrade to Pro if you want it always on.
- **Weights:** enter live or dressed weight. The other is estimated using the ratio in Setup (default 0.78). Once 5 or more animals of a species have both weights entered, the ranch's own average is used instead.
- **Scores:** B&C is the typical whitetail method from the official form: spread credit plus both antlers, minus side-to-side differences and abnormal points. Each abnormal point is entered with its length and kind. As Boone and Crockett defines it, the gross score includes them; the net non-typical score, shown when a buck has any, adds them instead of taking them off. It's a green score, not an official entry. SCI needs only main beam length; tines and circumferences are optional extras, all added with no deductions.

## Enter the whitetail tag numbers

Run `supabase/migrations/20261224200000_tag_sets.sql` once in the Supabase SQL Editor. Then, once a season, type the tag
numbers from the first and last score sheet of each set into **Setup > Whitetail tags**. The app suggests the next tag
for the pasture and sex, shows the ranch's Buck # or Doe #, and warns about a used tag or one from another set. A
warning never blocks a save: tapping Save again keeps the tag as typed.

## Enter paper forms from photos

Run `supabase/migrations/20261224213000_form_photos.sql` once in the Supabase SQL Editor, before this version goes live.

1. **In the shed:** the tablet opens on the entry form, and typing the animal in there is the first choice. For an animal
   written on a paper form instead, tap **Take photo of the paper form** at the top. Photos wait on the tablet until there
   is a signal. The tablet can add form photos but can't open old ones.
2. **Every so often, on a full account:** open **Paper forms**, tap **Get photos** and send them to Claude in the ranch's
   Claude project. Check what Claude read, then ask for the block to paste.
3. Paste the block under **Add what Claude read** and tap **Show a preview**. Animals that are ready are ticked. Anything
   missing or hard to read is pointed out, and can be opened in the form to finish by hand. For an animal already in the
   records, the form fills in what is blank, such as the B&C score, and never changes what was entered before.
4. Tap **Save**. A photo leaves the list once all the animals on it are in the records.

The photos show hunters' names, licenses and addresses. They are kept in the private photo storage, under `paper/`.
