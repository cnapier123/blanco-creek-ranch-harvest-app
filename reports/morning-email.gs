/**
 * Blanco Creek Ranch harvest log: morning email and full-quota alert.
 *
 * Add this as its own script file in the same Apps Script project as weekly-email.gs. It uses the
 * SUPABASE_URL, SUPABASE_SECRET_KEY and SITE_URL already saved in that project's Script Properties.
 * It needs supabase/migrations/20261228230000_report_access.sql run once in Supabase.
 *
 * Both emails go only to the Google account that runs this script. They ignore RECIPIENTS, the
 * weekly email's list.
 *
 * Run setupMorning() once. It schedules both and sends a sample:
 *   sendMorningEmail  every day between 6 and 7 AM Central, only if something was logged the day before
 *   checkQuotas       every 15 minutes, and emails once when a quota fills up
 * Run stopMorning() to turn both off.
 *
 * The quota rules and tag checks are copies of the ones in app/app.js (QUOTA_GROUPS, framePoints,
 * buckClass, tagProblem, BLINDS). Change them in both places.
 */

var MORNING_TZ = 'America/Chicago';

function setupMorning() {
  var now = new Date(), data = morningLoad(now); // stops here if the database can't be read
  morningRemoveTriggers();
  // Everything logged before today counts as already reported, so the first email isn't the whole season.
  morningSaveSeen(data.rows.filter(function (r) { return Date.parse(r.created_at) < morningMidnight(now).getTime(); }).map(function (r) { return r.id; }));
  var p = PropertiesService.getScriptProperties();
  p.setProperty('MORNING_FORMS_FROM', morningMidnight(now).toISOString());
  p.setProperty('MORNING_FULL', JSON.stringify(morningNewlyFull(morningQuotas(data, now), {}).full));

  var last = data.rows.filter(function (r) { return !r.deleted; })
    .sort(function (a, b) { return Date.parse(b.created_at) - Date.parse(a.created_at); }).slice(0, 5);
  var mail = morningBuild(data, last, data.forms, now, true);
  morningSend(mail);

  ScriptApp.newTrigger('sendMorningEmail').timeBased().everyDays(1).atHour(6).inTimezone(MORNING_TZ).create();
  ScriptApp.newTrigger('checkQuotas').timeBased().everyMinutes(15).create();
}

function stopMorning() { morningRemoveTriggers(); }

function morningRemoveTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['sendMorningEmail', 'checkQuotas'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
}

function sendMorningEmail() {
  var p = PropertiesService.getScriptProperties(), now = new Date(), data = morningLoad(now);
  var seen = morningLoadSeen(), midnight = morningMidnight(now);
  // Compared with what was already reported, not just with yesterday's date, so an animal logged with no
  // signal still gets into the next email whenever the tablet manages to send it.
  var fresh = morningFresh(data.rows, seen, now, midnight);
  var from = Date.parse(p.getProperty('MORNING_FORMS_FROM') || 0);
  var newForms = data.forms.some(function (f) { var t = Date.parse(f.uploaded_at); return t >= from && t < midnight.getTime(); });
  if (fresh.length || newForms) morningSend(morningBuild(data, fresh, data.forms, now, false));
  // Saved only after the email went out, so a failed morning is picked up the next day.
  if (fresh.length) morningSaveSeen(Object.keys(seen).concat(fresh.map(function (r) { return r.id; })));
  p.setProperty('MORNING_FORMS_FROM', midnight.toISOString());
}

function checkQuotas() {
  var p = PropertiesService.getScriptProperties(), now = new Date(), data = morningLoad(now, true);
  var res = morningNewlyFull(morningQuotas(data, now), JSON.parse(p.getProperty('MORNING_FULL') || '{}'));
  if (res.fresh.length) morningSend(morningQuotaMail(res.fresh, p.getProperty('SITE_URL') || ''));
  p.setProperty('MORNING_FULL', JSON.stringify(res.full));
}

function morningSend(mail) {
  var me = Session.getEffectiveUser().getEmail();
  if (!me) throw new Error('Google did not say which account is running this script, so no email was sent.');
  GmailApp.sendEmail(me, mail.subject, mail.text, { htmlBody: mail.html, name: 'Blanco Creek harvest log' });
}

