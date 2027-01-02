'use strict';
// The co-dealer spare sales of an import against Tally, the sales vouchers built from them, and posting them one at a time.
// Tally is read one date per request (the invoice dates of the import), as Purchase Import does.
// Sales Import began as a section of BOH (1.0.239) and became its own app (0.1.0, karty 28 Dec 2026). Nothing is sent to Tally
// but Export reads until post(), which the person starts from the preview.
// Voucher (karty, 26 Dec 2026): Sales, as an Accounting Invoice. Party (the co-dealer, found by its dealer code) Dr the
// invoice total, bill by bill by the invoice number; sales ledger Cr the taxable value (by GST rate); CGST + SGST, or
// IGST, Cr; round off for a difference up to ₹1. Voucher number and date: the invoice's own. Narration "Counter Sales(Spare)".
const Tally = require('./tally.cjs');
const { norm, round2 } = require('./sales.cjs');
const S = require('./settings.cjs');

const GAP_MS = 40;
const MAX_DATES = 92;
// A difference up to 51 paise goes to the round-off ledger (karty, 28 Dec 2026: never more than 51 p); more waits To check.
const ROUND_LIMIT_PAISE = 51;
const key = Tally.ledgerKey;
// GST state codes and the state names Tally uses (as Purchase Import has them).
const GST_STATES = { '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh' };
// The party's GST details for a voucher, as Tally copies them from the ledger into an entry made by hand.
function partyGstFor(ledgerGst, homeState) {
  if (!ledgerGst) return null;
  const gstin = /^[0-9A-Z]{15}$/.test(ledgerGst.gstin || '') ? ledgerGst.gstin : '';
  const state = ledgerGst.state || (gstin ? GST_STATES[gstin.slice(0, 2)] || '' : '');
  if (!gstin && !state && !ledgerGst.regType) return null;
  return { gstin, regType: ledgerGst.regType || (gstin ? 'Regular' : 'Unregistered'), state, placeOfSupply: GST_STATES[homeState] || '' };
}
const dmy = (iso) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');
const rupees = (paise) => (paise / 100).toFixed(2);

