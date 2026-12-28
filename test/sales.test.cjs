'use strict';
// Sales Import: reading the co-dealer spare sales Excel and building the sales vouchers. All data is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('../src/sales.cjs');
const S = require('../src/settings.cjs');
const P = require('../src/plan.cjs');
const Tally = require('../src/tally.cjs');
const { salesSheet, dmsSheet } = require('./fixtures.cjs');

const settings = (x = {}) => S.cleanSettings({ voucherType: 'Spare Sales', salesLedger: 'Sales Spares 18%', salesIgstLedger: 'Interstate Sales Spares 18%', cgstLedger: 'Output CGST', sgstLedger: 'Output SGST', igstLedger: 'Output IGST', roundLedger: 'Round Off', ...x });
const masters = () => ({
  company: 'TEST MOTORS', costCentres: [],
  types: [{ name: 'Sales', parent: 'Sales' }, { name: 'Spare Sales', parent: 'Sales' }, { name: 'Purchase', parent: 'Purchase' }],
  ledgers: [
    { name: 'Test Codealer One (10001TST)', group: 'Sundry Debtors', billWise: true }, { name: 'Test Codealer Two 20002TST', group: 'Sundry Creditors', billWise: false },
    { name: 'Sales Spares 18%', group: 'Sales Accounts' }, { name: 'Interstate Sales Spares 18%', group: 'Sales Accounts' }, { name: 'Output CGST', group: 'Duties & Taxes' }, { name: 'Output SGST', group: 'Duties & Taxes' }, { name: 'Output IGST', group: 'Duties & Taxes' }, { name: 'Round Off', group: 'Indirect Expenses' },
  ],
});

test('reads 16/RS invoices only, adds up item rows, takes repeated totals once', () => {
  const book = X.readBook([{ name: 'Sheet1', aoa: salesSheet() }]);
  assert.equal(book.lines.length, 5);
  assert.deepEqual(book.others.map((o) => o.invoiceNo), ['16/AS/26000005', '9001234567']);
  // The total line has figures but no bill number: listed, not read.
  assert.equal(book.skipped.length, 1); assert.match(book.skipped[0].why, /No bill number; the row has \d+ figures/);
  const inv = X.invoicesFrom(book.lines);
  assert.deepEqual(inv.map((i) => i.invoiceNo), ['16/RS/26000001', '16/RS/26000002', '16/RS/26000003', '16/RS/26000004']);
  const two = inv[1];
  assert.equal(two.lineCount, 2);
  assert.equal(two.total, 590); assert.equal(two.roundOff, -0.48); assert.equal(two.taxable, 500.4);
  assert.equal(inv[2].rates[0].kind, 'inter'); assert.equal(inv[2].rates[0].rate, 18);
  assert.equal(inv[0].code, '10001TST');
});

test('prefix, missing headings, and headings set in Settings', () => {
  assert.ok(X.hasPrefix('16/RS/26000001')); assert.ok(X.hasPrefix(' 16/rs/1 ')); assert.ok(!X.hasPrefix('116/RS/1')); assert.ok(!X.hasPrefix('16/RSX/1'));
  assert.throws(() => X.readBook([{ name: 'S', aoa: [['Party', 'Bill', 'When', 'Value'], ['A', '16/RS/1', '01-12-2026', 10]] }]), /missing: Dealer code, Invoice No\., Invoice date, Taxable.*Headings seen: Party, Bill, When, Value/);
  const book = X.readBook([{ name: 'S', aoa: [['Party', 'Bill', 'When', 'Value', 'GST'], ['10001TST', '16/RS/1', '01-12-2026', 100, 18]] }], { columns: { dealerCode: 'Party', invoiceNo: 'Bill', invoiceDate: 'When', taxable: 'Value' } });
  assert.equal(book.lines.length, 1);
  const [inv] = X.invoicesFrom(book.lines);
  assert.equal(inv.rates[0].kind, 'unknown'); assert.equal(inv.gst, 18);
});