function morningGet(path) {
  var p = PropertiesService.getScriptProperties(), url = p.getProperty('SUPABASE_URL'), key = p.getProperty('SUPABASE_SECRET_KEY');
  if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY in Script Properties.');
  var all = [], page;
  do { // the database hands back a limited number of rows at a time
    var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/rest/v1/' + path + '&limit=1000&offset=' + all.length, { headers: { apikey: key }, muteHttpExceptions: true });
    var code = res.getResponseCode(), body = res.getContentText();
    if (body.indexOf('42501') >= 0) throw new Error('Supabase won\'t let this script read ' + path.split('?')[0] + ' yet. Run the "report access" SQL in Supabase first, then try again.');
    if (code !== 200) throw new Error('Supabase said ' + code + ': ' + body);
    page = JSON.parse(body);
    all = all.concat(page);
  } while (page.length === 1000);
  return all;
}

function morningLoad(now, quotasOnly) {
  var y = morningSeasonYear(morningDay(now));
  var cols = 'id,harvest_date,species,species_other,sex,age,pasture,tag_no,hunter,points_r,points_l,bc,bc_gross,deleted,created_at';
  var data = {
    rows: morningGet('harvests?order=id.asc&select=' + (quotasOnly ? cols + '&deleted=eq.false&harvest_date=gte.' + y + '-07-01'
      : cols + ',sci_score,weight_live,weight_dressed,weight_estimated,lactating,blind,photos,hunter_license,hunter_address')),
    quotas: morningGet('harvest_quotas?order=pasture.asc,grp.asc&select=pasture,grp,target&target=not.is.null&season_start=eq.' + y),
    tagSets: [], forms: [], site: PropertiesService.getScriptProperties().getProperty('SITE_URL') || ''
  };
  if (!quotasOnly) {
    data.tagSets = morningGet('tag_sets?order=season_start.asc,pasture.asc,sex.asc&select=season_start,pasture,sex,first_tag,last_tag&first_tag=not.is.null');
    data.forms = morningGet('form_photos?order=id.asc&select=id,uploaded_at&entered_at=is.null');
  }
  return data;
}

// The records already reported, as the first 8 characters of each id. One property holds 9 KB, so the list is split up.
function morningLoadSeen() {
  var p = PropertiesService.getScriptProperties(), seen = {}, s;
  if (p.getProperty('MORNING_SEEN_0') === null) throw new Error('Run setupMorning first.');
  for (var i = 0; (s = p.getProperty('MORNING_SEEN_' + i)); i++) s.split(',').forEach(function (k) { seen[k] = true; });
  return seen;
}

function morningSaveSeen(ids) {
  var p = PropertiesService.getScriptProperties(), keys = ids.map(function (id) { return id.slice(0, 8); }), i = 0;
  do { p.setProperty('MORNING_SEEN_' + i, keys.slice(i * 900, (i + 1) * 900).join(',')); i++; } while (i * 900 < keys.length);
  p.deleteProperty('MORNING_SEEN_' + i); // the list can be shorter after running setup again
}

/* ---------- working things out (no Google services used below) ---------- */

function morningDay(d) { // a moment as yyyy-mm-dd at the ranch
  return typeof Utilities !== 'undefined' ? Utilities.formatDate(d, MORNING_TZ, 'yyyy-MM-dd') : d.toLocaleDateString('en-CA', { timeZone: MORNING_TZ });
}

function morningMidnight(now) { // when today began at the ranch
  var day = morningDay(now), t = Date.parse(day + 'T05:00:00Z'); // midnight in summer, 11 PM the day before in winter
  return new Date(morningDay(new Date(t)) === day ? t : t + 36e5);
}

function morningSeasonYear(day) { var p = day.split('-'); return +p[1] >= 7 ? +p[0] : p[0] - 1; }

function morningFresh(rows, seen, now, midnight) {
  return rows.filter(function (r) {
    var t = Date.parse(r.created_at);
    // Today's animals wait for tomorrow, since hunters can still fix them. A time in the future is a device with a wrong clock.
    return !r.deleted && !seen[r.id.slice(0, 8)] && (t < midnight.getTime() || t > now.getTime());
  }).sort(function (a, b) { return a.harvest_date < b.harvest_date ? -1 : a.harvest_date > b.harvest_date ? 1 : Date.parse(a.created_at) - Date.parse(b.created_at); });
}

function morningIsPig(r) { return r.species === 'other' && /^\s*((feral|wild)\s+)?(pig|hog|boar|sow|swine)s?\s*$/i.test(r.species_other || ''); }

