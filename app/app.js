/* Blanco Creek Ranch harvest log
   Saves every entry on the device first, then syncs to Supabase when signed in and online. */
{
const CFG = window.BCR_CONFIG || {};
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
const K = { rec: 'bcr.records.v1', out: 'bcr.outbox.v1', set: 'bcr.settings.v1', pull: 'bcr.lastpull.v1', photoQ: 'bcr.photoqueue.v1', map: 'bcr.map.v1', bcd: 'bcr.bcdiagram.v1', shed: 'bcr.shed.v1', quota: 'bcr.quotas.v1', tags: 'bcr.tagsets.v1', formQ: 'bcr.formqueue.v1', formSent: 'bcr.formsent.v1' };
const BUCKET = 'harvest-photos';

const SPECIES = { whitetail: 'Whitetail', axis: 'Axis', other: 'Other' };
const AGES = ['0.5', '1.5', '2.5', '3.5', '4.5', '5.5', '6.5', '7.5+'];
// [key, code, what it measures] in the wording of the B&C form.
const BC_ROWS = [['F', 'F', 'Length of main beam'], ['G1', 'G-1', 'Length of first point'], ['G2', 'G-2', 'Length of second point'], ['G3', 'G-3', 'Length of third point'],
  ['G4', 'G-4', 'Length of fourth point'], ['G5', 'G-5', 'Length of fifth point'], ['G6', 'G-6', 'Length of sixth point'], ['G7', 'G-7', 'Length of seventh point'],
  ['H1', 'H-1', 'Circumference between burr and first point'], ['H2', 'H-2', 'Circumference between first and second points'],
  ['H3', 'H-3', 'Circumference between second and third points'], ['H4', 'H-4', 'Circumference between third and fourth points'],
  ['E', 'E', 'Total length of abnormal points'], ['A', 'A', 'Number of points on each antler']];
// Kinds of abnormal point a hunter can pick. Anything else is typed in and saved as written.
const AB_KINDS = ['Drop tine', 'Kicker or sticker', 'Split tine', 'Burr point'];
const SCI_ROWS = [['MB','Main beam'],['P1','Brow tine'],['P2','2nd tine'],['P3','Other point'],['C1','Circ. C-1'],['C2','Circ. C-2'],['C3','Circ. C-3'],['C4','Circ. C-4']];
const DEFAULTS = { ratio: 0.78, useRanch: true, rutWt: '11-15', rutAx: '06-15', device: 'Skinning shed' };

let records = LS.get(K.rec, {});
let outbox = LS.get(K.out, []);
let settings = Object.assign({}, DEFAULTS, LS.get(K.set, {}));
let editing = null;
let draftId = null, formPhotos = [], photoWarned = false, tagWarned = '';
let photoQ = LS.get(K.photoQ, []);
let sb = null, user = null, syncing = false, syncErr = '';
// Shed mode: set when the signed-in account has the 'shed' role, and remembered so the tablet opens
// in it with no signal. The database enforces the limits; this only decides what to show.
// device: this has been a shed tablet, so it goes back to shed mode when a full account signs out.
let shed = Object.assign({ on: false, device: false, refs: null, late: [] }, LS.get(K.shed, {}));
const saveShed = () => LS.set(K.shed, shed);

/* ---------- helpers ---------- */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random()*16|0; return (c === 'x' ? r : (r&3|8)).toString(16); }));
const persist = () => { LS.set(K.rec, records); LS.set(K.out, outbox); };
const live = () => Object.values(records).filter(r => !r.deleted);
const round1 = x => Math.round(x * 10) / 10;

// Inches: "5", "5.25", "5 3/8", "5-3/8", "3/8"
function parseIn(s) {
  s = String(s ?? '').trim().replace(/["”]/g, '');
  if (!s) return null;
  let t = 0;
  for (const p of s.split(/[\s-]+/)) {
    if (!p) continue;
    const f = p.match(/^(\d+)\/(\d+)$/);
    if (f) { if (+f[2] === 0) return NaN; t += f[1] / f[2]; }
    else if (/^\d*\.?\d+$/.test(p)) t += parseFloat(p);
    else return NaN;
  }
  return t;
}
const nz = s => { const x = parseIn(s); return Number.isFinite(x) ? x : 0; };
function eighths(x) {
  if (x == null || !Number.isFinite(x)) return '—';
  let w = Math.floor(x), e = Math.round((x - w) * 8);
  if (e === 8) { w++; e = 0; }
  return e ? `${w} ${e}/8` : `${w}`;
}

// Exact for a sum that is not in eighths, such as 1.3.
const inchText = x => Math.abs(x * 8 - Math.round(x * 8)) < 1e-6 ? eighths(x) : String(round3(x));

// Gross is the typical frame plus all abnormal points, as Boone and Crockett defines it. The typical net takes the
// abnormal points (E) off the frame, and the non-typical net adds them.
function bcScore(m) {
  if (!m) return null;
  let c1 = 0, c2 = 0, c3 = 0, any = false;
  for (const [k] of BC_ROWS) {
    if (k === 'E' || k === 'A') continue;
    const r = nz(m['R_' + k]), l = nz(m['L_' + k]);
    c1 += r; c2 += l; c3 += Math.abs(r - l);
    if (r || l) any = true;
  }
  const D = nz(m.D);
  const longer = Math.max(nz(m.R_F), nz(m.L_F));
  const sc = longer ? Math.min(D, longer) : D;
  if (!any && !D) return null;
  const e = nz(m.R_E) + nz(m.L_E), frame = sc + c1 + c2;
  return { sc, c1, c2, c3, e, frame, gross: frame + e, net: frame - c3 - e, netNon: frame - c3 + e };
}
function sciScore(m) {
  if (!m) return null;
  let t = 0, any = false;
  for (const [k] of SCI_ROWS) for (const s of ['R_', 'L_']) { const v = nz(m[s + k]); t += v; if (v) any = true; }
  return any ? t : null;
}

function ratioFor(species) {
  if (shed.on) {
    const a = shed.refs?.ratios?.[species];
    return settings.useRanch && a?.n >= 5 ? { r: +a.r, n: a.n } : { r: +settings.ratio || DEFAULTS.ratio, n: 0 };
  }
  const pairs = live().filter(r => r.species === species && r.weight_live > 0 && r.weight_dressed > 0 && !r.weight_estimated);
  if (settings.useRanch && pairs.length >= 5) return { r: pairs.reduce((a, r) => a + r.weight_dressed / r.weight_live, 0) / pairs.length, n: pairs.length };
  return { r: +settings.ratio || DEFAULTS.ratio, n: 0 };
}

function seasonOf(date) {
  const [y, m] = date.split('-').map(Number);
  const s = m >= 7 ? y : y - 1;
  return `${s}–${String((s + 1) % 100).padStart(2, '0')}`;
}
function rutPhase(r) {
  const md = r.species === 'whitetail' ? settings.rutWt : r.species === 'axis' ? settings.rutAx : null;
  if (!md || !/^\d{1,2}-\d{1,2}$/.test(md) || !r.harvest_date) return null;
  const [mm, dd] = md.split('-').map(Number);
  const [y, m, d] = r.harvest_date.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d);
  let best = null;
  for (const yy of [y - 1, y, y + 1]) { const p = Date.UTC(yy, mm - 1, dd); if (best == null || Math.abs(p - t) < Math.abs(best - t)) best = p; }
  return t < best ? 'pre' : 'post';
}
// Pigs are saved as species 'other' with 'Pig' typed in, so the database, shed mode and backups need no
// change, and pigs or hogs typed in by hand count too. Sex is stored as buck/doe and shown as boar/sow.
const isPig = r => r.species === 'other' && /^\s*((feral|wild)\s+)?(pig|hog|boar|sow|swine)s?\s*$/i.test(r.species_other || '');
const isSpecies = (r, sp) => !sp || (sp === 'pig' ? isPig(r) : r.species === sp && !isPig(r));
const animalLabel = r => isPig(r) ? `Pig ${r.sex === 'buck' ? 'boar' : r.sex === 'doe' ? 'sow' : ''}`.trim() : `${r.species === 'other' ? (r.species_other || 'Other') : SPECIES[r.species] || r.species} ${r.sex || ''}`.trim();

/* ---------- views ---------- */
const FULL_VIEWS = ['log', 'forms', 'records', 'map', 'summary', 'setup', 'tpwd'], SHED_VIEWS = ['log', 'today', 'setup', 'tpwd'], VIEWS = [...FULL_VIEWS, 'today'];
function route() {
  const h = location.hash.slice(1), v = (shed.on ? SHED_VIEWS : FULL_VIEWS).includes(h) ? h : 'log';
  document.body.classList.toggle('shed', shed.on);
  for (const x of VIEWS) $('v-' + x).hidden = x !== v;
  for (const a of document.querySelectorAll('#tabs a')) a.classList.toggle('on', a.dataset.v === (shed.on && v === 'tpwd' ? 'today' : v));
  if (v === 'records') renderList();
  if (v === 'today') renderToday();
  if (v === 'forms') openForms();
  if (v === 'log') renderPaper();
  if (v === 'map') { renderMap(); loadMap(); } else stopPlacing();
  if (v === 'summary') renderSummary();
  if (v === 'setup') renderSetup();
  if (v === 'tpwd') openTpwd();
}
addEventListener('hashchange', route);

/* ---------- form ---------- */
$('ages').innerHTML = AGES.map((a, i) => `<label><input type="radio" name="age" id="age-${i}" value="${a}"><span>${a}</span></label>`).join('');

function measTable(rows, prefix, withDiff) {
  return `<thead><tr><th></th><th>Right</th><th>Left</th>${withDiff ? '<th>Diff</th>' : ''}</tr></thead><tbody>` +
    rows.map(([k, code, what]) => { const l = what ? `${code}. ${what}` : code; return `<tr><td>${what ? `<b>${code}</b><small>${what}</small>` : l}</td><td><input id="${prefix}_R_${k}" inputmode="text" aria-label="${l} right"></td><td><input id="${prefix}_L_${k}" inputmode="text" aria-label="${l} left"></td>${withDiff ? `<td class="diff" id="${prefix}_d_${k}"></td>` : ''}</tr>`; }).join('') + '</tbody>';
}
const usePad = matchMedia('(pointer: coarse)').matches; // see the number pad below
$('bcTable').innerHTML = measTable(BC_ROWS, 'bc', true);

/* ---------- abnormal points ---------- */
// One row per point, like the Abnormal Points box on the paper sheet. Their total is line E, which can't be typed in.
for (const s of ['R', 'L']) {
  const e = $(`bc_${s}_E`); e.readOnly = true; e.tabIndex = -1; e.removeAttribute('inputmode');
  e.addEventListener('click', () => $('abBox').scrollIntoView({ block: 'center' }));
}
const abRows = s => [...$('ab_' + s).children].map(row => ({ row, len: row.querySelector('.ablen'), kind: row.querySelector('.abkind'), other: row.querySelector('.abother') }));
function addAbnormal(s, len = '', kind = '') {
  const side = s === 'R' ? 'right' : 'left', own = kind && !AB_KINDS.includes(kind), row = document.createElement('div');
  row.className = 'abrow';
  row.innerHTML = `<input class="ablen" inputmode="${usePad ? 'none' : 'text'}" autocomplete="off" placeholder="Length" aria-label="Abnormal point length, ${side}">
    <select class="abkind" aria-label="Kind of abnormal point, ${side}"><option value="">What kind?</option>${AB_KINDS.map(k => `<option>${k}</option>`).join('')}<option>Other</option></select>
    <button type="button" class="ghost abrm" aria-label="Remove abnormal point, ${side}">✕</button>
    <input class="abother" autocomplete="off" maxlength="60" placeholder="Describe it" aria-label="Describe the abnormal point, ${side}">`;
  $('ab_' + s).append(row);
  row.querySelector('.ablen').value = len;
  row.querySelector('.abkind').value = own ? 'Other' : kind;
  row.querySelector('.abother').value = own && kind !== 'Other' ? kind : '';
  return row;
}
function setAbnormal(s, points) {
  $('ab_' + s).replaceChildren();
  for (const p of points) addAbnormal(s, p.len, p.kind);
  totalAbnormal();
}
const readAbnormal = () => ['R', 'L'].flatMap(s => abRows(s).filter(p => p.len.value.trim())
  .map(p => ({ side: s, len: p.len.value.trim(), kind: p.kind.value === 'Other' ? p.other.value.trim() || 'Other' : p.kind.value })));
function totalAbnormal() {
  for (const s of ['R', 'L']) {
    let t = 0;
    for (const { len, kind, other } of abRows(s)) {
      other.hidden = kind.value !== 'Other';
      len.style.borderColor = Number.isNaN(parseIn(len.value)) ? 'var(--bad)' : '';
      t += nz(len.value);
    }
    $(`bc_${s}_E`).value = t ? inchText(t) : '';
  }
}
// "right 5 2/8 drop tine, left 1 burr point", for lists and the spreadsheet.
const abnormalText = r => (r.bc?.abnormal || []).map(p => `${p.side === 'R' ? 'right' : 'left'} ${p.len}${p.kind ? ' ' + p.kind.toLowerCase() : ''}`).join(', ');
$('abBox').addEventListener('click', e => {
  const add = e.target.closest('[data-add]'), rm = e.target.closest('.abrm');
  if (add) addAbnormal(add.dataset.add).querySelector('.ablen').focus();
  if (rm) { rm.closest('.check')?.classList.remove('check'); rm.closest('.abrow').remove(); }
  if (add || rm) refreshForm();
});

$('sciTable').innerHTML = measTable(SCI_ROWS.slice(0, 1), 'sci', false);
$('sciTable2').innerHTML = measTable(SCI_ROWS.slice(1), 'sci', false);

/* ---------- number pad for the score boxes ---------- */
// Phone number pads often have no slash or space, so on touch screens the B&C and SCI boxes open this pad,
// which has the eighths on it, in place of the device keyboard. With a mouse they are ordinary text boxes.
const padBoxes = () => [...document.querySelectorAll('#bcBox input[inputmode], #sciBox input[inputmode]')];
let padFor = null;
$('pad').innerHTML = `<div class="padfr">${[1, 2, 3, 4, 5, 6, 7].map(n => `<button type="button" data-k="${n}/8">${n}/8</button>`).join('')}</div><div class="padkeys">` +
  [['1'], ['2'], ['3'], ['back', '⌫', 'Delete'], ['4'], ['5'], ['6'], ['done', 'Done'], ['7'], ['8'], ['9'], ['next', 'Next'], ['.', '.', 'Decimal point'], ['0']]
    .map(([k, text = k, label]) => `<button type="button" data-k="${k}"${label ? ` aria-label="${label}"` : ''}>${text}</button>`).join('') + '</div>';

// What a box holds after a key: a whole number or decimal, then at most one fraction ("17 3/8").
function padType(value, k) {
  const m = value.trim().match(/^(.*?)[\s-]*(\d+\/\d+)?$/), num = m[1], frac = m[2] || '';
  const join = (n, f) => [n, f].filter(Boolean).join(' ');
  if (k === 'back') return frac ? num : num.slice(0, -1);
  if (k.includes('/')) return join(num.replace(/\..*$/, ''), k === frac ? '' : k); // same fraction again removes it
  if (k === '.') return num.includes('.') ? num : (num || '0') + '.';
  return join(num + k, frac);
}
const padNext = () => padBoxes().slice(padBoxes().indexOf(padFor) + 1).find(e => e.offsetParent);
function openPad(box) {
  padFor = box;
  $('pad').hidden = false;
  document.body.style.paddingBottom = $('pad').offsetHeight + 'px';
  $('pad').querySelector('[data-k=next]').disabled = !padNext();
  markPad();
  const r = box.getBoundingClientRect(), top = $('tabs').getBoundingClientRect().bottom + 40, bottom = $('pad').getBoundingClientRect().top - 12;
  if (r.bottom > bottom) scrollBy(0, r.bottom - bottom); else if (r.top < top) scrollBy(0, r.top - top);
}
function closePad() { padFor = null; $('pad').hidden = true; document.body.style.paddingBottom = ''; }
function markPad() {
  const frac = padFor.value.match(/\d+\/\d+$/)?.[0];
  for (const b of $('pad').querySelectorAll('.padfr button')) b.classList.toggle('on', b.dataset.k === frac);
}
if (usePad) {
  for (const box of padBoxes()) { box.inputMode = 'none'; box.autocomplete = 'off'; }
  // Abnormal point boxes come and go, so the form listens for all of them.
  $('f').addEventListener('focusin', e => { if (padBoxes().includes(e.target)) openPad(e.target); });
  $('f').addEventListener('focusout', e => { if (padFor === e.target) closePad(); });
  $('f').addEventListener('input', e => { if (padFor === e.target) markPad(); });
  $('pad').addEventListener('mousedown', e => e.preventDefault()); // keep the cursor in the box
  $('pad').addEventListener('click', e => {
    const k = e.target.closest('button')?.dataset.k;
    if (!k || !padFor) return;
    if (k === 'done') return padFor.blur();
    if (k === 'next') return padNext()?.focus({ preventScroll: true });
    padFor.value = padType(padFor.value, k);
    padFor.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const radio = name => document.querySelector(`input[name=${name}]:checked`)?.value || '';
const setRadio = (name, val) => { for (const e of document.querySelectorAll(`input[name=${name}]`)) e.checked = e.value === val; };

// A whitetail buck needs its B&C score, except older records saved without one (they can still be edited).
const bcRequired = () => radio('species') === 'whitetail' && radio('sex') === 'buck' && !(editing && records[editing] && !records[editing].bc);
let bcReqWas = false;
function readBC() {
  const m = { D: $('bc_D').value, B: $('bc_B').value, C: $('bc_C').value };
  for (const [k] of BC_ROWS) { m['R_' + k] = $('bc_R_' + k).value; m['L_' + k] = $('bc_L_' + k).value; }
  const ab = readAbnormal();
  if (ab.length) m.abnormal = ab;
  return m;
}
function readSCI() {
  const m = {};
  for (const [k] of SCI_ROWS) { m['R_' + k] = $('sci_R_' + k).value; m['L_' + k] = $('sci_L_' + k).value; }
  return m;
}

function refreshForm() {
  const pig = radio('species') === 'pig', sp = pig ? 'other' : radio('species'), sx = radio('sex');
  $('sxBuckText').textContent = pig ? 'Boar' : 'Buck'; $('sxDoeText').textContent = pig ? 'Sow' : 'Doe';
  // Pigs are mostly just counted: only the date is required, and tag, pasture, shot details, notes and photos
  // (class nopig) are hidden.
  $('f').classList.toggle('pig', pig);
  $('species_other').hidden = pig || sp !== 'other';
  $('lacRow').hidden = pig || sx !== 'doe';
  $('ptsRow').hidden = pig || sx !== 'buck';
  renderPhotos();
  renderBlinds();
  $('shotLive').textContent = [radio('weapon'), $('shot_yards').value.trim() && $('shot_yards').value.trim() + ' yd', radio('placement')].filter(Boolean).join(' · ');
  $('caliberList').innerHTML = [...new Set([...live().map(r => r.caliber), ...(shed.on && shed.refs?.calibers || [])].filter(Boolean))].sort().map(c => `<option value="${esc(c)}">`).join('');
  refreshTag();
  $('bcBox').hidden = !(sp === 'whitetail' && sx === 'buck');
  $('sciBox').hidden = !(sp === 'axis' && sx === 'buck');
  const req = bcRequired();
  $('bcHead').innerHTML = req ? 'B&amp;C score <small class="req">(required)</small>' : 'Add B&amp;C score <small>(optional)</small>';
  if (req && !bcReqWas) $('bcBox').open = true;
  bcReqWas = req;

  // weights
  const { r, n } = ratioFor(sp || 'whitetail');
  const wl = parseFloat($('w_live').value), wd = parseFloat($('w_dressed').value);
  const src = n ? `ranch average of ${n}` : 'default ratio';
  $('est_live').textContent = !pig && !wl && wd > 0 ? `≈ ${Math.round(wd / r)} lb estimated (${src})` : '';
  $('est_dressed').textContent = !pig && !wd && wl > 0 ? `≈ ${Math.round(wl * r)} lb estimated (${src})` : '';

  // rut
  const ph = rutPhase({ species: sp, harvest_date: $('harvest_date').value });
  $('rutNote').textContent = ph ? (ph === 'pre' ? 'Pre-rut' : 'Post-rut') : '';

  // B&C
  totalAbnormal();
  const bc = bcScore(readBC());
  for (const [k] of BC_ROWS) {
    if (k === 'A') { $('bc_d_A').textContent = ''; continue; }
    const a = parseIn($('bc_R_' + k).value), b = parseIn($('bc_L_' + k).value);
    $('bc_d_' + k).textContent = k === 'E' ? '' : (a != null || b != null) ? eighths(Math.abs(nz($('bc_R_' + k).value) - nz($('bc_L_' + k).value))) : '';
    for (const [id, v] of [['bc_R_' + k, a], ['bc_L_' + k, b]]) $(id).style.borderColor = Number.isNaN(v) ? 'var(--bad)' : '';
  }
  $('bcLive').textContent = bc ? eighths(bc.gross) : '—';
  $('bcTotals').innerHTML = bc ? [['Spread credit', bc.sc], ['Right (col 1)', bc.c1], ['Left (col 2)', bc.c2], ...(bc.e ? [['Abnormal points (E)', bc.e]] : []), ['Gross', bc.gross, 'main'], [bc.e ? 'Side to side differences' : 'Deductions (col 3)', bc.c3],
    ...(bc.e ? [['Net non-typical', bc.netNon]] : []), ['Net typical', bc.net]]
    .map(([l, v, c]) => `<div class="${c || ''}"><span>${l}</span><b>${eighths(v)}</b></div>`).join('') : '';
  // SCI
  const s = sciScore(readSCI());
  $('sciLive').textContent = s != null ? eighths(s) : '—';
  const showBC = !$('bcBox').hidden && bc, showSCI = !$('sciBox').hidden && s != null;
  $('scoreFoot').hidden = !(showBC || showSCI);
  $('scoreFoot').innerHTML = showBC ? `<span>B&amp;C gross</span><b>${eighths(bc.gross)}</b><small>Net typical ${eighths(bc.net)} · ${bc.e ? `net non-typical ${eighths(bc.netNon)}` : `deductions ${eighths(bc.c3)}`}</small>` : showSCI ? `<span>SCI total</span><b>${eighths(s)}</b>` : '';
}
$('f').addEventListener('input', refreshForm);
$('f').addEventListener('change', refreshForm);

let formDay = ''; // the date the form filled in by itself
function resetForm() {
  editing = null;
  draftId = uuid(); formPhotos = []; photoWarned = false; tagWarned = ''; autoTag = autoTagFor = '';
  $('f').reset();
  setAbnormal('R', []); setAbnormal('L', []);
  $('sciMore').open = false; $('shotBox').open = false; $('bcBox').open = false; $('sciBox').open = false; bcReqWas = false;
  $('harvest_date').value = formDay = today();
  $('formTitle').textContent = 'Log an animal';
  $('cancelEdit').hidden = true;
  $('delBtn').hidden = true;
  $('delBtn').classList.remove('arm');
  $('saveBtn').textContent = 'Save animal';
  $('formErr').textContent = ''; $('hunterNote').textContent = '';
  autoFilled = { lic: null, addr: null };
  clearScanMarks();
  if (lastForm) { URL.revokeObjectURL(lastForm); lastForm = ''; $('paperLastImg').removeAttribute('src'); }
  fillHunterList();
  refreshForm();
  if (shed.on) applyHunter();
  renderPaper();
}
function fillHunterList() {
  $('hunterList').innerHTML = [...new Set([...live().map(r => r.hunter), ...(shed.on && shed.refs?.hunters || []).map(h => h.name)].filter(Boolean))].sort().map(h => `<option value="${esc(h)}">`).join('');
}
$('cancelEdit').addEventListener('click', resetForm);

// The shed tablet sits with the form open, sometimes for days. A form nobody has started gets today's date again, and
// waking the tablet after a while brings back a fresh form. Anything already typed is left alone.
const formStarted = () => !!(editing || scanNotes || formPhotos.length || [...$('f').querySelectorAll('input,select,textarea')].some(e => e.type === 'radio' ? e.checked : !['harvest_date', 'tag_no'].includes(e.id) && e.value));
function freshenForm() { if (!formStarted() && formDay !== today() && $('harvest_date').value === formDay) resetForm(); }
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (shed.on && Date.now() - hiddenAt > 10 * 60000 && !formStarted()) { resetForm(); location.hash = '#log'; scrollTo(0, 0); }
  freshenForm();
});
setInterval(() => { if (shed.on && document.activeElement !== $('harvest_date')) freshenForm(); }, 60000);

function fillForm(r) {
  resetForm();
  editing = r.id;
  formPhotos = Array.isArray(r.photos) ? [...r.photos] : [];
  setRadio('species', isPig(r) ? 'pig' : r.species); $('species_other').value = isPig(r) ? '' : r.species_other || '';
  setRadio('sex', r.sex); setRadio('age', r.age); setRadio('pasture', r.pasture);
  setRadio('lactating', r.lactating == null ? '' : r.lactating ? 'yes' : 'no');
  $('w_live').value = r.weight_estimated === 'live' ? '' : (r.weight_live ?? '');
  $('w_dressed').value = r.weight_estimated === 'dressed' ? '' : (r.weight_dressed ?? '');
  $('harvest_date').value = r.harvest_date || today();
  $('hunter').value = r.hunter || ''; $('notes').value = r.notes || '';
  $('tag_no').value = r.tag_no || ''; $('hunter_license').value = shed.on ? '' : r.hunter_license || ''; $('hunter_address').value = shed.on ? '' : r.hunter_address || '';
  $('points_r').value = r.points_r ?? ''; $('points_l').value = r.points_l ?? '';
  $('blind').value = r.blind || ''; $('shot_yards').value = r.shot_yards ?? '';
  $('shot_time').value = r.shot_time ? r.shot_time.slice(0, 5) : ''; setRadio('weapon', r.weapon || ''); $('caliber').value = r.caliber || '';
  setRadio('placement', r.shot_placement || ''); $('ran_yards').value = r.ran_yards ?? '';
  $('shotBox').open = !!(r.shot_time || r.weapon || r.caliber || r.shot_placement || r.ran_yards != null || r.shot_yards);
  $('bcBox').open = !!r.bc; $('sciBox').open = !!r.sci; bcReqWas = bcRequired();
  const bc = r.bc || {}, sci = r.sci || {};
  for (const k of ['D', 'B', 'C']) $('bc_' + k).value = bc[k] || '';
  for (const [k] of BC_ROWS) { $('bc_R_' + k).value = bc['R_' + k] || ''; $('bc_L_' + k).value = bc['L_' + k] || ''; }
  // Older records have only the total, which becomes one row.
  for (const s of ['R', 'L']) setAbnormal(s, bc.abnormal ? bc.abnormal.filter(p => p.side === s) : bc[s + '_E'] ? [{ len: bc[s + '_E'] }] : []);
  for (const [k] of SCI_ROWS) { $('sci_R_' + k).value = sci['R_' + k] || ''; $('sci_L_' + k).value = sci['L_' + k] || ''; }
  $('sciMore').open = SCI_ROWS.slice(1).some(([k]) => sci['R_' + k] || sci['L_' + k]);
  $('formTitle').textContent = 'Edit animal';
  $('cancelEdit').hidden = false; $('delBtn').hidden = false;
  $('saveBtn').textContent = 'Save changes';
  refreshForm();
  if (shed.on) applyHunter();
  renderPaper();
}
function loadIntoForm(r) {
  fillForm(r);
  location.hash = '#log';
  scrollTo(0, 0);
}

function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2600); }

