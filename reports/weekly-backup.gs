/**
 * Blanco Creek Ranch harvest log: weekly backup spreadsheet.
 *
 * Add this as a second script file in the same Apps Script project as weekly-email.gs. It uses
 * the SUPABASE_URL and SUPABASE_SECRET_KEY already saved in that project's Script Properties.
 *
 * The backup holds hunters' addresses and license numbers, so it only ever goes to the Google
 * account that runs this script. It ignores RECIPIENTS, the weekly email's list.
 *
 * Run setupBackup() once: it schedules the backup (Sundays around 6 PM Central) and sends the
 * first one right away. Run sendBackup() any time to send another.
 */

function setupBackup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendBackup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendBackup').timeBased()
    .onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(18).inTimezone('America/Chicago').create();
  sendBackup();
}

function sendBackup() {
  var p = PropertiesService.getScriptProperties();
  var url = p.getProperty('SUPABASE_URL'), key = p.getProperty('SUPABASE_SECRET_KEY');
  if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY in Script Properties.');
  var me = Session.getEffectiveUser().getEmail();
  if (!me) throw new Error('Google did not say which account is running this script, so no backup was sent.');

  var rows = backupFetchAll(function (offset) {
    var res = UrlFetchApp.fetch(url + '/rest/v1/harvests?select=*&order=id.asc&limit=1000&offset=' + offset,
      { headers: { apikey: key }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('Supabase said ' + res.getResponseCode() + ': ' + res.getContentText());
    return JSON.parse(res.getContentText());
  });
  // An empty backup would look like a good one, so fail instead. Google emails the owner when a scheduled run fails.
  if (!rows.length) throw new Error('The database returned no records, so no backup was sent.');

  var day = Utilities.formatDate(new Date(), 'America/Chicago', 'yyyy-MM-dd');
  var blobs = backupWorkbook(rows).map(function (f) { return Utilities.newBlob(f.xml, 'application/xml', f.name); });
  var file = Utilities.zip(blobs, 'harvest-backup-' + day + '.xlsx')
    .setContentType('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

  var deleted = rows.filter(function (r) { return r.deleted; }).length, active = rows.length - deleted;
  GmailApp.sendEmail(me, 'Harvest log backup ' + day + ' (' + active + ' records)',
    'Attached is every record in the harvest log as of ' + day + ': ' + active + ' active and ' + deleted + ' deleted.\n\n' +
    'The "Harvests" sheet is the readable list. The "Full backup" sheet has every field, including score sheet ' +
    'measurements and deleted records, for restoring from. Antler photos are not included.\n\n' +
    'This file has hunters\' addresses and license numbers, so take care who you forward it to.',
    { attachments: [file], name: 'Blanco Creek harvest log' });
}

/* ---------- building the spreadsheet (no Google services used below) ---------- */

// The database hands back a limited number of rows at a time, so keep asking until there are none left.
function backupFetchAll(getPage) {
  var all = [], page;
  do { page = getPage(all.length); all = all.concat(page); } while (page.length);
  return all;
}

var BACKUP_COLS = [
  ['harvest_date', 'Date', 12], ['tag_no', 'Tag no.', 10], ['hunter', 'Hunter', 22], ['species', 'Species', 11],
  ['species_other', 'Other species', 14], ['sex', 'Sex', 7], ['age', 'Age', 8], ['pasture', 'Pasture', 9], ['blind', 'Blind', 7],
  ['weight_dressed', 'Dressed lb', 11], ['weight_live', 'Live lb', 9], ['weight_estimated', 'Estimated weight', 16],
  ['lactating', 'Lactating', 10], ['points_r', 'Points R', 9], ['points_l', 'Points L', 9], ['bc_gross', 'B&C gross', 10],
  ['bc_net', 'B&C net', 10], ['sci_score', 'SCI score', 10], ['shot_yards', 'Shot yards', 11], ['shot_time', 'Shot time', 10],
  ['weapon', 'Weapon', 12], ['caliber', 'Caliber', 12], ['shot_placement', 'Shot placement', 15], ['ran_yards', 'Ran yards', 10],
  ['hunter_license', 'License no.', 16], ['hunter_address', 'Address', 34], ['notes', 'Notes', 40], ['entered_by', 'Entered by', 24]
];

function backupWorkbook(rows) {
  var sorted = rows.slice().sort(function (a, b) {
    return a.harvest_date < b.harvest_date ? 1 : a.harvest_date > b.harvest_date ? -1 : a.created_at < b.created_at ? 1 : -1;
  });
  var active = sorted.filter(function (r) { return !r.deleted; });
  var friendly = [BACKUP_COLS.map(function (c) { return c[1]; })].concat(active.map(function (r) {
    return BACKUP_COLS.map(function (c) {
      var v = r[c[0]];
      if (c[0] === 'harvest_date') return { date: v };
      return typeof v === 'boolean' ? (v ? 'yes' : 'no') : v;
    });
  }));
  // Every column the database has, so fields added to the app later are backed up without changing this script.
  var keys = Object.keys(rows[0]);
  var full = [keys].concat(sorted.map(function (r) {
    return keys.map(function (k) { var v = r[k]; return v !== null && typeof v === 'object' ? JSON.stringify(v) : v; });
  }));

  var head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  var main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  var rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  var pkg = 'http://schemas.openxmlformats.org/package/2006/';
  var type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  return [
    { name: '[Content_Types].xml', xml: head + '<Types xmlns="' + pkg + 'content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="' + type + 'sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="' + type + 'styles+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="' + type + 'worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="' + type + 'worksheet+xml"/></Types>' },
    { name: '_rels/.rels', xml: head + '<Relationships xmlns="' + pkg + 'relationships">' +
      '<Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', xml: head + '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets>' +
      '<sheet name="Harvests" sheetId="1" r:id="rId1"/><sheet name="Full backup" sheetId="2" r:id="rId2"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', xml: head + '<Relationships xmlns="' + pkg + 'relationships">' +
      '<Relationship Id="rId1" Type="' + rel + '/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="' + rel + '/worksheet" Target="worksheets/sheet2.xml"/>' +
      '<Relationship Id="rId3" Type="' + rel + '/styles" Target="styles.xml"/></Relationships>' },
    // Cell styles: 0 plain, 1 bold heading, 2 date.
    { name: 'xl/styles.xml', xml: head + '<styleSheet xmlns="' + main + '">' +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
      '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>' },
    { name: 'xl/worksheets/sheet1.xml', xml: head + backupSheet(friendly, BACKUP_COLS.map(function (c) { return c[2]; }), main) },
    { name: 'xl/worksheets/sheet2.xml', xml: head + backupSheet(full, keys.map(function () { return 18; }), main) }
  ];
}

function backupSheet(grid, widths, ns) {
  return '<worksheet xmlns="' + ns + '">' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    '<cols>' + widths.map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('') + '</cols>' +
    '<sheetData>' + grid.map(function (row, y) {
      return '<row r="' + (y + 1) + '">' + row.map(function (v, x) { return backupCell(v, backupColumn(x) + (y + 1), y === 0); }).join('') + '</row>';
    }).join('') + '</sheetData>' +
    '<autoFilter ref="A1:' + backupColumn(widths.length - 1) + grid.length + '"/></worksheet>';
}

function backupCell(v, ref, heading) {
  if (v === null || v === undefined || v === '') return '';
  if (v.date) return '<c r="' + ref + '" s="2"><v>' + (Date.parse(v.date + 'T00:00:00Z') / 864e5 + 25569) + '</v></c>';
  if (typeof v === 'number') return '<c r="' + ref + '"><v>' + v + '</v></c>';
  if (typeof v === 'boolean') return '<c r="' + ref + '" t="b"><v>' + (v ? 1 : 0) + '</v></c>';
  // Stored as text, never as a formula, and without control characters that would stop Excel opening the file.
  var s = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<c r="' + ref + '" t="inlineStr"' + (heading ? ' s="1"' : '') + '><is><t xml:space="preserve">' + s + '</t></is></c>';
}

function backupColumn(i) {
  return (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + i % 26);
}

if (typeof module !== 'undefined') module.exports = { backupFetchAll: backupFetchAll, backupWorkbook: backupWorkbook };