function morningAnimal(r) {
  if (morningIsPig(r)) return r.sex === 'buck' ? 'Pig boar' : r.sex === 'doe' ? 'Pig sow' : 'Pig';
  var sp = r.species === 'whitetail' ? 'Whitetail' : r.species === 'axis' ? 'Axis' : (r.species_other || 'Other');
  return (sp + ' ' + (r.sex || '')).trim();
}

function morningInches(s) {
  s = String(s == null ? '' : s).trim().replace(/["”]/g, '');
  var t = 0, parts = s.split(/[\s-]+/);
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    var f = parts[i].match(/^(\d+)\/(\d+)$/);
    if (f && +f[2]) t += f[1] / f[2];
    else if (/^\d*\.?\d+$/.test(parts[i])) t += parseFloat(parts[i]);
    else return 0;
  }
  return t;
}

function morningFramePoints(r) {
  function side(s) {
    var n = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'].filter(function (k) { return morningInches(r.bc && r.bc[s + k]) > 0; }).length;
    return n ? n + 1 : 0;
  }
  var R = side('R_'), L = side('L_');
  if (R && L) return { pts: R + L, sheet: true };
  return { pts: r.points_r != null && r.points_l != null ? r.points_r + r.points_l : null, sheet: false };
}

function morningBuckClass(r) {
  if (r.species !== 'whitetail' || r.sex !== 'buck') return {};
  var age = parseFloat(r.age), f = morningFramePoints(r), pts = f.pts, score = r.bc_gross == null ? null : +r.bc_gross;
  if (!(age > 0)) return { why: 'an age' };
  if (age < 3.5) return {};
  if (age < 6.5) return { key: 'management' };
  if (pts == null) return { why: 'points' };
  if (pts >= 10 && score >= 200) return { key: 'super' };
  if (pts <= 8) return { key: 'management' };
  if (score == null) return { why: 'a B&C score' };
  if (pts <= 10 && score < 150) return { key: 'management' };
  if (!f.sheet && pts > 10 && score < 150) return { why: 'the B&C tine lengths' };
  return { key: (r.pasture === 'River' ? pts >= 10 || score >= 150 : pts >= 10 && score >= 160) ? 'trophy' : 'management' };
}

var MORNING_GROUPS = {
  'whitetail-buck': ['whitetail bucks', function (r) { return r.species === 'whitetail' && r.sex === 'buck'; }],
  'whitetail-buck-management': ['management bucks', function (r) { return morningBuckClass(r).key === 'management'; }],
  'whitetail-buck-trophy': ['trophy bucks', function (r) { return morningBuckClass(r).key === 'trophy'; }],
  'whitetail-buck-super': ['super trophy bucks', function (r) { return morningBuckClass(r).key === 'super'; }],
  'whitetail-doe': ['whitetail does', function (r) { return r.species === 'whitetail' && r.sex === 'doe'; }],
  'axis-buck': ['axis bucks', function (r) { return r.species === 'axis' && r.sex === 'buck'; }],
  'axis-doe': ['axis does', function (r) { return r.species === 'axis' && r.sex === 'doe'; }],
  'pig': ['pigs', morningIsPig]
};

function morningQuotas(data, now) {
  var y = morningSeasonYear(morningDay(now));
  return data.quotas.filter(function (q) { return MORNING_GROUPS[q.grp]; }).map(function (q) {
    var hit = data.rows.filter(function (r) {
      return !r.deleted && r.pasture === q.pasture && morningSeasonYear(r.harvest_date) === y && MORNING_GROUPS[q.grp][1](r);
    });
    var last = hit.slice().sort(function (a, b) { return Date.parse(b.created_at) - Date.parse(a.created_at); })[0];
    return { key: [y, q.pasture, q.grp].join('|'), name: q.pasture + ' ' + MORNING_GROUPS[q.grp][0], n: hit.length, q: q.target, last: last };
  });
}

// A quota of 0 means none are to be taken, so it only counts as full once one is.
function morningIsFull(x) { return x.n >= Math.max(x.q, 1); }
function morningIsClose(x) { return !morningIsFull(x) && x.n > 0 && x.q - x.n <= Math.max(1, Math.ceil(x.q / 10)); }

function morningQuotaText(x) {
  var left = x.q - x.n;
  if (!x.q) return x.name + ': ' + x.n + ' taken, and the quota is none for now';
  return x.name + ': ' + (left < 0 ? -left + ' over' : left === 0 ? 'full' : left + ' left') + ', ' + x.n + ' taken of ' + x.q;
}

// Quotas that filled up since the last check. One that opens up again (a fixed entry, a higher quota) can alert again later.
function morningNewlyFull(list, before) {
  var full = {}, fresh = [];
  list.filter(morningIsFull).forEach(function (x) { full[x.key] = 1; if (!before[x.key]) fresh.push(x); });
  return { full: full, fresh: fresh };
}

var MORNING_BLINDS = { River: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '15', '16'], Trophy: ['12', '13', '14'] };

