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
// Dealer code → Tally party ledger, typed in Settings or on the page. A code set here comes before the code found in a
// Tally ledger's name.
function cleanDealers(list) {
  const out = []; const seen = new Set();
  for (const d of Array.isArray(list) ? list : []) {
    const code = codeKey(t(d && d.code, 40)), ledger = t(d && d.ledger);
    if (!code || !ledger || seen.has(code)) continue;
    seen.add(code); out.push({ code, ledger });
    if (out.length >= MAX_DEALERS) break;
  }
  return out.sort((a, b) => a.code.localeCompare(b.code));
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
    // With no round-off or total column in the file, the invoice total is rounded to whole rupees.
    roundTotal: typeof i.roundTotal === 'boolean' ? i.roundTotal : true,
    // Which tax: 'file' (the file's CGST/SGST or IGST columns; a file with one GST column goes by the party ledger's state
    // in Tally), 'local' (always CGST + SGST), 'igst' (always IGST).
    taxMode: pick(i.taxMode, ['file', 'local', 'igst'], 'file'),
    homeState: /^\d{2}$/.test(String(i.homeState || '')) ? String(i.homeState) : '32', // Kerala
    sendPartyGst: typeof i.sendPartyGst === 'boolean' ? i.sendPartyGst : true,
    columns: cleanColumns(i.columns),
    dealers: cleanDealers(i.dealers),
    backupConfirmed: i.backupConfirmed === true,
  };
}
function setDealer(s, code, ledger) {
  const k = codeKey(code);
  if (!k) throw new Error('No dealer code.');
  const dealers = (s.dealers || []).filter((d) => d.code !== k);
  if (t(ledger)) dealers.push({ code: k, ledger: t(ledger) });
  return { ...s, dealers: cleanDealers(dealers) };
}
// The ledgers for one tax rate: the rate's own row where filled, else the defaults.
function ledgersForRate(s, rate) {
  const row = (s.rates || []).find((r) => Number(r.rate) === Number(rate)) || {};
  return { sales: row.sales || s.salesLedger, salesIgst: row.salesIgst || s.salesIgstLedger, cgst: row.cgst || s.cgstLedger, sgst: row.sgst || s.sgstLedger, igst: row.igst || s.igstLedger };
}

module.exports = { cleanSettings, cleanDealers, cleanColumns, cleanRates, setDealer, ledgersForRate, NARRATION };
