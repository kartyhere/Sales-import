'use strict';
// Sales Import (0.1.0, karty 28 Dec 2026, first a section of BOH 1.0.239): the co-dealer spare sales Excel (16/RS invoices
// only) posted into Tally as sales vouchers, after a check with Tally and a preview. The party of each invoice is found by
// its dealer code. main.cjs registers each handler on its channel, after the sender and sign-in checks; every answer is
// { ok, value } or { ok: false, error }. No Electron in here: main.cjs hands in the dialogs, so the tests run in Node.
const path = require('node:path');
const fs = require('node:fs');
const XLSX = require('xlsx');
const Tally = require('./tally.cjs');
const X = require('./sales.cjs');
const S = require('./settings.cjs');
const P = require('./plan.cjs');
const R = require('./register.cjs');
const { store } = require('./store.cjs');

const MAX_FILE = 25 * 1024 * 1024;
let dataDir = '', getWindow = () => null, currentUser = () => '', dialog = null, testFile = () => '';
const data = () => { if (!dataDir) throw new Error('Sales Import is not open yet.'); return store(dataDir); };
const settingsFile = () => path.join(dataDir, 'settings.json');
function loadSettings() { try { return S.cleanSettings(JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))); } catch { return S.cleanSettings({}); } }
function saveSettings(input) {
  const s = S.cleanSettings({ ...loadSettings(), ...(input || {}) });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(`${settingsFile()}.tmp`, JSON.stringify(s, null, 2)); fs.renameSync(`${settingsFile()}.tmp`, settingsFile());
  return s;
}
const progress = (phase, done, total, label) => { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send('progress', { phase, done, total, label }); };
function sheetsOf(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true, raw: true, dense: true });
  return wb.SheetNames.map((name) => ({ name, aoa: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '', UTC: true }) }));
}
function readSalesFile(f, s) {
  if (fs.statSync(f).size > MAX_FILE) throw new Error('This file is too large (25 MB at most).');
  const book = X.readBook(sheetsOf(fs.readFileSync(f)), { columns: s.columns, prefix: s.prefix });
  return { book, invoices: X.invoicesFrom(book.lines, book.period) };
}
// The invoices of the import (0.1.7, karty 2 Jan 2027): once the tax register is in, the warehouse Excel's bills matched to
// it (the register's figures, the warehouse's dealer code), the register's own bills, and the warehouse's bills it lacks.
// Before it, the warehouse bills, each waiting for the register (Settings › Voucher can turn that off).
function invoicesNow(s = loadSettings()) {
  const st = data();
  const f = st.file(), reg = st.register();
  if (!f.invoices.length) return { invoices: [], counts: null, reg: null };
  if (!reg) return { invoices: s.needRegister ? f.invoices.map((i) => ({ ...i, needsRegister: true })) : f.invoices, counts: null, reg: null };
  const r = R.reconcile(f.invoices, reg.bills, s.prefix, reg.upload && reg.upload.period);
  for (const i of r.invoices) if (i.needsCheck) i.checked = Object.prototype.hasOwnProperty.call(reg.checked || {}, i.key) && reg.checked[i.key] === i.total;
  return { invoices: r.invoices, counts: r.counts, reg };
}
function readRegisterFile(f, s) {
  if (fs.statSync(f).size > MAX_FILE) throw new Error('This file is too large (25 MB at most).');
  return R.readBook(sheetsOf(fs.readFileSync(f)), { prefix: s.prefix });
}
const PAGE_PROBLEMS = /press Checked|Upload the tax register|ledger for GST/;
const handlers = new Map();
let postingNow = false;
const handle = (name, fn) => handlers.set(name, fn);

handle('app:info', () => ({ version: require('../package.json').version, fields: Object.entries(X.FIELDS).map(([k, f]) => ({ key: k, label: f.label, names: f.names, needed: X.NEEDED.includes(k) })) }));
handle('settings:get', () => loadSettings());
handle('settings:save', (input) => { if (postingNow) throw new Error('Wait until posting has finished.'); return saveSettings(input); });
handle('tally:test', async (conn) => Tally.testConnection(saveSettings({ tally: conn }).tally));
// ---------- what a check reads from Tally (0.1.5, karty 28 Dec 2026: a check still took 1 to 2 minutes) ----------
// Each Tally request is timed, and the check says how long each kind took (shown after the check, kept with it).
const STEP = { PICompanyList: 'company', PILedgerList: 'all ledgers', SINamedLedgers: 'ledgers in use', SINamedGst: 'party GST details', PIPartyGst: 'party GST details',
  PIVoucherTypes: 'voucher types', PICostCentres: 'cost centres', PIDayVouchers: 'full date reads', 'Day Book': 'full date reads', SIDaySales: 'date sales', SISalesByNumber: 'invoice numbers' };