// What to check on one animal: { missing: [...], odd: [...] }
function morningCheck(r, data) {
  if (morningIsPig(r)) return { missing: [], odd: [] }; // a pig only needs a date
  var wt = r.species === 'whitetail', buck = r.sex === 'buck', odd = [];
  function has(v) { return v != null && String(v).trim() !== ''; }
  var missing = [
    !has(r.hunter) && 'hunter', !has(r.hunter_license) && 'license', !has(r.hunter_address) && 'address',
    wt && !has(r.tag_no) && 'tag', !has(r.age) && 'age', r.weight_dressed == null && r.weight_live == null && 'weight', !has(r.blind) && 'blind',
    buck && (r.points_r == null || r.points_l == null) && 'points', wt && buck && r.bc_gross == null && 'B&C score',
    buck && !(r.photos && r.photos.length) && 'antler photo', !buck && r.lactating == null && r.sex && 'lactating or not'
  ].filter(Boolean);

  var tag = String(r.tag_no || '').trim();
  if (tag) {
    data.rows.forEach(function (x) {
      if (!x.deleted && x.id !== r.id && String(x.tag_no || '').trim() === tag) odd.push('Tag ' + tag + ' is also on a ' + morningAnimal(x).toLowerCase() + ' from ' + morningDate(x.harvest_date) + (x.hunter ? ' (' + x.hunter + ')' : ''));
    });
    var sets = data.tagSets.filter(function (s) { return s.season_start === morningSeasonYear(r.harvest_date); });
    var set = /^\d+$/.test(tag) && sets.filter(function (s) { return +tag >= s.first_tag && +tag <= s.last_tag; })[0];
    var own = sets.filter(function (s) { return s.pasture === r.pasture && s.sex === r.sex; })[0];
    if (!wt) { if (set) odd.push('Tag ' + tag + ' is a whitetail tag'); }
    // A buck fawn has no hardened antlers, so it takes an antlerless (doe) tag.
    else if (set && set !== own && !(set.pasture === r.pasture && set.sex === 'doe' && r.age === '0.5')) odd.push('Tag ' + tag + ' is from the ' + set.pasture + ' ' + set.sex + ' set');
    else if (!set && own) odd.push('Tag ' + tag + ' is not in the ' + own.pasture + ' ' + own.sex + ' set');
  }
  var blind = String(r.blind || '').trim(), other = r.pasture === 'River' ? 'Trophy' : 'River';
  if (MORNING_BLINDS[other].indexOf(blind) >= 0) odd.push('Blind ' + blind + ' is in the ' + other + ' pasture, but this was logged as ' + r.pasture);
  var logged = morningDay(new Date(r.created_at));
  if (r.harvest_date > logged) odd.push('The harvest date, ' + morningDate(r.harvest_date) + ', is after the day it was logged');
  if (r.weight_dressed != null && r.weight_live != null && +r.weight_dressed >= +r.weight_live) odd.push('The dressed weight is not less than the live weight');
  // Wide limits, meant to catch a slipped digit and not an unusual animal.
  else if (r.weight_dressed != null && (wt || r.species === 'axis') && (+r.weight_dressed < 25 || +r.weight_dressed > 250)) odd.push('Check the weight: ' + Math.round(r.weight_dressed) + ' lb dressed');
  if (r.bc_gross != null && parseFloat(r.age) >= 2.5 && (+r.bc_gross < 60 || +r.bc_gross > 260)) odd.push('Check the B&C measurements: they add up to ' + morningEighths(+r.bc_gross) + ' gross');
  if (morningBuckClass(r).why === 'the B&C tine lengths') odd.push('Needs its B&C tine lengths before it can count toward a quota');
  return { missing: missing, odd: odd };
}

function morningEighths(x) {
  var w = Math.floor(x), e = Math.round((x - w) * 8);
  if (e === 8) { w++; e = 0; }
  return e ? w + ' ' + e + '/8' : String(w);
}

function morningDate(d) { var p = d.split('-'); return +p[1] + '/' + +p[2]; }

function morningEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
}

