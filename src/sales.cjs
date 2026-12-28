'use strict';
// Sales Import (BOH 1.0.239, karty 26 Dec 2026): the co-dealer spare sales Excel. Only co-dealer spare sales come in here,
// never Maruti or accessories: an invoice number starting with 16/RS (Settings › Posting, "Invoice numbers start with").
// Each row carries the dealer code of the co-dealer it was sold to, the invoice number and date, the taxable value, the GST
// (CGST and SGST, or IGST, or one GST column) and, where the file has them, the round off and the invoice total. A file can
// have one row per invoice or one row per item: rows with the same invoice number are added up.
// The headings are found by their usual names (below); each can be set in Settings › Columns when the file calls it
// something else. No Electron and no Excel library here: the caller hands in the sheets as rows of cells.
const text = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const squash = (v) => text(v).toLowerCase().replace(/[^a-z0-9%]/g, '');
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const norm = (v) => text(v).toUpperCase().replace(/[^A-Z0-9]/g, '');

// The usual names of each heading, written as squash() leaves them (lower case, letters, digits and % only).
const FIELDS = Object.freeze({
  dealerCode: { label: 'Dealer code', names: ['partycode', 'dealercode', 'codealercode', 'dealercd', 'dlrcode', 'dealerno', 'dealer', 'codealer', 'customercode', 'custcode', 'buyercode', 'sellingparent', 'code'] },
  dealerName: { label: 'Dealer name', names: ['name', 'dealername', 'codealername', 'partyname', 'customername', 'custname', 'buyername'] },
  invoiceNo: { label: 'Invoice No.', names: ['billnumberrefnumber', 'billnumber', 'billno', 'invoiceno', 'invoicenumber', 'invno', 'saleinvoiceno', 'salesinvoiceno', 'documentno', 'docno', 'invoice'] },
  invoiceDate: { label: 'Invoice date', names: ['billdate', 'invoicedate', 'invdate', 'documentdate', 'docdate', 'date'] },
  // The taxable value: its own column, or (as karty's DMS counter sale report, 28 Dec 2026) Part Amount less Discount Amount.
  taxable: { label: 'Taxable', names: ['taxable', 'taxablevalue', 'taxableamt', 'taxableamount', 'assessablevalue', 'basicamount', 'basicvalue'] },
  partAmount: { label: 'Part amount', names: ['partamount', 'partamt', 'partsamount', 'partvalue', 'grossamount', 'amount'] },
  discount: { label: 'Discount', names: ['discountamount', 'discountamt', 'discount', 'partdiscount', 'disc'] },
  rate: { label: 'GST %', names: ['gst%', 'gstrate', 'taxrate', 'tax%', 'rate%', 'gstpercentage'] },
  cgstRate: { label: 'CGST %', names: ['cgs%', 'cgst%', 'cgstrate'] },
  cgst: { label: 'CGST', names: ['cgsamt', 'cgst', 'cgstamt', 'cgstamount', 'cgstvalue'] },
  sgstRate: { label: 'SGST %', names: ['sgs%', 'sgst%', 'sgstrate', 'utgst%'] },
  sgst: { label: 'SGST', names: ['sgsamt', 'sgst', 'sgstamt', 'sgstamount', 'sgstvalue', 'utgst', 'utgstamt', 'sgstutgst'] },
  igstRate: { label: 'IGST %', names: ['igs%', 'igst%', 'igstrate'] },
  igst: { label: 'IGST', names: ['igsamt', 'igst', 'igstamt', 'igstamount', 'igstvalue'] },
  gst: { label: 'GST (one column)', names: ['gst', 'gstamt', 'gstamount', 'gstvalue', 'taxamt', 'taxamount', 'totaltax', 'totalgst', 'tax'] },
  // Labour and TCS: spare sales carry none. A row with either is read, and its invoice waits To check.
  labAmount: { label: 'Labour amount', names: ['labamount', 'labouramount', 'laboramount', 'labamt', 'labour'] },
  labTax: { label: 'Labour GST (CGST, SGST and IGST after the labour amount)', names: ['cgsamt', 'sgsamt', 'igsamt'], more: true },
  tcs: { label: 'TCS', names: ['tcsamt', 'tcsamount', 'tcs'] },
  roundOff: { label: 'Round off', names: ['roundoffamount', 'roundoff', 'roundoffamt', 'rounding', 'roundingoff', 'roundedoff', 'round'] },
  total: { label: 'Invoice total', names: ['netbillamount', 'invoiceamt', 'invoiceamount', 'invoicevalue', 'invoicetotal', 'invamt', 'totalamount', 'total', 'nettotal', 'netamount', 'billamount', 'grandtotal'] },
});
const FIELD_KEYS = Object.keys(FIELDS);
// Needed: these, and the taxable value (its own column or Part Amount).
const NEEDED = ['dealerCode', 'invoiceNo', 'invoiceDate'];
const hasTaxable = (found) => found.taxable !== undefined || found.partAmount !== undefined;
const DEFAULT_PREFIX = '16/RS';