test('sales voucher: party by dealer code in the Tally ledger name, credits, round off, XML sides', () => {
  const inv = X.invoicesFrom(X.readBook([{ name: 'Sheet1', aoa: salesSheet() }]).lines);
  const m = masters();
  const one = P.buildVoucher(inv[0], settings(), m);
  assert.deepEqual(one.problems, []);
  assert.equal(one.voucher.party, 'Test Codealer One (10001TST)'); assert.equal(one.voucher.partyFrom, 'tally');
  assert.equal(one.voucher.number, '16/RS/26000001'); assert.equal(one.voucher.date, '2026-12-01'); assert.equal(one.voucher.narration, 'Counter Sales(Spare)');
  assert.equal(one.voucher.total, 118000); assert.ok(one.voucher.billWise);
  const two = P.buildVoucher(inv[1], settings(), m);
  assert.deepEqual(two.problems, []);
  assert.deepEqual(two.voucher.lines.map((l) => [l.ledger, l.paise]), [['Sales Spares 18%', 50040], ['Output CGST', 4504], ['Output SGST', 4504], ['Round Off', -48]]);
  const xml = P.importEnvelope(two.voucher, 'TEST MOTORS');
  Tally.assertCreateVouchersOnly(xml);
  assert.match(xml, /<LEDGERNAME>Test Codealer One \(10001TST\)<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes<\/ISPARTYLEDGER><AMOUNT>-590\.00<\/AMOUNT><BILLALLOCATIONS\.LIST><NAME>16\/RS\/26000002<\/NAME><BILLTYPE>New Ref<\/BILLTYPE><AMOUNT>-590\.00/);
  assert.match(xml, /<LEDGERNAME>Sales Spares 18%<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>No<\/ISPARTYLEDGER><AMOUNT>500\.40</);
  assert.match(xml, /<LEDGERNAME>Round Off<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>No<\/ISPARTYLEDGER><AMOUNT>-0\.48</);
  assert.match(xml, /<NARRATION>Counter Sales\(Spare\)<\/NARRATION>/);
  // Party in another state by its ledger's GSTIN, file with CGST + SGST: held back.
  const gst = new Map([[Tally.ledgerKey('Test Codealer One (10001TST)'), { gstin: '29ZZZPZ0000Z1Z0', state: 'Karnataka' }]]);
  assert.match(P.buildVoucher(inv[0], settings(), m, { partyGst: gst }).problems.join(' '), /GST state is 29, so the tax should be IGST/);
  // IGST invoice, ledger with the code not in brackets; code with no ledger anywhere.
  assert.equal(P.buildVoucher(inv[2], settings(), m).voucher.lines.find((l) => l.ledger === 'Output IGST').paise, 36000);
  assert.match(P.buildVoucher(inv[3], settings(), m).problems.join(' '), /No party ledger for dealer code 30003TST/);
  // Set in Settings: comes first.
  assert.equal(P.buildVoucher(inv[3], S.setDealer(settings(), '30003TST', 'Test Codealer One (10001TST)'), m).voucher.partyFrom, 'set');
  // Not a Sales type.
  assert.match(P.buildVoucher(inv[0], settings({ voucherType: 'Purchase' }), m).problems.join(' '), /not a Sales type/);
});