// What still has to be filled in before the form can be saved.
function formMissing() {
  const pig = radio('species') === 'pig', sp = pig ? 'other' : radio('species'), sx = radio('sex'), pa = radio('pasture'), date = $('harvest_date').value;
  const miss = (pig ? [!date && 'date'] : [!sp && 'species', !sx && 'sex', !pa && 'pasture', !date && 'date', !$('hunter').value.trim() && 'the hunter', sp === 'whitetail' && !$('tag_no').value.trim() && 'the tag number']).filter(Boolean);
  if (!pig) for (const [id, l] of [['shot_yards', 'shot distance'], ['ran_yards', 'how far it ran']]) if ($(id).value.trim() && !/^\d{1,4}$/.test($(id).value.trim())) miss.push(l + ' as a whole number of yards');
  for (const id of ['points_r', 'points_l']) if (!pig && sx === 'buck' && $(id).value.trim() && !/^\d{1,2}$/.test($(id).value.trim())) miss.push('points as whole numbers');
  let wl = parseFloat($('w_live').value), wd = parseFloat($('w_dressed').value);
  if ($('w_live').value && !(wl > 0)) miss.push('a valid live weight');
  if ($('w_dressed').value && !(wd > 0)) miss.push('a valid dressed weight');
  const bad = [...document.querySelectorAll('.meas input')].some(i => !i.closest('[hidden]') && Number.isNaN(parseIn(i.value)));
  if (bad) miss.push('measurements as numbers (like 5 3/8)');
  if (!$('bcBox').hidden) {
    const ab = ['R', 'L'].flatMap(abRows);
    if (!bad && ab.some(p => Number.isNaN(parseIn(p.len.value)))) miss.push('measurements as numbers (like 5 3/8)');
    if (ab.some(p => !p.len.value.trim() && p.kind.value)) { miss.push('a length for each abnormal point'); $('bcBox').open = true; }
  }
  if (bcRequired()) {
    const m = readBC(), need = [!(parseIn(m.D) > 0) && 'inside spread (D)', !(parseIn(m.R_F) > 0 && parseIn(m.L_F) > 0) && 'both main beams (F)'].filter(Boolean);
    if (need.length) { miss.push('the B&C score (at least ' + need.join(' and ') + ')'); $('bcBox').open = true; }
  }
  return miss;
}
$('f').addEventListener('submit', e => {
  e.preventDefault();
  const pig = radio('species') === 'pig', sp = pig ? 'other' : radio('species'), sx = radio('sex'), pa = radio('pasture'), miss = formMissing();
  if (miss.length) { $('formErr').textContent = 'Please add ' + miss.join(', ') + '.'; return; }
  // A tag that looks wrong stops the first tap only, so the deer can always be saved. A record whose tag was not touched is left alone.
  const was = records[editing], tagBad = !pig && !(was && was.tag_no === $('tag_no').value.trim() && was.species === sp && was.sex === sx && was.pasture === pa) && tagProblem();
  if (tagBad && tagWarned !== tagBad) { tagWarned = tagBad; $('formErr').textContent = `${tagBad} Fix it, or tap Save again to save it anyway.`; $('tag_no').scrollIntoView({ block: 'center' }); return; }
  const unchecked = uncheckedLabels();
  if (unchecked.length && !scanWarned) { scanWarned = true; $('formErr').textContent = `Hard to read on the paper: ${unchecked.join(', ')}. Check against the paper, then tap Save again.`; document.querySelector('#f .check').scrollIntoView({ block: 'center' }); return; }
  if (!pig && sx === 'buck' && !formPhotos.length && !photoWarned) { photoWarned = true; $('formErr').textContent = 'No antler photo yet. Tap Take antler photo, or tap Save again to save without one.'; $('photoBtn').scrollIntoView({ block: 'center' }); return; }
  $('formErr').textContent = '';
  const rec = recordFromForm(), fromPaper = !!scanNotes;
  keepRecord(rec);
  toast(editing ? 'Changes saved' : `Saved: ${rec.tag_no ? `tag ${rec.tag_no}, ` : ''}${animalLabel(rec)}${rec.weight_dressed ? `, ${Math.round(rec.weight_dressed)} lb dressed` : rec.weight_live ? `, ${Math.round(rec.weight_live)} lb live` : ''}`);
  resetForm();
  settleForms(fromPaper ? [rec.id] : []);
  sync();
});
function keepRecord(rec) {
  records[rec.id] = rec;
  if (!outbox.includes(rec.id)) outbox.push(rec.id);
  persist();
}
function recordFromForm() {
  const pig = radio('species') === 'pig', sp = pig ? 'other' : radio('species'), sx = radio('sex'), pa = radio('pasture'), date = $('harvest_date').value;
  let wl = parseFloat($('w_live').value), wd = parseFloat($('w_dressed').value);
  const { r } = ratioFor(sp);
  let est = null;
  if (pig) {} // the deer ratio doesn't fit pigs, so only the weight that was entered is kept
  else if (wl > 0 && !(wd > 0)) { wd = round1(wl * r); est = 'dressed'; }
  else if (wd > 0 && !(wl > 0)) { wl = round1(wd / r); est = 'live'; }
  const isBCBuck = sp === 'whitetail' && sx === 'buck', isSCIBuck = sp === 'axis' && sx === 'buck';
  const bcM = isBCBuck ? readBC() : null, bc = bcScore(bcM);
  const sciM = isSCIBuck ? readSCI() : null, sci = sciScore(sciM);
  const now = new Date().toISOString();
  const prev = editing ? records[editing] : null;
  const rec = {
    id: editing || draftId,
    photos: formPhotos.length ? [...formPhotos] : null,
    harvest_date: date, species: sp, species_other: pig ? 'Pig' : sp === 'other' ? $('species_other').value.trim() : null,
    sex: sx || null, age: radio('age') || null, pasture: pa,
    blind: $('blind').value.trim() || null, shot_yards: $('shot_yards').value.trim() ? +$('shot_yards').value : null,
    shot_time: $('shot_time').value || null, weapon: radio('weapon') || null, caliber: $('caliber').value.trim() || null,
    shot_placement: radio('placement') || null, ran_yards: $('ran_yards').value.trim() ? +$('ran_yards').value : null,
    lactating: sx === 'doe' ? (radio('lactating') === 'yes' ? true : radio('lactating') === 'no' ? false : null) : null,
    weight_live: wl > 0 ? wl : null, weight_dressed: wd > 0 ? wd : null, weight_estimated: est,
    hunter: $('hunter').value.trim() || null, notes: $('notes').value.trim() || null,
    tag_no: $('tag_no').value.trim() || null, hunter_license: $('hunter_license').value.trim() || null, hunter_address: $('hunter_address').value.trim() || null,
    points_r: !pig && sx === 'buck' && $('points_r').value.trim() ? +$('points_r').value : null, points_l: !pig && sx === 'buck' && $('points_l').value.trim() ? +$('points_l').value : null,
    bc: bc ? bcM : null, bc_gross: bc ? round3(bc.gross) : null, bc_net: bc ? round3(bc.net) : null,
    sci: sci != null ? sciM : null, sci_score: sci != null ? round3(sci) : null,
    entered_by: prev?.entered_by || settings.device, created_at: prev?.created_at || now, updated_at: now, deleted: false
  };
  // The hidden boxes can hold leftovers (the next tag number, or notes typed before switching to Pig), so a new
  // pig drops them. A pig that was logged with more detail keeps it when it is edited.
  if (pig && !(prev && isPig(prev))) {
    for (const k of ['photos', 'shot_yards', 'shot_time', 'weapon', 'caliber', 'shot_placement', 'ran_yards', 'lactating', 'notes', 'tag_no']) rec[k] = null;
    rec.pasture = 'River'; // the only pasture with pigs
  }
  if (shed.on) shedStamp(rec, prev);
  return rec;
}
function round3(x) { return Math.round(x * 1000) / 1000; }

$('delBtn').addEventListener('click', () => {
  const b = $('delBtn');
  if (!b.classList.contains('arm')) { b.classList.add('arm'); b.textContent = 'Tap again to delete'; setTimeout(() => { b.classList.remove('arm'); b.textContent = 'Delete'; }, 4000); return; }
  const r = records[editing]; if (!r) return;
  r.deleted = true; r.updated_at = new Date().toISOString();
  if (!outbox.includes(r.id)) outbox.push(r.id);
  persist(); toast('Record deleted'); b.textContent = 'Delete'; resetForm(); sync();
});

/* ---------- records ---------- */
function seasons() {
  const s = [...new Set(live().map(r => seasonOf(r.harvest_date)))];
  const cur = seasonOf(today());
  if (!s.includes(cur)) s.push(cur);
  return s.sort().reverse();
}
function fillSeason(sel, withAll) {
  const v = sel.value;
  sel.innerHTML = (withAll ? '<option value="">All seasons</option>' : '') + seasons().map(s => `<option>${s}</option>`).join('');
  if ([...sel.options].some(o => o.value === v)) sel.value = v;
}
function filtered() {
  const se = $('r_season').value, sp = $('r_species').value, pa = $('r_pasture').value, q = $('r_q').value.trim().toLowerCase();
  return live().filter(r => (!se || seasonOf(r.harvest_date) === se) && isSpecies(r, sp) && (!pa || r.pasture === pa) &&
    (!q || `${r.hunter || ''} ${r.notes || ''} ${r.species_other || ''} ${r.tag_no || ''} ${ranchNo(r)} ${abnormalText(r)}`.toLowerCase().includes(q)))
    .sort((a, b) => b.harvest_date.localeCompare(a.harvest_date) || b.created_at.localeCompare(a.created_at));
}
const scoreText = r => r.bc_gross != null ? `B&C ${eighths(r.bc_gross)} gross` : r.sci_score != null ? `SCI ${eighths(r.sci_score)}` : '';
const wTxt = (r, k) => r[k] == null ? '' : `${Math.round(r[k])}${r.weight_estimated === k.replace('weight_', '') ? ' (est)' : ''}`;
function renderList() {
  fillSeason($('r_season'), true);
  const rows = filtered();
  $('r_count').textContent = `${rows.length} animal${rows.length === 1 ? '' : 's'}`;
  $('r_empty').hidden = rows.length > 0;
  $('list').querySelector('tbody').innerHTML = rows.map(r => `<tr>
    <td>${logNo(r) || ''}</td><td>${tagCell(r)}</td>
    <td>${esc(r.harvest_date)}</td><td>${esc(r.hunter || '')}</td>
    <td><b>${esc(animalLabel(r))}</b>${r.lactating ? '<span class="tag">Lactating</span>' : ''}${outbox.includes(r.id) ? '<span class="tag">Not synced</span>' : ''}${r.photos?.length ? `<span class="tag">${r.photos.length} photo${r.photos.length > 1 ? 's' : ''}</span>` : ''}</td>
    <td>${esc(r.age || '')}</td><td>${esc(wTxt(r, 'weight_dressed'))}</td><td>${esc(wTxt(r, 'weight_live'))}</td>
    <td>${esc(r.pasture)}</td><td>${esc(scoreText(r))}</td>
    <td><button type="button" class="ghost edit" data-id="${esc(r.id)}">Edit</button></td></tr>`).join('');
}
for (const id of ['r_season', 'r_species', 'r_pasture', 'r_q']) $(id).addEventListener('input', renderList);
$('list').addEventListener('click', e => { const b = e.target.closest('.edit'); if (b && records[b.dataset.id]) loadIntoForm(records[b.dataset.id]); });