// ---------- cell values ----------
function isoDate(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000).toISOString().slice(0, 10);
  const t = text(v);
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:\s.*)?$/.exec(t);
  if (m) {
    const y = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
    const d = new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[1])));
    return d.getUTCDate() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 ? d.toISOString().slice(0, 10) : '';
  }
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[- ]([A-Za-z]{3})[A-Za-z]*[- ,]+(\d{2}|\d{4})$/.exec(t);
  if (m) {
    const mo = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase());
    const y = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
    if (mo >= 0) { const d = new Date(Date.UTC(y, mo, Number(m[1]))); if (d.getUTCDate() === Number(m[1])) return d.toISOString().slice(0, 10); }
  }
  return '';
}
function amount(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  const t = text(v).replace(/[₹,\s]/g, '').replace(/^\((.*)\)$/, '-$1').replace(/^(-?[\d.]+)-$/, '-$1');
  if (!t || t === '-') return NaN;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}
const optional = (v) => { const n = amount(v); return Number.isFinite(n) ? n : 0; };
const pct = (v) => { const n = amount(String(v == null ? '' : v).replace('%', '')); return Number.isFinite(n) ? n : 0; };

// ---------- invoice numbers ----------
const cleanPrefix = (p) => text(p).toUpperCase().replace(/\s+/g, '').replace(/\/+$/, '') || DEFAULT_PREFIX;
// 16/RS/26000123 starts with 16/RS; 116/RS/… and 16/RSX/… do not.
function hasPrefix(invoiceNo, prefix = DEFAULT_PREFIX) {
  const no = text(invoiceNo).toUpperCase().replace(/\s+/g, ''), p = cleanPrefix(prefix);
  return no.startsWith(p) && (no.length === p.length || /[^A-Z0-9]/.test(no[p.length]));
}
const codeKey = (v) => text(v).toUpperCase().replace(/\s+/g, '');

// ---------- the period of the report ----------
// As Purchase Import does (karty, 28 Dec 2026: "like in purchase, find the date which will be there in the excel"): the
// period the report was taken for, from the rows above the table, e.g. "Bill Date From 01-12-2026 To 31-12-2026". The
// earliest and latest dates written there; null when fewer than two. A bill dated outside it waits To check.
const DATE_IN_TEXT = /\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}[- ][A-Za-z]{3,9}[- ,]+\d{2,4}|\d{4}-\d{2}-\d{2})\b/g;
function periodFrom(rows) {
  const found = [];
  for (const row of rows || []) for (const cell of row || []) {
    if (cell instanceof Date) { const d = isoDate(cell); if (d) found.push(d); continue; }
    if (typeof cell === 'number') continue; // a number above the table is not taken as a date
    for (const m of text(cell).matchAll(DATE_IN_TEXT)) { const d = isoDate(m[1]); if (d) found.push(d); }
  }
  if (found.length < 2) return null;
  found.sort();
  return { from: found[0], to: found[found.length - 1] };
}