// A voucher type made under Sales (followed up to 10 levels).
function isSalesType(name, types) {
  const by = new Map((types || []).map((x) => [key(x.name), x]));
  let k = key(name);
  for (let i = 0; i < 10 && k; i += 1) {
    if (k === 'SALES') return true;
    const x = by.get(k); if (!x) return false;
    const p = key(x.parent); if (!p || p === k) return false;
    k = p;
  }
  return false;
}
const LEDGER_SETS = new WeakMap();
function ledgersOf(masters) {
  if (!masters) return null;
  let m = LEDGER_SETS.get(masters);
  if (!m) { m = new Map(masters.ledgers.map((l) => [key(l.name), l])); LEDGER_SETS.set(masters, m); }
  return m;
}
// The Tally ledgers whose name carries the dealer code on its own (as "Party name (10001TST)").
const CODE_LEDGERS = new WeakMap();
function ledgersWithCode(masters, code) {
  if (!masters || !code) return [];
  let m = CODE_LEDGERS.get(masters);
  if (!m) { m = masters.ledgers.map((l) => ({ l, up: ` ${String(l.name).toUpperCase().replace(/[^A-Z0-9]+/g, ' ')} ` })); CODE_LEDGERS.set(masters, m); }
  const want = ` ${String(code).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()} `;
  if (want.trim().length < 3) return [];
  return m.filter((x) => x.up.includes(want)).map((x) => x.l);
}
// The party ledger for a dealer code: set in Settings › Dealer codes (or on the page); else the one Tally ledger whose name
// carries the code; else Payables' invoice series with that party code (book: [{ partyCode, ledger }]).
// known: code → ledger found in Tally's names at the last check, used while Tally's ledger list has not been read again.
function partyFor(s, inv, masters, book, known = null) {
  if (!inv.code && inv.partyName) return partyByName(s, inv.partyName, masters, known);
  const set = (s.dealers || []).find((d) => d.code === inv.code);
  if (set && set.from !== 'found') return { ledger: set.ledger, from: 'set' };
  // A ledger saved from an earlier search: used as it is, unless Tally's ledger list is here and no longer has it.
  if (set) { const have = ledgersOf(masters); if (!have || have.has(key(set.ledger))) return { ledger: set.ledger, from: 'saved' }; }
  if (!masters && known && known[inv.code]) return { ledger: known[inv.code], from: 'tally' };
  const hits = ledgersWithCode(masters, inv.code);
  if (hits.length === 1) return { ledger: hits[0].name, from: 'tally' };
  if (hits.length > 1) {
    // Several ledgers carry the code: a party (debtor or creditor) ledger, if only one of them is one.
    const parties = hits.filter((l) => /SUNDRY|DEBTOR|CREDITOR|DEALER/i.test(l.group || ''));
    if (parties.length === 1) return { ledger: parties[0].name, from: 'tally' };
    return { ledger: '', from: '', many: hits.map((l) => l.name).slice(0, 5) };
  }
  const row = (book || []).find((r) => r.ledger && norm(r.partyCode) === norm(inv.code));
  if (row) return { ledger: row.ledger, from: 'boh' };
  return { ledger: '', from: '' };
}
// A bill only in the tax register has no dealer code (0.1.7, karty 2 Jan 2027): its party is the ledger set or saved for its
// Party Name (Dealer codes page), else the one Tally ledger with that name, else the one whose name starts with it (the
// register may cut a long name short). Nothing else is guessed.
function partyByName(s, name, masters, known = null) {
  const k = S.nameKey(name);
  const set = (s.parties || []).find((d) => S.nameKey(d.name) === k);
  if (set && set.from !== 'found') return { ledger: set.ledger, from: 'set', byName: true };
  if (set) { const have = ledgersOf(masters); if (!have || have.has(key(set.ledger))) return { ledger: set.ledger, from: 'saved', byName: true }; }
  const knownNames = known && known.__names;
  if (!masters && knownNames && knownNames[k]) return { ledger: knownNames[k], from: 'tally', byName: true };
  if (!masters || k.length < 3) return { ledger: '', from: '', byName: true };
  const all = masters.ledgers.map((l) => ({ l, n: S.nameKey(l.name) }));
  const same = all.filter((x) => x.n === k);
  if (same.length === 1) return { ledger: same[0].l.name, from: 'tally', byName: true };
  const starts = same.length ? [] : all.filter((x) => x.n.startsWith(`${k} `) || x.n.startsWith(k));
  const parties = starts.filter((x) => /SUNDRY|DEBTOR|CREDITOR|DEALER/i.test(x.l.group || ''));
  const pick = starts.length === 1 ? starts : parties.length === 1 ? parties : [];
  if (pick.length === 1) return { ledger: pick[0].l.name, from: 'tally', byName: true };
  const many = (same.length ? same : starts).map((x) => x.l.name).slice(0, 5);
  return many.length > 1 ? { ledger: '', from: '', many, byName: true } : { ledger: '', from: '', byName: true };
}
// The party's GST state code: from its ledger's GSTIN in Tally, else from its state name.
const STATE_CODES = Object.fromEntries(Object.entries(GST_STATES).map(([c, n]) => [key(n), c]));
function partyState(gst) {
  if (!gst) return '';
  if (/^\d{2}[0-9A-Z]{13}$/.test(gst.gstin || '')) return gst.gstin.slice(0, 2);
  return STATE_CODES[key(gst.state)] || '';
}

function narrationFor(inv, template) {
  const fill = { invoice: inv.invoiceNo, invoiceDate: dmy(inv.invoiceDate), code: inv.code, dealer: inv.name };
  return String(template == null ? S.NARRATION : template).split('|').map((part) => {
    let had = false, empty = true;
    const out = part.replace(/\{(\w+)\}/g, (all, k) => { if (!(k in fill)) return all; had = true; if (fill[k]) empty = false; return fill[k] || ''; });
    return had && empty ? '' : out.trim();
  }).filter(Boolean).join(' | ').slice(0, 500);
}

