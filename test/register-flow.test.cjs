'use strict';
// Sales Import 0.1.7 end to end without Electron: warehouse Excel, then the tax register, check with the pretend Tally,
// Checked for the bills in one file only, a party name and a 28% rate set on the page, preview and post. Made-up data.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { dmsSheet, registerSheet } = require('./fixtures.cjs');
const { createFake } = require('./fake-tally.cjs');

function loadController(dataDir) {
  // The stand-in Excel library hands back the warehouse rows or the register rows, by the file's made-up content.
  const xlsx = { read: (buf) => ({ SheetNames: ['S'], Sheets: { S: String(buf) } }), utils: { sheet_to_json: (sh) => (sh === 'register' ? registerSheet() : dmsSheet()) } };
  const orig = Module._load;
  Module._load = function load(request, parent, ...rest) { if (request === 'xlsx') return xlsx; return orig.call(this, request, parent, ...rest); };
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}src${path.sep}controller`)) delete require.cache[k];
  let C;
  try { C = require('../src/controller.cjs'); } finally { Module._load = orig; }
  const win = { webContents: { send: () => {} }, isDestroyed: () => false };
  C.setup({ dataDir, getWindow: () => win, currentUser: () => 'Test User', dialog: {}, testFile: (kind) => (kind === 'out' ? '' : path.join(dataDir, kind === 'register' ? 'REG.xlsx' : 'WH.xlsx')) });
  return async (name, ...args) => C.handlers.get(name)(...args);
}

test('warehouse Excel, then the tax register: matched, register-only and warehouse-only bills', async (t) => {
  const fake = createFake({
    types: [{ name: 'Sales', parent: 'Sales' }, { name: 'Spare Sales', parent: 'Sales' }],
    ledgers: [
      { name: 'Test Codealer One (10001TST)', group: 'Sundry Debtors', billWise: true }, { name: 'Test Codealer Two (20002TST)', group: 'Sundry Debtors', billWise: true },
      { name: 'Test Codealer Nine', group: 'Sundry Debtors', billWise: true },
      ...['Sales Spares 18%', 'Interstate Sales Spares 18%', 'Output CGST 9%', 'Output SGST 9%', 'Output IGST 18%', 'Round Off', 'Sales Spares 28%', 'Output CGST 14%', 'Output SGST 14%'].map((name) => ({ name, group: 'Sales Accounts' })),
    ],
  });
  // 2600001 is already in Tally, entered by hand under the tax register's number.
  fake.state.vouchers['2026-12-15'] = [fake.voucher({ date: '2026-12-15', type: 'Spare Sales', number: 'RS/2600001', party: 'Test Codealer One (10001TST)', amount: -17936 })];
  const server = await fake.listen(0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sales-import-reg-'));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(dir, 'WH.xlsx'), 'warehouse'); fs.writeFileSync(path.join(dir, 'REG.xlsx'), 'register');
  const call = loadController(dir);
  await call('settings:save', { tally: { host: '127.0.0.1', port: server.address().port }, voucherType: 'Spare Sales', salesLedger: 'Sales Spares 18%', salesIgstLedger: 'Interstate Sales Spares 18%', cgstLedger: 'Output CGST 9%', sgstLedger: 'Output SGST 9%', igstLedger: 'Output IGST 18%', roundLedger: 'Round Off', costCentre: '' });
  await assert.rejects(call('register:open'), /warehouse Excel first/);
  await call('file:open');
  let v = await call('import:get');
  assert.ok(v.needRegister); assert.ok(v.rows.every((r) => /Upload the tax register/.test(r.reason)));
  const up = await call('register:open');
  assert.equal(up.bills, 5); assert.equal(up.others, 1); assert.deepEqual(up.warnings, []);
  assert.deepEqual(up.counts, { matched: 3, differ: 1, registerOnly: 2, warehouseOnly: 1 });
  v = await call('import:check');
  const st = () => Object.fromEntries(v.rows.map((r) => [r.invoice.invoiceNo, r.status]));
  assert.deepEqual(st(), { '16/RS/2600001': 'inTally', '16/RS/2600002': 'ready', '16/RS/2600003': 'ready', '16/RS/2600004': 'toCheck', '16/RS/2600009': 'toCheck', '16/RS/2600010': 'toCheck' });
  const row = (no) => v.rows.find((r) => r.invoice.invoiceNo === no);
  assert.match(row('16/RS/2600003').reason, /warehouse bill's total is 118\.00/);
  assert.deepEqual(v.ratesNeeded.map((x) => [x.rate, x.local, x.inter]), [['28', true, false]]);
  assert.deepEqual(v.names.map((n) => [n.name, n.ledger]), [['TEST CODEALER NINE', 'Test Codealer Nine'], ['TEST CODEALER ONE', 'Test Codealer One (10001TST)']]);
  // Checked for the two register-only bills; the 28% ledgers set on the page.
  v = (await call('register:check', ['16RS2600009', '16RS2600010'], true)).view;
  assert.equal(st()['16/RS/2600010'], 'unchecked');
  await call('rate:set', { rate: '28', sales: 'Sales Spares 28%', cgst: 'Output CGST 14%', sgst: 'Output SGST 14%' });
  v = await call('import:check');
  assert.equal(st()['16/RS/2600009'], 'ready'); assert.equal(st()['16/RS/2600010'], 'ready'); assert.equal(st()['16/RS/2600004'], 'toCheck');
  assert.deepEqual(v.ratesNeeded, []);
  // The party names found in Tally are saved, so the next check asks only for the ledgers in use, by name.
  const s = await call('settings:get');
  assert.deepEqual(s.parties.map((p) => [p.name, p.ledger, p.from]), [['TEST CODEALER NINE', 'Test Codealer Nine', 'found'], ['TEST CODEALER ONE', 'Test Codealer One (10001TST)', 'found']]);
  fake.state.asked = [];
  v = await call('import:check');
  assert.ok(!fake.state.asked.includes('PILedgerList'), fake.state.asked.join(','));
  const keys = v.rows.filter((r) => r.status === 'ready').map((r) => r.key);
  const p = await call('post:preview', keys);
  assert.equal(p.rows.length, 4);
  const r = await call('post:run', keys, p.expect);
  assert.equal(r.result.done.length, 4); assert.ok(r.result.landed.every((l) => l.found));
  const sent = (n) => fake.state.posted.find((x) => x.includes(`<VOUCHERNUMBER>${n}<`));
  assert.match(sent('16/RS/2600003'), /<AMOUNT>-130\.00<\/AMOUNT>/);
  assert.match(sent('16/RS/2600009'), /<LEDGERNAME>Test Codealer Nine<\/LEDGERNAME>.*<LEDGERNAME>Output CGST 14%<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>No<\/ISPARTYLEDGER><AMOUNT>140\.00/);
  assert.match(sent('16/RS/2600010'), /<LEDGERNAME>Round Off<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>No<\/ISPARTYLEDGER><AMOUNT>0\.05/);
  // The warehouse-only bill: Checked, then its own problem (labour) still holds it.
  v = (await call('register:check', ['16RS2600004'], true)).view;
  assert.match(v.rows.find((x) => x.invoice.invoiceNo === '16/RS/2600004').reason, /labour/);
  // A new warehouse Excel clears the tax register: it has to come again.
  await call('file:open');
  assert.ok((await call('import:get')).needRegister);
});
