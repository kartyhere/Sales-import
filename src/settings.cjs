'use strict';
// Sales Import settings, kept in BOH's sales-import.sqlite (key "settings"). One set of ledgers: co-dealer spare sales are
// the only kind posted here (karty, 26 Dec 2026).
const Tally = require('./tally.cjs');
const { FIELD_KEYS, DEFAULT_PREFIX, cleanPrefix, codeKey } = require('./sales.cjs');

const t = (v, max = 200) => String(v == null ? '' : v).replace(/[\u0000-\u001f"]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const pick = (v, list, fallback) => (list.includes(v) ? v : fallback);
const MAX_DEALERS = 3000, MAX_RATES = 16;
// karty, 26 Dec 2026: the narration of these sales is "Counter Sales(Spare)".
const NARRATION = 'Counter Sales(Spare)';

function cleanRates(list) {
  const out = []; const seen = new Set();
  for (const r of Array.isArray(list) ? list : []) {
    const rate = Number(String(r && r.rate).replace('%', ''));
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) continue;
    const k = String(Math.round(rate * 100) / 100);
    if (seen.has(k)) continue; seen.add(k);
    out.push({ rate: k, sales: t(r.sales), salesIgst: t(r.salesIgst), cgst: t(r.cgst), sgst: t(r.sgst), igst: t(r.igst) });
    if (out.length >= MAX_RATES) break;
  }
  return out.sort((a, b) => Number(a.rate) - Number(b.rate));
}
// Dealer code → Tally party ledger, typed in Settings or on the page (from 'set'), or found in Tally by the code in a
// ledger's name and saved for later imports (from 'found', 0.1.3, karty 28 Dec 2026). A code here comes before the
// search of Tally's ledger names; a saved 'found' ledger that is no longer in Tally is looked for again.
function cleanDealers(list) {
  const out = []; const seen = new Set();
  for (const d of Array.isArray(list) ? list : []) {
    const code = codeKey(t(d && d.code, 40)), ledger = t(d && d.ledger);
    if (!code || !ledger || seen.has(code)) continue;
    seen.add(code); out.push({ code, ledger, from: d.from === 'found' ? 'found' : 'set' });
    if (out.length >= MAX_DEALERS) break;
  }
  return out.sort((a, b) => a.code.localeCompare(b.code));
}
// Party name (from the tax register) → Tally party ledger, for bills only in the tax register, which carry no dealer code
// (0.1.7, karty 2 Jan 2027). Set on the Dealer codes page, or found in Tally by the ledger's name and saved (from 'found').
const nameKey = (v) => t(v, 120).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
function cleanParties(list) {
  const out = []; const seen = new Set();
  for (const d of Array.isArray(list) ? list : []) {
    const name = t(d && d.name, 120), k = nameKey(name), ledger = t(d && d.ledger);
    if (!k || !ledger || seen.has(k)) continue;
    seen.add(k); out.push({ name, ledger, from: d.from === 'found' ? 'found' : 'set' });
    if (out.length >= MAX_DEALERS) break;
  }
  return out.sort((a, b) => nameKey(a.name).localeCompare(nameKey(b.name)));
}
function cleanColumns(c) {
  const out = {};
  for (const k of FIELD_KEYS) out[k] = t(c && c[k], 60);
  return out;
}
function cleanSettings(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  return {
    tally: Tally.connection(i.tally || {}),
    voucherType: t(i.voucherType),
    numbering: pick(i.numbering, ['invoice', 'tally'], 'invoice'),
    narration: typeof i.narration === 'string' ? t(i.narration, 300) : NARRATION,
    prefix: cleanPrefix(i.prefix || DEFAULT_PREFIX),
    // Two sales ledgers (karty, 28 Dec 2026): one for sales within the state (CGST + SGST), another for sales to other
    // states (IGST).
    salesLedger: t(i.salesLedger), salesIgstLedger: t(i.salesIgstLedger), cgstLedger: t(i.cgstLedger), sgstLedger: t(i.sgstLedger), igstLedger: t(i.igstLedger),
    rates: cleanRates(i.rates),
    roundLedger: t(i.roundLedger),
    // 0.1.3 (karty, 28 Dec 2026): the sales amount goes to this cost centre, as in a sale entered in Tally by hand.
    // Empty: no cost centre.
    costCentre: typeof i.costCentre === 'string' ? t(i.costCentre) : 'SPARE PARTS',
    costCategory: t(i.costCategory) || 'Primary Cost Category',
    // With no round-off or total column in the file, the invoice total is rounded to whole rupees.
    roundTotal: typeof i.roundTotal === 'boolean' ? i.roundTotal : true,
    // Which tax: 'file' (the file's CGST/SGST or IGST columns; a file with one GST column posts CGST + SGST), 'local'
    // (always CGST + SGST), 'igst' (always IGST).
    taxMode: pick(i.taxMode, ['file', 'local', 'igst'], 'file'),
    homeState: /^\d{2}$/.test(String(i.homeState || '')) ? String(i.homeState) : '32', // Kerala
    columns: cleanColumns(i.columns),
    dealers: cleanDealers(i.dealers),
    parties: cleanParties(i.parties),
    // 0.1.7 (karty, 2 Jan 2027): the tax register is the original bill register; nothing posts until it is uploaded
    // after the warehouse Excel.
    needRegister: typeof i.needRegister === 'boolean' ? i.needRegister : true,
    // The GST rate the ledgers above are for (the sales, CGST, SGST and IGST ledgers). A bill at any other rate needs that
    // rate's own ledgers (Settings › Ledgers, or on the page); none are guessed (karty, 2 Jan 2027).
    defaultRate: /^\d{1,2}(\.\d{1,2})?$/.test(String(i.defaultRate == null ? '' : i.defaultRate).trim()) ? String(Number(i.defaultRate)) : '18',
    // 0.1.3 (karty, 28 Dec 2026): keep the ledger found in Tally for each new dealer code, so later checks use it straight
    // away. Each check still confirms the ledger is in Tally.
    keepFound: typeof i.keepFound === 'boolean' ? i.keepFound : true,
    backupConfirmed: i.backupConfirmed === true,
  };
}
function setDealer(s, code, ledger, from = 'set') {
  const k = codeKey(code);
  if (!k) throw new Error('No dealer code.');
  const dealers = (s.dealers || []).filter((d) => d.code !== k);
  if (t(ledger)) dealers.push({ code: k, ledger: t(ledger), from });
  return { ...s, dealers: cleanDealers(dealers) };
}
// Saves the ledgers found in Tally for codes that have none here yet ({ code: ledger }); a code already set or saved is
// left as it is unless its saved ledger was found again under another name (from 'found' only). Returns null when
// nothing changed.
function saveFound(s, found) {
  const by = new Map((s.dealers || []).map((d) => [d.code, d]));
  let changed = 0;
  for (const [code, ledger] of Object.entries(found || {})) {
    const k = codeKey(code), l = t(ledger);
    if (!k || !l) continue;
    const d = by.get(k);
    if (d && (d.from !== 'found' || d.ledger === l)) continue;
    by.set(k, { code: k, ledger: l, from: 'found' }); changed += 1;
  }
  return changed ? { ...s, dealers: cleanDealers([...by.values()]), saved: changed } : null;
}
// The ledgers for one tax rate: the rate's own row where filled, else the defaults, but only for the rate the defaults are
// for (Settings › Ledgers, 18% unless set). Any other rate takes only its own row's ledgers; an empty box stays empty, so
// the invoice waits To check for it (0.1.7, karty 2 Jan 2027: no ledger is guessed).
function ledgersForRate(s, rate) {
  const row = (s.rates || []).find((r) => Number(r.rate) === Number(rate)) || {};
  const own = Number(rate) !== Number(s.defaultRate || 18);
  const pickL = (k, d) => row[k] || (own ? '' : d);
  return { sales: pickL('sales', s.salesLedger), salesIgst: pickL('salesIgst', s.salesIgstLedger), cgst: pickL('cgst', s.cgstLedger), sgst: pickL('sgst', s.sgstLedger), igst: pickL('igst', s.igstLedger), own };
}
// One rate's ledgers set from the page (0.1.7): the row for that rate, made or filled in.
function setRate(s, input) {
  const rate = String(Number(String(input && input.rate).replace('%', '')));
  if (!Number.isFinite(Number(rate))) throw new Error('No GST rate.');
  const rates = (s.rates || []).filter((r) => Number(r.rate) !== Number(rate));
  const was = (s.rates || []).find((r) => Number(r.rate) === Number(rate)) || {};
  const row = { rate };
  for (const k of ['sales', 'salesIgst', 'cgst', 'sgst', 'igst']) row[k] = input && typeof input[k] === 'string' ? t(input[k]) : (was[k] || '');
  return { ...s, rates: cleanRates([...rates, row]) };
}
function setParty(s, name, ledger, from = 'set') {
  const k = nameKey(name);
  if (!k) throw new Error('No party name.');
  const parties = (s.parties || []).filter((d) => nameKey(d.name) !== k);
  if (t(ledger)) parties.push({ name: t(name, 120), ledger: t(ledger), from });
  return { ...s, parties: cleanParties(parties) };
}
// As saveFound, for party names ({ name: ledger }).
function saveFoundParties(s, found) {
  const by = new Map((s.parties || []).map((d) => [nameKey(d.name), d]));
  let changed = 0;
  for (const [name, ledger] of Object.entries(found || {})) {
    const k = nameKey(name), l = t(ledger);
    if (!k || !l) continue;
    const d = by.get(k);
    if (d && (d.from !== 'found' || d.ledger === l)) continue;
    by.set(k, { name: t(name, 120), ledger: l, from: 'found' }); changed += 1;
  }
  return changed ? { ...s, parties: cleanParties([...by.values()]), saved: changed } : null;
}

module.exports = { cleanSettings, cleanDealers, cleanParties, cleanColumns, cleanRates, setDealer, saveFound, setParty, saveFoundParties, setRate, ledgersForRate, nameKey, NARRATION };