// The sales voucher for one invoice. Amounts in paise; lines are credits (a round off below zero is a debit).
// partyGst: party ledger key → { gstin, regType, state } from Tally, when read (Check and Post read it).
function buildVoucher(inv, s, masters = null, { book = [], partyGst = null, known = null } = {}) {
  const problems = []; const notes = [];
  const ledgerSet = ledgersOf(masters);
  const need = (name, what) => {
    if (!name) { problems.push(`No ${what} ledger in Settings.`); return; }
    if (ledgerSet && !ledgerSet.has(key(name))) problems.push(`The ${what} ledger "${name}" is not in Tally.`);
  };
  if (!s.voucherType) problems.push('No voucher type in Settings.');
  else if (masters && !masters.types.some((v) => key(v.name) === key(s.voucherType))) problems.push(`The voucher type "${s.voucherType}" is not in Tally.`);
  else if (masters && !isSalesType(s.voucherType, masters.types)) problems.push(`The voucher type "${s.voucherType}" is not a Sales type in Tally.`);
  const party = partyFor(s, inv, masters, book, known);
  if (!party.ledger && party.byName) problems.push(party.many ? `${party.many.length} Tally ledgers fit the party name "${inv.partyName}". Pick its party ledger.` : `No party ledger for "${inv.partyName}" (in the tax register only, with no dealer code). Type its Tally ledger.`);
  else if (!party.ledger) problems.push(party.many ? `${party.many.length} Tally ledgers carry the code ${inv.code}. Pick the party ledger for this code.` : inv.code ? `No party ledger for dealer code ${inv.code}.` : 'No party ledger (no dealer code).');
  else need(party.ledger, 'party');
  // 0.1.7 (karty, 2 Jan 2027): the tax register comes after the warehouse Excel, and a bill only in one of the two is
  // posted only after the person has looked it over (Checked on the page).
  if (inv.needsRegister) problems.push('Upload the tax register: its bills are what go to Tally.');
  if (inv.needsCheck && !inv.checked) problems.push(inv.source === 'register' ? 'Only in the tax register (no warehouse bill). Look it over, then press Checked.' : 'Not in the tax register. Look it over, then press Checked to post it from the warehouse bill.');
  for (const x of inv.problems || []) problems.push(x);
  if (inv.codes.length > 1) problems.push(`The rows of this invoice have more than one dealer code (${inv.codes.join(', ')}).`);
  if (inv.invoiceDates.length > 1) problems.push(`The rows of this invoice have more than one date (${inv.invoiceDates.map(dmy).join(', ')}).`);
  if (inv.taxable <= 0) problems.push('The taxable value is not above zero (a return?).');
  if (inv.gst === 0) notes.push('No GST in the file.');
  // Spare sales only (karty, 26 Dec 2026): labour or TCS on the invoice is not posted from here.
  if (inv.labour) problems.push(`The invoice has a labour amount or labour GST (${rupees(Tally.paise(inv.labour))}). Only spare sales are posted from here.`);
  if (inv.tcs) problems.push(`The invoice has TCS (${rupees(Tally.paise(inv.tcs))}), which is not posted from here.`);

  // Which tax: the file's own columns (an IGST amount posts as IGST, CGST and SGST as they are), or Settings' choice.
  // 0.1.6 (karty, 28 Dec 2026): the party ledger's GST details are not read from Tally, and not compared.
  const mode = s.taxMode;
  const lines = [];
  const add = (ledger, paise, what) => {
    if (!paise) return;
    need(ledger, what);
    const at = lines.find((l) => ledger && key(l.ledger) === key(ledger));
    if (at) at.paise += paise; else lines.push({ ledger, paise, what });
  };
  let taxNote = '', lacking = false;
  for (const r of inv.rates) {
    const L = S.ledgersForRate(s, r.rate);
    if (L.own && (r.taxable || r.cgst || r.sgst || r.igst || r.gstOne)) {
      const k0 = mode === 'igst' ? 'inter' : mode === 'local' ? 'local' : r.kind === 'inter' ? 'inter' : 'local';
      const tax0 = r.cgst + r.sgst + r.igst + r.gstOne;
      const want = k0 === 'inter' ? [['salesIgst', 'sales to other states'], ...(tax0 ? [['igst', 'IGST']] : [])] : [['sales', 'sales within the state'], ...(tax0 ? [['cgst', 'CGST'], ['sgst', 'SGST']] : [])];
      const lack = want.filter(([k]) => !L[k]).map(([, w]) => w);
      if (lack.length) { lacking = true; problems.push(`No ${lack.join(', ')} ledger for GST ${r.rate}% (the ledgers in Settings are for ${s.defaultRate}%). Set them under Ledgers needed, or in Settings › Ledgers.`); continue; }
    }
    const tax = Tally.paise(r.cgst) + Tally.paise(r.sgst) + Tally.paise(r.igst) + Tally.paise(r.gstOne);
    let kind = mode === 'igst' ? 'inter' : mode === 'local' ? 'local' : r.kind;
    if (kind === 'unknown') {
      kind = 'local';
      taxNote = 'One GST column in the file: posted as CGST + SGST (Settings › Ledgers, Tax: IGST only for sales to other states).';
    } else if (kind === 'none') kind = 'local';
    else if (kind !== r.kind) taxNote = kind === 'inter' ? 'Posted as IGST (Settings: IGST only).' : 'Posted as CGST + SGST (Settings: CGST + SGST only).';
    // A sale to another state (IGST) goes to its own sales ledger; one within the state to the other (karty, 28 Dec 2026).
    if (kind === 'inter') add(L.salesIgst, Tally.paise(r.taxable), `sales to other states ${r.rate}%`);
    else add(L.sales, Tally.paise(r.taxable), `sales within the state ${r.rate}%`);
    if (!tax) continue;
    if (kind === 'inter') add(L.igst, tax, `IGST ${r.rate}%`);
    else if (r.kind === 'local') { add(L.cgst, Tally.paise(r.cgst), `CGST ${r.rate / 2}%`); add(L.sgst, Tally.paise(r.sgst), `SGST ${r.rate / 2}%`); }
    else { const half = Math.round(tax / 2); add(L.cgst, half, `CGST ${r.rate / 2}%`); add(L.sgst, tax - half, `SGST ${r.rate / 2}%`); }
  }
  // 0.1.3 (karty, 28 Dec 2026): each sales line goes to the cost centre in Settings (SPARE PARTS), as a sale entered by
  // hand does, when the sales ledger has cost centres turned on in Tally (or Tally's ledgers are not read yet).
  if (s.costCentre) {
    const known = masters && Array.isArray(masters.costCentres) ? new Set(masters.costCentres.map(key)) : null;
    let used = false;
    for (const l of lines) {
      if (!/^sales /.test(l.what)) continue;
      const m = ledgerSet && ledgerSet.get(key(l.ledger));
      if (m && !m.costCentres) continue;
      l.costCentre = s.costCentre; l.costCategory = s.costCategory; used = true;
    }
    if (used && known && !known.has(key(s.costCentre))) problems.push(`The cost centre "${s.costCentre}" is not in Tally.`);
  }
  const cr = lines.reduce((x, l) => x + l.paise, 0);
  // The total: the file's invoice total where it has one; else taxable + GST + the file's round off; else rounded to whole
  // rupees when Settings says so.
  let total;
  if (inv.total !== null) total = Tally.paise(inv.total);
  else if (inv.roundOff !== null) total = cr + Tally.paise(inv.roundOff);
  else total = s.roundTotal ? Math.round(cr / 100) * 100 : cr;
  const diff = total - cr;
  if (diff && !lacking) {
    if (Math.abs(diff) <= ROUND_LIMIT_PAISE) add(s.roundLedger, diff, 'round off');
    else problems.push(`Taxable and GST add up to ${rupees(cr)}, not the invoice total ${rupees(total)}: the round off would be ${rupees(Math.abs(diff))}, more than 51 paise.`);
  }
  if (!lacking && inv.total !== null && inv.roundOff !== null && Math.abs(diff - Tally.paise(inv.roundOff)) > 1 && Math.abs(diff) <= ROUND_LIMIT_PAISE) problems.push(`The file's round off is ${rupees(Tally.paise(inv.roundOff))}, but its total less taxable and GST is ${rupees(diff)}.`);
  const partyMaster = ledgerSet && party.ledger ? ledgerSet.get(key(party.ledger)) : null;
  const voucher = {
    date: inv.invoiceDate, voucherType: s.voucherType, number: s.numbering === 'invoice' ? inv.invoiceNo : '',
    reference: inv.invoiceNo, referenceDate: inv.invoiceDate, party: party.ledger, partyFrom: party.from, code: inv.code,
    billWise: !!(partyMaster && partyMaster.billWise), billRef: inv.invoiceNo,
    narration: narrationFor(inv, s.narration), total, lines, taxNote, notes,
  };
  return { voucher, problems: [...new Set(problems)] };
}

