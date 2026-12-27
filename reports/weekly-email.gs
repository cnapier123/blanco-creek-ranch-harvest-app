/**
 * Blanco Creek Ranch harvest log: weekly summary email.
 *
 * Runs in Google Apps Script (script.google.com) under your own Google account and sends
 * from your Gmail. Nothing private lives in this file. Set these in
 * Project Settings > Script Properties:
 *   SUPABASE_URL         https://knsavnqrqiqzdvxuxdze.supabase.co
 *   SUPABASE_SECRET_KEY  your Supabase secret key (Project Settings > API Keys). Keep it private.
 *   RECIPIENTS           who gets the email, comma separated
 *   SITE_URL             https://blanco-creek-ranch-harvest.netlify.app
 *
 * Then run setup() once to schedule it (Sundays around 6 PM Central), and
 * sendWeeklySummary() any time to send one now.
 */

var TZ = 'America/Chicago';

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendWeeklySummary') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendWeeklySummary').timeBased()
    .onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(18).inTimezone(TZ).create();
}

function sendWeeklySummary() {
  var p = PropertiesService.getScriptProperties();
  var url = p.getProperty('SUPABASE_URL'), key = p.getProperty('SUPABASE_SECRET_KEY');
  var to = p.getProperty('RECIPIENTS'), site = p.getProperty('SITE_URL') || '';
  if (!url || !key || !to) throw new Error('Set SUPABASE_URL, SUPABASE_SECRET_KEY and RECIPIENTS in Script Properties.');

  var now = new Date();
  var start = seasonStart(now);
  var res = UrlFetchApp.fetch(url + '/rest/v1/harvests?select=*&deleted=eq.false&harvest_date=gte.' + start +
    '&order=harvest_date.asc', { headers: { apikey: key }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Supabase said ' + res.getResponseCode() + ': ' + res.getContentText());
  var rows = JSON.parse(res.getContentText());

  var mail = buildEmail(rows, now, site);
  GmailApp.sendEmail(to, mail.subject, mail.text, { htmlBody: mail.html, name: 'Blanco Creek harvest log' });
}

/* ---------- building the email (no Google services used below) ---------- */

function seasonStart(now) {
  var y = now.getFullYear(), m = now.getMonth() + 1;
  return (m >= 7 ? y : y - 1) + '-07-01';
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function eighths(x) {
  if (x == null || isNaN(x)) return '';
  var w = Math.floor(x), e = Math.round((x - w) * 8);
  if (e === 8) { w++; e = 0; }
  return e ? w + ' ' + e + '/8' : String(w);
}

function animal(r) {
  var sp = r.species === 'whitetail' ? 'Whitetail' : r.species === 'axis' ? 'Axis' : (r.species_other || 'Other');
  if (sp === 'Pig') return r.sex === 'buck' ? 'Pig boar' : r.sex === 'doe' ? 'Pig sow' : 'Pig'; // pigs are stored as buck/doe
  return sp + ' ' + (r.sex || '');
}

function score(r) {
  if (r.bc_gross != null) return 'B&C ' + eighths(+r.bc_gross) + ' gross';
  if (r.sci_score != null) return 'SCI ' + eighths(+r.sci_score);
  return '';
}

function fmtDate(d) { var p = d.split('-'); return +p[1] + '/' + +p[2]; }

function buildEmail(rows, now, site) {
  var weekAgo = new Date(now.getTime() - 7 * 864e5);
  var week = rows.filter(function (r) { return new Date(r.created_at) >= weekAgo; });
  var count = function (list, f) { return list.filter(f).length; };
  var avg = function (a) { return a.length ? Math.round(a.reduce(function (x, y) { return x + y; }, 0) / a.length) : null; };

  var season = rows.length;
  var bucks = count(rows, function (r) { return r.species === 'whitetail' && r.sex === 'buck'; });
  var does = count(rows, function (r) { return r.species === 'whitetail' && r.sex === 'doe'; });
  var axis = count(rows, function (r) { return r.species === 'axis'; });
  var river = count(rows, function (r) { return r.pasture === 'River'; });
  var trophy = count(rows, function (r) { return r.pasture === 'Trophy'; });
  var buckW = avg(rows.filter(function (r) { return r.species === 'whitetail' && r.sex === 'buck' && r.weight_dressed; }).map(function (r) { return +r.weight_dressed; }));
  var doeW = avg(rows.filter(function (r) { return r.species === 'whitetail' && r.sex === 'doe' && r.weight_dressed; }).map(function (r) { return +r.weight_dressed; }));
  var top = rows.filter(function (r) { return r.bc_gross != null; }).sort(function (a, b) { return b.bc_gross - a.bc_gross; })[0];

  var startLabel = Utilities_formatDate(weekAgo), endLabel = Utilities_formatDate(now);
  var subject = 'Blanco Creek harvest: ' + week.length + ' logged this week (' + season + ' this season)';

  var th = 'style="text-align:left;padding:6px 8px;border-bottom:2px solid #2a1c12;font-size:13px"';
  var td = 'style="padding:6px 8px;border-bottom:1px solid #e2d9cf;font-size:14px;vertical-align:top"';
  var table = week.length ? '<table style="border-collapse:collapse;width:100%">' +
    '<tr><th ' + th + '>Date</th><th ' + th + '>Tag</th><th ' + th + '>Hunter</th><th ' + th + '>Animal</th><th ' + th + '>Age</th><th ' + th + '>Pts</th><th ' + th + '>Dressed</th><th ' + th + '>Score</th><th ' + th + '>Where</th></tr>' +
    week.map(function (r) {
      var pts = r.points_r != null || r.points_l != null ? (r.points_r == null ? '?' : r.points_r) + 'x' + (r.points_l == null ? '?' : r.points_l) : '';
      return '<tr><td ' + td + '>' + esc(fmtDate(r.harvest_date)) + '</td><td ' + td + '>' + esc(r.tag_no) + '</td><td ' + td + '>' + esc(r.hunter) +
        '</td><td ' + td + '>' + esc(animal(r)) + (r.lactating ? ' (lactating)' : '') + '</td><td ' + td + '>' + esc(r.age) + '</td><td ' + td + '>' + esc(pts) +
        '</td><td ' + td + '>' + (r.weight_dressed ? Math.round(r.weight_dressed) + ' lb' : '') + '</td><td ' + td + '>' + esc(score(r)) +
        '</td><td ' + td + '>' + esc(r.pasture) + (r.blind ? ' · blind ' + esc(r.blind) : '') + '</td></tr>';
    }).join('') + '</table>'
    : '<p style="font-size:15px">No animals were logged this week.</p>';

  var kpi = function (n, l) {
    return '<td style="background:#2a1c12;color:#fff;padding:12px 14px;border-radius:10px"><div style="font-size:28px;font-weight:700;color:#ffb07a">' + n +
      '</div><div style="font-size:13px;color:#e9c9a8">' + l + '</div></td>';
  };
  var html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#1f160f;max-width:760px">' +
    '<h2 style="margin:0 0 4px">Blanco Creek Ranch harvest log</h2>' +
    '<p style="margin:0 0 14px;color:#6b5d51">Week of ' + startLabel + ' to ' + endLabel + '</p>' +
    '<table style="border-collapse:separate;border-spacing:6px;margin:0 -6px 12px"><tr>' +
    kpi(week.length, 'logged this week') + kpi(season, 'this season') + kpi(bucks, 'whitetail bucks') + kpi(does, 'whitetail does') + kpi(axis, 'axis') +
    '</tr></table>' +
    '<h3 style="margin:16px 0 6px">This week</h3>' + table +
    '<h3 style="margin:18px 0 6px">Season so far</h3><ul style="font-size:14px;padding-left:18px">' +
    '<li>River pasture: ' + river + ', Trophy pasture: ' + trophy + '</li>' +
    (buckW ? '<li>Average dressed weight, whitetail bucks: ' + buckW + ' lb</li>' : '') +
    (doeW ? '<li>Average dressed weight, whitetail does: ' + doeW + ' lb</li>' : '') +
    (top ? '<li>Top B&amp;C buck: ' + esc(eighths(+top.bc_gross)) + ' gross (' + esc(top.hunter) + ', ' + esc(fmtDate(top.harvest_date)) + ')</li>' : '') +
    '</ul>' +
    (site ? '<p><a href="' + esc(site) + '" style="color:#f26a1b;font-weight:700">Open the harvest log</a></p>' : '') +
    '</div>';

  var text = 'Blanco Creek Ranch harvest log, week of ' + startLabel + ' to ' + endLabel + '\n\n' +
    week.length + ' logged this week, ' + season + ' this season (' + bucks + ' whitetail bucks, ' + does + ' whitetail does, ' + axis + ' axis).\n\n' +
    week.map(function (r) {
      return fmtDate(r.harvest_date) + '  tag ' + (r.tag_no || '') + '  ' + (r.hunter || '') + '  ' + animal(r) + '  ' + (r.age || '') +
        (r.weight_dressed ? '  ' + Math.round(r.weight_dressed) + ' lb' : '') + (score(r) ? '  ' + score(r) : '') + '  ' + r.pasture;
    }).join('\n') + (site ? '\n\n' + site : '');
  return { subject: subject, html: html, text: text };
}

function Utilities_formatDate(d) {
  return typeof Utilities !== 'undefined' ? Utilities.formatDate(d, TZ, 'MMM d') : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: TZ });
}

if (typeof module !== 'undefined') module.exports = { buildEmail: buildEmail, seasonStart: seasonStart };
