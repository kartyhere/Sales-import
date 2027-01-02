'use strict';
// The tax register (0.1.7, karty 2 Jan 2027): DMS's COUNTER SALES TAX REGISTER, uploaded after the warehouse Excel. It is
// the original bill register; the warehouse Excel is only a reference. Its bills are matched to the warehouse bills by
// number without the warehouse's code prefix (warehouse 16/RS/26002001 = tax register RS/26002001), and its own figures
// (taxable, discount, CGST, SGST or IGST at each rate, total) are what goes to Tally. A bill only in the tax register goes
// to Tally too, once the person has looked it over; a bill only in the warehouse Excel waits for the same look.
// The layout, from karty's screenshots: title rows (company, COUNTER SALES TAX REGISTER, From:26-DEC-26 To:31-DEC-26,
// Bill Type:Credit, Service Category), then the heading row Srl., Bill Type, Bill Number, Bill Date, Party Name, Taxable
// Part Basic, Taxable Part Discount, CGST @ 9%, SGST @ 9%, Rounded Off Amount, Total Bill Amount, the bills, and a Total:
// row. Headings are read by name; each tax column carries its rate ("CGST @ 14%", "IGST @ 18%"), so other rates add
// columns. The register has no dealer code: a matched bill takes the warehouse bill's code; a bill only in the register
// finds its party by the Party Name. No Electron and no Excel library here: the caller hands in the sheets as rows.
const X = require('./sales.cjs');
const { text, squash, amount, isoDate, norm, round2, hasPrefix } = X;

const COLS = Object.freeze({
  billNo: ['billnumber', 'billno', 'invoicenumber', 'invoiceno'],
  billDate: ['billdate', 'invoicedate', 'date'],
  party: ['partyname', 'customername', 'dealername', 'name'],
  billType: ['billtype'],
  basic: ['taxablepartbasic', 'taxablebasic', 'partbasic'],
  discount: ['taxablepartdiscount', 'partdiscount', 'discountamount', 'discount'],
  taxable: ['totaltaxableamount', 'taxableamount', 'taxablevalue'],
  roundOff: ['roundedoffamount', 'roundoffamount', 'roundoff', 'roundedoff'],
  total: ['totalbillamount', 'billamount', 'totalamount'],
  srl: ['srl', 'srlno', 'slno', 'srno', 'serialno'],
});
// "CGST @ 9%", "SGST@9 %", "UTGST @ 9%", "IGST @ 18%".
const TAX_HEAD = /^(CGST|SGST|UTGST|IGST)\s*@\s*([\d.]+)\s*%?$/i;
const NEEDED = ['billNo', 'billDate', 'total'];
const CHECK_PAISE = 10; // a tax amount may be this far from its rate on the taxable (rounding)

function headingAt(row) {
  const cells = (row || []).map(squash), raw = (row || []).map(text);
  const found = {}, used = new Set(), taxes = [];
  for (const [k, names] of Object.entries(COLS)) {
    for (const n of names) { const at = cells.findIndex((c, i) => c === n && !used.has(i)); if (at >= 0) { found[k] = at; used.add(at); break; } }
  }
  raw.forEach((c, i) => { const m = TAX_HEAD.exec(c); if (m && !used.has(i)) { used.add(i); taxes.push({ at: i, kind: m[1].toUpperCase() === 'UTGST' ? 'SGST' : m[1].toUpperCase(), rate: Number(m[2]) }); } });
  // Any other heading: its figures are not posted, so a bill with one there waits To check (labour, TCS, cess…).
  const others = raw.map((c, i) => ({ at: i, name: c })).filter((x) => x.name && !used.has(x.at));
  // A tax column with its rate ("CGST @ 9%") is needed too, so the warehouse Excel is never read as the register.
  const ok = NEEDED.every((k) => found[k] !== undefined) && (found.basic !== undefined || found.taxable !== undefined) && taxes.length > 0;
  return { ok, found, taxes, others };
}