// ---------- the sheet ----------
// The heading row: the first row with every needed heading. columns: { field: heading text } from Settings; a heading set
// there is the only name looked for that field.
function namesFor(columns) {
  const out = {};
  for (const k of FIELD_KEYS) { const typed = squash(columns && columns[k]); out[k] = typed ? [typed] : FIELDS[k].names; }
  return out;
}
function headingAt(row, names) {
  const cells = (row || []).map(squash);
  const found = {}; const used = new Set();
  for (const k of FIELD_KEYS) {
    if (FIELDS[k].more) continue;
    for (const n of names[k]) {
      const at = cells.findIndex((c, i) => c && c === n && !used.has(i));
      if (at >= 0) { found[k] = at; used.add(at); break; }
    }
  }
  // Labour GST: the CGST, SGST and IGST amount columns after the labour amount (the report repeats their headings).
  if (found.labAmount !== undefined) {
    const at = []; cells.forEach((c, i) => { if (i > found.labAmount && !used.has(i) && names.labTax.includes(c)) at.push(i); });
    if (at.length) found.labTax = at;
  }
  return found;
}
// Rate snapped to the GST rates in use when worked out from the amounts.
function rateFrom(tax, taxable) {
  if (!tax || !taxable) return 0;
  const r = (tax / taxable) * 100;
  const known = [0.1, 0.25, 1, 1.5, 3, 5, 6, 12, 18, 28, 40];
  const near = known.find((k) => Math.abs(k - r) < 0.15);
  return near !== undefined ? near : round2(r);
}
function readSheet(aoa, { columns = {}, prefix = DEFAULT_PREFIX } = {}) {
  const names = namesFor(columns);
  let cols = null; let best = {}; let bestRow = [];
  const lines = [], skipped = [], others = [];
  // The file is often a PDF forced into Excel (karty, 28 Dec 2026): the heading comes again after each page break, perhaps
  // with its columns moved; blank rows and page text (titles, page numbers) sit between the bills; and a row's cells can be
  // shifted. So every row under a heading is looked at: a heading row again takes the columns afresh; a row with nothing
  // in it is passed over; a row with words or figures but no bill number is listed under Lines left out; and a row whose
  // bill number is in another column, or that lacks its date, code or amounts, still makes its bill, which then waits To
  // check. A bill whose rows don't add up to its Net Bill Amount waits To check too, so a part row lost in the conversion
  // can't post a short bill.
  let headings = 0, blank = 0, period = null;
  const billIn = (v) => text(v).split(/\s+/).find((w) => hasPrefix(w, prefix)) || '';
  (aoa || []).forEach((row, i) => {
    const found = headingAt(row, names);
    if (NEEDED.every((k) => found[k] !== undefined) && hasTaxable(found)) { if (cols) headings += 1; else period = periodFrom(aoa.slice(0, i)); cols = found; return; }
    if (!cols) {
      if (Object.keys(found).length > Object.keys(best).length || (!bestRow.length && (row || []).filter((c) => text(c)).length >= 3)) { best = found; bestRow = row || []; }
      return;
    }
    const filled = (row || []).filter((v) => text(v));
    if (!filled.length) { blank += 1; return; }
    const get = (k) => (cols[k] === undefined ? '' : row[cols[k]]);
    const has = (k) => cols[k] !== undefined;
    const cell = text(get('invoiceNo'));
    // The bill number: the bill column's own text, or the 16/RS word in it when the cell holds more.
    let invoiceNo = hasPrefix(cell, prefix) ? cell.split(/\s+/)[0] : billIn(cell);
    const problems = [];
    if (!invoiceNo) {
      // Shifted cells: a 16/RS number in another column still makes its bill, to be looked at.
      const elsewhere = (row || []).map(billIn).find(Boolean);
      if (elsewhere) { invoiceNo = elsewhere; problems.push(`Excel row ${i + 1}: the bill number is not in the bill number column; the row's cells may be shifted.`); }
    }
    invoiceNo = invoiceNo.slice(0, 60);
    if (!invoiceNo) {
      if (cell) { others.push({ row: i + 1, invoiceNo: cell.slice(0, 60) }); return; } // Maruti, accessories or another series
      const figures = filled.filter((v) => Number.isFinite(amount(v))).length;
      skipped.push({ row: i + 1, invoiceNo: '', why: figures ? `No bill number; the row has ${figures} figure${figures === 1 ? '' : 's'}: ${filled.map(text).join(' | ').slice(0, 120)}` : `No bill number (page text): ${filled.map(text).join(' | ').slice(0, 120)}` });
      return;
    }
    // Each entry carries its own bill date (karty, 28 Dec 2026). When the Bill Date cell is empty or unreadable (cells shifted
    // in the conversion), the one date written elsewhere on the row is taken; figures are never read as dates there.
    let invoiceDate = isoDate(get('invoiceDate'));
    if (!invoiceDate) {
      const seen = [...new Set((row || []).filter((v) => v instanceof Date || (typeof v === 'string' && /[/.-]/.test(v))).map((v) => (v instanceof Date ? isoDate(v) : isoDate(text(v).split(/\s+/).find((w) => isoDate(w)) || ''))).filter(Boolean))];
      if (seen.length === 1) invoiceDate = seen[0];
      else if (seen.length > 1) problems.push(`Excel row ${i + 1}: no date in the Bill Date column, and the row has more than one date (${seen.join(', ')}).`);
    }
    const code = codeKey(get('dealerCode')).slice(0, 40);
    // Taxable: its own column; else Part Amount less Discount Amount.
    let taxable = has('taxable') ? amount(get('taxable')) : amount(get('partAmount')) - (has('discount') ? optional(get('discount')) : 0);
    if (!Number.isFinite(taxable)) { problems.push(`Excel row ${i + 1}: no taxable amount (${has('taxable') ? 'Taxable' : 'Part Amount'} is empty or not a number).`); taxable = 0; }
    const cg = round2(optional(get('cgst'))), sg = round2(optional(get('sgst'))), ig = round2(optional(get('igst')));
    const one = has('gst') && !cg && !sg && !ig ? round2(optional(get('gst'))) : 0;
    const rate = has('rate') ? pct(get('rate')) : (has('igstRate') && pct(get('igstRate')) && ig ? pct(get('igstRate')) : (has('cgstRate') ? pct(get('cgstRate')) : 0) + (has('sgstRate') ? pct(get('sgstRate')) : 0));
    const labour = round2((has('labAmount') ? optional(get('labAmount')) : 0) + (cols.labTax || []).reduce((t, at) => t + optional(row[at]), 0));
    // The GST checked against the taxable value (karty, 28 Dec 2026): each tax amount in the file must be its rate on the
    // row's taxable (Part Amount less Discount), within 10 paise for rounding. The rate is the file's own % column; with
    // none, 18% (IGST 18%, or CGST 9% + SGST 9%). An IGST amount means a sale to another state; else CGST + SGST.
    if (Number.isFinite(taxable) && taxable) {
      const pctOf = (k, fallback) => { const v = has(k) ? pct(get(k)) : 0; return v > 0 ? v : fallback; };
      const want = (r) => Math.round(taxable * r) / 100;
      const off = (label, inFile, r) => { const w = want(r); if (Math.abs(w - inFile) > 0.1) problems.push(`Excel row ${i + 1}: ${label} is ${inFile.toFixed(2)} in the file, but ${r}% of the taxable ${round2(taxable).toFixed(2)} is ${w.toFixed(2)}.`); };
      if (ig) { off('IGST', ig, pctOf('igstRate', 18)); if (cg || sg) problems.push(`Excel row ${i + 1}: the row has both IGST and CGST/SGST.`); }
      else if (cg || sg) { off('CGST', cg, pctOf('cgstRate', 9)); off('SGST', sg, pctOf('sgstRate', 9)); }
      else if (!one && (has('cgst') || has('igst'))) problems.push(`Excel row ${i + 1}: no GST on a taxable of ${round2(taxable).toFixed(2)}.`);
    }
    lines.push({
      row: i + 1, code, name: text(get('dealerName')).slice(0, 120), invoiceNo, invoiceDate, taxable: round2(taxable),
      cgst: cg, sgst: sg, igst: ig, gstOne: one, rate: round2(rate), fullRate: !has('rate') && (has('cgstRate') || has('igstRate')),
      labour, tcs: has('tcs') ? round2(optional(get('tcs'))) : 0,
      roundOff: has('roundOff') ? round2(optional(get('roundOff'))) : null, total: has('total') && Number.isFinite(amount(get('total'))) ? round2(amount(get('total'))) : null,
      problems,
    });
  });
  const missing = cols ? [] : [...NEEDED.filter((k) => best[k] === undefined).map((k) => FIELDS[k].label), ...(hasTaxable(best) ? [] : ['Taxable (or Part Amount)'])];
  const headingsSeen = cols ? [] : bestRow.map(text).filter(Boolean).slice(0, 30);
  return { found: !!cols, period, lines, skipped, others, missing, headings: headingsSeen, repeatedHeadings: headings, blankRows: blank, columns: cols ? Object.fromEntries(Object.entries(cols).map(([k, at]) => [k, Array.isArray(at) ? at.map((x) => x + 1).join(', ') : at + 1])) : {} };
}
// The workbook's sheets [{ name, aoa }]: the sheet with the most 16/RS lines is read; the others are reported.
function readBook(sheets, opts = {}) {
  const tried = (sheets || []).map((s) => ({ name: s.name, r: readSheet(s.aoa, opts) }));
  const usable = tried.filter((t) => t.r.found);
  if (!usable.length) {
    const near = tried.slice().sort((a, b) => a.r.missing.length - b.r.missing.length)[0];
    const miss = near ? near.r.missing : [...NEEDED.map((k) => FIELDS[k].label), 'Taxable (or Part Amount)'];
    const seen = near && near.r.headings.length ? ` Headings seen: ${near.r.headings.join(', ')}.` : '';
    throw new Error(`No sales lines found. The file needs the headings ${NEEDED.map((k) => FIELDS[k].label).join(', ')} and Taxable (or Part Amount) on one row (missing: ${miss.join(', ')}). If the file names them differently, type its names in Settings › Columns and upload again.${seen}`);
  }
  const best = usable.reduce((a, b) => (b.r.lines.length > a.r.lines.length ? b : a));
  return { sheet: best.name, period: best.r.period, lines: best.r.lines, skipped: best.r.skipped, others: best.r.others, columns: best.r.columns, repeatedHeadings: best.r.repeatedHeadings, blankRows: best.r.blankRows, otherSheets: tried.filter((t) => t !== best).map((t) => ({ name: t.name, lines: t.r.lines.length })) };
}