function timer() {
  const steps = []; const t0 = Date.now();
  const tally = async (conn, xml, opts) => {
    const id = (/<ID>([^<]+)<\/ID>/.exec(xml) || [])[1] || 'request'; const at = Date.now();
    try { return await Tally.ask(conn, xml, opts); } finally { steps.push({ id, ms: Date.now() - at }); }
  };
  const summary = () => {
    const by = new Map();
    for (const x of steps) { const k = STEP[x.id] || x.id; const b = by.get(k) || { step: k, ms: 0, requests: 0 }; b.ms += x.ms; b.requests += 1; by.set(k, b); }
    return { ms: Date.now() - t0, tallyMs: steps.reduce((a, x) => a + x.ms, 0), steps: [...by.values()].sort((a, b) => b.ms - a.ms) };
  };
  return { tally, summary };
}
const connKey = (x) => `${x.host}|${x.port}|${x.company}`;
// Voucher types and cost centres change rarely: read once per 30 minutes. The whole ledger list (needed only to find a
// dealer code in ledger names, and for the suggestions under the boxes): once per 10 minutes, or when asked afresh.
const TYPES_MS = 30 * 60 * 1000, LIST_MS = 10 * 60 * 1000;
let typesCache = null, listCache = null, lastMasters = null;
async function pickConn(tally) {
  const s = loadSettings();
  const company = await Tally.pickCompany(s.tally, { tally });
  return { s, conn: { ...s.tally, company } };
}
async function typesOf(conn, fresh, tally) {
  if (!fresh && typesCache && typesCache.conn === connKey(conn) && Date.now() - typesCache.at < TYPES_MS) return typesCache;
  typesCache = { conn: connKey(conn), at: Date.now(), types: await Tally.readTypesFrom(conn, { tally }), costCentres: await Tally.readCostCentresFrom(conn, { tally }) };
  return typesCache;
}
async function allLedgersOf(conn, fresh, tally) {
  if (!fresh && listCache && listCache.conn === connKey(conn) && Date.now() - listCache.at < LIST_MS) return { ledgers: listCache.ledgers, cached: true };
  const ledgers = await Tally.readAllLedgers(conn, { tally });
  listCache = { conn: connKey(conn), at: Date.now(), ledgers };
  return { ledgers, cached: false };
}
// The whole ledger list, for the suggestions and Read ledgers from Tally.
async function mastersFor(fresh, tally = Tally.ask) {
  const { conn } = await pickConn(tally);
  const t = await typesOf(conn, fresh, tally);
  const { ledgers } = await allLedgersOf(conn, fresh, tally);
  return { company: conn.company, ledgers, types: t.types, costCentres: t.costCentres };
}
// The ledgers a check of these invoices needs: Settings' sales, tax and round-off ledgers and each dealer code's party.
function ledgersNeeded(s, invoices) {
  const names = [s.salesLedger, s.salesIgstLedger, s.cgstLedger, s.sgstLedger, s.igstLedger, s.roundLedger];
  for (const r of s.rates || []) names.push(r.sales, r.salesIgst, r.cgst, r.sgst, r.igst);
  const by = new Map((s.dealers || []).map((d) => [d.code, d.ledger]));
  const byName = new Map((s.parties || []).map((d) => [S.nameKey(d.name), d.ledger]));
  for (const i of invoices) { if (i.code && by.has(i.code)) names.push(by.get(i.code)); else if (!i.code && i.partyName && byName.has(S.nameKey(i.partyName))) names.push(byName.get(S.nameKey(i.partyName))); }
  return [...new Set(names.filter(Boolean))];
}
// Masters for a check or a post. When every dealer code of the invoices has a ledger set or saved, Tally is asked only for
// the ledgers in use, by name; if any of them is not there, or a code has none, the whole list is read (cached for 10
// minutes, read again when a code is still not found with the cached list).
async function mastersForCheck(invoices, { fresh = false, tally }) {
  const { s, conn } = await pickConn(tally);
  const t = await typesOf(conn, fresh, tally);
  const set = new Set((s.dealers || []).map((d) => d.code));
  // A bill only in the tax register has no dealer code: its party name set or saved counts the same (0.1.7).
  const names = new Set((s.parties || []).map((d) => S.nameKey(d.name)));
  const known = (i) => (i.code ? set.has(i.code) : !!i.partyName && names.has(S.nameKey(i.partyName)));
  let ledgers = null, partial = false, missed = false;
  if (!fresh && invoices.length && invoices.every(known)) {
    const names = ledgersNeeded(s, invoices);
    try {
      const got = await Tally.readLedgersNamed(conn, names, { tally });
      const have = new Set(got.map((l) => Tally.ledgerKey(l.name)));
      if (names.every((n) => have.has(Tally.ledgerKey(n)))) { ledgers = got; partial = true; } else missed = true; // a ledger renamed or gone: read the list afresh
    } catch (e) { ledgers = null; }
  }
  if (!ledgers) {
    let r = await allLedgersOf(conn, fresh || missed, tally);
    const base = { company: conn.company, ledgers: r.ledgers, types: t.types, costCentres: t.costCentres };
    if (r.cached && invoices.some((i) => !P.partyFor(s, i, base, []).ledger)) r = await allLedgersOf(conn, true, tally);
    else if (r.cached) {
      // The list came from memory: the ledgers it gives these invoices are asked for by name, to see they are still there.
      const names = [...new Set([...ledgersNeeded(s, []), ...invoices.map((i) => P.partyFor(s, i, base, []).ledger)].filter(Boolean))];
      try {
        const have = new Set((await Tally.readLedgersNamed(conn, names, { tally })).map((l) => Tally.ledgerKey(l.name)));
        if (!names.every((n) => have.has(Tally.ledgerKey(n)))) r = await allLedgersOf(conn, true, tally);
      } catch (e) { /* Tally can't read by name: the list from memory, under 10 minutes old */ }
    }
    ledgers = r.ledgers;
  }
  const masters = { company: conn.company, ledgers, types: t.types, costCentres: t.costCentres, partial };
  // 0.1.6 (karty, 28 Dec 2026): the party ledgers' GST details are not read. Tally takes them from the party ledger
  // itself, and a sale entered by hand carries none on the voucher either.
  masters.partyGst = null;
  lastMasters = masters;
  return masters;
}
handle('tally:masters', async (fresh) => {
  const at = Date.now();
  const m = await mastersFor(!!fresh);
  return { ms: Date.now() - at, company: m.company, ledgers: m.ledgers.map((l) => ({ name: l.name, group: l.group })), types: m.types.filter((x) => P.isSalesType(x.name, m.types)).map((x) => x.name), costCentres: m.costCentres || [] };
});
const seriesBook = () => [];
handle('dealer:set', (code, ledger) => { const s = loadSettings(); return saveSettings(S.setDealer(s, String(code || ''), String(ledger || ''))); });
// 0.1.7: the party ledger for a tax register party name (bills with no dealer code), and one GST rate's ledgers.
handle('party:set', (name, ledger) => { const s = loadSettings(); return saveSettings({ parties: S.setParty(s, String(name || ''), String(ledger || '')).parties }); });
handle('rate:set', (row) => { if (postingNow) throw new Error('Wait until posting has finished.'); const s = loadSettings(); return saveSettings({ rates: S.setRate(s, row || {}).rates }); });
// Saves the ledgers the last check found by dealer code (when keeping them by itself is turned off).
handle('dealer:saveFound', () => {
  const last = data().lastCheck();
  const found = last && last.codes ? last.codes : {};
  const next = S.saveFound(loadSettings(), found);
  if (next) saveSettings({ dealers: next.dealers });
  const nextNames = S.saveFoundParties(loadSettings(), last && last.names ? last.names : {});
  if (nextNames) saveSettings({ parties: nextNames.parties });
  return { saved: (next ? next.saved : 0) + (nextNames ? nextNames.saved : 0), settings: loadSettings(), view: importView() };
});