// The series part of Settings' prefix: "16/RS" → code "16/", series "RS" (the register's numbers carry no code).
function seriesOf(prefix) {
  const p = X.cleanPrefix(prefix);
  const m = /^(\d+\s*\/)(.*)$/.exec(p);
  return m ? { code: m[1].replace(/\s+/g, ''), series: m[2] || '' } : { code: '', series: p };
}
// A warehouse number without its code: 16/RS/26002001 → RS/26002001.
const withoutCode = (no) => text(no).replace(/^\d+\s*\/\s*/, '');
const matchKey = (no) => norm(withoutCode(no));

function readSheet(aoa, { prefix = X.DEFAULT_PREFIX } = {}) {
  const { series } = seriesOf(prefix);
  let head = null, headings = 0, blank = 0, period = null, bestSeen = [];
  const rows = [], skipped = [], others = [], warnings = [];
  // 0.1.7 (karty, 2 Jan 2027): the register is a PDF forced into Excel, with other lines between the bills. Only a row with
  // a serial number in Srl. is a bill; every other row is left out and not added up. Each part of the register, up to its
  // Total row, is then checked: its serial numbers run without a gap or a repeat, and its bills add up to its Total row.
  let part = null;
  const newPart = (i) => ({ from: i + 1, serials: [], sums: {}, bills: 0 });
  const all = { sums: {}, bills: 0 };
  const add = (key, v) => { if (Number.isFinite(v)) { part.sums[key] = round2((part.sums[key] || 0) + v); all.sums[key] = round2((all.sums[key] || 0) + v); } };
  const columnsOf = () => [['basic', 'Taxable Part Basic'], ['discount', 'Taxable Part Discount'], ['taxable', 'Taxable'], ['roundOff', 'Rounded Off Amount'], ['total', 'Total Bill Amount']].filter(([k]) => head.found[k] !== undefined).map(([k, label]) => ({ key: k, at: head.found[k], label })).concat(head.taxes.map((t) => ({ key: `tax${t.at}`, at: t.at, label: `${t.kind} @ ${t.rate}%` })));
  function closePart(totalRow, i) {
    if (!part || (!part.serials.length && !totalRow)) { part = null; return; }
    // A Total row with no bills above it since the last Total row: the grand total of the whole file (karty: the total at
    // the bottom of the file), checked against every bill read.
    const grand = totalRow && !part.bills && all.bills > 0;
    const sums = grand ? all.sums : part.sums, count = grand ? all.bills : part.bills;
    const where = grand ? 'The file\'s total at the bottom' : `Tax register rows ${part.from} to ${i + 1}`;
    const ser = part.serials.slice().sort((a, b) => a - b);
    if (ser.length) {
      const twice = ser.filter((n, k) => k && n === ser[k - 1]);
      const have = new Set(ser), missing = [];
      for (let n = ser[0]; n <= ser[ser.length - 1] && missing.length < 10; n += 1) if (!have.has(n)) missing.push(n);
      if (twice.length || missing.length) warnings.push(`${where}: serial numbers ${ser[0]} to ${ser[ser.length - 1]}, but ${ser.length} bill row${ser.length === 1 ? '' : 's'}${missing.length ? `; missing ${missing.join(', ')}` : ''}${twice.length ? `; twice ${[...new Set(twice)].join(', ')}` : ''}. A bill may have been lost or split in the file.`);
    }
    if (totalRow) {
      for (const c of columnsOf()) {
        const inFile = amount(totalRow[c.at]);
        if (!Number.isFinite(inFile)) continue;
        const got = sums[c.key] || 0;
        if (Math.abs(round2(inFile) - got) > 0.01) warnings.push(`${where}: the Total row's ${c.label} is ${money(inFile)}, but the ${count} bill${count === 1 ? '' : 's'} read add up to ${money(got)}.`);
      }
    } else if (part.serials.length) warnings.push(`${where}: no Total row after these bills, so their totals could not be checked.`);
    part = null;
  }
  (aoa || []).forEach((row, i) => {
    const h = headingAt(row);
    if (h.ok) { if (head) headings += 1; else period = X.periodFrom(aoa.slice(0, i)); head = h; if (!part) part = newPart(i); return; }
    if (!head) { const n = (row || []).filter((c) => text(c)).length; if (n > bestSeen.length) bestSeen = (row || []).map(text).filter(Boolean); return; }
    const filled = (row || []).filter((v) => text(v));
    if (!filled.length) { blank += 1; return; }
    if (!part) part = newPart(i);
    const get = (k) => (head.found[k] === undefined ? '' : row[head.found[k]]);
    const no = text(get('billNo')).split(/\s+/)[0] || '';
    const first = text(row[0]);
    const says = filled.map(text).join(' | ').slice(0, 120);
    // The Total row closes a part of the register.
    if (/^total/i.test(first) || filled.some((v) => /^total\s*:?$/i.test(text(v)))) { skipped.push({ row: i + 1, invoiceNo: '', why: 'The register\'s Total row (checked against the bills above it).' }); closePart(row, i); return; }
    // A bill row has a serial number in Srl. (when the register has that column): page text, "Dealer Name & City"
    // lines and other stray rows are left out and never added up.
    if (head.found.srl !== undefined) {
      const sv = get('srl'), sn = typeof sv === 'number' ? sv : /^\d+(\.0+)?$/.test(text(sv)) ? Number(text(sv)) : NaN;
      if (!(Number.isInteger(sn) && sn > 0)) {
        if (no && /\d/.test(no)) { skipped.push({ row: i + 1, invoiceNo: no.slice(0, 60), why: `A bill number with no serial number in Srl., so it is left out: ${says}` }); warnings.push(`Tax register row ${i + 1}: ${no.slice(0, 60)} has no serial number in Srl. and was left out. Look at it in the file.`); }
        else skipped.push({ row: i + 1, invoiceNo: '', why: `No serial number in Srl. (not a bill): ${says}` });
        return;
      }
      part.serials.push(sn);
      if (!no || !/\d/.test(no)) { skipped.push({ row: i + 1, invoiceNo: '', why: `Serial ${sn} but no bill number: ${says}` }); warnings.push(`Tax register row ${i + 1}: serial ${sn} has no bill number, so that bill was not read. Look at it in the file.`); return; }
    } else if (!no || !/\d/.test(no)) {
      const figures = filled.filter((v) => Number.isFinite(amount(v))).length;
      skipped.push({ row: i + 1, invoiceNo: '', why: figures ? `No bill number; the row has ${figures} figure${figures === 1 ? '' : 's'}: ${says}` : `No bill number (page text): ${says}` });
      return;
    }
    // Every bill row counts toward its part's Total row, whatever its series.
    part.bills += 1; all.bills += 1;
    for (const c of columnsOf()) add(c.key, amount(row[c.at]));
    if (series && !hasPrefix(no, series)) { others.push({ row: i + 1, invoiceNo: no.slice(0, 60) }); return; }
    const problems = [];
    const date = isoDate(get('billDate'));
    if (!date) problems.push(`Tax register row ${i + 1}: no bill date.`);
    const basic = head.found.basic !== undefined ? amount(get('basic')) : NaN;
    const disc = head.found.discount !== undefined ? amount(get('discount')) : 0;
    let taxable = head.found.taxable !== undefined ? amount(get('taxable')) : basic - (Number.isFinite(disc) ? disc : 0);
    if (!Number.isFinite(taxable)) { problems.push(`Tax register row ${i + 1}: no taxable amount.`); taxable = 0; }
    taxable = round2(taxable);
    if (head.found.taxable !== undefined && Number.isFinite(basic) && Math.abs(round2(basic - (Number.isFinite(disc) ? disc : 0)) - taxable) > 0.01) problems.push(`Tax register row ${i + 1}: Taxable Part Basic less Discount is ${round2(basic - disc).toFixed(2)}, not the taxable ${taxable.toFixed(2)}.`);
    const total = amount(get('total'));
    if (!Number.isFinite(total)) problems.push(`Tax register row ${i + 1}: no Total Bill Amount.`);
    const fileRound = head.found.roundOff !== undefined && Number.isFinite(amount(get('roundOff'))) ? round2(amount(get('roundOff'))) : null;
    const taxes = head.taxes.map((t) => ({ ...t, value: round2(Number.isFinite(amount(row[t.at])) ? amount(row[t.at]) : 0) })).filter((t) => t.value);
    const extra = head.others.map((o) => ({ name: o.name, value: amount(row[o.at]) })).filter((o) => Number.isFinite(o.value) && o.value !== 0 && !COLS.srl.includes(squash(o.name)));
    rows.push({ row: i + 1, billNo: no.slice(0, 60), date, party: text(get('party')).slice(0, 120), billType: text(get('billType')).slice(0, 20), basic: Number.isFinite(basic) ? round2(basic) : null, discount: Number.isFinite(disc) ? round2(disc) : 0, taxable, taxes, extra, fileRound, total: Number.isFinite(total) ? round2(total) : null, problems });
  });
  if (head) closePart(null, (aoa || []).length - 1);
  return { found: !!head, period, rows, skipped, others, warnings, headings: head ? [] : bestSeen.slice(0, 30), repeatedHeadings: headings, blankRows: blank, taxColumns: head ? head.taxes.map((t) => `${t.kind} @ ${t.rate}%`) : [] };
}

