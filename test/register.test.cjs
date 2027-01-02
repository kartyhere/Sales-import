'use strict';
// Sales Import 0.1.7: the tax register read, matched to the warehouse Excel, and posted with its own figures. Made-up data.
const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('../src/sales.cjs');
const S = require('../src/settings.cjs');
const P = require('../src/plan.cjs');
const R = require('../src/register.cjs');
const { dmsSheet, registerSheet } = require('./fixtures.cjs');

const settings = (x = {}) => S.cleanSettings({ voucherType: 'Spare Sales', salesLedger: 'Sales Spares 18%', salesIgstLedger: 'Interstate Sales Spares 18%', cgstLedger: 'Output CGST 9%', sgstLedger: 'Output SGST 9%', igstLedger: 'Output IGST 18%', roundLedger: 'Round Off', ...x });
const masters = () => ({
  company: 'TEST MOTORS', costCentres: [], types: [{ name: 'Sales', parent: 'Sales' }, { name: 'Spare Sales', parent: 'Sales' }],
  ledgers: ['Sales Spares 18%', 'Interstate Sales Spares 18%', 'Output CGST 9%', 'Output SGST 9%', 'Output IGST 18%', 'Round Off', 'Sales Spares 28%', 'Output CGST 14%', 'Output SGST 14%'].map((name) => ({ name, group: 'Sales Accounts' }))
    .concat([{ name: 'Test Codealer One (10001TST)', group: 'Sundry Debtors', billWise: true }, { name: 'Test Codealer Two (20002TST)', group: 'Sundry Debtors', billWise: true }, { name: 'Test Codealer Nine', group: 'Sundry Debtors', billWise: true }]),
});
const warehouse = () => X.invoicesFrom(X.readBook([{ name: 'W', aoa: dmsSheet() }]).lines);
const register = () => R.readBook([{ name: 'Register', aoa: registerSheet() }], { prefix: '16/RS' });

test('reads the tax register by its headings: rates from the tax columns, Total row and other series left out', () => {
  const b = register();
  assert.deepEqual(b.period, { from: '2026-12-15', to: '2026-12-17' });
  assert.deepEqual(b.bills.map((x) => x.billNo), ['RS/2600001', 'RS/2600002', 'RS/2600003', 'RS/2600009', 'RS/2600010']);
  assert.deepEqual(b.others.map((o) => o.invoiceNo), ['AS/2600011']);
  assert.equal(b.skipped.length, 1); assert.match(b.skipped[0].why, /Total row/);
  assert.deepEqual(b.taxColumns, ['CGST @ 9%', 'SGST @ 9%', 'IGST @ 18%', 'CGST @ 14%', 'SGST @ 14%']);
  const [one, two, , nine, ten] = b.bills;
  assert.equal(one.taxable, 15200); assert.deepEqual(one.rates.map((r) => [r.kind, r.rate, r.taxable, r.cgst, r.sgst]), [['local', 18, 15200, 1368, 1368]]);
  assert.deepEqual(two.rates.map((r) => [r.kind, r.rate, r.igst]), [['inter', 18, 180]]);
  assert.deepEqual(nine.rates.map((r) => [r.kind, r.rate, r.cgst]), [['local', 28, 140]]);
  assert.equal(ten.taxable, 1399.95); assert.equal(ten.total, 1652); assert.equal(ten.fileRound, 0);
  assert.ok(b.bills.every((x) => !x.problems.length), JSON.stringify(b.bills.map((x) => x.problems)));
  assert.throws(() => R.readBook([{ name: 'W', aoa: dmsSheet() }]), /not the tax register/);
});