function morningBuild(data, list, forms, now, sample) {
  var items = list.map(function (r) {
    var c = morningCheck(r, data);
    return {
      title: [morningAnimal(r), r.hunter].filter(Boolean).join(', '),
      facts: [r.tag_no && 'Tag ' + r.tag_no, r.pasture, r.blind && 'Blind ' + r.blind, morningDate(r.harvest_date), r.age && r.age + ' yrs',
        r.weight_dressed != null ? Math.round(r.weight_dressed) + ' lb dressed' + (r.weight_estimated === 'dressed' ? ' (est)' : '') : '',
        r.bc_gross != null ? morningEighths(+r.bc_gross) + ' gross' : r.sci_score != null ? 'SCI ' + morningEighths(+r.sci_score) : ''].filter(Boolean).join(' · '),
      check: c.odd.concat(c.missing.length ? ['Missing: ' + c.missing.join(', ')] : [])
    };
  });
  var fix = items.filter(function (i) { return i.check.length; }).length;
  var quotas = morningQuotas(data, now).filter(function (x) { return morningIsFull(x) || morningIsClose(x); });
  var n = forms.length, photos = n ? n + ' paper form photo' + (n === 1 ? ' is' : 's are') + ' waiting to be entered.' : '';
  var count = items.length + (items.length === 1 ? ' animal' : ' animals');
  var subject = sample ? 'Sample of your morning harvest email'
    : items.length ? 'Harvest log: ' + count + ' logged' + (fix ? ', ' + fix + ' to check' : '')
    : 'Harvest log: paper forms waiting to be entered';
  var intro = sample ? 'This is a sample showing the last ' + count + ' logged. From now on it comes in the morning, only when something was logged the day before.'
    : items.length ? count + ' logged since the last email.' : 'No animals were typed in, but a paper form was photographed.';

  var h3 = '<h3 style="margin:20px 0 6px;font-size:17px">';
  var html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#1f160f;max-width:600px;font-size:15px;line-height:1.45">' +
    '<h2 style="margin:0 0 4px;font-size:21px">Blanco Creek Ranch harvest log</h2><p style="margin:0 0 12px;color:#6b5d51">' + morningEsc(intro) + '</p>' +
    items.map(function (i) {
      return '<div style="border-top:1px solid #e2d9cf;padding:10px 0"><b>' + morningEsc(i.title) + '</b><br>' + morningEsc(i.facts) +
        i.check.map(function (c) { return '<br><span style="color:#a63a00">' + morningEsc(c) + '</span>'; }).join('') + '</div>';
    }).join('') +
    (photos ? h3 + 'Paper forms</h3><p style="margin:0">' + photos + '</p>' : '') +
    (quotas.length ? h3 + 'Quotas close or full</h3><ul style="margin:0;padding-left:20px">' + quotas.map(function (x) { return '<li>' + morningEsc(morningQuotaText(x)) + '</li>'; }).join('') + '</ul>' : '') +
    (data.site ? '<p style="margin:20px 0 0"><a href="' + morningEsc(data.site) + '" style="color:#b8480c;font-weight:bold">Open the harvest log</a></p>' : '') + '</div>';
  var text = [intro, items.map(function (i) { return [i.title, i.facts].concat(i.check).join('\n'); }).join('\n\n'), photos,
    quotas.length ? 'Quotas close or full\n' + quotas.map(morningQuotaText).join('\n') : '', data.site].filter(Boolean).join('\n\n');
  return { subject: subject, html: html, text: text };
}

function morningQuotaMail(list, site) {
  var lines = list.map(function (x) {
    var r = x.last;
    return morningQuotaText(x) + '. Last one logged: ' + [morningAnimal(r), r.hunter, r.tag_no && 'tag ' + r.tag_no, morningDate(r.harvest_date)].filter(Boolean).join(', ') + '.';
  });
  var note = 'If an entry was logged wrong, fixing it in the app updates the count.';
  return {
    subject: list.length > 1 ? list.length + ' harvest quotas are full' : list[0].q ? 'Quota full: ' + list[0].name : 'Taken with no quota: ' + list[0].name,
    html: '<div style="font-family:Arial,Helvetica,sans-serif;color:#1f160f;max-width:600px;font-size:15px;line-height:1.45">' +
      lines.map(function (l) { return '<p>' + morningEsc(l) + '</p>'; }).join('') + '<p style="color:#6b5d51">' + note + '</p>' +
      (site ? '<p><a href="' + morningEsc(site) + '" style="color:#b8480c;font-weight:bold">Open the harvest log</a></p>' : '') + '</div>',
    text: lines.concat(note, site || []).join('\n\n')
  };
}