// The register's bills from its rows: one row per bill; a bill on more than one row is added up and waits To check.
function billsFrom(rows) {
  const by = new Map();
  for (const r of rows) { const k = norm(r.billNo); if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  const out = [];
  for (const [k, rs] of by) {
    const f = rs[0];
    const problems = [...new Set(rs.flatMap((r) => r.problems))];
    if (rs.length > 1) problems.push(`The tax register has this bill on ${rs.length} rows (${rs.map((r) => r.row).join(', ')}). Look at the file: it may be written twice.`);
    const dates = [...new Set(rs.map((r) => r.date).filter(Boolean))].sort();
    if (dates.length > 1) problems.push(`The tax register's rows of this bill have more than one date.`);
    const taxable = round2(rs.reduce((t, r) => t + r.taxable, 0));
    // Tax by rate: CGST and SGST at the same rate make one local rate of twice it (CGST 9% + SGST 9% = GST 18%).
    const rates = new Map();
    const at = (kind, rate) => { const k2 = `${kind}|${rate}`; if (!rates.has(k2)) rates.set(k2, { kind, rate, taxable: 0, cgst: 0, sgst: 0, igst: 0, gstOne: 0 }); return rates.get(k2); };
    for (const r of rs) for (const t of r.taxes) {
      if (t.kind === 'IGST') { const x = at('inter', t.rate); x.igst = round2(x.igst + t.value); } else { const x = at('local', round2(t.rate * 2)); x[t.kind === 'CGST' ? 'cgst' : 'sgst'] = round2(x[t.kind === 'CGST' ? 'cgst' : 'sgst'] + t.value); }
    }
    const list = [...rates.values()];
    if (!list.length) list.push({ kind: 'none', rate: 0, taxable, cgst: 0, sgst: 0, igst: 0, gstOne: 0 });
    else if (list.length === 1) list[0].taxable = taxable;
    else {
      // More than one rate on a bill: each rate's taxable from its tax; they must add up to the bill's taxable.
      for (const x of list) x.taxable = round2((x.cgst + x.sgst + x.igst) / (x.rate / 100));
      const sum = round2(list.reduce((t, x) => t + x.taxable, 0));
      if (Math.abs(sum - taxable) > 1) problems.push(`The bill has tax at ${list.map((x) => `${x.rate}%`).join(' and ')}, but the taxable worked out from each tax (${sum.toFixed(2)}) is not the bill's taxable ${taxable.toFixed(2)}.`);
      else { const d = round2(taxable - sum); list[0].taxable = round2(list[0].taxable + d); }
    }
    for (const x of list) {
      const want = (pct) => Math.round(x.taxable * pct) / 100;
      const off = (label, v, pct) => { if (Math.abs(want(pct) - v) * 100 > CHECK_PAISE) problems.push(`${label} is ${v.toFixed(2)} in the tax register, but ${pct}% of the taxable ${x.taxable.toFixed(2)} is ${want(pct).toFixed(2)}.`); };
      if (x.kind === 'inter') off(`IGST @ ${x.rate}%`, x.igst, x.rate);
      if (x.kind === 'local') { off(`CGST @ ${x.rate / 2}%`, x.cgst, x.rate / 2); off(`SGST @ ${x.rate / 2}%`, x.sgst, x.rate / 2); }
    }
    if (list.some((x) => x.kind === 'inter') && list.some((x) => x.kind === 'local')) problems.push('The bill has both IGST and CGST/SGST.');
    const extra = rs.flatMap((r) => r.extra);
    for (const e of extra) problems.push(`The tax register has ${e.name} ${e.value.toFixed(2)} on this bill, which is not posted from here.`);
    const totals = rs.map((r) => r.total).filter((v) => v !== null);
    const sum = (key) => round2(list.reduce((t, x) => t + x[key], 0));
    out.push({
      key: k, billNo: f.billNo, invoiceDate: dates[0] || '', invoiceDates: dates, partyName: (rs.find((r) => r.party) || {}).party || '', billType: f.billType,
      basic: f.basic, discount: round2(rs.reduce((t, r) => t + r.discount, 0)), taxable, cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst'),
      gst: round2(sum('cgst') + sum('sgst') + sum('igst')), rates: list.sort((a, b) => a.kind.localeCompare(b.kind) || a.rate - b.rate),
      fileRound: rs.some((r) => r.fileRound !== null) ? round2(rs.reduce((t, r) => t + (r.fileRound || 0), 0)) : null,
      total: totals.length ? round2(totals.reduce((t, v) => t + v, 0)) : null, rows: rs.map((r) => r.row), problems,
    });
  }
  return out;
}

// The workbook's sheets [{ name, aoa }]: the sheet with the most bills is read.
function readBook(sheets, opts = {}) {
  const tried = (sheets || []).map((s) => ({ name: s.name, r: readSheet(s.aoa, opts) }));
  const usable = tried.filter((t) => t.r.found);
  if (!usable.length) {
    const seen = tried.find((t) => t.r.headings.length);
    throw new Error(`This is not the tax register: no row has the headings Bill Number, Bill Date, Taxable Part Basic, a tax column such as CGST @ 9%, and Total Bill Amount.${seen ? ` Headings seen: ${seen.r.headings.join(', ')}.` : ''}`);
  }
  const best = usable.reduce((a, b) => (b.r.rows.length > a.r.rows.length ? b : a));
  return { sheet: best.name, ...best.r, bills: billsFrom(best.r.rows) };
}

const money = (n) => (n === null || n === undefined ? '–' : Number(n).toFixed(2));
const dmy = (iso) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');
// A register bill in the shape of a warehouse invoice (sales.invoicesFrom), so plan.buildVoucher posts it as it is. Its
// round off is what its Total Bill Amount leaves over taxable and GST (karty's sample shows 0.00 in Rounded Off Amount on a
// bill whose total is 9 paise under taxable + GST, so that column is shown, never posted).
function asInvoice(b, extra) {
  return {
    key: extra.key, invoiceNo: extra.invoiceNo, altNumbers: [b.billNo], invoiceDate: b.invoiceDate, invoiceDates: b.invoiceDates,
    code: extra.code || '', codes: extra.code ? [extra.code] : [], name: extra.name || b.partyName, partyName: b.partyName,
    problems: [...b.problems, ...(extra.problems || [])], notes: extra.notes || [],
    taxable: b.taxable, cgst: b.cgst, sgst: b.sgst, igst: b.igst, gstOne: 0, gst: b.gst, roundOff: null, total: b.total, rates: b.rates,
    labour: 0, tcs: 0, lineCount: 1, rows: b.rows, source: extra.source, needsCheck: extra.source !== 'matched',
    register: { billNo: b.billNo, basic: b.basic, discount: b.discount, fileRound: b.fileRound, billType: b.billType },
    warehouse: extra.warehouse || null,
  };
}
// The invoices to post once both files are in: matched bills with the register's figures and the warehouse's dealer code,
// the register's own bills, and the warehouse's bills the register doesn't have (to be looked at). Keys and voucher numbers
// stay in the warehouse's form (16/RS/…), as every sale posted from here so far; the register's number is looked for in
// Tally too.
function reconcile(warehouse, bills, prefix = X.DEFAULT_PREFIX, period = null) {
  const { code } = seriesOf(prefix);
  const reg = new Map(bills.map((b) => [norm(b.billNo), b]));
  const used = new Set();
  const out = [];
  let matched = 0, differ = 0;
  for (const w of warehouse) {
    const b = reg.get(matchKey(w.invoiceNo));
    if (!b) {
      const outside = period && w.invoiceDate && (w.invoiceDate < period.from || w.invoiceDate > period.to);
      out.push({ ...w, source: 'warehouse', needsCheck: true, notes: [], problems: [...(w.problems || []), ...(outside ? [`Dated ${dmy(w.invoiceDate)}, outside the tax register's period (${dmy(period.from)} to ${dmy(period.to)}): upload the register that covers it, or look it over.`] : [])], altNumbers: [withoutCode(w.invoiceNo)].filter((n) => norm(n) !== norm(w.invoiceNo)) });
      continue;
    }
    used.add(norm(b.billNo)); matched += 1;
    const notes = [];
    const gap = (a, c) => a !== null && c !== null && Math.abs(a - c) >= 0.01;
    if (gap(w.total, b.total)) notes.push(`The warehouse bill's total is ${money(w.total)}; the tax register's ${money(b.total)} is posted.`);
    else if (gap(w.taxable, b.taxable) || gap(w.gst, b.gst)) notes.push(`The warehouse bill has taxable ${money(w.taxable)} and GST ${money(w.gst)}; the tax register's ${money(b.taxable)} and ${money(b.gst)} are posted.`);
    if (w.invoiceDate && b.invoiceDate && w.invoiceDate !== b.invoiceDate) notes.push(`The warehouse bill is dated ${dmy(w.invoiceDate)}; the tax register's date ${dmy(b.invoiceDate)} is used.`);
    if (notes.length) differ += 1;
    // From the warehouse bill only what the register doesn't have: the dealer code (and a problem about it).
    const codeProblems = (w.problems || []).filter((p) => /dealer code/i.test(p));
    if ((w.codes || []).length > 1) codeProblems.push(`The warehouse rows of this bill have more than one dealer code (${w.codes.join(', ')}).`);
    out.push(asInvoice(b, { key: w.key, invoiceNo: w.invoiceNo, code: w.code, name: w.name, source: 'matched', notes, problems: codeProblems, warehouse: { invoiceNo: w.invoiceNo, total: w.total, taxable: w.taxable, gst: w.gst, date: w.invoiceDate } }));
  }
  let registerOnly = 0;
  for (const b of bills) {
    if (used.has(norm(b.billNo))) continue;
    registerOnly += 1;
    const no = `${code}${b.billNo}`;
    out.push(asInvoice(b, { key: norm(no), invoiceNo: no, source: 'register', notes: [] }));
  }
  out.sort((a, b) => (a.invoiceDate || '9').localeCompare(b.invoiceDate || '9') || a.invoiceNo.localeCompare(b.invoiceNo, 'en', { numeric: true }));
  return { invoices: out, counts: { matched, differ, registerOnly, warehouseOnly: warehouse.length - matched } };
}

module.exports = { readSheet, readBook, billsFrom, reconcile, seriesOf, withoutCode, matchKey, TAX_HEAD, COLS };