// ---------- lines → invoices ----------
// The invoice total and the round off: a file with one row per item may repeat them on every row of the invoice; when
// every row has the same figure it is taken once, otherwise the rows are added up.
function onceOrSum(values) {
  const v = values.filter((x) => x !== null);
  if (!v.length) return null;
  if (v.length > 1 && v.every((x) => x === v[0]) && v[0] !== 0) return { value: v[0], repeated: true };
  return { value: round2(v.reduce((t, x) => t + x, 0)), repeated: false };
}
// period: the report's period (readBook), when its heading has one.
function invoicesFrom(lines, period = null) {
  const groups = new Map();
  for (const l of lines) {
    const k = norm(l.invoiceNo);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  }
  const out = [];
  for (const [key, ls] of groups) {
    const f = ls[0];
    const sum = (k) => round2(ls.reduce((t, l) => t + l[k], 0));
    const byRate = new Map();
    for (const l of ls) {
      const kind = l.igst ? 'inter' : (l.cgst || l.sgst) ? 'local' : l.gstOne ? 'unknown' : 'none';
      const tax = l.cgst + l.sgst + l.igst + l.gstOne;
      const rate = l.rate > 0 ? round2(!l.fullRate && kind === 'local' && l.rate < 15 && rateFrom(tax, l.taxable) === round2(l.rate * 2) ? l.rate * 2 : l.rate) : rateFrom(tax, l.taxable);
      const rk = `${kind}|${rate}`;
      const r = byRate.get(rk) || { kind, rate, taxable: 0, cgst: 0, sgst: 0, igst: 0, gstOne: 0 };
      r.taxable = round2(r.taxable + l.taxable); r.cgst = round2(r.cgst + l.cgst); r.sgst = round2(r.sgst + l.sgst); r.igst = round2(r.igst + l.igst); r.gstOne = round2(r.gstOne + l.gstOne);
      byRate.set(rk, r);
    }
    const total = onceOrSum(ls.map((l) => l.total)), roundOff = onceOrSum(ls.map((l) => l.roundOff));
    // A row without its date or dealer code (a page break, shifted cells) takes them from the bill's other rows.
    const codes = [...new Set(ls.map((l) => l.code).filter(Boolean))], dates = [...new Set(ls.map((l) => l.invoiceDate).filter(Boolean))].sort();
    const problems = [...new Set(ls.flatMap((l) => l.problems || []))];
    if (!dates.length) problems.push('No bill date on any of its rows.');
    if (period && dates.some((d) => d < period.from || d > period.to)) problems.push(`Dated ${dates.map((d) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`).join(', ')}, outside the report's period (${period.from.slice(8, 10)}-${period.from.slice(5, 7)}-${period.from.slice(0, 4)} to ${period.to.slice(8, 10)}-${period.to.slice(5, 7)}-${period.to.slice(0, 4)}).`);
    if (!codes.length) problems.push('No dealer code on any of its rows.');
    const gst = round2(sum('cgst') + sum('sgst') + sum('igst') + sum('gstOne'));
    out.push({
      key, invoiceNo: f.invoiceNo, invoiceDate: dates[0] || '', invoiceDates: dates, code: codes[0] || '', codes, problems, name: (ls.find((l) => l.name) || {}).name || '',
      taxable: sum('taxable'), cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst'), gstOne: sum('gstOne'), gst,
      roundOff: roundOff ? roundOff.value : null, total: total ? total.value : null,
      rates: [...byRate.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.rate - b.rate),
      labour: sum('labour'), tcs: sum('tcs'),
      lineCount: ls.length, rows: ls.map((l) => l.row),
    });
  }
  return out.sort((a, b) => (a.invoiceDate || '9').localeCompare(b.invoiceDate || '9') || a.invoiceNo.localeCompare(b.invoiceNo, 'en', { numeric: true }));
}

module.exports = { periodFrom, FIELDS, FIELD_KEYS, NEEDED, hasTaxable, DEFAULT_PREFIX, readSheet, readBook, invoicesFrom, hasPrefix, cleanPrefix, codeKey, isoDate, amount, rateFrom, text, norm, round2, squash };