// ---------- the sales Excel ----------
handle('file:open', async () => {
  if (postingNow) throw new Error('Wait until posting has finished.');
  const t = testFile(); // window test only, never in the packaged app
  const pick = t ? { canceled: false, filePaths: [t] } : await dialog.showOpenDialog(getWindow(), { title: 'Open the co-dealer spare sales Excel', properties: ['openFile'], filters: [{ name: 'Excel or CSV', extensions: ['xlsx', 'xls', 'xlsb', 'xlsm', 'csv'] }] });
  if (pick.canceled || !pick.filePaths[0]) return null;
  const f = pick.filePaths[0];
  const s = loadSettings();
  const { book, invoices } = readSalesFile(f, s);
  const upload = { fileName: path.basename(f).slice(0, 200), sheet: book.sheet, importedAt: new Date().toISOString(), lines: book.lines.length, columns: book.columns,
    skipped: book.skipped.slice(0, 300), skippedCount: book.skipped.length, others: book.others.length, othersSample: book.others.slice(0, 5).map((o) => o.invoiceNo), otherSheets: book.otherSheets, prefix: s.prefix, period: book.period || null, repeatedHeadings: book.repeatedHeadings || 0, blankRows: book.blankRows || 0 };
  const changed = data().addFile(upload, invoices);
  return { ...upload, invoices: invoices.length, ...changed };
});
// ---------- the tax register (0.1.7, karty 2 Jan 2027) ----------
handle('register:open', async () => {
  if (postingNow) throw new Error('Wait until posting has finished.');
  if (!data().file().invoices.length) throw new Error('Upload the warehouse Excel first, then the tax register.');
  const t = testFile('register'); // window test only, never in the packaged app
  const pick = t ? { canceled: false, filePaths: [t] } : await dialog.showOpenDialog(getWindow(), { title: 'Open the counter sales tax register', properties: ['openFile'], filters: [{ name: 'Excel or CSV', extensions: ['xlsx', 'xls', 'xlsb', 'xlsm', 'csv'] }] });
  if (pick.canceled || !pick.filePaths[0]) return null;
  const f = pick.filePaths[0];
  const s = loadSettings();
  const book = readRegisterFile(f, s);
  const upload = { fileName: path.basename(f).slice(0, 200), sheet: book.sheet, importedAt: new Date().toISOString(), rows: book.rows.length, bills: book.bills.length, period: book.period || null,
    skipped: book.skipped.slice(0, 300), skippedCount: book.skipped.length, others: book.others.length, othersSample: book.others.slice(0, 5).map((o) => o.invoiceNo), taxColumns: book.taxColumns,
    repeatedHeadings: book.repeatedHeadings, blankRows: book.blankRows, series: R.seriesOf(s.prefix).series, warnings: book.warnings.slice(0, 50), warningCount: book.warnings.length };
  data().addRegister(upload, book.bills);
  const now = invoicesNow(s);
  return { ...upload, counts: now.counts };
});
// Bills in only one of the two files, looked over by the person (Checked), or taken back.
handle('register:check', (keys, on) => {
  const want = new Set((Array.isArray(keys) ? keys : [keys]).map(String).slice(0, 20000));
  const list = invoicesNow().invoices.filter((i) => want.has(i.key) && i.needsCheck).map((i) => ({ key: i.key, total: i.total, on: on !== false }));
  data().setChecked(list);
  return { changed: list.length, view: importView() };
});
handle('log:get', () => data().log());
handle('failed:dismiss', (k) => { const st = data(); const f = st.failed(); delete f[String(k || '')]; st.saveFailed(f); return importView(); });