test('one GST column: CGST + SGST in the state, IGST outside by the party ledger; total rounded when the file has none', () => {
  const [inv] = X.invoicesFrom(X.readBook([{ name: 'S', aoa: [['Dealer Code', 'Invoice No', 'Invoice Date', 'Taxable', 'GST'], ['10001TST', '16/RS/9', '05-12-2026', 100.3, 18.05]] }]).lines);
  const m = masters();
  const local = P.buildVoucher(inv, settings(), m);
  assert.deepEqual(local.voucher.lines.map((l) => [l.ledger, l.paise]), [['Sales Spares 18%', 10030], ['Output CGST', 903], ['Output SGST', 902], ['Round Off', -35]]);
  assert.equal(local.voucher.total, 11800);
  const gst = new Map([[Tally.ledgerKey('Test Codealer One (10001TST)'), { gstin: '33ZZZPZ0000Z1Z0' }]]);
  const inter = P.buildVoucher(inv, settings(), m, { partyGst: gst });
  assert.deepEqual(inter.problems, []);
  assert.equal(inter.voucher.lines.find((l) => l.ledger === 'Output IGST').paise, 1805);
  assert.match(inter.voucher.taxNote, /IGST by the party ledger's state/);
});

test('check against Tally: found by voucher number with the same amount; different amount waits', () => {
  const inv = X.invoicesFrom(X.readBook([{ name: 'Sheet1', aoa: salesSheet() }]).lines);
  const v = (number, amount, party) => ({ number, type: 'Spare Sales', reference: '', party, narration: '', entries: [{ ledger: party, amount: amount * 100, side: 'Dr', bills: [] }], cancelled: false, optional: false });
  const vouchersByDate = { '2026-12-01': [v('16/RS/26000001', 1180, 'Test Codealer One (10001TST)'), v('16/RS/26000002', 600, 'Test Codealer One (10001TST)')], '2026-12-02': [] };
  const c = P.checkBills({ invoices: inv, settings: settings(), vouchersByDate, masters: masters() });
  const by = Object.fromEntries(c.rows.map((r) => [r.invoice.invoiceNo, r.status]));
  assert.deepEqual(by, { '16/RS/26000001': 'inTally', '16/RS/26000002': 'toCheck', '16/RS/26000003': 'ready', '16/RS/26000004': 'toCheck' });
  const plan = P.planFrom(c, c.rows.map((r) => r.key));
  assert.deepEqual(plan.rows.map((r) => r.invoice.invoiceNo), ['16/RS/26000003']);
  assert.equal(plan.skipped.length, 3);
});

test("karty's DMS counter sale report: Part Amount less discount, repeated totals once, labour held back", () => {
  const book = X.readBook([{ name: 'Sheet1', aoa: dmsSheet() }]);
  assert.equal(book.columns.dealerCode, 4); assert.equal(book.columns.invoiceNo, 2); assert.equal(book.columns.partAmount, 14); assert.equal(book.columns.cgst, 17); assert.equal(book.columns.labTax, '26, 28, 30'); assert.equal(book.columns.total, 35);
  assert.equal(book.columns.gst, undefined); assert.equal(book.others.length, 1);
  const inv = X.invoicesFrom(book.lines);
  assert.deepEqual(inv.map((i) => i.invoiceNo), ['16/RS/2600001', '16/RS/2600002', '16/RS/2600003', '16/RS/2600004']);
  const [a, b, c, d] = inv;
  assert.equal(a.lineCount, 2); assert.equal(a.taxable, 15200); assert.equal(a.gst, 2736); assert.equal(a.total, 17936); assert.equal(a.name, 'Test Codealer One');
  assert.deepEqual(a.rates.map((r) => [r.kind, r.rate]), [['local', 18]]);
  assert.deepEqual(b.rates.map((r) => [r.kind, r.rate]), [['inter', 18]]);
  const m = masters();
  const va = P.buildVoucher(a, settings(), m);
  assert.deepEqual(va.problems, []);
  assert.deepEqual(va.voucher.lines.map((l) => [l.ledger, l.paise]), [['Sales Spares 18%', 1520000], ['Output CGST', 136800], ['Output SGST', 136800]]);
  assert.equal(va.voucher.total, 1793600); assert.equal(va.voucher.party, 'Test Codealer One (10001TST)');
  const vc = P.buildVoucher(c, settings(), m);
  assert.deepEqual(vc.problems, []); assert.equal(vc.voucher.lines.find((l) => l.ledger === 'Round Off').paise, -35);
  assert.match(P.buildVoucher(d, settings(), m).problems.join(' '), /labour amount or labour GST \(118\.00\)/);
});

test('a PDF forced into Excel: page breaks, the heading again with columns moved, blank and page rows, shifted cells', () => {
  const [head, r1, r2, r3, r4, r5] = dmsSheet();
  // Page 2's heading has one more empty column at the front, so every cell after it moves one to the right.
  const moved = (r) => ['', ...r];
  const aoa = [
    ['TEST MOTORS', '', 'Counter Sale Report'], ['Page 1 of 2'], head, r1, [], ['', '', '', '', 'continued'], ['Page 2 of 2'],
    moved(head), moved(r2), [], [], moved(r3),
    // Shifted: the bill number landed in the Name column, and the date and code are missing.
    moved(['', '', '', '', '16/RS/2600009', ...r4.slice(5)]),
    // The one row of bill 2600004 lost its bill number: listed with its figures, never read as a bill.
    moved(['', '', '', '', '', ...r5.slice(5)]),
    moved(dmsSheet()[6]),
  ];
  const book = X.readBook([{ name: 'Sheet1', aoa }]);
  assert.equal(book.repeatedHeadings, 1); assert.ok(book.blankRows >= 3); assert.equal(book.others.length, 1);
  assert.ok(book.skipped.some((x) => /page text/.test(x.why) && /continued/.test(x.why)));
  assert.ok(book.skipped.some((x) => /No bill number; the row has \d+ figures/.test(x.why)));
  const inv = X.invoicesFrom(book.lines);
  const by = Object.fromEntries(inv.map((i) => [i.invoiceNo, i]));
  // Bill 1 spans the page break: both part rows, Net Bill Amount once.
  assert.equal(by['16/RS/2600001'].lineCount, 2); assert.equal(by['16/RS/2600001'].taxable, 15200); assert.equal(by['16/RS/2600001'].total, 17936);
  assert.equal(by['16/RS/2600002'].total, 1180); assert.equal(by['16/RS/2600002'].code, '20002TST');
  assert.match(by['16/RS/2600009'].problems.join(' '), /cells may be shifted/);
  assert.match(by['16/RS/2600009'].problems.join(' '), /No bill date/);
  const m = masters();
  assert.deepEqual(P.buildVoucher(by['16/RS/2600001'], settings(), m).problems, []);
  assert.deepEqual(P.buildVoucher(by['16/RS/2600002'], settings(), m).problems, []);
  // Everything that can't be trusted waits To check; nothing is offered for posting from it.
  const c = P.checkBills({ invoices: inv, settings: settings(), vouchersByDate: { '2026-12-15': [], '2026-12-16': [], '2026-12-17': [] }, masters: m });
  const st = Object.fromEntries(c.rows.map((r) => [r.invoice.invoiceNo, r.status]));
  assert.equal(st['16/RS/2600001'], 'ready'); assert.equal(st['16/RS/2600002'], 'ready');
  assert.equal(st['16/RS/2600004'], undefined);
  assert.equal(st['16/RS/2600009'], 'toCheck');
  // A bill whose part row was lost no longer adds up to its Net Bill Amount, and waits To check.
  const short = X.invoicesFrom(X.readBook([{ name: 'S', aoa: [head, r1] }]).lines)[0];
  assert.match(P.buildVoucher(short, settings(), m).problems.join(' '), /not the invoice total 17936\.00/);
  assert.deepEqual(P.datesOf(inv), ['2026-12-15', '2026-12-16']);
});

test("the report's period from the rows above the table, as Purchase Import; a bill outside it waits", () => {
  const book = X.readBook([{ name: 'Sheet1', aoa: salesSheet() }]);
  assert.deepEqual(book.period, { from: '2026-12-01', to: '2026-12-02' });
  assert.deepEqual(X.invoicesFrom(book.lines, book.period).flatMap((i) => i.problems), []);
  const [head, r1] = dmsSheet();
  const late = [...r1]; late[2] = '05/01/2027';
  const b2 = X.readBook([{ name: 'S', aoa: [['Counter Sale Report', 'Bill Date From : 01/12/2026', 'To : 31/12/2026'], head, r1, late.map((v, k) => (k === 1 ? '16/RS/2600077' : v))] }]);
  assert.deepEqual(b2.period, { from: '2026-12-01', to: '2026-12-31' });
  const inv = X.invoicesFrom(b2.lines, b2.period);
  assert.deepEqual(inv[0].problems, []);
  assert.match(inv[1].problems.join(' '), /Dated 05-01-2027, outside the report's period \(01-12-2026 to 31-12-2026\)/);
  assert.equal(X.readBook([{ name: 'S', aoa: dmsSheet() }]).period, null);
});

test('each entry has its own bill date; a date shifted to another cell of the row is found', () => {
  const [head, r1, r2] = dmsSheet();
  const shifted = [...r2]; shifted[2] = ''; shifted[6] = '15/12/2026 KERALA';
  const two = [...r2]; two[1] = '16/RS/2600008'; two[2] = ''; two[5] = '14/12/2026'; two[6] = '15/12/2026';
  const book = X.readBook([{ name: 'S', aoa: [head, r1, shifted, two] }]);
  assert.equal(book.period, null);
  const [a, b] = X.invoicesFrom(book.lines, book.period);
  assert.equal(a.invoiceDate, '2026-12-15'); assert.deepEqual(a.problems, []); assert.equal(a.lineCount, 2);
  // Amounts such as 17,936.00 are never taken for a date.
  assert.equal(b.invoiceDate, ''); assert.match(b.problems.join(' '), /more than one date/);
});

test('GST checked against the taxable (Part Amount less Discount) at its rate; a wrong amount waits', () => {
  const [head, r1, r2, r3] = dmsSheet();
  const wrong = [...r2]; wrong[16] = 1500; // CGST 1,500.00 where 9% of 11,400.00 is 1,026.00
  const igWrong = [...r3]; igWrong[20] = 170;
  const inv = X.invoicesFrom(X.readBook([{ name: 'S', aoa: [head, r1, wrong, igWrong] }]).lines);
  assert.match(inv[0].problems.join(' '), /CGST is 1500\.00 in the file, but 9% of the taxable 11400\.00 is 1026\.00/);
  assert.match(inv[1].problems.join(' '), /IGST is 170\.00 in the file, but 18% of the taxable 1000\.00 is 180\.00/);
  // The right amounts pass, rounding within 10 paise.
  assert.deepEqual(X.invoicesFrom(X.readBook([{ name: 'S', aoa: [head, r1, r2, r3] }]).lines).flatMap((i) => i.problems), []);
});

test('round off at most 51 paise: 0.51 is posted as round off, 0.52 waits', () => {
  const [head, , , r3] = dmsSheet();
  const net = (v, round) => { const r = [...r3]; r[34] = v; r[33] = round; return X.invoicesFrom(X.readBook([{ name: 'S', aoa: [head, r] }]).lines)[0]; };
  const ok = P.buildVoucher(net('1,180.51', '0.51'), settings(), masters());
  assert.deepEqual(ok.problems, []); assert.equal(ok.voucher.lines.find((l) => l.ledger === 'Round Off').paise, 51);
  assert.deepEqual(P.buildVoucher(net('1,179.49', '-0.51'), settings(), masters()).problems, []);
  assert.match(P.buildVoucher(net('1,180.52', '0.52'), settings(), masters()).problems.join(' '), /round off would be 0\.52, more than 51 paise/);
  assert.match(P.buildVoucher(net('1,179.00', '-1.00'), settings(), masters()).problems.join(' '), /round off would be 1\.00, more than 51 paise/);
});

test('a sale to another state (IGST) goes to its own sales ledger, one within the state to the other', () => {
  const [head, r1, , r3] = dmsSheet();
  const [local, inter] = X.invoicesFrom(X.readBook([{ name: 'S', aoa: [head, r1, r3] }]).lines);
  const m = masters();
  assert.deepEqual(P.buildVoucher(local, settings(), m).voucher.lines.map((l) => l.ledger), ['Sales Spares 18%', 'Output CGST', 'Output SGST']);
  const v = P.buildVoucher(inter, settings(), m);
  assert.deepEqual(v.problems, []);
  assert.deepEqual(v.voucher.lines.map((l) => [l.ledger, l.paise]), [['Interstate Sales Spares 18%', 100000], ['Output IGST', 18000]]);
  assert.match(P.buildVoucher(inter, settings({ salesIgstLedger: '' }), m).problems.join(' '), /No sales to other states 18% ledger in Settings/);
  // A rate's own row can name both.
  const s = settings({ rates: [{ rate: '18', sales: 'Sales Spares 18%', salesIgst: 'Output IGST' }] });
  assert.equal(P.buildVoucher(inter, s, m).voucher.lines[0].ledger, 'Output IGST');
});
