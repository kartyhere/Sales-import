'use strict';
// Sales Import's handlers (src/controller.cjs) without Electron: the Excel library is stood in for, the data folder is a
// fresh temporary one, and upload → check → preview → post runs against the pretend Tally (HTTP).
// All data is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { salesSheet } = require('./fixtures.cjs');
const { createFake } = require('./fake-tally.cjs');

function loadController(dataDir, sheet) {
  const xlsx = { read: () => ({ SheetNames: ['Sales'], Sheets: { Sales: {} } }), utils: { sheet_to_json: () => sheet() } };
  const orig = Module._load;
  Module._load = function load(request, parent, ...rest) { if (request === 'xlsx') return xlsx; return orig.call(this, request, parent, ...rest); };
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}src${path.sep}controller`)) delete require.cache[k];
  let C;
  try { C = require('../src/controller.cjs'); } finally { Module._load = orig; }
  const win = { webContents: { send: () => {} }, isDestroyed: () => false };
  C.setup({ dataDir, getWindow: () => win, currentUser: () => 'Test User', dialog: {}, testFile: (kind) => (kind === 'out' ? '' : path.join(dataDir, 'TEST.xlsx')) });
  return async (name, ...args) => { const fn = C.handlers.get(name); return fn(...args); };
}

test('Sales Import: upload, check, dealer codes, preview and post', async (t) => {
  const fake = createFake({
    types: [{ name: 'Sales', parent: 'Sales' }, { name: 'Spare Sales', parent: 'Sales' }, { name: 'Purchase', parent: 'Purchase' }],
    ledgers: [
      { name: 'Test Codealer One (10001TST)', group: 'Sundry Debtors', billWise: true, gstin: '32ZZZPZ0000Z1Z0' },
      { name: 'Test Codealer Two (20002TST)', group: 'Sundry Debtors', billWise: true, gstin: '33ZZZPZ0000Z1Z0' },
      { name: 'Sales Spares 18%', group: 'Sales Accounts' }, { name: 'Interstate Sales Spares 18%', group: 'Sales Accounts' }, { name: 'Output CGST', group: 'Duties & Taxes' }, { name: 'Output SGST', group: 'Duties & Taxes' }, { name: 'Output IGST', group: 'Duties & Taxes' }, { name: 'Round Off', group: 'Indirect Expenses' },
    ],
  });
  fake.state.vouchers['2026-12-01'] = [fake.voucher({ date: '2026-12-01', type: 'Spare Sales', number: '16/RS/26000001', party: 'Test Codealer One (10001TST)', amount: -1180 })];
  const server = await fake.listen(0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sales-import-test-'));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const port = server.address().port;
  fs.writeFileSync(path.join(dir, 'TEST.xlsx'), 'made-up');
  const call = loadController(dir, salesSheet);
  await call('settings:save', { needRegister: false, tally: { host: '127.0.0.1', port }, voucherType: 'Spare Sales', salesLedger: 'Sales Spares 18%', salesIgstLedger: 'Interstate Sales Spares 18%', cgstLedger: 'Output CGST', sgstLedger: 'Output SGST', igstLedger: 'Output IGST', roundLedger: 'Round Off' });
  const up = await call('file:open');
  assert.equal(up.invoices, 4); assert.equal(up.others, 2);
  let v = await call('import:check');
  const st = () => Object.fromEntries(v.rows.map((r) => [r.invoice.invoiceNo, r.status]));
  assert.deepEqual(st(), { '16/RS/26000001': 'inTally', '16/RS/26000002': 'ready', '16/RS/26000003': 'ready', '16/RS/26000004': 'toCheck' });
  assert.deepEqual(v.codes.map((c) => [c.code, !!c.ledger]), [['10001TST', true], ['20002TST', true], ['30003TST', false]]);
  await call('dealer:set', '30003TST', 'Test Codealer One (10001TST)');
  v = await call('import:get');
  assert.equal(st()['16/RS/26000004'], 'unchecked');
  v = await call('import:check');
  assert.equal(st()['16/RS/26000004'], 'ready');
  const keys = v.rows.filter((r) => r.status === 'ready').map((r) => r.key);
  const p = await call('post:preview', keys);
  assert.equal(p.rows.length, 3);
  const r = await call('post:run', keys, p.expect);
  assert.equal(r.moved, false); assert.equal(r.result.done.length, 3); assert.ok(r.result.landed.every((l) => l.found));
  v = r.view;
  assert.ok(v.rows.every((x) => x.status === 'inTally'), JSON.stringify(st()));
  const sent = fake.state.posted.find((x) => x.includes('16/RS/26000003'));
  assert.match(sent, /<LEDGERNAME>Test Codealer Two \(20002TST\)<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes<\/ISPARTYLEDGER><AMOUNT>-2360\.00/);
  assert.match(sent, /<NARRATION>Counter Sales\(Spare\)<\/NARRATION>/); assert.doesNotMatch(sent, /PARTYGSTIN|STATENAME/);
  await assert.rejects(call('post:run', keys, (await call('post:preview', keys)).expect), /Nothing to post/);
  assert.equal(fake.state.posted.length, 3);
  assert.equal((await call('log:get'))[0].bills.filter((b) => b.result === 'posted').length, 3);
  // Kept on this computer: the settings and the posted list survive a restart of the app.
  const again = loadController(dir, salesSheet);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'posted.json'), 'utf8'))).length, 3);
  assert.equal((await again('settings:get')).voucherType, 'Spare Sales');
});