const COLS = ['tag_no', 'harvest_date', 'species', 'species_other', 'sex', 'age', 'pasture', 'lactating', 'weight_live', 'weight_dressed', 'weight_estimated', 'bc_gross', 'bc_net', 'sci_score', 'points_r', 'points_l', 'blind', 'shot_yards', 'shot_time', 'weapon', 'caliber', 'shot_placement', 'ran_yards', 'hunter', 'hunter_license', 'hunter_address', 'notes', 'entered_by'];
function csv() {
  const q = v => v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  return [COLS.concat('rut', 'ranch_no', 'abnormal_points').join(','), ...filtered().map(r => COLS.map(c => q(r[c])).concat(rutPhase(r) || '', ranchNo(r), q(abnormalText(r))).join(','))].join('\n');
}
$('copyCsv').addEventListener('click', async () => { try { await navigator.clipboard.writeText(csv()); toast('CSV copied'); } catch { toast('Copy was blocked on this device'); } });
$('dlCsv').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv()], { type: 'text/csv' }));
  a.download = `harvest-${$('r_season').value || 'all'}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
});
addEventListener('claude:export', e => e.detail?.setRows?.('#list', filtered().map(r => ({ Date: r.harvest_date, Animal: animalLabel(r), Age: r.age || '', 'Dressed lb': wTxt(r, 'weight_dressed'), 'Live lb': wTxt(r, 'weight_live'), Pasture: r.pasture, Lactating: r.lactating ? 'yes' : '', Score: scoreText(r), Hunter: r.hunter || '', Notes: r.notes || '' }))));

/* ---------- harvest quotas ---------- */
// How many animals to take per pasture each season, shared by every signed-in device.
// To split them differently (by age, or adding axis), change this list: the Setup boxes and the
// Summary counts follow it, and the database needs no change. Keep existing keys as they are.
const QUOTA_GROUPS = [
  // One number for all bucks. Replaced by the three classes below, so it only shows where a number was already entered.
  { key: 'whitetail-buck', label: 'Whitetail bucks, all', match: r => isWtBuck(r), old: true },
  { key: 'whitetail-buck-management', label: 'Management bucks', match: r => buckClass(r).key === 'management' },
  { key: 'whitetail-buck-trophy', label: 'Trophy bucks', match: r => buckClass(r).key === 'trophy' },
  { key: 'whitetail-buck-super', label: 'Super trophy bucks', match: r => buckClass(r).key === 'super' },
  { key: 'whitetail-doe', label: 'Whitetail does', match: r => r.species === 'whitetail' && r.sex === 'doe' },
  { key: 'axis-buck', label: 'Axis bucks', match: r => r.species === 'axis' && r.sex === 'buck', pastures: ['River'] },
  { key: 'axis-doe', label: 'Axis does', match: r => r.species === 'axis' && r.sex === 'doe', pastures: ['River'] },
  { key: 'pig', label: 'Pigs', match: isPig, pastures: ['River'] } // pigs are only in the River pasture
];
const PASTURES = ['River', 'Trophy'];
const quotaGroups = (p, se) => QUOTA_GROUPS.filter(g => (!g.pastures || g.pastures.includes(p)) && (!g.old || quotas[quotaKey(se, p, g.key)] != null));

// The biologist's whitetail buck classes (2026 recommendations). Scores are the gross
// B&C score. Every buck from 3.5 up that isn't a trophy counts as management, and the management bar is split at 150.
// One younger than 3.5 isn't counted, and one missing something that decides its class is listed with what it needs.
const BUCK_CLASSES = { super: 'Super trophy', trophy: 'Trophy', management: 'Management' };
const BIG_SCORE = 150;
const isWtBuck = r => r.species === 'whitetail' && r.sex === 'buck';
// Main frame points: each beam tip plus its measured G points, when both sides have them. Otherwise the points entered on the form,
// which can include extra points, so sheet says which it was.
function framePoints(r) {
  const side = s => { const n = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'].filter(k => nz(r.bc?.[s + k]) > 0).length; return n ? n + 1 : 0; };
  const R = side('R_'), L = side('L_');
  if (R && L) return { pts: R + L, sheet: true };
  return { pts: r.points_r != null && r.points_l != null ? r.points_r + r.points_l : null, sheet: false };
}
function buckClass(r) {
  if (!isWtBuck(r)) return {};
  const age = parseFloat(r.age), { pts, sheet } = framePoints(r), score = r.bc_gross ?? null;
  const need = what => ({ why: `needs ${what}` });
  if (!(age > 0)) return need('an age');
  if (age < 3.5) return { why: 'younger than 3.5', other: true };
  if (age < 6.5) return { key: 'management' }; // too young for a trophy whatever its points and score
  if (pts == null) return need('points');
  if (pts >= 10 && score >= 200) return { key: 'super' };
  // Where a buck fits both management and trophy, it counts as management.
  if (pts <= 8) return { key: 'management' };
  if (score == null) return need('a B&C score');
  if (pts <= 10 && score < BIG_SCORE) return { key: 'management' };
  if (!sheet && pts > 10 && score < BIG_SCORE) return need(`the B&C tine lengths, to tell its main frame from ${pts} total points`);
  return { key: (r.pasture === 'River' ? pts >= 10 || score >= 150 : pts >= 10 && score >= 160) ? 'trophy' : 'management' };
}
let quotas = LS.get(K.quota, {}); // 'season start year|pasture|group key' -> number
let quotaDirty = false, quotaNoTable = false;
const quotaKey = (season, pasture, grp) => `${parseInt(season, 10)}|${pasture}|${grp}`;
const quotaMissing = e => e.code === 'PGRST205' || e.code === '42P01';

function quotaCard(se, rs) {
  const rows = PASTURES.map(p => [p, quotaGroups(p, se).map(g => ({ g, q: quotas[quotaKey(se, p, g.key)] })).filter(x => x.q != null)]).filter(([, l]) => l.length);
  if (!rows.length) return `<p class="hint">No harvest quotas entered for ${esc(se)}. <a href="#setup">Add them in Setup</a></p>`;
  return `<div class="card"><h3>Harvest quotas</h3><div class="quotas">${rows.map(([p, l]) => `<div><h4>${esc(p)} pasture</h4>${l.map(({ g, q }) => {
    const hit = rs.filter(r => r.pasture === p && g.match(r)), n = hit.length, over = n > q;
    const w = x => (x / Math.max(q, n, 1) * 100).toFixed(1);
    // Management bucks are split by score, each part in its own color.
    const parts = g.key !== 'whitetail-buck-management' ? [['', n]] : [
      ['', hit.filter(r => r.bc_gross < BIG_SCORE && r.bc_gross != null).length, `under ${BIG_SCORE}`],
      ['big', hit.filter(r => r.bc_gross >= BIG_SCORE).length, `at ${BIG_SCORE}+`],
      ['nos', hit.filter(r => r.bc_gross == null).length, 'with no score']].filter(x => x[1]);
    return `<div class="quota${over ? ' over' : ''}"><span>${esc(g.label)}</span><b>${over ? `${n - q} over` : !q ? 'None for now' : n === q ? 'Quota met' : `${q - n} left`}</b>
      <div class="t">${parts.map(([c, k]) => `<div class="f ${c}" style="width:${w(k)}%"></div>`).join('')}</div><small>${n} taken of ${q}${parts.map(([c, k, t]) => t ? ` <span class="key ${c}">${k} ${t}</span>` : '').join('')}</small></div>`;
  }).join('')}</div>`).join('')}</div>${buckList(se, rs)}</div>`;
}
// Bucks that are in no class are always showing, so none go missing. The rest are listed under their class.
function buckList(se, rs) {
  if (!PASTURES.some(p => Object.keys(BUCK_CLASSES).some(k => quotas[quotaKey(se, p, 'whitetail-buck-' + k)] != null))) return '';
  const all = rs.filter(isWtBuck).map(r => ({ r, c: buckClass(r) })).sort((a, b) => logOrder(a.r, b.r));
  const need = all.filter(x => !x.c.key && !x.c.other), other = all.filter(x => x.c.other), counted = all.filter(x => x.c.key);
  const mgmt = counted.filter(x => x.c.key === 'management'), big = mgmt.filter(x => x.r.bc_gross >= BIG_SCORE), nos = mgmt.filter(x => x.r.bc_gross == null);
  const row = ({ r, c, head }) => { const { pts, sheet } = framePoints(r); return `<li><button type="button" data-id="${esc(r.id)}"><b>${esc(head || (c.key ? BUCK_CLASSES[c.key] : c.why[0].toUpperCase() + c.why.slice(1)))}</b><span>${esc([r.tag_no && 'Tag ' + r.tag_no, r.pasture, r.harvest_date, r.age && r.age + ' yrs', pts != null && pts + (sheet ? ' point main frame' : ' points'), r.bc_gross != null && eighths(r.bc_gross) + ' gross', r.hunter].filter(Boolean).join(' · '))}</span></button></li>`; };
  const list = (title, hint, l, cls = '') => l.length ? `<h4 class="noclass${cls}">${title}: ${l.length}</h4><p class="hint">${hint}</p><ul class="taken">${l.map(row).join('')}</ul>` : '';
  return list('Bucks that can\'t be sorted yet', 'They are not in the counts above. Tap one to add what is missing.', need) +
    list('Management bucks with no score', 'They are in the counts above. Tap one to add its B&amp;C score, so it shows on the right side of 150.', nos.map(x => ({ ...x, head: 'Needs a B&C score' })), ' plain') +
    list(`Management bucks at ${BIG_SCORE} or more`, 'They are too young, or short on points or score, to count as trophy.', big.map(x => ({ ...x, head: `${eighths(x.r.bc_gross)} at ${x.r.age}` })), ' plain') +
    list('Bucks younger than 3.5', 'They fit none of the biologist\'s classes, so they don\'t count against a quota.', other) +
    (counted.length ? `<details class="more"><summary>Which class each buck counted in</summary><ul class="taken">${counted.map(row).join('')}</ul></details>` : '');
}
function renderQuotaForm(force) {
  const canEdit = !sb || !!user;
  $('quotaSave').disabled = !canEdit;
  $('quotaNote').textContent = !canEdit ? 'Sign in above to change quotas.' : quotaNoTable ? 'Quotas can\'t be saved yet: the quotas table still has to be added in Supabase.' : '';
  if (!force && (quotaDirty || $('quotaForm').contains(document.activeElement))) return; // don't disturb someone typing
  const sel = $('q_season'), cur = seasonOf(today()), y = parseInt(cur, 10), v = sel.value || cur;
  sel.innerHTML = [...new Set([seasonOf(`${y + 1}-07-01`), ...seasons()])].map(s => `<option>${s}</option>`).join('');
  sel.value = v;
  $('quotaRows').innerHTML = PASTURES.map(p => `<fieldset class="row"><legend>${p} pasture</legend><div class="pair">${quotaGroups(p, v).map(g =>
    `<label class="fld">${esc(g.label)}<input inputmode="numeric" autocomplete="off" id="q_${p}_${g.key}" data-k="${quotaKey(v, p, g.key)}" value="${quotas[quotaKey(v, p, g.key)] ?? ''}" placeholder="Not set"></label>`).join('')}</div></fieldset>`).join('');
}
$('q_season').addEventListener('change', () => { quotaDirty = false; renderQuotaForm(true); });
$('quotaRows').addEventListener('input', () => { quotaDirty = true; });
$('quotaForm').addEventListener('submit', async e => {
  e.preventDefault();
  const boxes = [...$('quotaRows').querySelectorAll('input')], note = $('quotaNote');
  if (boxes.some(b => b.value.trim() && !/^\d{1,3}$/.test(b.value.trim()))) { note.textContent = 'Enter each quota as a whole number, or leave it blank.'; return; }
  const vals = boxes.map(b => [b.dataset.k, b.value.trim() === '' ? null : +b.value]);
  $('quotaSave').disabled = true;
  try {
    if (sb) {
      if (!navigator.onLine) throw new Error('this needs a signal');
      const { error } = await sb.from('harvest_quotas').upsert(vals.map(([k, target]) => { const [season_start, pasture, grp] = k.split('|'); return { season_start: +season_start, pasture, grp, target }; }));
      if (error) throw quotaMissing(error) ? new Error('the quotas table still has to be added in Supabase') : error;
    }
    for (const [k, v] of vals) if (v == null) delete quotas[k]; else quotas[k] = v;
    LS.set(K.quota, quotas); quotaDirty = false; quotaNoTable = false;
    renderQuotaForm(true); toast('Quotas saved');
  } catch (err) { note.textContent = `Not saved: ${err.message || 'try again'}`; }
  $('quotaSave').disabled = false;
});
// Kept apart from the harvest sync, so a quota problem never holds up saving animals.
async function pullQuotas() {
  try {
    const { data, error } = await sb.from('harvest_quotas').select('season_start,pasture,grp,target');
    if (error) { quotaNoTable = quotaMissing(error); return; }
    quotaNoTable = false;
    quotas = Object.fromEntries(data.filter(q => q.target != null).map(q => [quotaKey(q.season_start, q.pasture, q.grp), q.target]));
    LS.set(K.quota, quotas);
  } catch {}
}

/* ---------- whitetail tags ---------- */
// The state issues whitetail tags in four numbered sets a season, one for each pasture and sex. The first and last
// tag of each set are entered in Setup. The ranch numbers its sheets in the same order, so Buck # and Doe # are
// worked out from the tag: the first tag in a set is #1. Until a set is entered, the next tag comes from the
// tags already logged for that pasture and sex, and there is no Buck # or Doe #.
const TAG_SEX = { buck: 'bucks', doe: 'does' };
let tagSets = LS.get(K.tags, []); // rows of the tag_sets table
let tagsDirty = false, tagsNoTable = false;
const setName = s => `${s.pasture} ${TAG_SEX[s.sex]}`;
const isNum = t => /^\d+$/.test(t || '');
const setsIn = season => (shed.on ? shed.refs?.tag_sets || [] : tagSets).filter(s => s.first_tag != null && s.season_start === parseInt(season, 10));
const setOf = (tag, season) => isNum(tag) && setsIn(season).find(s => +tag >= s.first_tag && +tag <= s.last_tag) || null;
function ranchNo(r) {
  const s = r.species === 'whitetail' && r.harvest_date && setOf(r.tag_no, seasonOf(r.harvest_date));
  return s ? `${s.sex === 'buck' ? 'Buck' : 'Doe'} #${+r.tag_no - s.first_tag + 1}` : '';
}
const tagCell = r => esc(r.tag_no || '') + (ranchNo(r) ? `<small class="ranchno">${ranchNo(r)}</small>` : '');

const formAnimal = () => ({ species: radio('species'), sex: radio('sex'), pasture: radio('pasture'), age: radio('age'), harvest_date: $('harvest_date').value || today(), tag_no: $('tag_no').value.trim() });
function nextTag() {
  const a = formAnimal(), season = seasonOf(a.harvest_date);
  if (a.species !== 'whitetail' || !a.sex || !a.pasture) return '';
  const mine = s => s.pasture === a.pasture && s.sex === a.sex, set = setsIn(season).find(mine);
  // The shed tablet holds only its own entries, so the database sends it the season's other whitetail tags.
  const used = [...live().filter(r => r.species === 'whitetail' && r.id !== editing && seasonOf(r.harvest_date) === season),
    ...(shed.on && season === seasonOf(today()) && shed.refs?.tag_use || [])].filter(r => isNum(r.tag_no));
  const nums = used.filter(r => set ? setOf(r.tag_no, season) === set : mine(r) && !setOf(r.tag_no, season)).map(r => +r.tag_no);
  if (!set) return nums.length && !setOf(String(Math.max(...nums) + 1), season) ? String(Math.max(...nums) + 1) : '';
  const next = nums.length ? Math.max(...nums) + 1 : set.first_tag;
  if (next <= set.last_tag) return String(next);
  for (let t = set.first_tag; t <= set.last_tag; t++) if (!nums.includes(t)) return String(t); // one skipped earlier
  return '';
}
// What looks wrong with the tag in the form, or ''.
function tagProblem() {
  const a = formAnimal(), tag = a.tag_no, season = seasonOf(a.harvest_date);
  if (!tag) return '';
  const dup = live().find(r => r.tag_no === tag && r.id !== editing);
  if (dup) return `Tag ${tag} was already used on ${dup.harvest_date} (${dup.hunter || 'no hunter'}).`;
  if (shedTags().includes(tag) && tag !== records[editing]?.tag_no) return `Tag ${tag} was already used.`;
  const s = setOf(tag, season);
  if (a.species !== 'whitetail') return s && a.species ? `Tag ${tag} is a whitetail tag, from the ${setName(s)} set.` : '';
  if (!a.pasture || !a.sex) return '';
  const own = setsIn(season).find(x => x.pasture === a.pasture && x.sex === a.sex);
  // A buck fawn has no hardened antlers, so it takes an antlerless (doe) tag.
  if (s && s !== own && !(s.pasture === a.pasture && s.sex === 'doe' && a.age === '0.5')) return `Tag ${tag} is from the ${setName(s)} set, not ${a.pasture} ${TAG_SEX[a.sex]}.`;
  if (!s && own) return `Tag ${tag} is not in the ${setName(own)} set (${own.first_tag} to ${own.last_tag}).`;
  return '';
}
// Fills in the next tag once the species, sex and pasture are picked, and again if they change. A tag typed by
// hand is never replaced, and neither is a suggestion someone may already have checked against the real tag.
let autoTag = '', autoTagFor = '';
function refreshTag() {
  const a = formAnimal(), box = $('tag_no'), key = [a.species, a.sex, a.pasture, seasonOf(a.harvest_date)].join('|');
  if (!editing && box.value === autoTag && (key !== autoTagFor || !autoTag) && document.activeElement !== box) { box.value = autoTag = nextTag(); autoTagFor = key; }
  const tag = box.value.trim(), bad = a.species === 'pig' ? '' : tagProblem(), no = ranchNo(formAnimal()), next = tag ? '' : nextTag();
  $('tagOpt').hidden = !a.species || a.species === 'whitetail';
  $('tagNote').classList.toggle('bad', !!bad);
  $('tagNote').textContent = bad || (tag ? [no && `${a.pasture} ${no}`.trim(), tag === autoTag && 'Suggested. Check it against the tag on the deer'].filter(Boolean).join('. ') : next && `Next tag: ${next}`);
}