// ---------- the import ----------
// The dealer codes whose ledger was found by its name in Tally, kept with the check for when the app opens again.
const codesFound = (check) => Object.fromEntries(check.rows.filter((r) => r.voucher.partyFrom === 'tally' && r.voucher.party && r.invoice.code).map((r) => [r.invoice.code, r.voucher.party]));
const namesFound = (check) => Object.fromEntries(check.rows.filter((r) => r.voucher.partyFrom === 'tally' && r.voucher.party && !r.invoice.code && r.invoice.partyName).map((r) => [r.invoice.partyName, r.voucher.party]));
const knownOf = (last) => (last ? { ...(last.codes || {}), __names: Object.fromEntries(Object.entries(last.names || {}).map(([n, l]) => [S.nameKey(n), l])) } : null);
const savedRows = (check) => check.rows.map((r) => ({ key: r.key, status: r.status, reason: r.reason, problems: r.problems, voucher: r.voucher }));
// The lines' ledgers and amounts (the cost centre depends on Tally's ledger settings, read with each check and post).
const sameLines = (lines) => JSON.stringify((lines || []).map((l) => [l.ledger, l.paise]));
function importView() {
  const s = loadSettings(), st = data();
  const f = st.file(), posted = st.posted(), last = st.lastCheck();
  const now = invoicesNow(s);
  const base = P.checkBills({ invoices: now.invoices, settings: s, posted, book: seriesBook(), masters: lastMasters, partyGst: knownPartyGst(), known: knownOf(last) });
  const by = new Map(last && Array.isArray(last.rows) ? last.rows.map((r) => [r.key, r]) : []);
  for (const r of base.rows) {
    const l = by.get(r.key);
    if (posted[r.key] && (!l || l.status !== 'inTally')) { r.status = 'posted'; r.reason = `Posted by this app${posted[r.key].by ? ` (${posted[r.key].by})` : ''}. Check with Tally again to see it there.`; continue; }
    if (!l) { if (r.status === 'ready') { r.status = 'unchecked'; r.reason = 'Check with Tally first.'; } continue; }
    // The party ledger or a ledger setting changed since the check: the old result no longer holds.
    if (l.status !== 'inTally' && l.voucher && (l.voucher.party !== r.voucher.party || l.voucher.total !== r.voucher.total || l.voucher.voucherType !== r.voucher.voucherType || sameLines(l.voucher.lines) !== sameLines(r.voucher.lines))) { r.status = 'unchecked'; r.reason = 'Changed since the last check (party ledger or Settings). Check with Tally again (Post checks too).'; continue; }
    // 0.1.7: Checked pressed or taken back, the tax register uploaded, or a rate's ledgers set since the check.
    const pageSide = (list) => (list || []).filter((x) => PAGE_PROBLEMS.test(x)).sort().join('|');
    if (l.status !== 'inTally' && pageSide(l.problems) !== pageSide(r.problems)) {
      if (r.status !== 'toCheck') { r.status = 'unchecked'; r.reason = 'Changed since the last check (Checked, the tax register or ledgers). Check with Tally again (Post checks too).'; }
      continue;
    }
    r.status = l.status; r.reason = l.reason; r.problems = l.problems; r.voucher = { ...r.voucher, billWise: l.voucher ? l.voucher.billWise : r.voucher.billWise };
  }
  const keys = new Set(base.rows.map((r) => r.key));
  const failed = Object.entries(st.failed()).filter(([k]) => keys.has(k) && !posted[k]).map(([k, x]) => ({ key: k, ...x }));
  const upload = f.invoices.length ? f.uploads.find((u) => u.fileName === f.invoices[0].fileName) || null : null;
  // The dealer codes of the import with the ledger each one gets, for Settings and the page.
  const codes = new Map();
  for (const r of base.rows) { if (!r.invoice.code) continue; const c = codes.get(r.invoice.code) || { code: r.invoice.code, name: r.invoice.name, ledger: r.voucher.party, from: r.voucher.partyFrom, invoices: 0 }; c.invoices += 1; codes.set(r.invoice.code, c); }
  // 0.1.7: the tax register's party names with no dealer code, and GST rates with no ledgers of their own.
  const names = new Map();
  for (const r of base.rows) { const i = r.invoice; if (i.code || !i.partyName) continue; const k = S.nameKey(i.partyName); const c = names.get(k) || { name: i.partyName, ledger: r.voucher.party, from: r.voucher.partyFrom, invoices: 0 }; c.invoices += 1; names.set(k, c); }
  const ratesNeeded = new Map();
  for (const r of base.rows) {
    if (r.status === 'inTally' || r.status === 'posted') continue;
    for (const x of r.invoice.rates || []) {
      if (!(x.taxable || x.cgst || x.sgst || x.igst || x.gstOne)) continue;
      const L = S.ledgersForRate(s, x.rate); if (!L.own) continue;
      const inter = s.taxMode === 'igst' || (s.taxMode !== 'local' && x.kind === 'inter');
      const lack = inter ? !L.salesIgst || ((x.igst || x.gstOne) && !L.igst) : !L.sales || ((x.cgst || x.sgst || x.gstOne) && !(L.cgst && L.sgst));
      if (!lack) continue;
      const k = String(x.rate); const e = ratesNeeded.get(k) || { rate: k, local: false, inter: false, invoices: 0, row: (s.rates || []).find((y) => Number(y.rate) === Number(x.rate)) || { rate: k } };
      if (inter) e.inter = true; else e.local = true; e.invoices += 1; ratesNeeded.set(k, e);
    }
  }
  const reg = now.reg;
  const register = reg ? { ...reg.upload, counts: now.counts, checked: Object.keys(reg.checked || {}).length } : null;
  return { ...base, failed, summary: P.summarize(base.rows), register, needRegister: s.needRegister && !!f.invoices.length && !reg, names: [...names.values()].sort((a, b) => a.name.localeCompare(b.name)), ratesNeeded: [...ratesNeeded.values()].sort((a, b) => Number(a.rate) - Number(b.rate)), checkedAt: last ? last.at : '', company: last ? last.company : '', upload, codes: [...codes.values()].sort((a, b) => a.code.localeCompare(b.code)), dates: P.datesOf(f.invoices) };
}
handle('import:get', () => importView());
// The party ledgers' GST details (state, to tell CGST + SGST from IGST), read with the ledger list (0.1.3: one read
// where there were two) and kept in memory only, so the page shows the same vouchers as the check until the app closes.
const knownPartyGst = () => null;
// The companies whose quick read of sales matched the full read on this computer, with the day it last did (0.1.3).
// Only the company name and a date are kept. After a week without a match the full read proves it again.
const QUICK_DAYS = 7;
const quickFile = () => path.join(dataDir, 'quick.json');
// kind: 'sales' (the quick read of a date's sales) or 'number' (the read by invoice number).
const quickKey = (company, kind) => (kind === 'number' ? `${company}|number` : company);
function quickProven(company, kind = 'sales') {
  try { const at = JSON.parse(fs.readFileSync(quickFile(), 'utf8'))[quickKey(company, kind)]; return !!at && Date.now() - Date.parse(at) < QUICK_DAYS * 864e5; } catch { return false; }
}
function noteQuick(company, quick, kind = 'sales') {
  const k = quickKey(company, kind);
  let all = {}; try { all = JSON.parse(fs.readFileSync(quickFile(), 'utf8')) || {}; } catch { all = {}; }
  if (quick === 'proven') { if (all[k] && Date.now() - Date.parse(all[k]) < 864e5) return; all[k] = new Date().toISOString(); }
  else if (quick === 'off') { if (!(k in all)) return; delete all[k]; }
  else return;
  fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(quickFile(), JSON.stringify(all));
}
async function freshCheck(keys, { fresh = false } = {}) {
  const clock = timer();
  const tally = clock.tally;
  const st = data();
  const all = invoicesNow().invoices;
  const want = keys ? new Set(keys) : null;
  // 0.1.3 (karty, 28 Dec 2026): only the invoices being checked or posted are looked up in Tally.
  const invoices = want ? all.filter((i) => want.has(i.key)) : all;
  const dates = P.datesOf(invoices);
  progress('check', 0, dates.length + 1, 'Asking Tally for the company and the ledgers in use…');
  const masters = await mastersForCheck(invoices, { fresh, tally });
  const s = loadSettings();
  const { vouchersByDate, byNumber, quick, number } = await P.readTally(s, dates, { tally, masters, invoices: invoices.filter((i) => i.invoiceDate),
    quickStart: quickProven(masters.company) ? 'proven' : '', numberStart: quickProven(masters.company, 'number') ? 'proven' : '',
    onDate: (i, n, d, q, how) => progress('check', i + 1, n + 1, how === 'number' ? `Looking up ${invoices.length} invoice number${invoices.length === 1 ? '' : 's'} in Tally…` : `Reading Tally's sales of ${P.dmy(d)} (${i + 1} of ${n})…`) });
  noteQuick(masters.company, quick); noteQuick(masters.company, number, 'number');
  const partyGst = masters.partyGst || null;
  // Invoices not looked up (not asked for) are checked too, but stay as they were (Not checked) in the plan.
  const check = P.checkBills({ invoices: all, settings: s, vouchersByDate, byNumber, masters, posted: st.posted(), book: seriesBook(), partyGst });
  if (want) for (const r of check.rows) if (!want.has(r.key) && r.status !== 'toCheck') { r.status = 'unchecked'; r.reason = 'Check with Tally first.'; }
  return { check, masters, partyGst, quick, number, clock };
}
// 0.1.3 (karty, 28 Dec 2026): the ledgers found in Tally by dealer code are saved in Settings › Dealer codes, so later
// imports use them straight away (Settings › Dealer codes, "Save the ledger found..."; on by default).
function keepFound(check, force = false) {
  const s = loadSettings();
  if (!force && !s.keepFound) return 0;
  const found = codesFound(check);
  const next = S.saveFound(s, found);
  if (next) saveSettings({ dealers: next.dealers });
  const nextNames = S.saveFoundParties(loadSettings(), namesFound(check));
  if (nextNames) saveSettings({ parties: nextNames.parties });
  return (next ? next.saved : 0) + (nextNames ? nextNames.saved : 0);
}
handle('import:check', async () => {
  if (!data().file().invoices.length) throw new Error('Upload the sales Excel first.');
  const { check, masters, clock } = await freshCheck(null);
  const timing = clock.summary();
  data().saveCheck({ company: masters.company, rows: savedRows(check), codes: codesFound(check), names: namesFound(check), timing });
  const savedCodes = keepFound(check);
  progress('check', 1, 1, 'Done.');
  return { ...importView(), savedCodes, timing };
});

