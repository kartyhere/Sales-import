'use strict';
// 0.1.3 (karty, 28 Dec 2026: the check and the post took long): what Sales Import asks Tally, and that it stays as
// accurate. Each date's sales only, once that matched the full read; the invoices
// by number, once that found every voucher the date reads found; only the invoices being posted are looked up; the
// ledger found for a dealer code is saved for later imports. Scrolling is in the window test. All data is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { salesSheet } = require('./fixtures.cjs');
const { createFake } = require('./fake-tally.cjs');
const Tally = require('../src/tally.cjs');
const S = require('../src/settings.cjs');
const P = require('../src/plan.cjs');

function loadController(dataDir) {
  const xlsx = { read: () => ({ SheetNames: ['Sales'], Sheets: { Sales: {} } }), utils: { sheet_to_json: () => salesSheet() } };
  const orig = Module._load;
  Module._load = function load(request, parent, ...rest) { if (request === 'xlsx') return xlsx; return orig.call(this, request, parent, ...rest); };
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}src${path.sep}controller`)) delete require.cache[k];
  let C;
  try { C = require('../src/controller.cjs'); } finally { Module._load = orig; }
  const win = { webContents: { send: () => {} }, isDestroyed: () => false };
  C.setup({ dataDir, getWindow: () => win, currentUser: () => 'Test User', dialog: {}, testFile: (kind) => (kind === 'out' ? '' : path.join(dataDir, 'TEST.xlsx')) });
  return async (name, ...args) => C.handlers.get(name)(...args);
}
const LEDGERS = [
  { name: 'Test Codealer One (10001TST)', group: 'Sundry Debtors', billWise: true, gstin: '32ZZZPZ0000Z1Z0' },
  { name: 'Test Codealer Two (20002TST)', group: 'Sundry Debtors', billWise: true, gstin: '33ZZZPZ0000Z1Z0' },
  { name: 'Test Codealer Three (30003TST)', group: 'Sundry Debtors', billWise: true, gstin: '32ZZZPZ0000Z1Z0' },
  { name: 'Sales Spares 18%', group: 'Sales Accounts' }, { name: 'Interstate Sales Spares 18%', group: 'Sales Accounts' }, { name: 'Output CGST', group: 'Duties & Taxes' }, { name: 'Output SGST', group: 'Duties & Taxes' }, { name: 'Output IGST', group: 'Duties & Taxes' }, { name: 'Round Off', group: 'Indirect Expenses' },
];
const TYPES = [{ name: 'Sales', parent: 'Sales' }, { name: 'Spare Sales', parent: 'Sales' }, { name: 'Purchase', parent: 'Purchase' }];
async function setUp(t, fake) {
  const server = await fake.listen(0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sales-import-speed-'));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(dir, 'TEST.xlsx'), 'made-up');
  const call = loadController(dir);
  await call('settings:save', { tally: { host: '127.0.0.1', port: server.address().port }, voucherType: 'Spare Sales', salesLedger: 'Sales Spares 18%', salesIgstLedger: 'Interstate Sales Spares 18%', cgstLedger: 'Output CGST', sgstLedger: 'Output SGST', igstLedger: 'Output IGST', roundLedger: 'Round Off' });
  await call('file:open');
  return { call, dir };
}
const asked = (fake, fn) => async (...a) => { fake.state.asked = []; const r = await fn(...a); return { r, ids: fake.state.asked.slice() }; };
const status = (v) => Object.fromEntries(v.rows.map((r) => [r.invoice.invoiceNo, r.status]));

test('the read by number is blocked for any other range, and allowed only for at most 400 days', () => {
  assert.doesNotThrow(() => Tally.assertReadOnly(Tally.salesByNumberRequest(['16/RS/1'], '2026-11-01', '2026-12-31', 'C')));
  assert.throws(() => Tally.assertReadOnly(Tally.salesByNumberRequest(['16/RS/1'], '2025-01-01', '2026-12-31', 'C')), /one date at a time/);
  assert.throws(() => Tally.assertReadOnly(Tally.dayVouchersRequest('2026-12-01', 'C').replace('<SVTODATE TYPE="Date">20261201', '<SVTODATE TYPE="Date">20261231')), /one date at a time/);
  assert.equal(Tally.salesByNumberRequest(['16/RS/1 "x"'], '2026-12-01', '2026-12-01', 'C'), null);
});

test('first check proves the quick reads; later checks and posts ask Tally for the invoice numbers only', async (t) => {
  const fake = createFake({ types: TYPES, ledgers: LEDGERS });
  fake.state.vouchers['2026-12-01'] = [fake.voucher({ date: '2026-12-01', type: 'Spare Sales', number: '16/RS/26000001', party: 'Test Codealer One (10001TST)', amount: -1180 }),
    fake.voucher({ date: '2026-12-01', type: 'Purchase', number: 'P-1', party: 'Test Codealer One (10001TST)', amount: 500 })];
  const { call, dir } = await setUp(t, fake);
  const check = asked(fake, () => call('import:check'));
  // First check: no dealer code saved yet, so the whole ledger list; the GST details of the three parties only; each date
  // in full, the date's sales and the numbers to prove the quick reads.
  fake.state.namedAsked = [];
  let { r: v, ids } = await check();
  assert.deepEqual(fake.state.namedAsked.sort(), ['TEST CODEALER ONE (10001TST)', 'TEST CODEALER THREE (30003TST)', 'TEST CODEALER TWO (20002TST)']);
  assert.ok(v.timing && v.timing.steps.some((x) => x.step === 'all ledgers' && x.requests === 1), JSON.stringify(v.timing));
  assert.deepEqual(status(v), { '16/RS/26000001': 'inTally', '16/RS/26000002': 'ready', '16/RS/26000003': 'ready', '16/RS/26000004': 'ready' });
  // (the second date already by the quick read, proven on the first)
  assert.deepEqual(ids, ['PICompanyList', 'PIVoucherTypes', 'PICostCentres', 'PILedgerList', 'SINamedGst', 'PIDayVouchers', 'SIDaySales', 'SIDaySales', 'SISalesByNumber']);
  const proven = JSON.parse(fs.readFileSync(path.join(dir, 'quick.json'), 'utf8'));
  assert.deepEqual(Object.keys(proven).sort(), ['TEST MOTORS 2026-27', 'TEST MOTORS 2026-27|number']);
  assert.ok(!JSON.stringify(proven).includes('ZZZ'), 'no GSTIN is kept');
  // Every dealer code's ledger found in Tally is saved for later imports.
  const s = await call('settings:get');
  assert.deepEqual(s.dealers.map((d) => [d.code, d.from]), [['10001TST', 'found'], ['20002TST', 'found'], ['30003TST', 'found']]);
  assert.equal(v.savedCodes, 3);
  assert.ok(v.codes.every((c) => c.from === 'saved'));
  // Second check: every code has a saved ledger, so only the ledgers in use by name; voucher types and GST details from
  // memory; one request for all four invoice numbers, no date reads.
  ({ r: v, ids } = await check());
  assert.deepEqual(ids, ['PICompanyList', 'SINamedLedgers', 'SISalesByNumber']);
  assert.equal(status(v)['16/RS/26000001'], 'inTally'); assert.equal(v.savedCodes, 0);
  // Post one invoice: preview and post look up that invoice's number only; the ledger list read for the preview is used again.
  const key = v.rows.find((r) => r.invoice.invoiceNo === '16/RS/26000003').key;
  const prev = asked(fake, () => call('post:preview', [key]));
  const { r: p, ids: pIds } = await prev();
  assert.deepEqual(pIds, ['PICompanyList', 'SINamedLedgers', 'SISalesByNumber']);
  assert.equal(p.rows.length, 1);
  fake.state.asked = [];
  const res = await call('post:run', [key], p.expect);
  const postIds = fake.state.asked.slice();
  assert.equal(res.result.done.length, 1); assert.ok(res.result.landed[0].found);
  assert.equal(postIds.filter((x) => x === 'SISalesByNumber').length, 2, postIds.join(','));
  assert.deepEqual(postIds, ['PICompanyList', 'SINamedLedgers', 'SISalesByNumber', 'SISalesByNumber']);
  assert.ok(typeof res.timing.ms === 'number');
  assert.equal(status(res.view)['16/RS/26000003'], 'inTally');
  // The same invoice number on another date is found too, and never posted twice.
  fake.state.vouchers['2026-12-20'] = [fake.voucher({ date: '2026-12-20', type: 'Spare Sales', number: '16/RS/26000002', party: 'Test Codealer One (10001TST)', amount: -590 })];
  ({ r: v } = await check());
  assert.equal(status(v)['16/RS/26000002'], 'inTally');
  assert.match(v.rows.find((r) => r.invoice.invoiceNo === '16/RS/26000002').reason, /dated 20-12-2026/);
});

test('a sale found only by its bill name keeps the date reads: the read by number is not proven', async (t) => {
  const fake = createFake({ types: TYPES, ledgers: LEDGERS });
  fake.state.vouchers['2026-12-01'] = [fake.voucher({ date: '2026-12-01', type: 'Spare Sales', number: '77', party: 'Test Codealer One (10001TST)', amount: -1180, bill: '16/RS/26000001' })];
  const { call, dir } = await setUp(t, fake);
  const check = asked(fake, () => call('import:check'));
  let { r: v } = await check();
  assert.equal(status(v)['16/RS/26000001'], 'inTally');
  assert.ok(!('TEST MOTORS 2026-27|number' in JSON.parse(fs.readFileSync(path.join(dir, 'quick.json'), 'utf8'))));
  const { r: v2, ids } = await check();
  assert.equal(status(v2)['16/RS/26000001'], 'inTally');
  // The date reads stay (quick, proven); the read by number is tried again and still not trusted.
  assert.ok(ids.includes('SIDaySales') && !ids.includes('PIDayVouchers'), ids.join(','));
  assert.ok(!('TEST MOTORS 2026-27|number' in JSON.parse(fs.readFileSync(path.join(dir, 'quick.json'), 'utf8'))));
});

test("a quick read of a date's sales that misses one is not used", async (t) => {
  const fake = createFake({ types: TYPES, ledgers: LEDGERS });
  fake.state.vouchers['2026-12-01'] = [fake.voucher({ date: '2026-12-01', type: 'Spare Sales', number: '16/RS/26000001', party: 'Test Codealer One (10001TST)', amount: -1180 })];
  fake.state.hideFromQuick = '16/RS/26000001'; fake.state.noNumbers = true;
  const { call } = await setUp(t, fake);
  const check = asked(fake, () => call('import:check'));
  await check();
  const { r: v, ids } = await check();
  assert.equal(status(v)['16/RS/26000001'], 'inTally');
  assert.ok(ids.filter((x) => x === 'PIDayVouchers').length === 2, ids.join(','));
});

test('saved ledgers: kept with the check, typed ones never replaced, a saved one gone from Tally is looked for again', () => {
  let s = S.cleanSettings({ dealers: [{ code: '10001TST', ledger: 'Typed Ledger' }] });
  assert.equal(s.keepFound, true);
  s = S.saveFound(s, { '10001TST': 'Other', '20002TST': 'Test Codealer Two (20002TST)' });
  assert.deepEqual(s.dealers.map((d) => [d.code, d.ledger, d.from]), [['10001TST', 'Typed Ledger', 'set'], ['20002TST', 'Test Codealer Two (20002TST)', 'found']]);
  assert.equal(S.saveFound(s, { '20002TST': 'Test Codealer Two (20002TST)' }), null);
  const masters = { company: 'C', ledgers: [{ name: 'Renamed Two (20002TST)', group: 'Sundry Debtors' }], types: [] };
  const inv = { code: '20002TST' };
  assert.deepEqual(P.partyFor(s, inv, null, []), { ledger: 'Test Codealer Two (20002TST)', from: 'saved' });
  assert.deepEqual(P.partyFor(s, inv, masters, []), { ledger: 'Renamed Two (20002TST)', from: 'tally' });
  const again = S.saveFound(s, { '20002TST': 'Renamed Two (20002TST)' });
  assert.equal(again.dealers.find((d) => d.code === '20002TST').ledger, 'Renamed Two (20002TST)');
});

test('the sales amount goes to the SPARE PARTS cost centre, as a sale entered by hand', () => {
  const inv = { key: 'k', invoiceNo: '16/RS/1', invoiceDate: '2026-12-01', code: '10001TST', name: 'Test', taxable: 1000, gst: 180, total: 1180, roundOff: null, rates: [{ rate: 18, kind: 'local', taxable: 1000, cgst: 90, sgst: 90, igst: 0 }], codes: ['10001TST'], invoiceDates: ['2026-12-01'], problems: [], labour: 0, tcs: 0 };
  const s = S.cleanSettings({ voucherType: 'Spare Sales', salesLedger: 'Sales Spares 18%', cgstLedger: 'Output CGST', sgstLedger: 'Output SGST', igstLedger: 'Output IGST', roundLedger: 'Round Off' });
  assert.equal(s.costCentre, 'SPARE PARTS'); assert.equal(s.costCategory, 'Primary Cost Category');
  const masters = { company: 'C', types: TYPES, costCentres: ['SPARE PARTS'], ledgers: LEDGERS.map((l) => ({ ...l, costCentres: l.name === 'Sales Spares 18%' })) };
  const { voucher, problems } = P.buildVoucher(inv, s, masters);
  assert.deepEqual(problems, []);
  const xml = P.voucherXml(voucher);
  assert.match(xml, /<LEDGERNAME>Sales Spares 18%<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>No<\/ISPARTYLEDGER><AMOUNT>1000\.00<\/AMOUNT><CATEGORYALLOCATIONS\.LIST><CATEGORY>Primary Cost Category<\/CATEGORY><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><COSTCENTREALLOCATIONS\.LIST><NAME>SPARE PARTS<\/NAME><AMOUNT>1000\.00<\/AMOUNT><\/COSTCENTREALLOCATIONS\.LIST><\/CATEGORYALLOCATIONS\.LIST><\/LEDGERENTRIES\.LIST>/);
  assert.equal((xml.match(/CATEGORYALLOCATIONS\.LIST>/g) || []).length, 2, 'the sales line only, not GST or the party');
  assert.doesNotThrow(() => Tally.assertCreateVouchersOnly(P.importEnvelope(voucher, 'C')));
  // A cost centre missing in Tally holds the invoice; none in Settings, or a ledger without cost centres, posts none.
  assert.match(P.buildVoucher(inv, s, { ...masters, costCentres: ['SPARES'] }).problems.join(' '), /cost centre "SPARE PARTS" is not in Tally/);
  assert.doesNotMatch(P.voucherXml(P.buildVoucher(inv, { ...s, costCentre: '' }, masters).voucher), /CATEGORYALLOCATIONS/);
  assert.doesNotMatch(P.voucherXml(P.buildVoucher(inv, s, { ...masters, ledgers: LEDGERS }).voucher), /CATEGORYALLOCATIONS/);
});

test("0.1.4: a Tally that can't give the GST details still gives its ledgers, and dealer codes are found", async (t) => {
  const fake = createFake({ types: TYPES, ledgers: LEDGERS });
  fake.state.gstFails = true;
  const { call } = await setUp(t, fake);
  const v = await call('import:check');
  assert.deepEqual(v.codes.map((c) => [c.code, c.ledger]), [['10001TST', 'Test Codealer One (10001TST)'], ['20002TST', 'Test Codealer Two (20002TST)'], ['30003TST', 'Test Codealer Three (30003TST)']]);
  assert.equal(status(v)['16/RS/26000002'], 'ready');
});

test('0.1.4: no ledgers from Tally stops the check with a plain message, instead of every code not found', async (t) => {
  const fake = createFake({ types: TYPES, ledgers: [] });
  const { call } = await setUp(t, fake);
  await assert.rejects(call('import:check'), /Tally sent no ledgers/);
});

test('0.1.5: a saved ledger gone from Tally, or a Tally that refuses the read by name, falls back to the whole list', async (t) => {
  const fake = createFake({ types: TYPES, ledgers: LEDGERS.map((l) => ({ ...l })) });
  const { call } = await setUp(t, fake);
  const check = asked(fake, () => call('import:check'));
  await check();
  // The co-dealer's ledger is renamed in Tally: the read by name misses it, so the whole list is read and the code found again.
  fake.state.ledgers[1].name = 'Test Codealer Two Renamed (20002TST)';
  let { r: v, ids } = await check();
  assert.ok(ids.includes('SINamedLedgers') && ids.includes('PILedgerList'), ids.join(','));
  assert.equal(v.codes.find((c) => c.code === '20002TST').ledger, 'Test Codealer Two Renamed (20002TST)');
  assert.equal((await call('settings:get')).dealers.find((d) => d.code === '20002TST').ledger, 'Test Codealer Two Renamed (20002TST)');
  // A Tally that can't answer the read by name: the whole list (from memory, under 10 minutes) and the same result.
  fake.state.noNamed = true;
  ({ r: v, ids } = await check());
  assert.equal(status(v)['16/RS/26000003'], 'ready');
  assert.ok(v.codes.every((c) => c.ledger), JSON.stringify(v.codes));
  // A brand-new ledger: a code found in no cached ledger makes the list be read again from Tally.
  fake.state.noNamed = false;
  await call('settings:save', { dealers: [] });
  fake.state.ledgers.push({ name: 'Test Codealer Three New (30003TST)', group: 'Sundry Debtors', billWise: true });
  fake.state.ledgers.splice(2, 1);
  ({ r: v, ids } = await check());
  assert.equal(ids.filter((x) => x === 'PILedgerList').length, 1, ids.join(','));
  assert.equal(v.codes.find((c) => c.code === '30003TST').ledger, 'Test Codealer Three New (30003TST)');
});
