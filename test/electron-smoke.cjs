'use strict';
// The real window against a pretend Tally: upload a made-up co-dealer spare sales Excel, check, set a missing dealer code's
// ledger on the Dealer codes page, check again, preview and post, save the Excel, light theme, Settings › Columns, and the
// wheel scrolling the page (0.1.3).
// LICENSE_TEST_OFF=1 LOGIN_TEST_USER='TEST USER' SHOTS=shots xvfb-run -a npx electron --no-sandbox --disable-gpu test/electron-smoke.cjs
const { app } = require('electron');
const path = require('node:path'), os = require('node:os'), fs = require('node:fs'), assert = require('node:assert');
const XLSX = require('xlsx');
const { salesSheet, dmsSheet, registerSheet } = require('./fixtures.cjs'); const { createFake } = require('./fake-tally.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'si-smoke-'));
app.setPath('userData', path.join(dir, 'data'));
const file = path.join(dir, 'TEST co-dealer spare sales.xlsx');
{ const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(salesSheet()), 'Sales'); XLSX.writeFile(wb, file); }
process.env.SI_TEST_FILE = file; process.env.SI_TEST_OUT = path.join(dir, 'out.xlsx');
// 0.1.7: the tax register, and a warehouse Excel that matches it (uploaded over the first one at the end).
const regFile = path.join(dir, 'TEST tax register.xlsx');
{ const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(registerSheet()), 'Register'); XLSX.writeFile(wb, regFile); }
process.env.SI_TEST_REGISTER = regFile;
const fake = createFake({
  types: [{ name: 'Sales', parent: 'Sales' }, { name: 'Spare Sales', parent: 'Sales' }],
  ledgers: [
    { name: 'Test Codealer One (10001TST)', group: 'Sundry Debtors', billWise: true }, { name: 'Test Codealer Two (20002TST)', group: 'Sundry Debtors', billWise: true },
    { name: 'Sales Spares 18%', group: 'Sales Accounts' }, { name: 'Interstate Sales Spares 18%', group: 'Sales Accounts' }, { name: 'Output CGST', group: 'Duties & Taxes' }, { name: 'Output SGST', group: 'Duties & Taxes' }, { name: 'Output IGST', group: 'Duties & Taxes' }, { name: 'Round Off', group: 'Indirect Expenses' },
  ],
});
fake.state.vouchers['2026-12-01'] = [fake.voucher({ date: '2026-12-01', type: 'Spare Sales', number: '16/RS/26000001', party: 'Test Codealer One (10001TST)', amount: -1180 })];
const problems = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let wc;
const js = (c) => wc.executeJavaScript(c);
async function until(c, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { if (await js(c)) return; await wait(100); } throw new Error(`Timed out: ${c} | ${await js("document.getElementById('message').textContent")}`); }
async function shot(n) { if (!process.env.SHOTS) return; await wait(250); fs.mkdirSync(process.env.SHOTS, { recursive: true }); fs.writeFileSync(path.join(process.env.SHOTS, `${n}.png`), (await wc.capturePage()).toPNG()); }
const click = (id) => js(`document.getElementById('${id}').click()`);
let port;
async function run() {
  await until("!document.body.classList.contains('booting')"); await shot('0-empty');
  await js(`si.saveSettings(${JSON.stringify({ tally: { host: '127.0.0.1', port }, voucherType: 'Spare Sales', salesLedger: 'Sales Spares 18%', salesIgstLedger: 'Interstate Sales Spares 18%', cgstLedger: 'Output CGST', sgstLedger: 'Output SGST', igstLedger: 'Output IGST', roundLedger: 'Round Off', needRegister: false })}).then(() => true)`);
  wc.reload(); await wait(400); await until("document.readyState === 'complete' && !document.body.classList.contains('booting')");
  assert.equal(await js("document.getElementById('whoName').textContent"), process.env.LOGIN_TEST_USER || 'TEST USER');
  await click('openFile'); await until("/4 invoices read, period 01\\/12\\/2026 to 02\\/12\\/2026, 2 rows not 16\\/RS left out/.test(document.getElementById('message').textContent)");
  await click('check'); await until("/^Checked\\. 2 ready to post, 1 already in Tally, 1 to check.* Took /.test(document.getElementById('message').textContent)"); assert.equal(await js("document.getElementById('periodText').textContent"), '01/12/2026 to 02/12/2026'); await shot('1-checked');
  // 0.1.3, scrolling (karty, 28 Dec 2026): the wheel over the top bar, the space beside the table or the table itself
  // scrolls the page; over the table, down first brings the whole table into view.
  const wheel = async (sel, dy, at = 'center') => {
    const r = await js(`(()=>{const b=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return {x:b.left,y:b.top,w:b.width,h:b.height};})()`);
    const x = Math.round(at === 'left' ? r.x + 12 : r.x + r.w / 2), y = Math.round(at === 'top' ? r.y + 10 : r.y + Math.min(r.h / 2, 60));
    wc.sendInputEvent({ type: 'mouseMove', x, y }); wc.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: -dy, canScroll: true }); await wait(250);
  };
  const top = () => js("document.getElementById('salesView').scrollTop");
  assert.ok(await js("document.getElementById('salesView').scrollHeight > document.getElementById('salesView').clientHeight + 50"), 'the page is taller than the window');
  await js("document.getElementById('salesView').scrollTop = 0"); await wheel('.topbar', 120); assert.ok(await top() > 0, 'wheel over the top bar scrolls the page');
  await js("document.getElementById('salesView').scrollTop = 0"); await wheel('#tableWrap', 120); assert.ok(await top() > 0, 'wheel over the table first scrolls the page');
  await js("document.getElementById('salesView').scrollTop = 0"); await wheel('.main', 120, 'left'); assert.ok(await top() > 0, 'wheel beside the table scrolls the page');
  const was = await top(); await wheel('.topbar', -120); assert.ok(await top() < was, 'and back up');
  await js("document.getElementById('salesView').scrollTop = 0");
  await js("document.querySelector('[data-page=codes]').click()"); await until("/30003TST/.test(document.getElementById('codeRows').textContent)");
  await js("(()=>{const i=document.querySelector('#codeRows [data-code=\"30003TST\"]');i.value='Test Codealer One (10001TST)';i.dispatchEvent(new Event('change',{bubbles:true}))})()");
  await until("/30003TST: Test Codealer One/.test(document.getElementById('toast').textContent)"); await shot('2-codes');
  await js("document.querySelector('[data-page=sales]').click()");
  await click('check'); await until("/^Checked\\. 3 ready to post/.test(document.getElementById('message').textContent)");
  await click('postTally'); await until("document.getElementById('postDialog').open && document.querySelectorAll('#postRows tr').length === 3"); await shot('3-preview');
  await click('postGo'); assert.match(await js("document.getElementById('postError').textContent"), /backup/); assert.equal(fake.state.posted.length, 0);
  await js("document.getElementById('backupOk').checked = true"); await click('postGo');
  await until("document.getElementById('doneDialog').open"); assert.match(await js("document.getElementById('doneBody').textContent"), /Posted\s*3/); assert.equal(fake.state.posted.length, 3); await shot('4-done');
  await click('doneOk'); await until("[...document.querySelectorAll('#rows tr')].every((tr) => /In Tally/.test(tr.textContent))");
  await click('saveExcel'); await until("/Saved/.test(document.getElementById('toast').textContent)"); assert.ok(XLSX.readFile(process.env.SI_TEST_OUT).Sheets.Sales);
  await js("document.querySelector('[data-page=activity]').click()"); await until("/3 of 3 posted/.test(document.getElementById('activityList').textContent)"); await shot('5-activity');
  await click('themeToggle'); await js("document.querySelector('[data-page=sales]').click()"); await shot('6-light');
  await click('openSettings'); await js("document.querySelector('#setNav [data-panel=columns]').click()"); await until("document.querySelectorAll('#columnRows tr').length >= 10"); await shot('7-light-columns');
  // Colours, as in Purchase Import: each palette, and Custom with its own background.
  await js("document.querySelector('#setNav [data-panel=look]').click()"); await until("document.querySelectorAll('#paletteList [data-palette]').length >= 4");
  await js("document.querySelector('#paletteList [data-palette=blue]') ? document.querySelector('#paletteList [data-palette=blue]').click() : document.querySelectorAll('#paletteList [data-palette]')[2].click()"); await shot('8-colours-palette');
  await js("document.querySelector('#paletteList [data-palette=custom]').click()"); await until("!document.getElementById('customBox').hidden");
  await js("(()=>{const i=document.getElementById('customBg');i.value='#3b2a1f';i.dispatchEvent(new Event('input',{bubbles:true}))})()");
  await until("document.documentElement.dataset.palette === 'custom' && document.getElementById('customBgHex').textContent === '#3b2a1f'"); await shot('9-colours-custom');
  await js("document.querySelector('#setNav [data-panel=people]').click()"); await until("/TEST USER|Nobody/.test(document.getElementById('people').textContent)");
  await js("document.getElementById('settingsDialog').close()");
  // 0.1.7 (karty, 2 Jan 2027): warehouse Excel, then the tax register; the bills in only one file wait for Checked, and
  // the 28% bill for its own ledgers.
  await js(`si.saveSettings(${JSON.stringify({ needRegister: true })})`);
  { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(dmsSheet()), 'Sales'); XLSX.writeFile(wb, file); }
  await js("document.querySelector('[data-page=sales]').click()");
  await click('openFile'); await until("/Next: upload the tax register/.test(document.getElementById('registerNote').textContent)"); await shot('10-needs-register');
  await click('openRegister'); await until("/3 matched, 2 only in the tax register, 1 only in the warehouse Excel/.test(document.getElementById('message').textContent)");
  assert.match(await js("document.getElementById('registerNote').textContent"), /3 bills in both files, 1 of them with other figures/);
  assert.ok(await js("document.getElementById('registerWarn').hidden"), 'the made-up register adds up');
  await click('check'); await until("/^Checked\\./.test(document.getElementById('message').textContent)");
  await until("!document.getElementById('ratesPanel').hidden && /28%/.test(document.getElementById('ratesRows').textContent)"); await shot('11-register-checked');
  await js("document.getElementById('showStatus').value='src:register'; document.getElementById('showStatus').dispatchEvent(new Event('change'))");
  await until("!document.getElementById('checkShown').hidden"); await click('checkShown');
  await until("/marked as checked/.test(document.getElementById('toast').textContent)");
  assert.equal(await js("document.querySelectorAll('#rows [data-checked]').length"), 1, 'only the warehouse-only bill is left to press Checked');
  await js("document.getElementById('showStatus').value=''; document.getElementById('showStatus').dispatchEvent(new Event('change'))"); await shot('12-register-rows');
  await js("document.querySelector('[data-page=codes]').click()"); await until("!document.getElementById('namesPanel').hidden"); await shot('13-names');
  assert.deepEqual(problems, []);
}
fake.listen(0).then((server) => {
  port = server.address().port;
  app.on('web-contents-created', (_e, c) => { wc = c; c.on('console-message', (e) => { if (e.level === 'error' || /Content Security|Uncaught/.test(e.message || '')) problems.push(e.message); });
    c.once('did-finish-load', () => run().then(() => { console.log('WINDOW TEST OK'); app.exit(0); }, async (e) => { await shot('fail').catch(() => {}); console.error(e, problems); app.exit(1); })); });
  require('../src/main.cjs');
});