function renderTagForm(force) {
  const canEdit = !sb || !!user;
  $('tagSave').disabled = !canEdit;
  if (!canEdit) $('tagFormNote').textContent = 'Sign in above to change tags.';
  else if (tagsNoTable) $('tagFormNote').textContent = 'Tag numbers can\'t be saved yet: the tags table still has to be added in Supabase.';
  else if (!tagsDirty) $('tagFormNote').textContent = '';
  if (!force && (tagsDirty || $('tagForm').contains(document.activeElement))) return; // don't disturb someone typing
  const sel = $('g_season'), cur = seasonOf(today()), v = sel.value || cur;
  sel.innerHTML = [...new Set([seasonOf(`${parseInt(cur, 10) + 1}-07-01`), ...seasons()])].map(s => `<option>${s}</option>`).join('');
  sel.value = v;
  $('tagRows').innerHTML = PASTURES.flatMap(p => Object.keys(TAG_SEX).map(sex => {
    const s = tagSets.find(x => x.season_start === parseInt(v, 10) && x.pasture === p && x.sex === sex), Name = sex === 'buck' ? 'Buck' : 'Doe';
    const box = (k, l) => `<label class="fld">${l}<input inputmode="numeric" autocomplete="off" id="g_${p}_${sex}_${k}" value="${s?.[k + '_tag'] ?? ''}" placeholder="Not set"></label>`;
    return `<fieldset class="row tagset" data-p="${p}" data-sex="${sex}"><legend>${p} ${TAG_SEX[sex]}</legend><div class="pair">${box('first', `Tag on ${Name} #1`)}${box('last', `Tag on the last ${Name} #`)}</div><span class="est"></span></fieldset>`;
  })).join('');
  tagCounts();
}
const readTagRows = () => [...$('tagRows').children].map(f => { const [a, b] = [...f.querySelectorAll('input')].map(i => i.value.trim()); return { f, a, b, pasture: f.dataset.p, sex: f.dataset.sex }; });
function tagCounts() {
  for (const { f, a, b, sex } of readTagRows()) f.querySelector('.est').textContent = isNum(a) && isNum(b) && +b >= +a ? `${b - a + 1} tags: ${sex === 'buck' ? 'Buck' : 'Doe'} #1 to #${b - a + 1}` : '';
}
$('g_season').addEventListener('change', () => { tagsDirty = false; renderTagForm(true); });
$('tagRows').addEventListener('input', () => { tagsDirty = true; tagCounts(); });
$('tagForm').addEventListener('submit', async e => {
  e.preventDefault();
  const rows = readTagRows(), note = $('tagFormNote'), full = rows.filter(x => x.a || x.b);
  const wrong = full.find(x => !/^\d{1,9}$/.test(x.a) || !/^\d{1,9}$/.test(x.b) || +x.b < +x.a || x.b - x.a > 999);
  if (wrong) { note.textContent = `Check ${setName(wrong)}: enter the first and last tag as whole numbers, or leave both blank.`; return; }
  const clash = full.flatMap((x, i) => full.slice(i + 1).map(y => [x, y])).find(([x, y]) => +x.a <= +y.b && +y.a <= +x.b);
  if (clash) { note.textContent = `${setName(clash[0])} and ${setName(clash[1])} share some of the same tag numbers. Check them against the sheets.`; return; }
  const season_start = parseInt($('g_season').value, 10);
  const vals = rows.map(x => ({ season_start, pasture: x.pasture, sex: x.sex, first_tag: x.a ? +x.a : null, last_tag: x.b ? +x.b : null }));
  $('tagSave').disabled = true;
  try {
    if (sb) {
      if (!navigator.onLine) throw new Error('this needs a signal');
      const { error } = await sb.from('tag_sets').upsert(vals);
      if (error) throw quotaMissing(error) ? new Error('the tags table still has to be added in Supabase') : error;
    }
    tagSets = [...tagSets.filter(s => s.season_start !== season_start), ...vals.filter(s => s.first_tag != null)];
    LS.set(K.tags, tagSets); tagsDirty = false; tagsNoTable = false;
    renderTagForm(true); refreshTag(); toast('Tag numbers saved');
  } catch (err) { note.textContent = `Not saved: ${err.message || 'try again'}`; }
  $('tagSave').disabled = false;
});
// Kept apart from the harvest sync, like the quotas.
async function pullTagSets() {
  try {
    const { data, error } = await sb.from('tag_sets').select('season_start,pasture,sex,first_tag,last_tag');
    if (error) { tagsNoTable = quotaMissing(error); return; }
    tagsNoTable = false;
    tagSets = data.filter(s => s.first_tag != null);
    LS.set(K.tags, tagSets);
  } catch {}
}