// ---------- posting ----------
const sigOf = (plan) => plan.rows.map((r) => `${r.key}|${r.voucher.date}|${r.voucher.total}|${r.voucher.party}|${r.voucher.voucherType}`).join(',');
const planView = (plan, company) => ({
  expect: { company, rows: sigOf(plan) }, company, dates: plan.dates, total: plan.total, skipped: plan.skipped,
  rows: plan.rows.map((r) => ({ key: r.key, invoiceNo: r.invoice.invoiceNo, code: r.invoice.code, voucher: r.voucher })),
  types: [...new Set(plan.rows.map((r) => r.voucher.voucherType))],
});
async function salesPlan(keys, fresh) {
  const list = Array.isArray(keys) ? keys.map(String).slice(0, 20000) : [];
  const { check, masters, partyGst, quick, number, clock } = await freshCheck(list, { fresh });
  return { plan: P.planFrom(check, list), masters, partyGst, quick, number, clock };
}
handle('post:preview', async (keys) => {
  const { plan, masters, clock } = await salesPlan(keys, false);
  progress('check', 1, 1, 'Done.');
  return { ...planView(plan, masters.company), backupConfirmed: loadSettings().backupConfirmed, timing: clock.summary() };
});
handle('post:run', async (keys, expect) => {
  if (postingNow) throw new Error('Posting is already running.');
  postingNow = true;
  try {
    // The ledgers in use are read again by name (the whole list only when needed); the sales already in Tally always.
    const { plan, masters, partyGst, quick, number, clock } = await salesPlan(keys, false);
    if (!expect || expect.company !== masters.company || expect.rows !== sigOf(plan)) return { moved: true, plan: planView(plan, masters.company) };
    if (!plan.rows.length) throw new Error('Nothing to post.');
    if (!loadSettings().backupConfirmed) saveSettings({ backupConfirmed: true });
    const st = data();
    const result = await P.post(loadSettings(), masters.company, plan, { tally: clock.tally, partyGst, quick: quick === 'proven' || quickProven(masters.company), numberMasters: number === 'proven' || quickProven(masters.company, 'number') ? masters : null,
      onProgress: (i, total, label) => progress('post', i, total, label),
      onPosted: (row, r) => st.markPosted(row.key, { day: row.voucher.date, by: currentUser(), invoiceNo: row.invoice.invoiceNo, amount: row.voucher.total, lastId: r.lastId }),
    });
    progress('post', 1, 1, 'Done.');
    const last = st.lastCheck();
    if (last && Array.isArray(last.rows)) {
      const found = new Map((result.landed || []).filter((l) => l.found).map((l) => [l.key, l]));
      const refused = new Map(result.failed.map((f) => [f.key, f]));
      st.saveCheck({ company: last.company || masters.company, codes: last.codes || {}, names: last.names || {}, rows: last.rows.map((r) => {
        const row = plan.rows.find((x) => x.key === r.key);
        if (found.has(r.key)) return { ...r, status: 'inTally', reason: `In Tally as ${found.get(r.key).tallyNumber || 'a new voucher'}, posted by this app.`, voucher: row ? row.voucher : r.voucher };
        if (refused.has(r.key)) return { ...r, status: 'toCheck', reason: `Tally refused it: ${refused.get(r.key).why}`, voucher: row ? row.voucher : r.voucher };
        return r;
      }) });
    }
    const fails = st.failed();
    for (const d of result.done) delete fails[d.key];
    for (const f of result.failed) { const row = plan.rows.find((x) => x.key === f.key); fails[f.key] = { at: new Date().toISOString(), invoiceNo: f.invoiceNo, party: row ? row.voucher.party : '', amount: row ? row.voucher.total : 0, date: row ? row.voucher.date : '', why: String(f.why || '').slice(0, 500) }; }
    st.saveFailed(fails);
    const doneKeys = new Set(result.done.map((d) => d.key)), failKeys = new Map(result.failed.map((f) => [f.key, f.why]));
    st.addLog({ at: new Date().toISOString(), by: currentUser(), company: masters.company, skipped: plan.skipped.length, seconds: Math.round(clock.summary().ms / 100) / 10, stopped: result.stopped ? result.stopped.why : '',
      bills: plan.rows.map((r) => ({ invoiceNo: r.invoice.invoiceNo, code: r.invoice.code, party: r.voucher.party, date: r.voucher.date, amount: r.voucher.total,
        result: doneKeys.has(r.key) ? 'posted' : failKeys.has(r.key) ? 'refused' : result.stopped && result.stopped.key === r.key ? 'stopped' : 'notTried', why: failKeys.get(r.key) || (result.stopped && result.stopped.key === r.key ? result.stopped.why : '') || '' })) });
    return { moved: false, result, view: importView(), timing: clock.summary() };
  } finally { postingNow = false; }
});