// Tally's Accounting Invoice, as Purchase Import posts its bills (1.0.235), with the sides of a sale: the party is debited
// (ISDEEMEDPOSITIVE Yes, a negative amount), the sales and tax lines credited.
function voucherXml(v) {
  const d = Tally.isoToTally(v.date), x = Tally.xmlEscape;
  const amt = rupees(v.total);
  let out = `<VOUCHER VCHTYPE="${x(v.voucherType)}" ACTION="Create" OBJVIEW="Invoice Voucher View">`
    + `<DATE>${d}</DATE><EFFECTIVEDATE>${d}</EFFECTIVEDATE><VOUCHERTYPENAME>${x(v.voucherType)}</VOUCHERTYPENAME>`
    + (v.number ? `<VOUCHERNUMBER>${x(v.number)}</VOUCHERNUMBER>` : '')
    + `<REFERENCE>${x(v.reference)}</REFERENCE>` + (v.referenceDate ? `<REFERENCEDATE>${Tally.isoToTally(v.referenceDate)}</REFERENCEDATE>` : '')
    + `<PARTYLEDGERNAME>${x(v.party)}</PARTYLEDGERNAME><PARTYNAME>${x(v.party)}</PARTYNAME>`
    + (v.gst ? `${v.gst.gstin ? `<PARTYGSTIN>${x(v.gst.gstin)}</PARTYGSTIN>` : ''}${v.gst.regType ? `<GSTREGISTRATIONTYPE>${x(v.gst.regType)}</GSTREGISTRATIONTYPE>` : ''}${v.gst.state ? `<STATENAME>${x(v.gst.state)}</STATENAME>` : ''}<COUNTRYOFRESIDENCE>India</COUNTRYOFRESIDENCE>${v.gst.placeOfSupply ? `<PLACEOFSUPPLY>${x(v.gst.placeOfSupply)}</PLACEOFSUPPLY>` : ''}` : '')
    + `<NARRATION>${x(v.narration)}</NARRATION>`
    + '<ISINVOICE>Yes</ISINVOICE><PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW><VCHENTRYMODE>Accounting Invoice</VCHENTRYMODE>'
    + `<LEDGERENTRIES.LIST><LEDGERNAME>${x(v.party)}</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes</ISPARTYLEDGER><AMOUNT>-${amt}</AMOUNT>`
    + (v.billWise ? `<BILLALLOCATIONS.LIST><NAME>${x(v.billRef)}</NAME><BILLTYPE>New Ref</BILLTYPE><AMOUNT>-${amt}</AMOUNT></BILLALLOCATIONS.LIST>` : '')
    + '</LEDGERENTRIES.LIST>';
  for (const l of v.lines) {
    const credit = l.paise > 0;
    const a = `${credit ? '' : '-'}${rupees(Math.abs(l.paise))}`;
    const cc = l.costCentre ? `<CATEGORYALLOCATIONS.LIST><CATEGORY>${x(l.costCategory || 'Primary Cost Category')}</CATEGORY><ISDEEMEDPOSITIVE>${credit ? 'No' : 'Yes'}</ISDEEMEDPOSITIVE>`
      + `<COSTCENTREALLOCATIONS.LIST><NAME>${x(l.costCentre)}</NAME><AMOUNT>${a}</AMOUNT></COSTCENTREALLOCATIONS.LIST></CATEGORYALLOCATIONS.LIST>` : '';
    out += `<LEDGERENTRIES.LIST><LEDGERNAME>${x(l.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${credit ? 'No' : 'Yes'}</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>${a}</AMOUNT>${cc}</LEDGERENTRIES.LIST>`;
  }
  return out + '</VOUCHER>';
}
function importEnvelope(v, company) {
  return '<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA>'
    + `<REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES>${company ? `<SVCURRENTCOMPANY>${Tally.xmlEscape(company)}</SVCURRENTCOMPANY>` : ''}</STATICVARIABLES></REQUESTDESC>`
    + `<REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">${voucherXml(v)}</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
}

// ---------- already in Tally? ----------
// A voucher on the invoice date is this sale when its voucher number, reference or a bill name is the invoice number.
function findInTally(inv, vouchers, party) {
  // The tax register's number too (RS/26002001 for 16/RS/26002001, 0.1.7): a sale entered by hand may carry either.
  const nums = new Set([inv.invoiceNo, ...(inv.altNumbers || [])].map(norm).filter(Boolean));
  const hits = [];
  for (const v of vouchers || []) {
    if (v.cancelled || v.optional) continue;
    const by = nums.has(norm(v.number)) ? 'Voucher no.' : nums.has(norm(v.reference)) ? 'Reference' : v.entries.some((e) => e.bills.some((b) => nums.has(norm(b)))) ? 'Bill name' : '';
    if (!by) continue;
    const own = party ? v.entries.filter((e) => key(e.ledger) === key(party) && e.side === 'Dr') : [];
    const list = own.length ? own : v.entries.filter((e) => e.side === 'Dr');
    hits.push({ number: v.number, type: v.type, party: v.party, date: v.date, by, amount: list.reduce((x, e) => x + e.amount, 0), sameParty: !party || !v.party || key(v.party) === key(party) });
  }
  return hits;
}

// Every invoice of the import with its status: inTally, ready, toCheck, posted (by this app, not seen in Tally since),
// unchecked (Tally not read yet).
// byNumber (0.1.3): the sales Tally has under the invoices' numbers on any date near them, in place of vouchersByDate.
function checkBills({ invoices, settings, vouchersByDate = null, byNumber = null, masters = null, posted = {}, book = [], partyGst = null, known = null }) {
  const s = S.cleanSettings(settings);
  const rows = invoices.map((inv) => {
    const { voucher, problems } = buildVoucher(inv, s, masters, { book, partyGst, known });
    const vouchers = byNumber || (vouchersByDate ? (vouchersByDate[voucher.date] || null) : null);
    const hits = vouchers ? findInTally(inv, vouchers, voucher.party) : [];
    const was = posted[inv.key];
    let status = 'ready', reason = '';
    const exact = hits.find((h) => h.amount === voucher.total && h.sameParty);
    if (exact) { status = 'inTally'; reason = `In Tally as ${exact.type || 'voucher'} ${exact.number || '(no number)'} (found by ${exact.by.toLowerCase()}${exact.date && exact.date !== voucher.date ? `, dated ${dmy(exact.date)}` : ''})${was ? ', posted by this app' : ''}.`; }
    else if (hits.length) { const h = hits[0]; status = 'toCheck'; reason = `Tally has ${h.type || 'a voucher'} ${h.number || ''} with this number but ${h.sameParty ? '' : `party ${h.party} and `}amount ${rupees(h.amount)}.`.replace(/\s+/g, ' '); }
    else if (was) { status = 'toCheck'; reason = `Posted by this app on ${dmy(String(was.at || '').slice(0, 10))}, but not found in Tally ${byNumber ? 'under its number' : `on ${dmy(voucher.date)}`}. Look in Tally before posting again.`; }
    else if (problems.length) { status = 'toCheck'; reason = problems.join(' '); }
    else if (!vouchers) { status = 'unchecked'; reason = 'Check with Tally first.'; }
    else { const n = [...(inv.notes || []), inv.checked ? 'Checked.' : '', voucher.taxNote].filter(Boolean); if (n.length) reason = n.join(' '); }
    return { key: inv.key, invoice: inv, voucher, problems, status, reason };
  });
  rows.sort((x, y) => x.voucher.date.localeCompare(y.voucher.date) || x.invoice.invoiceNo.localeCompare(y.invoice.invoiceNo, 'en', { numeric: true }));
  return { rows, summary: summarize(rows) };
}
function summarize(rows) {
  const sum = (list) => ({ count: list.length, amount: round2(list.reduce((x, r) => x + r.voucher.total, 0) / 100) });
  const by = (st) => rows.filter((r) => r.status === st);
  return { all: sum(rows), inTally: sum(by('inTally')), ready: sum(by('ready')), toCheck: sum(by('toCheck')), posted: sum(by('posted')), unchecked: sum(by('unchecked')) };
}
const datesOf = (invoices) => [...new Set(invoices.map((i) => i.invoiceDate).filter(Boolean))].sort();
// Company, ledgers and voucher types, then each date's vouchers (one date per request), keeping the sales.
// Sales Import 0.1.3 (karty, 28 Dec 2026: the check took long): the quick read of a date asks Tally for its sales only,
// from Tally's own list of sales, where the full read makes Tally go through every voucher of the year for each date.
// It is used only once it has given, on a date with sales, exactly the sales of the full read for this company
// (quickStart 'proven': it has done so on this computer lately). Any difference or error, and the full read is used for
// every date of this check. Without Tally's list of voucher types nothing is left out and the quick read is not used.
const vchSig = (v) => `${v.type}|${v.number}|${v.reference}|${v.party}|${v.cancelled}|${v.entries.map((e) => `${e.ledger}:${e.side}${e.amount}:${e.bills.join('/')}`).sort().join(',')}`;
// The window of dates the read by invoice number covers: 45 days either side of the invoices' dates (a sale entered by
// hand on another date is still found), at most 400 days.
function numberWindow(dates) {
  const d = dates.filter(Boolean).sort();
  if (!d.length) return null;
  const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
  const from = shift(d[0], -45), to = shift(d[d.length - 1], 45);
  return (Date.parse(to) - Date.parse(from)) / 864e5 <= 400 ? { from, to } : null;
}
// The sales that carry these invoices' numbers, by the read by invoice number (0.1.3).
async function readByNumber(conn, invoices, masters, { tally = Tally.ask } = {}) {
  const w = numberWindow(invoices.map((i) => i.invoiceDate));
  if (!w) throw new Error('The invoices span too many days for the read by number.');
  const list = await Tally.fetchSalesByNumber(conn, invoices.flatMap((i) => [i.invoiceNo, ...(i.altNumbers || [])]), w.from, w.to, { tally });
  const typesKnown = (masters.types || []).some((x) => isSalesType(x.name, masters.types));
  return typesKnown ? list.filter((v) => isSalesType(v.type, masters.types)) : list;
}
// 0.1.3 (karty, 28 Dec 2026: the invoice number is the one thing that matters, and posting one invoice took about two
// minutes): once proven for this company (numberStart 'proven'), Tally is asked only for the sales carrying the
// invoices' numbers, a few numbers per request, in place of every date's vouchers. It is proven when, on a check whose
// date reads found invoices of the file already in Tally, the read by number found every one of those vouchers too; any
// voucher it missed (one found only by its bill name, say) or an error, and the date reads are used.
async function readTally(settings, dates, { tally = Tally.ask, onDate = () => {}, masters: known = null, quickStart = '', invoices = null, numberStart = '' } = {}) {
  const s = S.cleanSettings(settings);
  if (dates.length > MAX_DATES) throw new Error(`The invoices cover ${dates.length} dates. Import at most ${MAX_DATES} dates at a time.`);
  const masters = known || await Tally.readMasters(s.tally, { tally });
  const conn = { ...s.tally, company: masters.company };
  const typesKnown = (masters.types || []).some((x) => isSalesType(x.name, masters.types));
  const kept = (list) => (typesKnown ? list.filter((v) => isSalesType(v.type, masters.types)) : list);
  let quick = typesKnown ? (quickStart === 'proven' ? 'proven' : 'unproven') : 'off';
  // Invoice numbers the read can ask for, over a window it allows; else the date reads only, and what was proven stays.
  const canNumber = !!(invoices && invoices.length && numberWindow(invoices.map((i) => i.invoiceDate)) && invoices.every((i) => [i.invoiceNo, ...(i.altNumbers || [])].every((n) => /^[A-Za-z0-9/._-]{1,60}$/.test(String(n || '').trim()))));
  let number = typesKnown && canNumber ? (numberStart === 'proven' ? 'proven' : 'unproven') : '';
  if (number === 'proven') {
    onDate(0, 1, '', true, 'number');
    try { return { masters, vouchersByDate: null, byNumber: await readByNumber(conn, invoices, masters, { tally }), quick: '', number }; }
    catch (e) { number = 'off'; }
  }
  const vouchersByDate = {};
  for (let i = 0; i < dates.length; i += 1) {
    const day = dates[i];
    onDate(i, dates.length, day, quick === 'proven');
    if (quick === 'proven') {
      try { vouchersByDate[day] = kept(await Tally.fetchDaySales(conn, day, { tally })); continue; } catch (e) { quick = 'off'; }
    }
    const full = kept(await Tally.fetchDayVouchers(conn, day, { tally }));
    vouchersByDate[day] = full;
    if (quick === 'unproven' && full.length) {
      let fast = null;
      try { fast = kept(await Tally.fetchDaySales(conn, day, { tally })); } catch (e) { fast = null; }
      const a = full.map(vchSig).sort().join('\n'), b = fast ? fast.map(vchSig).sort().join('\n') : null;
      quick = a === b ? 'proven' : 'off';
    }
  }
  if (number === 'unproven') {
    // The vouchers the date reads matched to an invoice; the read by number must find each of them.
    const seen = new Map();
    for (const inv of invoices) for (const v of vouchersByDate[inv.invoiceDate] || []) if (findInTally(inv, [v], '').length) seen.set(vchSig(v), inv);
    if (seen.size) {
      let got = null;
      try { got = await readByNumber(conn, [...new Set(seen.values())], masters, { tally }); } catch (e) { got = null; }
      const have = new Set((got || []).map(vchSig));
      number = got && [...seen.keys()].every((k) => have.has(k)) ? 'proven' : 'off';
    }
  }
  return { masters, vouchersByDate, byNumber: null, quick, number };
}
function planFrom(check, keys) {
  const want = new Set(keys || []);
  const rows = check.rows.filter((r) => want.has(r.key) && r.status === 'ready');
  const skipped = [...want].filter((k) => !rows.some((r) => r.key === k)).map((k) => { const r = check.rows.find((x) => x.key === k); return { key: k, invoiceNo: r ? r.invoice.invoiceNo : '', why: r ? r.reason || r.status : 'No longer in the import.' }; });
  return { dates: [...new Set(rows.map((r) => r.voucher.date))], rows, skipped, total: rows.reduce((x, r) => x + r.voucher.total, 0) };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// One voucher per request. A sale Tally refuses is set aside with Tally's reason and the rest still go in; posting stops
// only when Tally cannot be reached. Then each date is read back to see which landed.
async function post(settings, company, plan, { tally = Tally.ask, send = Tally.postXml, onProgress = () => {}, onPosted = () => {}, gap = GAP_MS, partyGst = null, quick = false, numberMasters = null } = {}) {
  const s = S.cleanSettings(settings);
  const conn = { ...s.tally, company };
  const done = [], failed = []; let stopped = null;
  for (let i = 0; i < plan.rows.length; i += 1) {
    const row = plan.rows[i];
    if (i) await wait(gap);
    onProgress(i, plan.rows.length, `${dmy(row.voucher.date)} · ${row.invoice.invoiceNo}`);
    let r;
    try { r = await send(conn, importEnvelope(row.voucher, company)); }
    catch (e) { stopped = { key: row.key, invoiceNo: row.invoice.invoiceNo, why: e.message }; break; }
    if (r.created !== 1 || r.errors) {
      failed.push({ key: row.key, invoiceNo: row.invoice.invoiceNo, why: r.messages.join(' ') || `Tally created ${r.created} voucher(s) with ${r.errors} error(s).` });
      if (r.created >= 1) { done.push({ key: row.key, invoiceNo: row.invoice.invoiceNo, total: row.voucher.total, lastId: r.lastId, withError: true }); onPosted(row, r); }
      continue;
    }
    done.push({ key: row.key, invoiceNo: row.invoice.invoiceNo, total: row.voucher.total, lastId: r.lastId });
    onPosted(row, r);
  }
  onProgress(plan.rows.length, plan.rows.length, 'Reading the dates back from Tally…');
  let landed = null;
  try {
    const rowsDone = done.map((x) => plan.rows.find((r) => r.key === x.key));
    // 0.1.3: by invoice number when that read is proven for this company (masters given), else each date's sales.
    let back = null;
    if (numberMasters && rowsDone.length) { try { back = await readByNumber(conn, rowsDone.map((r) => r.invoice), numberMasters, { tally }); } catch (e) { back = null; } }
    const byDate = {};
    if (!back) for (const d of [...new Set(rowsDone.map((r) => r.voucher.date))]) byDate[d] = quick ? await Tally.fetchDaySales(conn, d, { tally }) : await Tally.fetchDayVouchers(conn, d, { tally });
    landed = done.map((d) => { const row = plan.rows.find((x) => x.key === d.key); const h = findInTally(row.invoice, back || byDate[row.voucher.date], row.voucher.party).find((x) => x.amount === d.total); return { ...d, found: !!h, tallyNumber: h ? h.number : '' }; });
  } catch (e) { landed = null; }
  const tried = new Set([...done.map((d) => d.key), ...failed.map((f) => f.key), ...(stopped ? [stopped.key] : [])]);
  return { done, failed, stopped, landed, notTried: plan.rows.filter((r) => !tried.has(r.key)).map((r) => r.invoice.invoiceNo) };
}

module.exports = { GST_STATES, partyGstFor, isSalesType, partyFor, partyByName, partyState, ledgersWithCode, narrationFor, buildVoucher, voucherXml, importEnvelope, findInTally, checkBills, summarize, datesOf, readTally, readByNumber, numberWindow, planFrom, post, dmy, rupees, MAX_DATES };