/* ---------- summary ---------- */
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
function bars(items, unit) {
  const max = Math.max(1, ...items.map(i => i.v || 0));
  return `<div class="bars">${items.map(i => `<div class="brow"><span>${esc(i.l)}</span><div class="t"><div class="f ${i.alt ? 'alt' : ''}" style="width:${i.v ? (i.v / max * 100).toFixed(1) : 0}%"></div></div><em>${i.v == null ? '—' : Math.round(i.v) + unit}${i.n != null ? ` <span class="muted">(${i.n})</span>` : ''}</em></div>`).join('')}</div>`;
}
// Season charts, whitetail bucks only. Each is drawn as an SVG 340 units wide, about one card on a phone, so its text stays readable.
const CW = 340, CH = 250, CX0 = 34, CX1 = 332, CY0 = 18, CY1 = 222; // CX and CY bound the plot inside the axis labels
const AGE_BANDS = [['young', '4.5 or younger', a => a < 5], ['mid', '5.5', a => a < 6], ['old', '6.5 and older', () => true]];
const PAST_KEYS = PASTURES.map(p => [p.toLowerCase(), p]);
const dayNo = iso => Date.parse(iso + 'T00:00:00Z') / 864e5;
const dayText = d => new Date(d * 864e5).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const chartKey = keys => `<div class="ckey">${keys.map(([c, l]) => `<span class="${c}">${esc(l)}</span>`).join('')}</div>`;
const missingNote = (n, what) => n ? ` ${n} buck${n === 1 ? ' isn\'t' : 's aren\'t'} shown, missing ${what}.` : '';
// A y axis from lo to hi in round steps, none smaller than least. Returns the scale and its gridlines.
function yAxis(lo, hi, least = 1) {
  const step = [1, 2, 5, 10, 20, 25, 50, 100].find(s => s >= least && (hi - lo) / s <= 5) || 200;
  const a = Math.floor(lo / step) * step, b = Math.max(a + step, Math.ceil(hi / step) * step);
  const y = v => CY1 - (v - a) / (b - a) * (CY1 - CY0);
  let g = '';
  for (let v = a; v <= b; v += step) g += `<line class="grid" x1="${CX0}" x2="${CX1}" y1="${y(v)}" y2="${y(v)}"/><text x="${CX0 - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  return { y, g };
}
// Moves dots that would cover each other sideways, up to room either side of where they belong.
function spread(dots, room) {
  const done = [];
  for (const d of dots.sort((a, b) => a.y - b.y || a.x - b.x)) {
    const x0 = d.x;
    for (let k = 0; k * 4.5 <= room; k++) {
      d.x = x0 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 9;
      if (!done.some(o => Math.hypot(o.x - d.x, o.y - d.y) < 8.9)) break;
      d.x = x0;
    }
    done.push(d);
  }
  return done;
}
const buckLine = r => [r.age && r.age + ' yrs', r.pasture, r.harvest_date, r.bc_gross != null && eighths(r.bc_gross) + ' gross', r.weight_dressed && Math.round(r.weight_dressed) + ' lb dressed', r.tag_no && 'Tag ' + r.tag_no, r.hunter].filter(Boolean).join(' · ');
const buckRow = (r, head) => `<li><button type="button" data-id="${esc(r.id)}"><b>${esc(head)}</b><span>${esc(buckLine(r))}</span></button></li>`;
// dots: { x, y, c (color class), r (record), head (its value as text) }. The list under the chart holds every value in it.
function dotChart(title, label, keys, inner, dots, note) {
  return `<div class="card chart"><h3>${title}</h3>${chartKey(keys)}
    <svg viewBox="0 0 ${CW} ${CH}" role="img" aria-label="${esc(label)}">${inner}${dots.map(d => `<circle class="dot ${d.c}" cx="${d.x.toFixed(1)}" cy="${d.y.toFixed(1)}" r="4.5" data-id="${esc(d.r.id)}" data-head="${esc(d.head)}"><title>${esc(d.head + ' · ' + buckLine(d.r))}</title></circle>`).join('')}</svg>
    <ul class="taken picked"><li class="hint">Tap a dot to see which buck it is.${esc(note)}</li></ul>
    <details class="more"><summary>List every buck shown (${dots.length})</summary><ul class="taken">${dots.map(d => buckRow(d.r, d.head)).join('')}</ul></details></div>`;
}
function scoreByAge(bucks) {
  const rs = bucks.filter(r => r.bc_gross != null && AGES.includes(r.age));
  if (!rs.length) return '';
  const at = rs.map(r => AGES.indexOf(r.age)), lo = Math.min(...at), n = Math.max(...at) - lo + 1, w = (CX1 - CX0) / n;
  const mid = i => CX0 + (i - lo + .5) * w, sc = rs.map(r => r.bc_gross), { y, g } = yAxis(Math.min(...sc), Math.max(...sc), 10);
  const dots = AGES.flatMap((a, i) => spread(rs.filter(r => r.age === a).map(r => ({ x: mid(i), y: y(r.bc_gross), c: r.pasture.toLowerCase(), r, head: eighths(r.bc_gross) + ' gross' })), w / 2 - 6));
  const top = dots.reduce((a, b) => b.r.bc_gross > a.r.bc_gross ? b : a), left = top.x > CW - 60;
  const inner = g + AGES.slice(lo, lo + n).map((a, k) => `<text x="${mid(lo + k)}" y="${CY1 + 17}" text-anchor="middle">${a}</text>`).join('') +
    `<text class="val" x="${top.x + (left ? -9 : 9)}" y="${top.y + 4}" text-anchor="${left ? 'end' : 'start'}">${eighths(top.r.bc_gross)}</text>`;
  dots.sort((a, b) => b.r.bc_gross - a.r.bc_gross);
  return dotChart('Gross score by age', `Gross B&C score of ${rs.length} whitetail bucks by age in years. The highest is ${eighths(top.r.bc_gross)} at ${top.r.age}.`, PAST_KEYS, inner, dots, missingNote(bucks.length - rs.length, 'an age or a score'));
}
function weightByDate(bucks) {
  const rs = bucks.filter(r => r.weight_dressed && parseFloat(r.age) > 0 && r.harvest_date);
  if (!rs.length) return '';
  const days = rs.map(r => dayNo(r.harvest_date)), a = Math.min(...days) - 2, b = Math.max(...days) + 2;
  const x = d => CX0 + 6 + (d - a) / (b - a) * (CX1 - CX0 - 12), wt = rs.map(r => r.weight_dressed), { y, g } = yAxis(Math.min(...wt), Math.max(...wt), 10);
  const dots = rs.map(r => ({ x: x(dayNo(r.harvest_date)), y: y(r.weight_dressed), c: AGE_BANDS.find(k => k[2](parseFloat(r.age)))[0], r, head: Math.round(r.weight_dressed) + ' lb dressed' })); // not spread apart, which would move a buck to another date
  // Label the 1st and 15th of each month, or only the 1sts in a long season, or the first day when neither falls in range.
  const marks = []; for (let d = a; d <= b; d++) { const n = new Date(d * 864e5).getUTCDate(); if (n === 1 || n === 15) marks.push([d, n]); }
  let ticks = (marks.length > 6 ? marks.filter(m => m[1] === 1) : marks).map(m => m[0]).filter(d => x(d) > CX0 + 14 && x(d) < CX1 - 14);
  if (!ticks.length) ticks = [Math.round((a + b) / 2)];
  const first = rs.map(r => r.harvest_date).sort()[0], [m, dd] = String(settings.rutWt || '').split('-').map(p => p.padStart(2, '0'));
  const peak = [0, 1].map(k => dayNo(`${+first.slice(0, 4) + k}-${m}-${dd}`)).find(d => d >= a && d <= b);
  const right = peak != null && x(peak) > CW - 90;
  const inner = g + ticks.map(d => `<text x="${x(d).toFixed(1)}" y="${CY1 + 17}" text-anchor="middle">${dayText(d)}</text>`).join('') +
    (peak != null ? `<line class="ref" x1="${x(peak)}" x2="${x(peak)}" y1="${CY0 - 8}" y2="${CY1}"/><text x="${x(peak) + (right ? -5 : 5)}" y="${CY0 - 6}" text-anchor="${right ? 'end' : 'start'}">Peak rut ${dayText(peak)}</text>` : '');
  dots.sort((p, q) => p.r.harvest_date.localeCompare(q.r.harvest_date));
  return dotChart('Dressed weight (lb) through the season', `Dressed weight in pounds of ${rs.length} whitetail bucks by the date they were taken.`, AGE_BANDS, inner, dots, missingNote(bucks.length - rs.length, 'an age or a weight'));
}
function bucksByAge(bucks) {
  const rs = bucks.filter(r => parseFloat(r.age) > 0);
  if (!rs.length) return '';
  const grp = r => parseFloat(r.age) >= 6.5 ? '6.5+' : r.age, all = [...AGES.slice(0, -2), '6.5+'];
  const at = rs.map(r => all.indexOf(grp(r))), lo = Math.min(...at), ages = all.slice(lo, Math.max(...at) + 1), w = (CX1 - CX0) / ages.length;
  const n = (a, p) => rs.filter(r => grp(r) === a && r.pasture === p).length;
  const { y, g } = yAxis(0, Math.max(...ages.map(a => n(a, 'River') + n(a, 'Trophy'))));
  const cols = ages.map((a, i) => {
    const x = CX0 + (i + .5) * w; let base = 0;
    const parts = PASTURES.map(p => [p, n(a, p)]).filter(q => q[1]);
    return parts.map(([p, k], j) => {
      const y0 = y(base) - (j ? 2 : 0), y1 = y(base += k), h = Math.max(1, y0 - y1), c = j === parts.length - 1 ? Math.min(4, h) : 0;
      return `<path class="${p.toLowerCase()}" d="M${x - 12} ${y0}v${c - h}q0 ${-c} ${c} ${-c}h${24 - 2 * c}q${c} 0 ${c} ${c}v${h - c}z"><title>${k} from ${p} at ${a}</title></path>`;
    }).join('') + (base ? `<text class="val" x="${x}" y="${y(base) - 6}" text-anchor="middle">${base}</text>` : '') + `<text x="${x}" y="${CY1 + 17}" text-anchor="middle">${a}</text>`;
  }).join('');
  const split = a => `${n(a, 'River')} River, ${n(a, 'Trophy')} Trophy`;
  const miss = missingNote(bucks.length - rs.length, 'an age').trim();
  return `<div class="card chart"><h3>Bucks taken by age</h3>${chartKey(PAST_KEYS)}<svg viewBox="0 0 ${CW} ${CH}" role="img" aria-label="${esc('Whitetail bucks taken at each age. ' + ages.map(a => `${a}: ${split(a)}`).join('. '))}">${g}${cols}</svg>
    <ul class="agesplit">${ages.map(a => `<li><b>${a}</b> ${split(a)}</li>`).join('')}</ul>${miss ? `<p class="hint">${miss}</p>` : ''}</div>`;
}
function renderSummary() {
  fillSeason($('s_season'), false);
  const se = $('s_season').value;
  const rs = live().filter(r => seasonOf(r.harvest_date) === se);
  if (!rs.length) { $('sumBody').innerHTML = `${quotaCard(se, rs)}<p class="empty">Nothing logged for ${esc(se)} yet.</p>`; return; }
  const cnt = f => rs.filter(f).length;
  const does = rs.filter(r => r.sex === 'doe' && !isPig(r));
  const wtBucks = rs.filter(isWtBuck);
  const lacN = does.filter(r => r.lactating != null);
  const kp = [
    [rs.length, 'animals'],
    [cnt(r => r.species === 'whitetail' && r.sex === 'buck'), 'whitetail bucks'],
    [cnt(r => r.species === 'whitetail' && r.sex === 'doe'), 'whitetail does'],
    [cnt(r => r.species === 'axis'), 'axis'],
    ...(cnt(isPig) ? [[cnt(isPig), cnt(isPig) === 1 ? 'pig' : 'pigs']] : []),
    [lacN.length ? Math.round(lacN.filter(r => r.lactating).length / lacN.length * 100) + '%' : '—', 'of does lactating']
  ];
  const ageBars = (sp, sx) => AGES.map(a => { const w = rs.filter(r => r.species === sp && r.sex === sx && r.age === a && r.weight_dressed).map(r => r.weight_dressed); return { l: a, v: avg(w), n: w.length || null }; }).filter(i => i.n);
  const rutBars = sp => ['buck', 'doe'].flatMap(sx => ['pre', 'post'].map(p => { const w = rs.filter(r => r.species === sp && r.sex === sx && rutPhase(r) === p && r.weight_dressed).map(r => r.weight_dressed); return { l: `${sx === 'buck' ? 'Bucks' : 'Does'} ${p}`, v: avg(w), n: w.length, alt: p === 'post' }; })).filter(i => i.n);
  const pastures = ['River', 'Trophy'].map(p => ({ l: p, v: cnt(r => r.pasture === p), n: null }));
  const top = (k, lbl) => rs.filter(r => r[k] != null).sort((a, b) => b[k] - a[k]).slice(0, 5).map(r => `<li><b>${eighths(r[k])}</b> ${esc(lbl)}, ${esc(r.age || '?')} yrs, ${esc(r.pasture)}, ${esc(r.harvest_date)}${r.hunter ? ', ' + esc(r.hunter) : ''}</li>`).join('');
  const card = (t, body) => body ? `<div class="card"><h3>${t}</h3>${body}</div>` : '';
  const wtB = ageBars('whitetail', 'buck'), wtD = ageBars('whitetail', 'doe'), rutW = rutBars('whitetail'), rutA = rutBars('axis');
  const tB = top('bc_gross', 'B&C'), tS = top('sci_score', 'SCI');
  const bn = {}; for (const r of rs) if (r.blind) { const k = `${r.pasture} · ${r.blind}`; bn[k] = (bn[k] || 0) + 1; }
  const blindBars = Object.entries(bn).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([l, v]) => ({ l, v, n: null }));
  const shots = rs.map(r => r.shot_yards).filter(x => x > 0);
  $('sumBody').innerHTML = `<div class="kpis">${kp.map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('')}</div>
  ${quotaCard(se, rs)}
  <div class="sgrid">
    ${scoreByAge(wtBucks)}${weightByDate(wtBucks)}${bucksByAge(wtBucks)}
    ${card('Whitetail buck dressed weight by age', wtB.length && bars(wtB, ' lb'))}
    ${card('Whitetail doe dressed weight by age', wtD.length && bars(wtD, ' lb'))}
    ${card(`Whitetail weight, pre vs post rut (peak ${esc(settings.rutWt)})`, rutW.length && bars(rutW, ' lb'))}
    ${card(`Axis weight, pre vs post rut (peak ${esc(settings.rutAx)})`, rutA.length && bars(rutA, ' lb'))}
    ${card('Animals by pasture', bars(pastures, ''))}
    ${card('Animals by blind', blindBars.length && bars(blindBars, ''))}
    ${card('Average shot distance', shots.length && `<div class="kpis" style="margin:0"><div><b>${Math.round(avg(shots))}</b><span>yards, ${shots.length} shot${shots.length === 1 ? '' : 's'} (longest ${Math.max(...shots)})</span></div></div>`)}
    ${card('Top B&C whitetail bucks (gross)', tB && `<ol class="top5">${tB}</ol>`)}
    ${card('Top SCI axis bucks', tS && `<ol class="top5">${tS}</ol>`)}
  </div><p class="hint">Weights are field-dressed; numbers in brackets are how many animals. Estimated weights are included.</p>`;
}
$('s_season').addEventListener('input', renderSummary);
// A tap picks the closest dot, so it doesn't have to land right on it.
$('sumBody').addEventListener('click', e => {
  const svg = e.target.closest('.chart svg'), dots = svg ? [...svg.querySelectorAll('.dot')] : [];
  if (!dots.length) return;
  const far = c => { const b = c.getBoundingClientRect(); return Math.hypot(b.x + b.width / 2 - e.clientX, b.y + b.height / 2 - e.clientY); };
  const c = dots.reduce((a, b) => far(b) < far(a) ? b : a), r = records[c.dataset.id];
  if (far(c) > 28 || !r) return;
  dots.forEach(d => d.classList.toggle('on', d === c));
  svg.parentElement.querySelector('.picked').innerHTML = buckRow(r, c.dataset.head);
});
$('sumBody').addEventListener('click', e => { const b = e.target.closest('.taken button'); if (b && records[b.dataset.id]) loadIntoForm(records[b.dataset.id]); });

/* ---------- shed mode ---------- */
const shedTags = () => shed.on && shed.refs?.tags || [];
const sameName = (a, b) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
const onFile = name => shed.on && name.trim() && (shed.refs?.hunters || []).find(h => sameName(h.name, name)) || null;
// License and address are never shown again on the tablet once saved. A blank box means "keep what is on file".
function shedStamp(rec, prev) {
  const same = prev && sameName(prev.hunter, rec.hunter);
  rec._shed = true; rec._day = prev?._day || today();
  rec.hunter_license ||= same && prev.hunter_license || null; rec.hunter_address ||= same && prev.hunter_address || null;
  rec.has_license = !!rec.hunter_license || !!(same && prev.has_license); rec.has_address = !!rec.hunter_address || !!(same && prev.has_address);
}
function shedHunterHints() {
  const name = $('hunter').value, f = onFile(name), r = records[editing], same = r && sameName(r.hunter, name);
  const lic = !!(f?.lic || same && r.has_license), addr = !!(f?.addr || same && r.has_address);
  $('hunter_license').placeholder = lic ? 'On file' : ''; $('hunter_address').placeholder = addr ? 'On file' : '';
  $('hunterNote').textContent = lic && addr ? 'License and address are on file. Leave them blank to use those.'
    : lic ? 'License is on file. Add the address.' : addr ? 'Address is on file. Add this season\'s license number.' : '';
}
// Switches this device in or out of shed mode. Entries still waiting to upload are always kept.
function setShed(on) {
  if (shed.on === on) return;
  shed.on = on; shed.device ||= on; shed.refs = null; saveShed(); clearShedLog(); dropForms();
  for (const id of Object.keys(records)) if (!outbox.includes(id)) delete records[id];
  LS.set(K.pull, '1970-01-01T00:00:00Z');
  if (on) {
    if ($('mapImg').src) { URL.revokeObjectURL($('mapImg').src); $('mapImg').removeAttribute('src'); }
    mapJpeg = null; mapPins = {}; LS.set(K.map, null); IDB.del(MAP_KEY).catch(() => {});
    for (const id of ['list', 'tlog']) $(id).querySelector('tbody').innerHTML = '';
    for (const id of ['sumBody', 'mapPanel', 'mapPins']) $(id).innerHTML = '';
  }
  $('hunter_license').placeholder = $('hunter_address').placeholder = '';
  persist(); resetForm(); route();
}
// Yesterday's uploaded entries leave the tablet even if it has no signal.
function pruneShed() {
  if (!shed.on) return;
  let gone = false;
  for (const r of Object.values(records)) if (r._day !== today() && !outbox.includes(r.id) && r.id !== editing) { delete records[r.id]; gone = true; }
  if (gone) { persist(); if (location.hash === '#today') renderToday(); }
}
function renderToday() {
  pruneShed();
  const rows = live().sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  $('d_count').textContent = `${rows.length} animal${rows.length === 1 ? '' : 's'} logged on this tablet`;
  $('d_empty').hidden = rows.length > 0; $('today').hidden = !rows.length;
  $('today').querySelector('tbody').innerHTML = rows.map(r => `<tr>
    <td>${tagCell(r)}</td><td>${esc(r.hunter || '')}</td>
    <td><b>${esc(animalLabel(r))}</b>${r.lactating ? '<span class="tag">Lactating</span>' : ''}${outbox.includes(r.id) ? '<span class="tag">Not synced</span>' : ''}${r.photos?.length ? `<span class="tag">${r.photos.length} photo${r.photos.length > 1 ? 's' : ''}</span>` : ''}</td>
    <td>${esc(r.age || '')}</td><td>${esc(wTxt(r, 'weight_dressed'))}</td><td>${esc(wTxt(r, 'weight_live'))}</td>
    <td>${esc(r.pasture)}</td><td>${esc(scoreText(r))}</td>
    <td><button type="button" class="ghost edit" data-id="${esc(r.id)}">Fix</button></td></tr>`).join('');
  $('d_late').hidden = !shed.late.length;
  $('d_lateText').textContent = `Not saved, because the entry was too old to change here or had been deleted: ${shed.late.join(', ')}. Tell the ranch office what needs fixing.`;
}
$('today').addEventListener('click', e => { const b = e.target.closest('.edit'); if (b && records[b.dataset.id]) loadIntoForm(records[b.dataset.id]); });
$('d_lateOk').addEventListener('click', () => { shed.late = []; saveShed(); renderToday(); });
const entryName = r => r?.tag_no ? `tag ${r.tag_no}` : r ? `${animalLabel(r)} from ${r.harvest_date}` : 'an entry';
// Uploads entries made in shed mode. An entry changed again during the upload stays queued.
async function pushShed(ids) {
  const sent = ids.map(id => records[id]).filter(Boolean).map(r => ({ id: r.id, at: r.updated_at, row: toRow(r) }));
  if (!sent.length) return;
  const { data, error } = await sb.rpc('shed_save', { entries: sent.map(s => s.row) });
  if (error) throw error;
  let bad = '';
  for (const { id, status, message } of data) {
    const r = records[id];
    if (status === 'error') { bad = `${entryName(r)}: ${message}`; continue; }
    if (status === 'closed') { shed.late.push(entryName(r)); saveShed(); delete records[id]; }
    else if (r && r.updated_at !== sent.find(s => s.id === id)?.at) continue;
    else if (r) { r.has_license ||= !!r.hunter_license; r.has_address ||= !!r.hunter_address; r.hunter_license = r.hunter_address = null; }
    outbox = outbox.filter(i => i !== id);
  }
  persist();
  if (bad) throw new Error(bad);
}
async function pullShed() {
  const { data, error } = await sb.rpc('shed_sync');
  if (error) throw error;
  const { entries, ...refs } = data, keep = {};
  for (const [id, r] of Object.entries(records)) if (outbox.includes(id)) keep[id] = r;
  for (const row of entries) if (!keep[row.id]) keep[row.id] = Object.assign(fromRow(row), { _shed: true, _day: row.shed_day });
  records = keep; persist();
  if (JSON.stringify(refs) !== JSON.stringify(shed.refs)) {
    shed.refs = refs; saveShed();
    fillHunterList();
    refreshForm(); shedHunterHints();
  }
}
// Which kind of account is signed in. Before the shed mode SQL has been run, every account is full access.
async function checkRole() {
  const { data, error } = await sb.rpc('my_role');
  if (error && error.code !== 'PGRST202') throw error;
  if (!error && !data) throw new Error('this account is not on the ranch\'s approved list');
  setShed(data === 'shed');
}

/* ---------- TPWD log ---------- */
// Log number: position within its pasture and season, by date then tag.
function logNo(r) {
  if (!r.pasture || !r.harvest_date || isPig(r)) return null; // pigs are not on the TPWD log
  const se = seasonOf(r.harvest_date);
  const list = live().filter(x => !isPig(x) && x.pasture === r.pasture && seasonOf(x.harvest_date) === se).sort(logOrder);
  return list.findIndex(x => x.id === r.id) + 1 || null;
}
function logOrder(a, b) { return a.harvest_date.localeCompare(b.harvest_date) || (+a.tag_no || 0) - (+b.tag_no || 0) || (a.created_at || '').localeCompare(b.created_at || ''); }
function hunterInfo(name) {
  const n = name.trim().toLowerCase();
  if (!n) return null;
  return live().filter(r => (r.hunter || '').toLowerCase() === n && (r.hunter_license || r.hunter_address)).sort((a, b) => b.harvest_date.localeCompare(a.harvest_date))[0] || null;
}
// Autofill license and address from the hunter's last record. Values that were filled in
// automatically are replaced when the hunter changes; anything typed by hand is kept.
let autoFilled = { lic: null, addr: null };
function applyHunter() {
  if (shed.on) return shedHunterHints();
  const h = hunterInfo($('hunter').value);
  const lic = $('hunter_license'), addr = $('hunter_address');
  const replaceable = (el, prev) => !el.value.trim() || (prev != null && el.value === prev);
  let filled = false;
  if (replaceable(lic, autoFilled.lic)) { lic.value = h?.hunter_license || ''; autoFilled.lic = lic.value || null; filled ||= !!h?.hunter_license; }
  if (replaceable(addr, autoFilled.addr)) { addr.value = h?.hunter_address || ''; autoFilled.addr = addr.value || null; filled ||= !!h?.hunter_address; }
  $('hunterNote').textContent = filled ? `License and address filled in from ${h.harvest_date}` : '';
}
$('hunter').addEventListener('change', applyHunter);
const SP_CODE = { whitetail: 'WT', axis: 'Axis' };
// Blind buttons: the ranch's numbered blinds for the chosen pasture (from the ranch map),
// plus any other blind names already used there.
const BLINDS = { River: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '15', '16'], Trophy: ['12', '13', '14'] };
const pastureOfBlind = b => Object.keys(BLINDS).find(p => BLINDS[p].includes(String(b).trim()));
function blindsFor(pa) {
  const fixed = pa ? BLINDS[pa] || [] : [...BLINDS.River, ...BLINDS.Trophy].sort((a, b) => a - b);
  const all = Object.values(BLINDS).flat(), n = {};
  for (const r of [...live(), ...(shed.on && shed.refs?.blinds || [])]) if (r.blind && !all.includes(r.blind) && (!pa || r.pasture === pa)) n[r.blind] = (n[r.blind] || 0) + 1;
  return [...fixed, ...Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b, undefined, { numeric: true })).slice(0, 4)];
}
let blindChipsHtml = '';
function renderBlinds() {
  const pa = radio('species') === 'pig' ? 'River' : radio('pasture'), list = blindsFor(pa), cur = $('blind').value.trim();
  $('blindList').innerHTML = list.map(b => `<option value="${esc(b)}">`).join('');
  const chips = (pa ? '' : '<small class="muted">Pick a pasture to narrow these down.</small> ') +
    list.map(b => `<button type="button" class="chip${cur === b ? ' on' : ''}" data-b="${esc(b)}">${esc(b)}</button>`).join('');
  // Redrawing under a finger loses the tap (leaving a text box fires a refresh first), so only redraw on a real change.
  if (chips !== blindChipsHtml) $('blindChips').innerHTML = blindChipsHtml = chips;
  const other = cur && pa && pastureOfBlind(cur) && pastureOfBlind(cur) !== pa;
  $('blindNote').hidden = !other;
  if (other) $('blindNote').textContent = `Blind ${cur} is in the ${pastureOfBlind(cur)} pasture.`;
}
$('blindChips').addEventListener('click', e => {
  const b = e.target.closest('.chip'); if (!b) return;
  $('blind').value = $('blind').value.trim() === b.dataset.b ? '' : b.dataset.b;
  if (radio('species') !== 'pig' && !radio('pasture') && pastureOfBlind(b.dataset.b) && $('blind').value) setRadio('pasture', pastureOfBlind(b.dataset.b));
  refreshForm();
});
// On the shed tablet the log comes from the database each time it is opened. It holds licenses and addresses,
// so it is kept in memory only and never saved on the tablet.
let shedLog = null, shedLogErr = '', shedLogRun = 0;
function clearShedLog() { shedLog = null; shedLogErr = ''; shedLogRun++; $('tlog').querySelector('tbody').innerHTML = ''; if (shed.on && location.hash === '#tpwd') renderTpwd(); }
function openTpwd() {
  if (shed.on) {
    const last = live().filter(r => !isPig(r)).sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))[0];
    if (last) $('t_pasture').value = last.pasture;
    // Uploads anything waiting first, then loads the log (see the end of sync).
    shedLog = null; shedLogErr = ''; sync();
  }
  renderTpwd();
}
async function loadShedLog() {
  const run = ++shedLogRun;
  const { data, error } = await sb.rpc('shed_tpwd_log');
  if (run !== shedLogRun || !shed.on || !user) return;
  if (!error) { shedLog = data.map(fromRow); shedLogErr = ''; }
  else {
    if (error.code) shedLog = null; // refused by the database, not a dropped signal
    shedLogErr = error.code === 'PGRST202' ? 'The log is not turned on for this tablet yet. Tell the ranch office.' : 'The log could not be loaded. Check the signal and try again.';
  }
  if (location.hash === '#tpwd') renderTpwd();
}
function shedLogNote() {
  if (!shedLog) return !user ? 'Sign in under Setup to see the log.' : !navigator.onLine ? 'The log needs a signal. Your entries are safe on this tablet.' : shedLogErr || 'Loading the log…';
  const n = outbox.length;
  return n ? `${n} change${n === 1 ? '' : 's'} on this tablet ${n === 1 ? 'has' : 'have'} not uploaded yet, so this log is not up to date.` : shedLogErr && 'This log may be out of date. Check the signal.';
}
function renderTpwd() {
  if (!shed.on) fillSeason($('t_season'), false);
  const se = shed.on ? seasonOf(today()) : $('t_season').value, pa = $('t_pasture').value;
  const note = shed.on ? shedLogNote() : '';
  $('t_note').hidden = !note; $('t_note').textContent = note;
  $('t_sheet').hidden = $('printLog').disabled = shed.on && !shedLog;
  $('t_printed').textContent = `Printed ${new Date().toLocaleDateString('en-US')}`;
  $('t_label').innerHTML = `<b>${esc(pa)} Pasture</b> ${esc(se)}`;
  const rows = (shed.on ? shedLog || [] : live()).filter(r => !isPig(r) && r.pasture === pa && seasonOf(r.harvest_date) === se).sort(logOrder);
  const md = d => { const [y, m, dd] = d.split('-'); return `${m}/${dd}/${y}`; };
  $('tlog').querySelector('tbody').innerHTML = rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.tag_no || '')}</td><td>${esc(md(r.harvest_date))}</td><td>${esc(SP_CODE[r.species] || r.species_other || r.species)}</td><td>${r.sex === 'buck' ? 'M' : 'F'}</td><td>${esc(r.age || '')}</td><td>${esc(r.points_r ?? '')}</td><td>${esc(r.points_l ?? '')}</td><td>${esc(r.hunter || '')}</td><td>${esc(r.hunter_license || '')}</td><td>${esc(r.hunter_address || '')}</td></tr>`).join('') || '<tr><td colspan="11">No animals logged for this pasture and season.</td></tr>';
}
for (const id of ['t_season', 't_pasture']) $(id).addEventListener('input', renderTpwd);
$('printLog').addEventListener('click', () => { try { print(); } catch { toast('Printing is not available here'); } });

/* ---------- photos ---------- */
// Photos are shrunk on the device, kept in IndexedDB until uploaded, then stored in a
// private Supabase Storage bucket. Records hold the storage paths.
const IDB = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => { const r = indexedDB.open('bcr-photos', 1); r.onupgradeneeded = () => r.result.createObjectStore('p'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  const run = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction('p', mode); const q = fn(t.objectStore('p')); t.oncomplete = () => res(q.result); t.onerror = () => rej(t.error); }); };
  return { put: (k, v) => run('readwrite', s => s.put(v, k)), get: k => run('readonly', s => s.get(k)), del: k => run('readwrite', s => s.delete(k)) };
})();
const urlCache = {};
$('thumbs').dataset.key = '';
async function photoUrl(path) {
  if (urlCache[path]) return urlCache[path];
  try { const blob = await IDB.get(path); if (blob) return (urlCache[path] = URL.createObjectURL(blob)); } catch {}
  if (!sb || !user) return null;
  const { data } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
  return data?.signedUrl ? (urlCache[path] = data.signedUrl) : null;
}
async function shrink(file, edge = 1600) {
  let img;
  try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); }); }
  const k = Math.min(1, edge / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
}
function renderPhotos() {
  const buck = radio('sex') === 'buck' && radio('species') !== 'pig';
  $('photoLegend').innerHTML = buck ? 'Antler photo' : 'Photos <small>(optional)</small>';
  $('photoHint').hidden = !buck;
  $('photoBtnText').textContent = buck ? (formPhotos.length ? 'Take another antler photo' : 'Take antler photo') : 'Take photo';
  $('photoBtn').classList.toggle('need', buck && !formPhotos.length);
  const box = $('thumbs'), key = formPhotos.join('|') + '#' + formPhotos.filter(p => photoQ.includes(p)).length;
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.innerHTML = formPhotos.map((p, i) => `<figure><img data-i="${i}" alt="Photo ${i + 1}"><button type="button" class="rm" data-i="${i}">Remove</button>${photoQ.includes(p) ? '<span class="wait">Not uploaded</span>' : ''}</figure>`).join('');
  formPhotos.forEach((p, i) => photoUrl(p).then(u => { const im = box.querySelector(`img[data-i="${i}"]`); if (im && u) im.src = u; }));
}
$('photoInput').addEventListener('change', async e => {
  const file = e.target.files?.[0]; e.target.value = '';
  if (!file) return;
  try {
    const blob = await shrink(file);
    const path = `${editing || draftId}/${uuid()}.jpg`;
    await IDB.put(path, blob);
    urlCache[path] = URL.createObjectURL(blob);
    photoQ.push(path); LS.set(K.photoQ, photoQ);
    formPhotos.push(path); photoWarned = false; $('formErr').textContent = '';
    renderPhotos(); pill();
  } catch (err) { toast('Could not save that photo'); }
});
$('thumbs').addEventListener('click', e => {
  const rm = e.target.closest('.rm'), im = e.target.closest('img');
  if (rm) { formPhotos.splice(+rm.dataset.i, 1); renderPhotos(); return; }
  if (im?.src) { $('viewerImg').src = im.src; $('viewer').hidden = false; }
});
$('viewerClose').addEventListener('click', () => { $('viewer').hidden = true; });
async function uploadPhotos() {
  for (const path of [...photoQ]) {
    const blob = await IDB.get(path).catch(() => null);
    if (blob) {
      const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: !shed.on });
      // The shed can add photos but not replace them, so a retry of one that did arrive is fine.
      if (error && !(shed.on && (String(error.statusCode) === '409' || /already exists/i.test(error.message)))) throw error;
      IDB.del(path).catch(() => {});
    }
    photoQ = photoQ.filter(p => p !== path); LS.set(K.photoQ, photoQ);
  }
}