// ---------- Excel of the import ----------
handle('import:excel', async () => {
  const v = importView();
  const out = testFile('out');
  const pick = out ? { filePath: out } : await dialog.showSaveDialog(getWindow(), { title: 'Save the sales import as Excel', defaultPath: `Sales import ${v.dates[0] || ''} to ${v.dates[v.dates.length - 1] || ''}.xlsx`, filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
  if (pick.canceled || !pick.filePath) return null;
  const label = { inTally: 'In Tally', ready: 'Ready to post', toCheck: 'To check', posted: 'Posted', unchecked: 'Not checked' };
  const SRC = { matched: 'Both files', register: 'Tax register only', warehouse: 'Warehouse only' };
  const rows = [['Status', 'Invoice date', 'Invoice No.', 'Tax register No.', 'From', 'Dealer code', 'Dealer name', 'Party ledger', 'Taxable', 'GST', 'Round off', 'Invoice total', 'Warehouse total', 'Note']];
  for (const r of v.rows) {
    const i = r.invoice, cr = r.voucher.lines.filter((l) => l.what !== 'round off').reduce((x, l) => x + l.paise, 0);
    rows.push([label[r.status] || r.status, P.dmy(i.invoiceDate), i.invoiceNo, i.register ? i.register.billNo : '', SRC[i.source] || 'Warehouse Excel', i.code, i.name, r.voucher.party, i.taxable, i.gst, Math.round(r.voucher.total - cr) / 100, r.voucher.total / 100, i.warehouse ? i.warehouse.total : '', r.reason]);
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Sales');
  fs.writeFileSync(pick.filePath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  return { saved: path.basename(pick.filePath) };
});

// opts: { dataDir, getWindow, currentUser, dialog, testFile } from main.cjs.
function setup(opts) {
  dataDir = opts.dataDir; getWindow = opts.getWindow || (() => null); currentUser = opts.currentUser || (() => '');
  dialog = opts.dialog; testFile = opts.testFile || (() => '');
}
const isPosting = () => postingNow;
module.exports = { setup, handlers, isPosting, _test: { loadSettings, saveSettings, importView: () => importView() } };