test('matches 16/RS/… to RS/…; the register figures post; register-only and warehouse-only wait for Checked', () => {
  const { invoices, counts } = R.reconcile(warehouse(), register().bills, '16/RS');
  assert.deepEqual(counts, { matched: 3, differ: 1, registerOnly: 2, warehouseOnly: 1 });
  const by = Object.fromEntries(invoices.map((i) => [i.invoiceNo, i]));
  assert.deepEqual(Object.keys(by).sort(), ['16/RS/2600001', '16/RS/2600002', '16/RS/2600003', '16/RS/2600004', '16/RS/2600009', '16/RS/2600010']);
  assert.equal(by['16/RS/2600001'].source, 'matched'); assert.equal(by['16/RS/2600001'].code, '10001TST'); assert.equal(by['16/RS/2600001'].key, '16RS2600001');
  assert.deepEqual(by['16/RS/2600001'].altNumbers, ['RS/2600001']);
  assert.equal(by['16/RS/2600003'].total, 130); assert.match(by['16/RS/2600003'].notes.join(' '), /warehouse bill's total is 118\.00; the tax register's 130\.00 is posted/);
  assert.equal(by['16/RS/2600004'].source, 'warehouse'); assert.ok(by['16/RS/2600004'].needsCheck);
  assert.equal(by['16/RS/2600009'].source, 'register'); assert.equal(by['16/RS/2600009'].code, ''); assert.equal(by['16/RS/2600009'].partyName, 'TEST CODEALER NINE');

  const s = settings(), m = masters();
  const v = (no, st = s) => P.buildVoucher(by[no], st, m);
  // Matched: the register's own figures, party from the warehouse's dealer code.
  const one = v('16/RS/2600001');
  assert.deepEqual(one.problems, []); assert.equal(one.voucher.party, 'Test Codealer One (10001TST)'); assert.equal(one.voucher.number, '16/RS/2600001'); assert.equal(one.voucher.total, 1793600);
  const three = v('16/RS/2600003');
  assert.deepEqual(three.problems, []);
  assert.deepEqual(three.voucher.lines.map((l) => [l.ledger, l.paise]), [['Sales Spares 18%', 11030], ['Output CGST 9%', 993], ['Output SGST 9%', 993], ['Round Off', -16]]);
  // Register only: Checked first; the party by its name.
  const ten = v('16/RS/2600010');
  assert.match(ten.problems.join(' '), /Only in the tax register.*press Checked/);
  assert.equal(ten.voucher.party, 'Test Codealer One (10001TST)');
  const tenOk = P.buildVoucher({ ...by['16/RS/2600010'], checked: true }, s, m);
  assert.deepEqual(tenOk.problems, []);
  // Total 5 paise over taxable + GST, though the register's Rounded Off Amount says 0.00: the 5 paise go to round off.
  assert.deepEqual(tenOk.voucher.lines.map((l) => [l.ledger, l.paise]), [['Sales Spares 18%', 139995], ['Output CGST 9%', 12600], ['Output SGST 9%', 12600], ['Round Off', 5]]);
  // 28%: no ledgers for that rate in Settings, so none is guessed; set on the page, it posts to them.
  const nine = P.buildVoucher({ ...by['16/RS/2600009'], checked: true }, s, m);
  assert.match(nine.problems.join(' '), /No sales within the state, CGST, SGST ledger for GST 28% \(the ledgers in Settings are for 18%\)/);
  assert.doesNotMatch(nine.problems.join(' '), /round off/);
  assert.equal(nine.voucher.party, 'Test Codealer Nine');
  const s28 = S.setRate(s, { rate: '28', sales: 'Sales Spares 28%', cgst: 'Output CGST 14%', sgst: 'Output SGST 14%' });
  const nine28 = P.buildVoucher({ ...by['16/RS/2600009'], checked: true }, s28, m);
  assert.deepEqual(nine28.problems, []);
  assert.deepEqual(nine28.voucher.lines.map((l) => [l.ledger, l.paise]), [['Sales Spares 28%', 100000], ['Output CGST 14%', 14000], ['Output SGST 14%', 14000]]);
  // Warehouse only: Checked, then its own checks (this one has labour, so it still waits).
  assert.match(v('16/RS/2600004').problems.join(' '), /Not in the tax register/);
  assert.match(P.buildVoucher({ ...by['16/RS/2600004'], checked: true }, s, m).problems.join(' '), /labour/);
  // A party name with no ledger anywhere: asked for, never guessed; set on the page, it is used.
  const lost = { ...by['16/RS/2600009'], partyName: 'NOBODY TRADERS', checked: true };
  assert.match(P.buildVoucher(lost, s28, m).problems.join(' '), /No party ledger for "NOBODY TRADERS"/);
  assert.equal(P.buildVoucher(lost, S.setParty(s28, 'Nobody Traders', 'Test Codealer Nine'), m).voucher.partyFrom, 'set');
});

test('already in Tally under the register number (entered by hand) is found', () => {
  const { invoices } = R.reconcile(warehouse(), register().bills, '16/RS');
  const inv = invoices.find((i) => i.invoiceNo === '16/RS/2600010');
  const hand = { number: 'RS/2600010', reference: '', type: 'Spare Sales', party: 'Test Codealer One (10001TST)', date: '2026-12-17', entries: [{ ledger: 'Test Codealer One (10001TST)', side: 'Dr', amount: 165200, bills: [] }] };
  assert.equal(P.findInTally(inv, [hand], 'Test Codealer One (10001TST)').length, 1);
  assert.equal(R.matchKey('16/RS/26002001'), X.norm('RS/26002001'));
  assert.deepEqual(R.seriesOf('16/RS'), { code: '16/', series: 'RS' });
});
