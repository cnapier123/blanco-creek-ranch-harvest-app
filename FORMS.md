# Reading photos of the ranch's paper forms

The shed takes photos of filled-in paper forms. The owner sends them in a batch to a Claude chat, checks what was read, and
pastes a JSON block into the app under **Paper forms > Add what Claude read** (`parseReadings` in `app/app.js`).

1. Read every photo. Show a short table of the animals, and list each value that is hard to read or looks wrong.
2. Once the owner has settled those, give the block in one code block, with `unsure` empty for anything they confirmed.

## The forms

- `buck_sheet`: "Whitetail Deer Score Sheet" with a Buck #, a state tag, antler drawings and measurements. One buck.
- `doe_sheet`: "Whitetail Deer Score Sheet, Does Only" with a Doe # and a state tag. One doe.
- `tpwd_log`: "TPWD Field Log and Cold Storage Record Book". One animal a line, pasture in the heading.

If a sheet and a log line are the same deer (same tag), combine them into one animal on the sheet's form, so its license
and address come along. Put the log's other animals in a `tpwd_log` form.

## Rules

- Copy only what is on the paper. Leave out blanks. Never work out, assume or complete a value.
- `tag`: the MLD tag number, digits only. Not the Buck # or Doe #.
- `date`: date of kill, YYYY-MM-DD. With no year written, use the latest such date that is not in the future.
- `sex`: `buck` or `doe`. `species`: `whitetail` for WT, `axis`, or as written.
- `age`: as written. `weight`: the number. `weight_kind`: `live` or `dressed`, only if the paper says. The app takes an
  unlabeled weight as field dressed, which is the ranch's usual.
- `blind`: the blind number, when someone wrote one on the sheet. The forms have no box for it.
- `lactating`: `yes` or `no`, for a doe, only if the paper says. A blank is not a `no`.
- `hunter`, `license`, `address`: as written. The landowner's or agent's signature is not the hunter.
- Measurements are inches and eighths: `17 3/8`, `17` or `3/8`. A scorer's `17-3` means `17 3/8`: write it that way.
- `measurements`: lines `F`, `G1` to `G7`, `H1` to `H4`. The Right Antler column is the one on the left. Follow each printed row
  across, because photos are often tilted.
- `abnormal_right`, `abnormal_left`: each length in the Abnormal Points box, with the kind of point after it if
  someone wrote it, such as `5 2/8 drop tine`. `inside_spread`: line D, not the spread credit.
- `total_right`, `total_left`, `grand_total`: as written on the sheet. The app uses them to catch a misread measurement.
- `unsure`: names of fields still in doubt, such as `tag`, `hunter`, `inside_spread`, `abnormal` or a line like `G2`. The app
  leaves those animals unticked.
- `photo`: the photo's file name, such as `form-1a2b3c4d`, when it has one. The app uses it to mark the photo as entered.

An animal that is already in the app can be sent again. Give everything on the paper: the app fills in only what is blank on
the saved record, and points out where the two disagree.

## The block

```json
{"forms": [
  {"photo": "form-1a2b3c4d", "form": "buck_sheet", "pasture": "Trophy", "animals": [
    {"tag": "1234567", "date": "2026-12-24", "species": "whitetail", "sex": "buck", "age": "5.5", "weight": "158", "blind": "12",
     "hunter": "Sam Example", "license": "", "address": "", "points_right": "5", "points_left": "5", "inside_spread": "18 2/8",
     "measurements": [{"line": "F", "right": "24 3/8", "left": "23 7/8"}, {"line": "G1", "right": "4 1/8", "left": "4"}],
     "abnormal_right": ["1 2/8"], "abnormal_left": [], "total_right": "", "total_left": "", "grand_total": "", "unsure": []}
  ]}
]}
```