/* ---------- paper forms: filling in what was read ---------- */
// Photos of paper forms are read outside the app, in a chat with Claude (see FORMS.md). The readings are pasted into the
// Paper forms tab. This part puts one reading into the entry form, for checking by hand or for a batch.
let scan = null;        // the reading being filled in: { form, pasture }
let scanFilled = {};    // box or button group -> the value the reading put there
let scanNotes = null;   // what to tell the person about it
let scanWarned = false;
let scanKept = [];      // boxes where the paper disagrees with what was already entered
const scanHolder = key => /^bc_[RL]_E$/.test(key) ? $('ab_' + key[3]).closest('.abcol') : $(key) ? $(key).closest('td, .fld') : document.querySelector(`input[name=${key}]`).closest('fieldset');
const uncheckedLabels = () => [...document.querySelectorAll('#f .check')].map(e => e.dataset.scan);
function clearScanMarks() {
  for (const e of document.querySelectorAll('#f .check')) e.classList.remove('check');
  scanFilled = {}; scanNotes = null; scanWarned = false; scanKept = [];
  renderScan();
}

// "17 3/8", "17" or "17.25". Anything else is left for the person: "17-3" would otherwise be added up as 20.
function scanInches(s) {
  s = s.trim().replace(/["”]/g, '').replace(/^(\d+)-(\d+\/\d+)$/, '$1 $2');
  return /^(\d{1,2}(\.\d+)?|(\d{1,2} )?\d{1,2}\/(2|4|8|16))$/.test(s) && parseIn(s) < 60 ? s : null;
}
// The form's ages are half years, so a plain 5 on the paper is 5.5.
function scanAge(s) {
  if (/fawn/i.test(s)) return { age: '0.5', guess: true };
  const m = s.replace(/½|\s*1\/2/, '.5').match(/^\D*(\d{1,2})(\.5)?\s*(\+|y.*)?$/i);
  return m ? { age: +m[1] >= 7 ? '7.5+' : m[1] + '.5', guess: !m[2] } : null;
}
function scanKind(s) {
  s = s.trim();
  const i = [/drop/i, /kick|stick/i, /split|fork/i, /burr/i].findIndex(re => re.test(s));
  return i < 0 ? s : AB_KINDS[i];
}
function scanSpecies(s, sheet) {
  if (sheet || /^\s*(wtd?|white.*)\s*$/i.test(s)) return 'whitetail';
  return !s.trim() ? '' : /axis/i.test(s) ? 'axis' : isPig({ species: 'other', species_other: s }) ? 'pig' : 'other';
}
// Letters that differ between two names, to spot a misread one.
function nameGap(a, b) {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
}
// The sheet's own totals catch a misread measurement. Sheets differ on whether abnormal points are added in, so either is fine.
function scanTotals(a, m) {
  const sc = bcScore(m), out = [], near = (t, ...xs) => xs.some(x => Math.abs(t - x) < 0.07);
  if (!sc) return out;
  const paper = s => { const v = scanInches(s); return v ? parseIn(v) : null; };
  const er = nz(m.R_E), el = nz(m.L_E), r = paper(a.total_right), l = paper(a.total_left);
  const g = /^\d{1,3}( \d\/8|\.\d+)?$/.test(a.grand_total.trim()) ? parseIn(a.grand_total) : null;
  const say = (what, p, x) => out.push(`${what} on the paper is ${eighths(p)}, but the measurements read from it add up to ${eighths(x)}. Look for a wrong one.`);
  if (r != null && !near(r, sc.c1, sc.c1 + er)) say('The right antler total', r, sc.c1);
  if (l != null && !near(l, sc.c2, sc.c2 + el)) say('The left antler total', l, sc.c2);
  if (g != null && !near(g, sc.gross, sc.frame, sc.net, sc.netNon, sc.c1 + sc.c2, sc.c1 + sc.c2 + er + el)) say('The grand total', g, sc.gross);
  return out;
}

// The same value written two ways, such as 4 4/8 and 4 1/2, is no disagreement.
const plain = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const sameValue = (key, a, b) => a === b || (/^(bc|w)_/.test(key) ? parseIn(a) === parseIn(b) : key === 'blind' ? blindKey(a) === blindKey(b) : /^(hunter|species_other)/.test(key) && plain(a) === plain(b));

function fillFromScan(reading, a) {
  scan = reading;
  const sheet = scan.form !== 'tpwd_log', unsure = new Set(a.unsure), notes = [], kept = [], lost = [];
  // A second reading of the same deer adds to the first. A different deer replaces what the last one filled in.
  const tag = a.tag.replace(/\D/g, '');
  if (Object.keys(scanFilled).length && (tag || !sheet) && tag !== (scanFilled.tag_no || '')) {
    for (const [k, v] of Object.entries(scanFilled)) {
      if ($(k)) { if ($(k).value.trim() === v) { $(k).value = k === 'harvest_date' ? today() : ''; if (/^bc_[RL]_E$/.test(k)) setAbnormal(k[3], []); } }
      else if (radio(k) === v) setRadio(k, '');
    }
    clearScanMarks();
  }
  scanWarned = false; fillHunterList();
  const replaceable = { tag_no: autoTag, harvest_date: editing ? null : today(), hunter_license: autoFilled.lic, hunter_address: autoFilled.addr };
  // Puts one value in the form, unless a person already entered something else there. True if it went in.
  const put = (key, value, label, check) => {
    if (!value) return false;
    const box = $(key), now = box ? box.value.trim() : radio(key);
    if (now && now !== scanFilled[key] && now !== replaceable[key]) {
      const same = sameValue(key, now, value);
      if (!same) { kept.push(`${label} ${now} (the paper says ${value})`); scanKept.push(key); }
      if (!same || key !== 'tag_no') return false; // a doubtful tag still gets marked, since it decides which deer this is
    }
    if (box) box.value = value; else setRadio(key, value);
    scanFilled[key] = value;
    const holder = scanHolder(key);
    holder.classList.toggle('check', !!check); holder.dataset.scan = label;
    return true;
  };
  const species = scanSpecies(a.species, sheet), sex = scan.form === 'buck_sheet' ? 'buck' : scan.form === 'doe_sheet' ? 'doe' : a.sex;
  put('species', species, 'species', unsure.has('species'));
  if (species === 'other') put('species_other', a.species.trim(), 'species name', unsure.has('species'));
  put('sex', sex, 'sex', unsure.has('sex'));
  // The paper has no box for the blind or lactation, so hunters write them on the sheet. A numbered blind also tells the pasture.
  const blind = blindKey(a.blind), blindIn = pastureOfBlind(blind);
  put('pasture', scan.pasture || blindIn, 'pasture', !scan.pasture && unsure.has('blind'));
  put('blind', blind, 'blind', unsure.has('blind') || (blindIn && scan.pasture && blindIn !== scan.pasture));
  if (blindIn && scan.pasture && blindIn !== scan.pasture) notes.push(`Blind ${blind} is in the ${blindIn} pasture, but the paper says ${scan.pasture}.`);
  if (sex === 'doe' && /^(yes|no)$/i.test(a.lactating)) put('lactating', a.lactating.toLowerCase(), 'lactating', unsure.has('lactating'));
  put('tag_no', tag, 'tag number', unsure.has('tag'));
  if (tag) autoTag = '';

  if (a.date) {
    const ok = /^\d{4}-\d\d-\d\d$/.test(a.date) && !Number.isNaN(Date.parse(a.date)) && a.date <= today();
    if (ok) put('harvest_date', a.date, 'date', unsure.has('date') || seasonOf(a.date) !== seasonOf(today())); else lost.push('date');
  } else if (!editing) notes.push('No date of kill on the paper, so check the date below.');
  if (a.age.trim()) {
    const g = scanAge(a.age);
    if (g) { if (put('age', g.age, 'age', g.guess || unsure.has('age')) && g.guess) notes.push(`Age is "${a.age.trim()}" on the paper and was set to ${g.age}.`); } else lost.push('age');
  }
  if (a.weight.trim()) {
    const w = a.weight.match(/\d{1,3}(\.\d)?/)?.[0];
    if (!w || !(+w > 0)) lost.push('weight');
    else {
      // With no kind on the paper, a weight that matches the saved live weight is that one, not a dressed weight.
      const live = a.weight_kind === 'live' || (!a.weight_kind && parseFloat($('w_live').value) === +w);
      if (put(live ? 'w_live' : 'w_dressed', w, live ? 'live weight' : 'dressed weight', unsure.has('weight')) && !a.weight_kind) notes.push(`${w} lb was entered as field dressed, the ranch's usual. If it was a live weight, move it to Live.`);
    }
  }

  const name = a.hunter.trim().replace(/\s+/g, ' ');
  if (name) {
    const known = [...$('hunterList').options].map(o => o.value), same = known.find(k => sameName(k, name));
    const close = !same && known.find(k => nameGap(k.toLowerCase(), name.toLowerCase()) <= 2);
    put('hunter', same || name, 'hunter', close || unsure.has('hunter'));
    if (close) notes.push(`The hunter reads as "${name}". The ranch has "${close}" on file.`);
  }
  put('hunter_license', a.license.trim(), 'license number', unsure.has('license'));
  put('hunter_address', a.address.trim(), 'address', unsure.has('address'));
  applyHunter();

  if (sex === 'buck' && species !== 'pig') for (const [side, id, v] of [['right', 'points_r', a.points_right], ['left', 'points_l', a.points_left]]) {
    if (!v.trim()) continue;
    if (!/^\d{1,2}$/.test(v.trim())) { lost.push(`points, ${side}`); continue; }
    put(id, v.trim(), `points, ${side}`, unsure.has('points_' + side));
    if (sheet && +$(id).value === +v) put(side === 'right' ? 'bc_R_A' : 'bc_L_A', v.trim(), `A ${side}`);
  }
  if (scan.form === 'buck_sheet') {
    const m = {};
    const measure = (key, v, label, check) => {
      if (!v.trim()) return;
      const x = scanInches(v);
      if (!x) { lost.push(label); return; }
      m[key] = x; put('bc_' + key, x, label, check);
    };
    measure('D', a.inside_spread, 'D inside spread', unsure.has('inside_spread'));
    for (const { line, right, left } of a.measurements) {
      const code = BC_ROWS.find(([k]) => k === line)?.[1]; if (!code) continue;
      measure('R_' + line, right, `${code} right`, unsure.has(line)); measure('L_' + line, left, `${code} left`, unsure.has(line));
    }
    for (const [key, l, side] of [['R_E', a.abnormal_right, 'right'], ['L_E', a.abnormal_left, 'left']]) {
      // A length can have the kind of point after it, such as "5 2/8 drop tine".
      const points = l.filter(x => x.trim()).map(x => { const [, len, kind] = x.trim().match(/^([^a-z]*)(.*)$/is); return { len: scanInches(len), kind: scanKind(kind) }; });
      if (points.some(p => !p.len)) { lost.push(`abnormal points, ${side}`); continue; }
      if (!points.length) continue;
      const total = inchText(points.reduce((t, p) => t + parseIn(p.len), 0)), box = $('bc_' + key), was = box.value;
      measure(key, total, `abnormal points ${side}`, unsure.has('abnormal'));
      if (box.value !== was) setAbnormal(key[0], points);
    }
    $('bcBox').open = true;
    notes.push(...scanTotals(a, m));
  }
  if (lost.length) notes.push(`Could not be read, so type in: ${lost.join(', ')}.`);
  if (kept.length) notes.push(`Kept what was already entered: ${kept.join('; ')}.`);
  refreshForm();
  const check = uncheckedLabels();
  if (check.length) notes.unshift(`Marked in red to check: ${check.join(', ')}.`);
  scanNotes = notes; $('formErr').textContent = '';
  renderScan();
}

function renderScan() {
  $('scanNote').innerHTML = scanNotes ? `<div class="found"><p>Filled in from the paper. Check every box before you save.</p>${scanNotes.length ? `<ul>${scanNotes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}</div>` : '';
}
// Once a person changes a marked box, it counts as checked.
$('f').addEventListener('input', e => e.target.closest('.check')?.classList.remove('check'));

/* ---------- paper forms: photos ---------- */
// The shed types into the open form. A photo of a filled-in paper form is the second choice. Photos wait on the device until there is a signal, then go to the
// private photo bucket under paper/, with a row in form_photos. The shed account can add them but never see them again.
const paperPath = id => `paper/${id}.jpg`, formName = id => `form-${id.slice(0, 8)}`;
let formQ = LS.get(K.formQ, []); // [{ id, at }] photos not uploaded yet
let formUpErr = '', sentToday = LS.get(K.formSent, { day: '', n: 0 }), lastForm = '';
async function addFormPhotos(files) {
  let n = 0;
  for (const file of files) {
    try {
      const blob = await shrink(file, 2100), id = uuid();
      await IDB.put(paperPath(id), blob);
      formQ.push({ id, at: new Date().toISOString() }); LS.set(K.formQ, formQ); n++;
      sentToday = { day: today(), n: (sentToday.day === today() ? sentToday.n : 0) + 1 }; LS.set(K.formSent, sentToday);
      if (lastForm) URL.revokeObjectURL(lastForm);
      lastForm = URL.createObjectURL(blob);
    } catch {}
  }
  renderPaper(); pill();
  toast(n < files.length ? 'A photo could not be saved. Take it again.' : n === 1 ? 'Form photo saved' : `${n} form photos saved`);
  sync();
}
for (const id of ['paperInput', 'paperInput2']) $(id).addEventListener('change', e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) addFormPhotos(files); });
// Kept apart from the harvest sync, so a problem here never holds up typed entries.
async function uploadForms() {
  formUpErr = '';
  try {
    for (const q of [...formQ]) {
      const blob = await IDB.get(paperPath(q.id));
      if (blob) {
        const up = await sb.storage.from(BUCKET).upload(paperPath(q.id), blob, { contentType: 'image/jpeg', upsert: !shed.on });
        // The shed can add photos but not replace them, so a retry of one that did arrive is fine.
        if (up.error && !(shed.on && (String(up.error.statusCode) === '409' || /already exists/i.test(up.error.message)))) throw up.error;
        const { error } = await sb.from('form_photos').insert({ id: q.id, taken_at: q.at });
        if (error && error.code !== '23505') throw error;
        IDB.del(paperPath(q.id)).catch(() => {});
      }
      formQ = formQ.filter(x => x.id !== q.id); LS.set(K.formQ, formQ);
    }
  } catch (e) { formUpErr = e.message || String(e); }
  renderPaper();
}
function renderPaper() {
  const n = sentToday.day === today() ? sentToday.n : 0, w = formQ.length, one = w === 1;
  $('paperState').textContent = [n && `${n} form photo${n === 1 ? '' : 's'} taken today.`,
    w ? `${w} waiting to upload. ${one ? 'It is' : 'They are'} safe on this tablet and will go up ${formUpErr && navigator.onLine ? 'once the ranch office fixes the upload' : 'when there is a signal'}.` : n && 'All uploaded.'].filter(Boolean).join(' ');
  $('paperLast').hidden = !lastForm; if (lastForm) $('paperLastImg').src = lastForm;
  $('paperBox').hidden = !!editing;
}

/* ---------- paper forms: the list to enter, and the import box ---------- */
let forms = [], formsDone = [], formsErr = '', formBlobs = {}, formPicked = new Set(), readings = [], importRows = [];
async function pullForms() {
  try {
    const q = () => sb.from('form_photos').select('id,taken_at,entered_at');
    const [a, b] = await Promise.all([q().is('entered_at', null).order('taken_at').limit(200), q().not('entered_at', 'is', null).order('entered_at', { ascending: false }).limit(30)]);
    if (a.error || b.error) throw a.error || b.error;
    for (const f of a.data) if (!forms.some(x => x.id === f.id)) formPicked.add(f.id);
    forms = a.data; formsDone = b.data; formsErr = '';
  } catch (e) { formsErr = quotaMissing(e) ? 'Paper forms still have to be turned on in Supabase.' : 'The list could not be loaded. Check the signal.'; }
  $('formsTab').textContent = forms.length ? `Paper forms (${forms.length})` : 'Paper forms';
}
// Whole photos are loaded, not links, so they can be handed to the share sheet right on the tap.
async function loadFormBlobs() {
  for (const { id } of forms) {
    if (formBlobs[id] || !user || shed.on || location.hash !== '#forms') continue;
    const { data } = await sb.storage.from(BUCKET).download(paperPath(id));
    if (data && user && !shed.on) { formBlobs[id] = { blob: data, url: URL.createObjectURL(data) }; renderForms(); }
  }
}
function dropForms() {
  for (const b of Object.values(formBlobs)) URL.revokeObjectURL(b.url);
  forms = []; formsDone = []; formBlobs = {}; formPicked.clear(); readings = []; importRows = [];
  $('importText').value = ''; $('formsTab').textContent = 'Paper forms'; renderForms();
}
const when = iso => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const pickedForms = () => forms.filter(f => formPicked.has(f.id));
function renderForms() {
  const picked = pickedForms(), ready = picked.filter(f => formBlobs[f.id]).length, s = picked.length === 1 ? '' : 's';
  $('formsNote').textContent = !user ? 'Sign in on the Setup tab to see form photos.' : formsErr || (forms.length ? `${forms.length} form photo${forms.length === 1 ? '' : 's'} not entered yet. Tap a photo to look closer.` : 'No form photos are waiting.');
  $('formsWait').innerHTML = forms.map(f => `<figure class="${formPicked.has(f.id) ? 'on' : ''}">${formBlobs[f.id] ? `<img data-id="${f.id}" src="${formBlobs[f.id].url}" alt="Paper form from ${esc(when(f.taken_at))}">` : '<div class="blank">Loading…</div>'}<label><input type="checkbox" data-id="${f.id}"${formPicked.has(f.id) ? ' checked' : ''}> ${esc(when(f.taken_at))}</label></figure>`).join('');
  $('formsBar').hidden = !forms.length;
  $('formsGet').disabled = !picked.length || ready < picked.length;
  $('formsGet').textContent = ready < picked.length ? 'Loading photos…' : `Get ${picked.length} photo${s}`;
  $('formsMark').disabled = !picked.length;
  $('formsDoneBox').hidden = !formsDone.length;
  $('formsDone').innerHTML = formsDone.map(f => `<li><span>Taken ${esc(when(f.taken_at))}, marked entered ${esc(when(f.entered_at))}</span> <button type="button" class="ghost" data-see="${f.id}">See photo</button> <button type="button" class="ghost" data-back="${f.id}">Put back</button></li>`).join('');
}
async function openForms() { renderForms(); if (user) { await pullForms(); renderForms(); loadFormBlobs(); } }
async function markForms(ids, entered) {
  if (!ids.length) return;
  const { error } = await sb.from('form_photos').update({ entered_at: entered ? new Date().toISOString() : null }).in('id', ids);
  if (error) { toast('The photos could not be marked. Check the signal.'); return; }
  await pullForms(); renderForms(); loadFormBlobs();
}
$('formsWait').addEventListener('change', e => { const id = e.target.dataset.id; if (e.target.checked) formPicked.add(id); else formPicked.delete(id); renderForms(); });
$('formsWait').addEventListener('click', e => { if (e.target.tagName === 'IMG') { $('viewerImg').src = e.target.src; $('viewer').hidden = false; } });
$('formsDone').addEventListener('click', async e => {
  const { see, back } = e.target.dataset;
  if (back) markForms([back], false);
  if (see) { const { data } = await sb.storage.from(BUCKET).createSignedUrl(paperPath(see), 600); if (data?.signedUrl) { $('viewerImg').src = data.signedUrl; $('viewer').hidden = false; } else toast('That photo could not be opened'); }
});
$('formsMark').addEventListener('click', () => markForms(pickedForms().map(f => f.id), true));
// Phones get the share sheet (save to Photos, or straight to the Claude app). Computers download the files.
$('formsGet').addEventListener('click', async () => {
  const files = pickedForms().map(f => new File([formBlobs[f.id].blob], `${formName(f.id)}.jpg`, { type: 'image/jpeg' }));
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files })) {
    try { await navigator.share({ files }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  for (const file of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    await new Promise(r => setTimeout(r, 250)); // browsers drop downloads that start together
  }
});

// The block Claude writes, in the format in FORMS.md. Anything missing counts as blank on the paper.
const SCAN_FORMS = ['buck_sheet', 'doe_sheet', 'tpwd_log'];
const SCAN_TEXT = ['tag', 'date', 'species', 'sex', 'age', 'weight', 'weight_kind', 'blind', 'lactating', 'hunter', 'license', 'address', 'points_right', 'points_left', 'inside_spread', 'total_right', 'total_left', 'grand_total'];
function parseReadings(text) {
  const from = text.indexOf('{'), to = text.lastIndexOf('}');
  let data; try { data = JSON.parse(text.slice(from, to + 1)); } catch { throw new Error('That does not look like the whole block. Copy all of it, from the first { to the last }.'); }
  if (!Array.isArray(data.forms)) throw new Error('No forms were found in that block.');
  const str = v => v == null ? '' : String(v).trim(), arr = v => Array.isArray(v) ? v : [];
  return data.forms.map(f => {
    if (!SCAN_FORMS.includes(f?.form)) throw new Error(`"${str(f?.form)}" is not a kind of form this app knows.`);
    return { form: f.form, pasture: PASTURES.includes(f.pasture) ? f.pasture : '', photo: str(f.photo).replace(/\.jpe?g$/i, ''),
      animals: arr(f.animals).map(a => Object.assign(Object.fromEntries(SCAN_TEXT.map(k => [k, str(a[k])])), {
        measurements: arr(a.measurements).map(m => ({ line: str(m.line), right: str(m.right), left: str(m.left) })),
        abnormal_right: arr(a.abnormal_right).map(str), abnormal_left: arr(a.abnormal_left).map(str), unsure: arr(a.unsure).map(str) })) };
  });
}
const tagOf = a => a.tag.replace(/\D/g, '');
const recordOfTag = tag => tag && live().find(r => r.tag_no === tag);
// A form for a deer that is already saved fills in its blanks. Nothing that was entered before is ever changed.
const BLANKS = [['age', 'age'], ['blind', 'blind'], ['lactating', 'lactating'], ['points_r', 'points right'], ['points_l', 'points left'], ['hunter', 'hunter'], ['hunter_license', 'license'], ['hunter_address', 'address']];
const isBlank = v => v == null || String(v).trim() === '';
function addBlanks(r, from) {
  const out = { ...r }, added = [];
  for (const [k, l] of BLANKS) if (isBlank(r[k]) && !isBlank(from[k])) { out[k] = from[k]; added.push(`${l} ${k === 'lactating' ? (from[k] ? 'yes' : 'no') : from[k]}`); }
  // An estimated weight counts as blank, so a real one replaces it.
  const real = (x, k) => x['weight_' + k] != null && x.weight_estimated !== k, fresh = ['live', 'dressed'].filter(k => real(from, k) && !real(r, k));
  if (fresh.length) {
    const had = ['live', 'dressed'].find(k => real(r, k));
    for (const k of ['live', 'dressed']) if (k !== had) out['weight_' + k] = from['weight_' + k];
    out.weight_estimated = had ? null : from.weight_estimated;
    for (const k of fresh) added.push(`${from['weight_' + k]} lb ${k}`);
  }
  if (from.bc) {
    const bc = { ...r.bc }, keys = Object.keys(from.bc).filter(k => k !== 'abnormal' && isBlank(bc[k]) && !isBlank(from.bc[k]));
    for (const k of keys) {
      bc[k] = from.bc[k];
      if (/^[RL]_E$/.test(k)) bc.abnormal = [...(bc.abnormal || []), ...(from.bc.abnormal || []).filter(p => p.side === k[0])];
    }
    const sc = keys.length && bcScore(bc);
    if (sc) {
      Object.assign(out, { bc, bc_gross: round3(sc.gross), bc_net: round3(sc.net) });
      added.push(`${r.bc ? `${keys.length} missing B&C measurement${keys.length === 1 ? '' : 's'}` : 'B&C score'} (gross ${eighths(sc.gross)}, net ${eighths(sc.net)})`);
    }
  }
  return { out, added };
}
function checkSaved(f, a, saved, again) {
  const x = { f, a, tag: saved.tag_no, into: saved.id, notes: [], state: 'done' };
  fillForm(saved); fillFromScan(f, a);
  const from = recordFromForm();
  // The form fills these in from the hunter's other records. Only what is on this paper goes on a saved deer.
  for (const k of ['hunter_license', 'hunter_address']) if (!scanFilled[k]) from[k] = null;
  const { out, added } = addBlanks(saved, from), clash = scanKept.filter(k => /^(species|sex|pasture|harvest_date|hunter)$/.test(k));
  x.notes = scanNotes.filter(n => added.length || /^Kept/.test(n)).filter(n => !/ranch's usual/.test(n)).map(n => n.replace('Marked in red to check:', 'Hard to read on the paper:'));
  if (!added.length) return x;
  const part = out.bc !== saved.bc && !(parseIn(out.bc.D) > 0 && parseIn(out.bc.R_F) > 0 && parseIn(out.bc.L_F) > 0), twice = live().filter(r => r.tag_no === saved.tag_no).length > 1;
  if (clash.length) x.notes.unshift('This may be a different deer. Check the tag number.');
  if (part) x.notes.unshift('The B&C score needs the inside spread (D) and both main beams (F).');
  if (twice) x.notes.unshift('More than one saved animal has this tag. Fix that in Records first.');
  if (again) x.notes.unshift('This tag is in the block twice. Save the first one, then show the preview again.');
  const ok = !part && !twice && !again;
  return { ...x, from, added, saved, state: ok ? 'ok' : 'open', pick: ok && !clash.length && !uncheckedLabels().length };
}
// Runs every reading through the entry form, so a batch gets the same checks and estimates as one typed by hand.
function checkReadings() {
  const seen = new Set();
  importRows = readings.flatMap(f => f.animals.map(a => ({ f, a }))).map(({ f, a }) => {
    const tag = tagOf(a), dup = recordOfTag(tag);
    if (dup) { const x = checkSaved(f, a, dup, seen.has(tag)); seen.add(tag); return x; }
    if (tag && seen.has(tag)) return { f, a, tag, state: 'open', notes: ['This tag is in the block twice.'] };
    seen.add(tag);
    resetForm(); fillFromScan(f, a);
    // Nothing the paper leaves out may be guessed in a batch: the form's suggested tag and today's date come out again.
    if (!tag) $('tag_no').value = ''; if (!scanFilled.harvest_date) $('harvest_date').value = '';
    const miss = formMissing(), notes = scanNotes.filter(n => !/^No date of kill|ranch's usual/.test(n)).map(n => n.replace('Marked in red to check:', 'Hard to read on the paper:')), bad = tagProblem();
    if (bad) notes.unshift(bad);
    if (miss.length) notes.unshift(`Missing: ${miss.join(', ')}.`);
    const rec = miss.length ? null : recordFromForm();
    // With no tag to go by, the same hunter, day and animal may be one that was added before.
    const twin = rec && !tag && live().some(r => ['harvest_date', 'species', 'sex'].every(k => r[k] === rec[k]) && sameName(r.hunter, rec.hunter));
    if (twin) notes.unshift('The records already have one like this from the same hunter and day.');
    return { f, a, tag, rec, notes, state: miss.length ? 'open' : 'ok', pick: !miss.length && !bad && !twin && !uncheckedLabels().length };
  });
  resetForm();
}
function renderImport() {
  const n = importRows.filter(x => x.pick).length, open = importRows.filter(x => x.state !== 'done').length;
  $('importList').innerHTML = !importRows.length ? '' : `<ul class="imports">${importRows.map((x, i) => {
    const r = x.rec, say = r || { species: scanSpecies(x.a.species, x.f.form !== 'tpwd_log'), sex: x.a.sex }, lic = r && !x.a.license && r.hunter_license ? ' (from an earlier record)' : '';
    const facts = r ? [r.harvest_date, `${r.pasture} pasture`, r.blind && `blind ${r.blind}`, r.lactating != null && (r.lactating ? 'lactating' : 'not lactating'), r.age && `${r.age} yrs`, r.weight_dressed && `${wTxt(r, 'weight_dressed')} lb dressed`, r.points_r != null && `${r.points_r} x ${r.points_l ?? '?'} points`, r.bc_gross != null && `gross ${eighths(r.bc_gross)}, net ${eighths(r.bc_net)}`, abnormalText(r) && `abnormal points: ${abnormalText(r)}`, r.hunter, r.hunter_license && `license ${r.hunter_license}${lic}`, r.hunter_address] : x.into ? [x.added && `Fills in ${x.added.join(', ')}`] : [x.a.date, x.a.hunter];
    return `<li class="${x.state}"><label><input type="checkbox" data-i="${i}"${x.pick ? ' checked' : ''}${x.state === 'ok' ? '' : ' disabled'}><b>${x.tag ? `Tag ${esc(x.tag)}` : 'No tag'} ${esc(r || x.saved ? animalLabel(r || x.saved) : [SPECIES[say.species] || say.species, say.sex].filter(Boolean).join(' '))}</b></label>${x.state === 'done' || x.into ? `<span class="tag">${x.filled ? 'Blanks filled in' : 'Already in the records'}</span>` : ''}
      <p>${esc(facts.filter(Boolean).join(' · '))}</p>${x.notes.length ? `<ul>${x.notes.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}${x.state === 'done' ? '' : `<button type="button" class="ghost" data-open="${i}">Open in the form</button>`}</li>`; }).join('')}</ul>`;
  $('importBar').hidden = !open; $('importSave').disabled = !n;
  $('importSave').textContent = n ? `Save ${n} animal${n === 1 ? '' : 's'}` : 'Tick the animals to save';
}
// A half-typed entry would be wiped by the checks above, so it has to be finished first.
const formBusy = () => !!editing || !!$('hunter').value.trim() || !!radio('species') || !!radio('sex') || !!formPhotos.length;
$('importCheck').addEventListener('click', () => {
  $('importErr').textContent = '';
  if (formBusy()) { $('importErr').textContent = 'There is an unsaved entry on the Log animal tab. Save or clear it first.'; return; }
  try { readings = parseReadings($('importText').value); checkReadings(); } catch (e) { readings = []; importRows = []; $('importErr').textContent = e.message; }
  if (readings.length && !importRows.length) $('importErr').textContent = 'There are no animals in that block.';
  renderImport();
});
$('importList').addEventListener('change', e => { importRows[+e.target.dataset.i].pick = e.target.checked; renderImport(); });
$('importList').addEventListener('click', e => {
  const x = importRows[e.target.dataset.open]; if (!x) return;
  if (formBusy()) { $('importErr').textContent = 'There is an unsaved entry on the Log animal tab. Save or clear it first.'; return; }
  if (x.into) { if (!records[x.into] || records[x.into].deleted) { $('importErr').textContent = 'That animal is no longer in the records. Show the preview again.'; return; } fillForm(records[x.into]); } else resetForm();
  fillFromScan(x.f, x.a);
  location.hash = '#log'; scrollTo(0, 0);
});
$('importSave').addEventListener('click', () => {
  const now = new Date().toISOString(), rows = importRows.filter(x => x.pick && x.rec && !recordOfTag(x.tag)), fills = importRows.filter(x => x.pick && x.into);
  for (const { rec } of rows) keepRecord({ ...rec, created_at: now, updated_at: now });
  // Works from the record as it is now, since someone may have changed it after the preview.
  for (const x of fills) { const r = records[x.into]; if (r && !r.deleted) keepRecord({ ...addBlanks(r, x.from).out, updated_at: now }); }
  for (const x of [...rows, ...fills]) { x.state = 'done'; x.pick = false; x.notes = []; x.filled = !!x.into; }
  toast([rows.length && `${rows.length} animal${rows.length === 1 ? '' : 's'} saved`, fills.length && `${fills.length} filled in`].filter(Boolean).join(', '));
  settleForms(); sync();
});
// After a save: an animal counts as in once its tag is in the records, and a photo is done when all its animals are.
// One that was in before counts once its blanks were saved from the paper.
function settleForms(byHand = []) {
  if (!readings.length) return;
  for (const x of importRows) if (x.state !== 'done' && (x.into ? byHand.includes(x.into) && (x.filled = true) : recordOfTag(x.tag))) Object.assign(x, { state: 'done', pick: false, notes: [] });
  renderImport();
  const left = new Set(importRows.filter(x => x.state !== 'done').map(x => x.f.photo));
  const done = new Set(readings.map(f => f.photo).filter(p => p && !left.has(p)));
  markForms(forms.filter(f => done.has(formName(f.id))).map(f => f.id), true);
}

/* ---------- B&C diagram ---------- */
// The scoring diagram is Boone and Crockett's artwork, so like the ranch map it is never part of the
// public site: it lives in the private photo bucket and is cached on the device for offline use.
const BCD_PATH = 'forms/bc-diagram.jpg', BCD_KEY = 'bc-diagram';
let bcdShown = false, bcdLoading = false;
function showBCD(blob) {
  if ($('bcImg').src) URL.revokeObjectURL($('bcImg').src);
  $('bcImg').src = URL.createObjectURL(blob); bcdShown = true; renderBCD();
}
function renderBCD() {
  $('bcImg').hidden = !bcdShown;
  $('bcdMissing').hidden = bcdShown;
  $('bcdMissingText').textContent = sb && !user ? 'Sign in on the Setup tab to see the scoring diagram.' : 'Add the B&C scoring diagram picture once. It is stored privately and shows up on every signed-in device.';
  if (shed.on && user) $('bcdMissingText').textContent = 'The scoring diagram is not on this tablet yet. It loads when there is a signal.';
  $('bcdAdd').hidden = shed.on || !!(sb && !user);
  $('bcdReplace').hidden = shed.on || !bcdShown || !!(sb && !user);
}
async function loadBCD() {
  if (bcdLoading) return; bcdLoading = true;
  try {
    if (!bcdShown) { const b = await IDB.get(BCD_KEY).catch(() => null); if (b) showBCD(b); }
    if (sb && user && navigator.onLine) {
      const store = sb.storage.from(BUCKET), [dir, name] = BCD_PATH.split('/');
      const { data, error } = await store.list(dir, { search: name });
      if (error) throw error;
      const stamp = data.find(f => f.name === name)?.updated_at;
      if (stamp && (stamp !== LS.get(K.bcd) || !bcdShown)) {
        const got = await store.download(`${BCD_PATH}?v=${encodeURIComponent(stamp)}`);
        if (got.error) throw got.error;
        showBCD(got.data); await IDB.put(BCD_KEY, got.data).then(() => LS.set(K.bcd, stamp), () => {});
      }
    }
  } catch {} finally { bcdLoading = false; renderBCD(); }
}
for (const id of ['bcdFile', 'bcdFile2']) $(id).addEventListener('change', async e => {
  const file = e.target.files?.[0]; e.target.value = '';
  if (!file) return;
  try {
    const jpeg = await shrink(file, 1600);
    if (sb) {
      if (!user) throw new Error('sign in on the Setup tab first');
      if (!navigator.onLine) throw new Error('this needs a signal');
      const { error } = await sb.storage.from(BUCKET).upload(BCD_PATH, jpeg, { contentType: 'image/jpeg', upsert: true, cacheControl: '0' });
      if (error) throw error;
    }
    showBCD(jpeg); LS.set(K.bcd, null); await IDB.put(BCD_KEY, jpeg).catch(() => {});
    toast('Diagram saved');
  } catch (err) { toast(`Diagram not saved: ${err.message || 'that file could not be read'}`); }
});

/* ---------- harvest map ---------- */
// The map image is never part of the website, because the site and its code are public. It
// lives in the private photo bucket and is cached on the device for offline use. Each blind's
// spot is kept in the same file: JSON after the end of the JPEG data, as fractions of the
// image's width and height. Image viewers ignore it.
const MAP_PATH = 'map/ranch-map.jpg', MAP_KEY = 'ranch-map', PIN_MARK = '\nBCRPINS:';
let mapJpeg = null, mapPins = {}, mapSel = null, mapZoom = 1, placing = null, mapState = 'loading', mapLoading = false;
const allBlinds = () => Object.values(BLINDS).flat().sort((a, b) => a - b);
const blindKey = b => { const m = String(b ?? '').trim().match(/^(?:blind\s*)?#?\s*0*(\d+)$/i); return m ? m[1] : String(b ?? '').trim(); };

async function splitMap(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const from = Math.max(0, bytes.length - 20000);
  const tail = new TextDecoder('latin1').decode(bytes.subarray(from)), i = tail.lastIndexOf(PIN_MARK);
  if (i < 0) return { jpeg: blob, pins: {} };
  const pins = {};
  try {
    for (const [b, p] of Object.entries(JSON.parse(tail.slice(i + PIN_MARK.length))))
      if (Array.isArray(p) && p.length === 2 && p.every(n => typeof n === 'number' && n >= 0 && n <= 1)) pins[b] = p;
  } catch {}
  return { jpeg: blob.slice(0, from + i, 'image/jpeg'), pins };
}
async function useMap(blob) {
  const { jpeg, pins } = await splitMap(blob);
  mapJpeg = jpeg; mapPins = pins;
  if ($('mapImg').src) URL.revokeObjectURL($('mapImg').src);
  $('mapImg').src = URL.createObjectURL(jpeg);
  mapState = 'ready';
}
// Shows the copy on this device, then fetches the shared one if it is newer.
async function loadMap() {
  if (mapLoading || placing) return;
  mapLoading = true;
  try {
    if (!mapJpeg) { const b = await IDB.get(MAP_KEY).catch(() => null); if (b) { await useMap(b); renderMap(); } }
    if (sb && user && navigator.onLine) {
      const store = sb.storage.from(BUCKET), [dir, name] = MAP_PATH.split('/');
      const { data, error } = await store.list(dir, { search: name });
      if (error) throw error;
      const stamp = data.find(f => f.name === name)?.updated_at;
      if (stamp && (stamp !== LS.get(K.map) || !mapJpeg)) {
        const got = await store.download(`${MAP_PATH}?v=${encodeURIComponent(stamp)}`);
        if (got.error) throw got.error;
        if (!placing) { await useMap(got.data); await IDB.put(MAP_KEY, got.data).then(() => LS.set(K.map, stamp), () => {}); }
      }
    }
    if (!mapJpeg) mapState = 'none';
  } catch { if (!mapJpeg) mapState = 'failed'; }
  finally { mapLoading = false; }
  renderMap();
}
// Saves for everyone when the cloud is connected; the device copy changes only if that works.
async function saveMap(jpeg, pins) {
  const file = new Blob([jpeg, PIN_MARK + JSON.stringify(pins)], { type: 'image/jpeg' });
  if (sb) {
    if (!user) throw new Error('sign in on the Setup tab first');
    if (!navigator.onLine) throw new Error('this needs a signal');
    const { error } = await sb.storage.from(BUCKET).upload(MAP_PATH, file, { contentType: 'image/jpeg', upsert: true, cacheControl: '0' });
    if (error) throw error;
  }
  await useMap(file);
  LS.set(K.map, null);
  await IDB.put(MAP_KEY, file).catch(() => {});
}
for (const id of ['mapFile', 'mapFile2']) $(id).addEventListener('change', async e => {
  const file = e.target.files?.[0]; e.target.value = '';
  if (!file) return;
  toast('Saving map…');
  try {
    let { jpeg, pins } = await splitMap(file);
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    if (head[0] !== 0xff || head[1] !== 0xd8 || jpeg.size > 4.8e6) jpeg = await shrink(file, 3000);
    await saveMap(jpeg, pins);
    toast('Map saved'); location.hash = '#map'; renderMap();
  } catch (err) { toast(`Map not saved: ${err.message || 'that file could not be read'}`); }
});

function mapRows() {
  const se = $('m_season').value, sp = $('m_species').value, sx = $('m_sex').value;
  return live().filter(r => (!se || seasonOf(r.harvest_date) === se) && isSpecies(r, sp) && (!sx || (r.sex === sx && (sp === 'pig' || !isPig(r)))));
}
function renderMap() {
  fillSeason($('m_season'), true);
  const by = {};
  for (const r of mapRows()) (by[blindKey(r.blind)] ||= []).push(r);
  const none = (by[''] || []).filter(r => !isPig(r)).length; delete by[''];
  const n = b => by[b]?.length || 0, max = Math.max(1, ...allBlinds().map(n));

  $('mapWrap').hidden = !mapJpeg;
  $('mapMissing').hidden = !!mapJpeg || mapState === 'loading';
  const canAdd = !sb || user;
  $('mapAddBtn').hidden = !canAdd || mapState === 'failed';
  $('mapMissingText').textContent = mapState === 'failed' ? 'The map could not be loaded. It will try again when you reopen this tab with a signal.'
    : canAdd ? 'Pick the ranch map file once. It is stored privately and shows up on every signed-in device.' : 'Sign in on the Setup tab to see the ranch map.';
  $('mapInner').style.width = mapZoom * 100 + '%';
  $('mapIn').disabled = mapZoom >= 4; $('mapOut').disabled = mapZoom <= 1;
  $('mapPins').innerHTML = allBlinds().filter(b => mapPins[b] && b !== placing?.b).map(b =>
    `<button type="button" class="pin${n(b) ? ' has' : ''}${b === mapSel ? ' on' : ''}" data-b="${b}" style="left:${mapPins[b][0] * 100}%;top:${mapPins[b][1] * 100}%;--k:${Math.sqrt(n(b) / max).toFixed(2)}" aria-pressed="${b === mapSel}" aria-label="Blind ${b}, ${n(b)} animal${n(b) === 1 ? '' : 's'}">${b}${n(b) ? `<i>${n(b)}</i>` : ''}</button>`).join('') +
    (placing?.at ? `<span class="pin on" style="left:${placing.at[0] * 100}%;top:${placing.at[1] * 100}%;--k:1">${placing.b}</span>` : '');
  $('mapInner').classList.toggle('placing', !!placing);
  $('placeBar').hidden = !placing;
  if (placing) { $('placeText').textContent = placing.at ? `Blind ${placing.b} goes here. Tap again to adjust.` : `Tap the map where blind ${placing.b} is.`; $('placeSave').disabled = !placing.at; }
  $('mapNote').textContent = none ? `${none} animal${none === 1 ? ' has' : 's have'} no blind entered, so ${none === 1 ? 'it is' : 'they are'} not on the map. Edit a record to add one.` : '';
  renderMapPanel(by, n);
}
function renderMapPanel(by, n) {
  const place = (b, label) => mapJpeg && !placing && (!sb || user) ? `<button type="button" class="ghost" data-place="${b}">${label}</button>` : '';
  if (mapSel) {
    const rs = (by[mapSel] || []).sort((a, b) => b.harvest_date.localeCompare(a.harvest_date));
    const w = rs.map(r => r.weight_dressed).filter(x => x > 0), shots = rs.map(r => r.shot_yards).filter(x => x > 0);
    const facts = [[rs.length, rs.length === 1 ? 'animal' : 'animals'], [rs.filter(r => r.sex === 'buck' && !isPig(r)).length, 'bucks'], [rs.filter(r => r.sex === 'doe' && !isPig(r)).length, 'does'],
      rs.some(isPig) && [rs.filter(isPig).length, 'pigs'],
      w.length && [Math.round(avg(w)), 'lb avg dressed'], shots.length && [Math.round(avg(shots)), 'yd avg shot']].filter(Boolean);
    $('mapPanel').innerHTML = `<div class="card"><div class="formhead"><h2>Blind ${esc(mapSel)} <small>${esc(pastureOfBlind(mapSel) || '')}</small></h2><button type="button" class="ghost" data-all>All blinds</button></div>
      <div class="facts">${facts.map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('')}</div>
      ${rs.length ? `<ul class="taken">${rs.map(r => `<li><button type="button" data-id="${esc(r.id)}"><b>${esc(animalLabel(r))}</b><span>${esc([r.harvest_date, r.age && r.age + ' yrs', r.weight_dressed && Math.round(r.weight_dressed) + ' lb dressed' + (r.weight_estimated === 'dressed' ? ' (est)' : ''), scoreText(r), r.hunter].filter(Boolean).join(' · '))}</span></button></li>`).join('')}</ul>` : '<p class="muted">Nothing taken here for this filter.</p>'}
      ${allBlinds().includes(mapSel) ? place(mapSel, mapPins[mapSel] ? 'Move on map' : 'Place on map') : ''}</div>`;
    return;
  }
  const names = [...new Set([...allBlinds(), ...Object.keys(by)])].sort((a, b) => n(b) - n(a) || a.localeCompare(b, undefined, { numeric: true }));
  const max = Math.max(1, ...names.map(n)), unplaced = mapJpeg ? allBlinds().filter(b => !mapPins[b]) : [];
  $('mapPanel').innerHTML = `<div class="card"><h2>Animals by blind</h2><ul class="blindlist">${names.map(b =>
    `<li><button type="button" data-sel="${esc(b)}"><span>${esc(b)}</span><span class="t"><span class="f" style="width:${n(b) / max * 100}%"></span></span><em>${n(b)}</em></button></li>`).join('')}</ul></div>` +
    (unplaced.length && !placing ? `<div class="card"><h3>Not on the map yet</h3><p>${unplaced.length === 1 ? `Blind ${unplaced[0]} has` : 'These blinds have'} no spot on the map.</p><div class="bar">${unplaced.map(b => place(b, `Place blind ${b}`)).join('')}</div></div>` : '');
}
for (const id of ['m_season', 'm_species', 'm_sex']) $(id).addEventListener('input', renderMap);
const stopPlacing = () => { placing = null; };
$('mapPanel').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.id) { if (records[b.dataset.id]) loadIntoForm(records[b.dataset.id]); return; }
  if (b.dataset.place) { placing = { b: b.dataset.place, at: null }; $('mapWrap').scrollIntoView({ block: 'nearest' }); }
  else mapSel = b.dataset.sel ?? null;
  renderMap();
});
$('mapInner').addEventListener('click', e => {
  if (placing) {
    if (placing.busy) return;
    const q = $('mapImg').getBoundingClientRect(), f = (v, a, s) => Math.round(Math.min(1, Math.max(0, (v - a) / s)) * 1e4) / 1e4;
    placing.at = [f(e.clientX, q.left, q.width), f(e.clientY, q.top, q.height)];
  } else {
    // Neighboring pins can overlap on a phone, so a tap picks the closest one.
    let hit = e.target.closest('.pin');
    if (!hit) return;
    if (e.detail) {
      const far = p => { const q = p.getBoundingClientRect(); return Math.hypot(q.left + q.width / 2 - e.clientX, q.top + q.height / 2 - e.clientY); };
      hit = [...$('mapPins').children].reduce((a, p) => far(p) < far(a) ? p : a, hit);
    }
    mapSel = mapSel === hit.dataset.b ? null : hit.dataset.b;
  }
  renderMap();
});
$('placeCancel').addEventListener('click', () => { stopPlacing(); renderMap(); });
$('placeSave').addEventListener('click', async () => {
  const p = placing; if (!p?.at || p.busy) return;
  p.busy = true; $('placeSave').disabled = true;
  try { await saveMap(mapJpeg, { ...mapPins, [p.b]: p.at }); toast(`Blind ${p.b} saved on the map`); if (placing === p) stopPlacing(); }
  catch (err) { p.busy = false; toast(`Not saved: ${err.message || 'try again'}`); }
  renderMap();
});
function zoomMap(z) {
  // Zoom toward the selected blind, or the middle of what is showing.
  const s = $('mapScroll'), [cx, cy] = !placing && mapPins[mapSel] || [(s.scrollLeft + s.clientWidth / 2) / s.scrollWidth, (s.scrollTop + s.clientHeight / 2) / s.scrollHeight];
  mapZoom = Math.min(4, Math.max(1, z)); renderMap();
  s.scrollLeft = cx * s.scrollWidth - s.clientWidth / 2; s.scrollTop = cy * s.scrollHeight - s.clientHeight / 2;
}
$('mapIn').addEventListener('click', () => zoomMap(mapZoom * 1.5));
$('mapOut').addEventListener('click', () => zoomMap(mapZoom / 1.5));

/* ---------- setup ---------- */
function renderSetup() {
  $('st_ratio').value = settings.ratio; $('st_ranch').checked = !!settings.useRanch;
  $('st_rut_wt').value = settings.rutWt; $('st_rut_ax').value = settings.rutAx; $('st_device').value = settings.device;
  $('ratioNow').textContent = ['whitetail', 'axis'].map(s => { const { r, n } = ratioFor(s); return `${SPECIES[s]}: ${r.toFixed(2)} (${n ? 'ranch average of ' + n : 'default'})`; }).join(' · ');
  renderCloud();
}
$('saveSettings').addEventListener('click', () => {
  const r = parseFloat($('st_ratio').value);
  const md = v => /^\d{1,2}-\d{1,2}$/.test(v.trim()) ? v.trim() : null;
  if (shed.on) { settings.device = $('st_device').value.trim() || DEFAULTS.device; LS.set(K.set, settings); toast('Setup saved on this device'); return; }
  settings = { ratio: r > 0.4 && r < 1 ? r : DEFAULTS.ratio, useRanch: $('st_ranch').checked, rutWt: md($('st_rut_wt').value) || DEFAULTS.rutWt, rutAx: md($('st_rut_ax').value) || DEFAULTS.rutAx, device: $('st_device').value.trim() || DEFAULTS.device };
  LS.set(K.set, settings); renderSetup(); toast('Setup saved on this device');
});

/* ---------- cloud sync ---------- */
const cloudConfigured = () => !!(CFG.supabaseUrl && CFG.supabaseAnonKey && window.supabase);
function pill() {
  const p = $('syncPill'); p.className = 'pill';
  if (!cloudConfigured()) { p.textContent = 'Demo: this device only'; return; }
  if (!user) { p.textContent = 'Sign in to sync'; p.classList.add('warn'); return; }
  if (syncErr) { p.textContent = 'Sync problem'; p.classList.add('bad'); return; }
  const ph = photoQ.length + formQ.length;
  if (ph && !outbox.length) { p.textContent = navigator.onLine ? (syncing ? 'Uploading photos…' : `${ph} photo${ph > 1 ? 's' : ''} waiting`) : `Offline: ${ph} photo${ph > 1 ? 's' : ''} waiting`; p.classList.add('warn'); return; }
  if (outbox.length) { p.textContent = navigator.onLine ? (syncing ? 'Syncing…' : `${outbox.length} waiting to sync`) : `Offline: ${outbox.length} waiting`; p.classList.add('warn'); return; }
  p.textContent = 'All synced'; p.classList.add('ok');
}
function renderCloud() {
  pill();
  $('demoNote').hidden = cloudConfigured();
  if (!cloudConfigured()) { $('cloudState').textContent = 'The cloud database is not connected yet, so entries are kept on this device only. Add your Supabase details to config.js to turn on syncing.'; $('loginForm').hidden = true; $('signedInBar').hidden = true; renderQuotaForm(); renderTagForm(); return; }
  $('loginForm').hidden = !!user; $('signedInBar').hidden = !user;
  $('cloudState').textContent = user ? (syncErr ? `Last sync failed: ${syncErr}` : 'Signed in. Entries sync automatically.') : 'Sign in with the ranch account to sync entries.';
  $('whoami').textContent = user ? user.email : '';
  renderQuotaForm(); renderTagForm();
}
$('syncPill').addEventListener('click', () => { location.hash = '#setup'; });

const toRow = r => { const o = {}; for (const k of ['id', 'harvest_date', 'species', 'species_other', 'sex', 'age', 'pasture', 'lactating', 'weight_live', 'weight_dressed', 'weight_estimated', 'hunter', 'notes', 'tag_no', 'points_r', 'points_l', 'blind', 'shot_yards', 'shot_time', 'weapon', 'caliber', 'shot_placement', 'ran_yards', 'photos', 'hunter_license', 'hunter_address', 'bc', 'bc_gross', 'bc_net', 'sci', 'sci_score', 'entered_by', 'created_at', 'deleted']) o[k] = r[k] ?? null; o.deleted = !!r.deleted; return o; };
const fromRow = row => Object.assign({}, row, { ran_yards: row.ran_yards == null ? null : +row.ran_yards, photos: Array.isArray(row.photos) ? row.photos : null, shot_yards: row.shot_yards == null ? null : +row.shot_yards, points_r: row.points_r == null ? null : +row.points_r, points_l: row.points_l == null ? null : +row.points_l, weight_live: row.weight_live == null ? null : +row.weight_live, weight_dressed: row.weight_dressed == null ? null : +row.weight_dressed, bc_net: row.bc_net == null ? null : +row.bc_net, bc_gross: row.bc_gross == null ? null : +row.bc_gross, sci_score: row.sci_score == null ? null : +row.sci_score });

async function sync() {
  pill(); pruneShed();
  if (!sb || !user || syncing || !navigator.onLine) return;
  syncing = true; pill();
  try {
    await checkRole();
    await uploadPhotos();
    if (shed.on) { await pushShed([...new Set(outbox)]); await pullShed(); await uploadForms(); syncErr = ''; return; }
    await pushShed(outbox.filter(id => records[id]?._shed));
    const ids = [...new Set(outbox)];
    if (ids.length) {
      const rows = ids.map(id => records[id]).filter(Boolean).map(toRow);
      const { error } = await sb.from('harvests').upsert(rows);
      if (error) throw error;
      outbox = outbox.filter(i => !ids.includes(i));
      persist();
    }
    let since = LS.get(K.pull, '1970-01-01T00:00:00Z');
    for (;;) {
      const { data, error } = await sb.from('harvests').select('*').gt('updated_at', since).order('updated_at').limit(500);
      if (error) throw error;
      for (const row of data) if (!outbox.includes(row.id)) records[row.id] = fromRow(row);
      if (data.length) { since = data[data.length - 1].updated_at; LS.set(K.pull, since); }
      if (data.length < 500) break;
    }
    persist();
    await pullQuotas(); await pullTagSets(); await uploadForms(); await pullForms();
    syncErr = '';
  } catch (e) { syncErr = e.message || String(e); }
  finally { syncing = false; renderCloud(); const v = location.hash.slice(1); if (v === 'records') renderList(); if (v === 'today' && shed.on) renderToday(); if (v === 'summary') renderSummary(); if (v === 'forms' && !shed.on) { renderForms(); loadFormBlobs(); } if (v === 'map' && !shed.on) { renderMap(); loadMap(); } if (v === 'log' || !v) { renderPhotos(); refreshTag(); } loadBCD(); if (v === 'tpwd' && shed.on && user) loadShedLog(); }
}

function initCloud() {
  if (!cloudConfigured()) { renderCloud(); return; }
  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  sb.auth.getSession().then(({ data }) => { user = data.session?.user || null; if (!user && shed.device) setShed(true); renderCloud(); sync(); });
  sb.auth.onAuthStateChange((_e, s) => { const was = user?.id; user = s?.user || null; if (!user) { clearShedLog(); dropForms(); } if (!user && shed.device) setShed(true); renderCloud(); if (user && user.id !== was) sync(); });
  addEventListener('online', sync);
  addEventListener('focus', sync);
  setInterval(sync, 60000);
}
$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (!sb) return;
  $('cloudState').textContent = 'Signing in…';
  const { error } = await sb.auth.signInWithPassword({ email: $('lg_email').value.trim(), password: $('lg_password').value });
  $('lg_password').value = '';
  if (error) $('cloudState').textContent = `Sign-in failed: ${error.message}`;
});
$('signOut').addEventListener('click', async () => {
  if (shed.on && !outbox.length && !$('signOut').classList.contains('arm')) { $('signOut').classList.add('arm', 'danger'); $('signOut').textContent = 'Tap again to sign out'; setTimeout(() => { $('signOut').classList.remove('arm', 'danger'); $('signOut').textContent = 'Sign out'; }, 4000); return; }
  if (outbox.length && !$('signOut').classList.contains('arm')) { $('signOut').classList.add('arm', 'danger'); $('signOut').textContent = `${outbox.length} unsynced. Tap again to sign out`; return; }
  $('signOut').classList.remove('arm', 'danger'); $('signOut').textContent = 'Sign out';
  await sb?.auth.signOut();
});
$('syncNow').addEventListener('click', sync);
addEventListener('offline', () => { pill(); if (shed.on && location.hash === '#tpwd') renderTpwd(); });

// Remember whether the B&C measuring guide is open or closed on this device.
$('bcHelp').open = localStorage.getItem('bcr.bcHelp') !== 'closed';
$('bcHelp').addEventListener('toggle', () => localStorage.setItem('bcr.bcHelp', $('bcHelp').open ? 'open' : 'closed'));

/* ---------- start ---------- */
if ('serviceWorker' in navigator && location.protocol === 'https:') { try { navigator.serviceWorker.register('sw.js').catch(() => {}); } catch {} }
resetForm();
route();
renderBCD(); loadBCD();
initCloud();
}
