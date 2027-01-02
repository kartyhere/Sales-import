'use strict';
// Sales Import page (0.1.0; first built inside BOH 1.0.239). Every value shown is escaped; no inline handlers (strict CSP).
(() => {
  const api = window.si;
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inr = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const paise = (p) => inr(p / 100);
  const dmy = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '–');
  const STATUS = { inTally: ['In Tally', 'ok'], ready: ['Ready', ''], toCheck: ['To check', 'attn'], posted: ['Posted', 'ok'], unchecked: ['Not checked', ''] };
  const FROM = { set: 'Set for this code', saved: 'Saved from Tally', tally: 'Code in the Tally ledger name' };
  const FROM_NAME = { set: 'Set for this name', saved: 'Saved from Tally', tally: 'Tally ledger with this name' };
  // 0.1.7: where an invoice comes from once the tax register is in.
  const SOURCE = { matched: ['Both files', ''], register: ['Tax register only', 'attn'], warehouse: ['Warehouse only', 'attn'] };
  const tickable = (r) => r.status === 'ready';
  const state = { info: null, settings: null, view: null, ticks: new Set(), masters: null, busy: false, plan: null, page: 'sales' };

  // ---------- theme (as Purchase Import, BOH 1.0.238) ----------
  // Graphite (default), Black, Blue and green, or Custom, as in Bank Receipt Check; Custom's light or dark follows its
  // background, so the top-bar button is off there.
  const Theme = window.BRCTheme;
  function themeButton() {
    const t = Theme.current(), b = $('themeToggle'), custom = t.palette === 'custom';
    $('themeIcon').textContent = t.mode === 'dark' ? '☀' : '☾';
    b.disabled = custom;
    b.title = custom ? 'Custom colours: light or dark follows your background (Settings › Colours)' : 'Switch theme';
    b.setAttribute('aria-label', custom ? b.title : t.mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  }
  window.addEventListener('pi-theme', () => { themeButton(); if ($('settingsDialog').open) showLook(); });
  $('themeToggle').addEventListener('click', () => { const t = Theme.current(); if (t.palette !== 'custom') Theme.apply({ ...t, mode: t.mode === 'dark' ? 'light' : 'dark' }, true); });

  // Settings › Colours: shows at once and is kept on this computer (not part of Save).
  const swatch = (c) => `<i data-c="${esc(c)}"></i>`;
  function paletteSeeds(key, mode) {
    if (key === 'graphite') return mode === 'light' ? ['#e4e3df', '#101014', '#1659c4'] : ['#121316', '#f2f1ee', '#74aaff'];
    if (key === 'custom') { const c = Theme.current().custom; return [c.bg, c.primary, c.highlight]; }
    const p = Theme.PALETTES[key][mode] || Theme.PALETTES[key].dark; return [p.bg, p.primary, p.highlight];
  }
  function showLook() {
    const t = Theme.current();
    $('paletteList').innerHTML = Object.entries(Theme.PALETTES).map(([key, p]) => `<button type="button" class="nav-button palette${t.palette === key ? ' current' : ''}" role="radio" aria-checked="${t.palette === key}" data-palette="${esc(key)}"><span class="swatches">${paletteSeeds(key, t.mode).map(swatch).join('')}</span><span class="nav-text">${esc(p.name)}<small>${esc(p.note)}</small></span></button>`).join('');
    // Swatch colours go through the CSSOM (the page's CSP allows no inline style attributes).
    for (const i of $('paletteList').querySelectorAll('i[data-c]')) i.style.background = i.dataset.c;
    const custom = t.palette === 'custom';
    $('modeDark').setAttribute('aria-pressed', String(t.mode === 'dark'));
    $('modeLight').setAttribute('aria-pressed', String(t.mode === 'light'));
    $('modeDark').hidden = custom; $('modeLight').hidden = custom;
    $('modeNote').textContent = custom ? `Custom colours are ${t.mode}, from the background you picked.` : '';
    $('customBox').hidden = !custom;
    for (const [id, k] of [['customBg', 'bg'], ['customPrimary', 'primary'], ['customHighlight', 'highlight']]) {
      if (document.activeElement !== $(id)) $(id).value = t.custom[k];
      $(`${id}Hex`).textContent = t.custom[k];
    }
  }
  $('paletteList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-palette]'); if (!b) return;
    Theme.apply({ ...Theme.current(), palette: b.dataset.palette }, true);
    const again = $('paletteList').querySelector(`[data-palette="${CSS.escape(b.dataset.palette)}"]`); if (again) again.focus();
  });
  $('modeDark').addEventListener('click', () => Theme.apply({ ...Theme.current(), mode: 'dark' }, true));
  $('modeLight').addEventListener('click', () => Theme.apply({ ...Theme.current(), mode: 'light' }, true));
  for (const [id, k] of [['customBg', 'bg'], ['customPrimary', 'primary'], ['customHighlight', 'highlight']]) {
    $(id).addEventListener('input', () => { const t = Theme.current(); Theme.apply({ ...t, custom: { ...t.custom, [k]: $(id).value } }, true); });
  }
  $('customReset').addEventListener('click', () => Theme.apply({ ...Theme.current(), custom: { ...Theme.CUSTOM_DEFAULT } }, true));


  // ---------- messages ----------
  function say(text, kind = '') { const m = $('message'); m.textContent = text || ''; m.className = `message ${kind}`; }
  let toastTimer = null;
  function toast(text, bad) { const t = $('toast'); t.textContent = text; t.className = `toast${bad ? ' bad' : ''}`; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4200); }
  function busy(on) {
    state.busy = on;
    for (const id of ['openFile', 'openRegister', 'check', 'postTally', 'saveExcel', 'goCodes']) $(id).disabled = on || $(id).dataset.off === '1';
  }
  api.onProgress((p) => {
    const box = $('postDialog').open ? $('postProgress') : $('progress');
    for (const other of [$('progress'), $('postProgress')]) if (other !== box) other.hidden = true;
    if (p.done >= p.total && p.label === 'Done.') { box.hidden = true; return; }
    box.hidden = false;
    const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
    box.querySelector('i').style.width = `${pct}%`;
    box.querySelector('.bar').setAttribute('aria-valuenow', String(pct));
    box.querySelector('.plabel').textContent = p.label;
    const count = box.querySelector('.pcount');
    if (count) count.textContent = p.phase === 'post' && p.total && p.label.indexOf('Reading') !== 0 ? `${Math.min(p.done, p.total)} of ${p.total} posted` : '';
  });
  let posting = false;
  $('postDialog').addEventListener('cancel', (e) => { if (posting) e.preventDefault(); });

  // ---------- pages ----------
  function showPage(page) {
    if (state.busy) return;
    state.page = page;
    $('salesView').hidden = page !== 'sales'; $('codesView').hidden = page !== 'codes'; $('activityView').hidden = page !== 'activity';
    for (const b of document.querySelectorAll('[data-page]')) b.classList.toggle('current', b.dataset.page === page);
    $('pageTitle').textContent = { sales: 'Co-dealer spare sales', codes: 'Dealer codes', activity: 'Activity' }[page];
    if (page === 'codes') drawCodes();
    if (page === 'activity') showActivity();
  }
  for (const b of document.querySelectorAll('[data-page]')) b.addEventListener('click', () => showPage(b.dataset.page));
  $('goCodes').addEventListener('click', () => showPage('codes'));

  // ---------- the sales page ----------
  async function load(keepTicks) {
    state.view = await api.importView();
    const ready = new Set(state.view.rows.filter(tickable).map((r) => r.key));
    state.ticks = keepTicks ? new Set([...state.ticks].filter((k) => ready.has(k))) : ready;
    render();
    if (state.page === 'codes') drawCodes();
  }
  function setupProblems() {
    const s = state.settings;
    const missing = [!s.voucherType && 'voucher type', !s.salesLedger && 'sales ledger (within the state)', !s.salesIgstLedger && 'sales ledger (other states)', !(s.cgstLedger && s.sgstLedger) && 'CGST/SGST ledgers', !s.igstLedger && 'IGST ledger', !s.roundLedger && 'round-off ledger'].filter(Boolean);
    return missing;
  }
  function render() {
    const v = state.view; if (!v) return;
    drawFailed(); drawLeftOut(); drawRegister(); drawRates();
    const per = v.upload && v.upload.period;
    $('periodText').textContent = per ? `${dmy(per.from)} to ${dmy(per.to)}` : v.dates.length ? `${dmy(v.dates[0])} to ${dmy(v.dates[v.dates.length - 1])} (bill dates)` : '–';
    const u = v.upload;
    $('fileInfo').textContent = u ? `${u.fileName}, sheet ${u.sheet}: ${v.rows.length} invoice${v.rows.length === 1 ? '' : 's'} from ${u.lines} row${u.lines === 1 ? '' : 's'}.${v.checkedAt ? ` Checked with Tally (${v.company}) at ${new Date(v.checkedAt).toLocaleString('en-IN')}.` : ''}` : '';
    const probs = setupProblems();
    $('setupNote').hidden = !probs.length;
    $('setupNote').innerHTML = probs.length ? `<strong>Settings to fill in before posting.</strong> No ${probs.map(esc).join(', ')}. Open Settings.` : '';
    const s = v.summary;
    const card = (label, x, cls = '') => `<div class="card ${cls}"><span>${esc(label)}</span><strong>${x.count}</strong><small>₹ ${inr(x.amount)}</small></div>`;
    $('summary').innerHTML = v.rows.length ? card('Invoices in the import', s.all) + card('In Tally', { count: s.inTally.count + s.posted.count, amount: s.inTally.amount + s.posted.amount }, 'ok') + card('Ready to post', s.ready, s.ready.count ? 'attn' : '') + card('To check', s.toCheck, s.toCheck.count ? 'bad' : '') : '';
    $('tableTools').hidden = $('tableWrap').hidden = !v.rows.length;
    $('emptySales').hidden = !!v.rows.length;
    drawRows();
    const checked = !!v.checkedAt;
    const set = (n, st, label) => { const el = document.querySelector(`[data-step="${n}"]`); el.dataset.state = st; el.querySelector('.step-state').textContent = label; };
    const noParty = v.codes.filter((c) => !c.ledger).length + (v.names || []).filter((c) => !c.ledger).length;
    const reg = v.register, hasFile = !!(v.upload || v.rows.length);
    set(1, hasFile ? 'done' : 'next', hasFile ? (v.upload ? `${v.upload.invoices} bill${v.upload.invoices === 1 ? '' : 's'}` : 'Done') : 'Start here');
    set(2, !hasFile ? 'wait' : reg ? 'done' : 'next', reg ? `${reg.bills} bill${reg.bills === 1 ? '' : 's'}` : hasFile ? 'Next' : 'Waiting');
    set(3, !v.rows.length || v.needRegister ? 'wait' : checked ? 'done' : 'next', checked ? 'Checked' : v.rows.length && !v.needRegister ? 'Next' : 'Waiting');
    set(4, !v.rows.length ? 'wait' : noParty ? 'next' : 'done', !v.rows.length ? 'Waiting' : noParty ? `${noParty} without a ledger` : 'All set');
    set(5, checked && s.ready.count ? 'next' : 'wait', s.ready.count ? `${s.ready.count} ready` : checked ? 'Nothing to post' : 'Waiting');
    set(6, 'wait', 'Optional');
    $('salesBadge').hidden = !s.ready.count; $('salesBadge').textContent = String(s.ready.count);
    $('codesBadge').hidden = !noParty; $('codesBadge').textContent = String(noParty);
    for (const id of ['check', 'goCodes', 'saveExcel']) $(id).dataset.off = v.rows.length ? '' : '1';
    $('openRegister').dataset.off = hasFile ? '' : '1';
    $('postTally').dataset.off = s.ready.count ? '' : '1';
    busy(state.busy);
    updateTicks();
  }
  const roundOf = (r) => r.voucher.lines.filter((l) => l.what === 'round off').reduce((x, l) => x + l.paise, 0);
  function drawRows() {
    const v = state.view;
    if (!v.rows.length) { $('rows').innerHTML = ''; return; }
    $('rows').innerHTML = v.rows.map((r) => {
      const i = r.invoice, [label, cls] = STATUS[r.status] || [r.status, ''];
      const done = r.status === 'inTally' || r.status === 'posted';
      // A bill only in the tax register has no dealer code: its party ledger is set for its party name (0.1.7).
      const byName = !i.code && i.partyName;
      const target = byName ? `data-name="${esc(i.partyName)}" aria-label="Party ledger for ${esc(i.partyName)}"` : `data-code="${esc(i.code)}" aria-label="Party ledger for dealer code ${esc(i.code)}"`;
      const party = `<input class="party-input${r.voucher.party ? '' : ' bad'}" data-list="ledgerList" ${target} value="${esc(r.voucher.party)}" placeholder="Type the Tally ledger"${done ? ' disabled' : ''}>${r.voucher.partyFrom && r.voucher.partyFrom !== 'set' ? `<small class="from">${esc((byName ? FROM_NAME : FROM)[r.voucher.partyFrom])}</small>` : ''}`;
      const [srcLabel, srcCls] = SOURCE[i.source] || ['Warehouse Excel', ''];
      const differ = i.source === 'matched' && (i.notes || []).length;
      const src = i.source ? `<span class="pill ${differ ? 'attn' : srcCls}">${esc(differ ? 'Figures differ' : srcLabel)}</span>${i.register && i.register.billNo ? `<small class="from">${esc(i.register.billNo)}</small>` : ''}` : '–';
      // Checked (0.1.7): a bill in only one of the two files posts once it has been looked over here.
      const checkBtn = i.needsCheck && !done ? (i.checked ? ` <button type="button" class="small secondary" data-uncheck="${esc(r.key)}">Undo Checked</button>` : ` <button type="button" class="small" data-checked="${esc(r.key)}">Checked</button>`) : '';
      const find = `${i.invoiceNo} ${i.register ? i.register.billNo : ''} ${i.code} ${i.name} ${i.partyName || ''} ${r.voucher.party}`.toUpperCase();
      return `<tr data-key="${esc(r.key)}" data-status="${esc(r.status)}" data-src="${esc(i.source || '')}${differ ? ' differ' : ''}" data-needs="${i.needsCheck && !i.checked && !done ? '1' : ''}" data-find="${esc(find)}">`
        + `<td>${tickable(r) ? `<input type="checkbox" data-tick="${esc(r.key)}"${state.ticks.has(r.key) ? ' checked' : ''} aria-label="Post ${esc(i.invoiceNo)}">` : ''}</td>`
        + `<td><span class="pill ${cls}">${esc(label)}</span></td><td>${esc(dmy(i.invoiceDate))}</td>`
        + `<td>${esc(i.invoiceNo)}${i.lineCount > 1 ? `<small class="from">${i.lineCount} rows</small>` : ''}</td><td>${src}</td><td class="code">${esc(i.code || '–')}</td><td class="sup">${esc(i.name || '–')}</td><td>${party}</td>`
        + `<td class="num">${inr(i.taxable)}</td><td class="num">${inr(i.gst)}</td><td class="num">${paise(roundOf(r))}</td><td class="num">${paise(r.voucher.total)}</td>`
        + `<td class="note${r.status === 'toCheck' ? ' bad' : ''}">${esc(r.reason)}${checkBtn}</td></tr>`;
    }).join('');
    applyView();
  }
  function applyView() {
    const q = $('find').value.trim().toUpperCase(), st = $('showStatus').value;
    const rows = [...$('rows').querySelectorAll('tr[data-key]')];
    let shown = 0;
    const src = st.startsWith('src:') ? st.slice(4) : '';
    let needs = 0;
    for (const tr of rows) { const ok = (!q || tr.dataset.find.includes(q)) && (!st || (src ? tr.dataset.src.split(' ').includes(src) : tr.dataset.status === st)); tr.classList.toggle('is-hidden', !ok); if (ok) shown += 1; if (ok && tr.dataset.needs) needs += 1; }
    $('shownCount').textContent = q || st ? `Showing ${shown} of ${rows.length}` : '';
    $('checkShown').hidden = !needs;
    $('checkShown').textContent = `Mark ${needs} shown as checked`;
  }
  $('find').addEventListener('input', applyView);
  $('showStatus').addEventListener('change', applyView);
  function updateTicks() {
    const v = state.view; if (!v) return;
    const picked = v.rows.filter((r) => state.ticks.has(r.key));
    $('tickTotals').textContent = picked.length ? `${picked.length} ticked · ₹ ${paise(picked.reduce((x, r) => x + r.voucher.total, 0))}` : 'None ticked';
    $('postTally').textContent = picked.length ? `Post ${picked.length} ticked sale${picked.length === 1 ? '' : 's'}…` : 'Post ticked sales…';
  }
  $('rows').addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.tick) { if (t.checked) state.ticks.add(t.dataset.tick); else state.ticks.delete(t.dataset.tick); updateTicks(); return; }
    if (t.dataset.code !== undefined) await setLedger(t.dataset.code, t.value);
    else if (t.dataset.name !== undefined) await setPartyLedger(t.dataset.name, t.value);
  });
  async function setPartyLedger(name, ledger) {
    try { state.settings = await api.setParty(name, ledger.trim()); await load(true); toast(ledger.trim() ? `${name}: ${ledger.trim()}` : `${name}: found by itself again`); }
    catch (e) { toast(e.message, true); }
  }
  // Checked, or taken back (0.1.7): Check with Tally again after, as for any change.
  async function setChecked(keys, on) {
    try { const r = await api.setChecked(keys, on); state.view = r.view; render(); toast(on ? `${r.changed} marked as checked. Check with Tally again before posting.` : 'Taken back: that bill waits To check again.'); }
    catch (e) { toast(e.message, true); }
  }
  $('rows').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-checked],[data-uncheck]'); if (!b) return;
    if (b.dataset.checked) await setChecked([b.dataset.checked], true); else await setChecked([b.dataset.uncheck], false);
  });
  $('checkShown').addEventListener('click', async () => {
    const keys = [...$('rows').querySelectorAll('tr[data-key]:not(.is-hidden)')].filter((tr) => tr.dataset.needs).map((tr) => tr.dataset.key);
    if (keys.length) await setChecked(keys, true);
  });
  async function setLedger(code, ledger) {
    try { state.settings = await api.setDealer(code, ledger.trim()); await load(true); toast(ledger.trim() ? `${code}: ${ledger.trim()}` : `${code}: found by itself again`); }
    catch (e) { toast(e.message, true); }
  }
  $('selectReady').addEventListener('click', () => {
    for (const tr of $('rows').querySelectorAll('tr[data-key]:not(.is-hidden)')) { const box = tr.querySelector('[data-tick]'); if (box) { box.checked = true; state.ticks.add(box.dataset.tick); } }
    updateTicks();
  });
  $('selectNone').addEventListener('click', () => { state.ticks.clear(); for (const b of $('rows').querySelectorAll('[data-tick]')) b.checked = false; updateTicks(); });

  function drawFailed() {
    const f = state.view.failed || [];
    $('failedPanel').hidden = !f.length;
    $('failedRows').innerHTML = f.map((x) => `<tr><td>${esc(dmy(x.date))}</td><td>${esc(x.invoiceNo)}</td><td>${esc(x.party || '–')}</td><td class="num">${paise(x.amount)}</td><td class="note bad">${esc(x.why)}</td><td><button type="button" class="small secondary" data-dismiss="${esc(x.key)}">Dismiss</button></td></tr>`).join('');
  }
  $('failedRows').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-dismiss]'); if (!b) return;
    try { state.view = await api.dismissFailed(b.dataset.dismiss); render(); } catch (err) { toast(err.message, true); }
  });
  // ---------- the tax register (0.1.7) ----------
  function drawRegister() {
    const v = state.view, r = v.register;
    const per = r && r.period ? `, period ${dmy(r.period.from)} to ${dmy(r.period.to)}` : '';
    $('registerInfo').textContent = r ? `Tax register ${r.fileName}, sheet ${r.sheet}: ${r.bills} bill${r.bills === 1 ? '' : 's'}${per}${r.taxColumns && r.taxColumns.length ? `, tax columns ${r.taxColumns.join(', ')}` : ''}.${r.others ? ` ${r.others} bill${r.others === 1 ? '' : 's'} of other series (not ${r.series}) left out.` : ''}` : '';
    // The serial numbers and the Total rows against the bills read (karty, 2 Jan 2027).
    const warn = $('registerWarn'), w = r && r.warnings ? r.warnings : [];
    warn.hidden = !w.length;
    warn.innerHTML = w.length ? `<strong>The tax register does not add up.</strong> ${w.slice(0, 8).map(esc).join(' ')}${r.warningCount > 8 ? ` And ${r.warningCount - 8} more.` : ''} Look at these rows in the file before posting: a bill may have been lost in the conversion.` : '';
    const note = $('registerNote');
    if (v.needRegister) { note.hidden = false; note.textContent = 'Next: upload the tax register for the same days. Its bills and tax are what go to Tally, so nothing can be posted before it is in.'; return; }
    if (!r || !r.counts) { note.hidden = true; return; }
    const c = r.counts, parts = [`${c.matched} bill${c.matched === 1 ? '' : 's'} in both files`];
    if (c.differ) parts.push(`${c.differ} of them with other figures in the warehouse Excel (the tax register's are posted)`);
    if (c.registerOnly) parts.push(`${c.registerOnly} only in the tax register`);
    if (c.warehouseOnly) parts.push(`${c.warehouseOnly} only in the warehouse Excel`);
    note.hidden = false;
    note.textContent = `${parts.join(', ')}.${c.registerOnly || c.warehouseOnly ? ' A bill in only one file posts after you look it over and press Checked (Show lets you list them).' : ''}`;
  }
  function drawRates() {
    const list = state.view.ratesNeeded || [];
    $('ratesPanel').hidden = !list.length;
    if (!list.length) return;
    const s = state.settings;
    $('ratesText').textContent = `The ledgers in Settings are for GST ${s ? s.defaultRate : '18'}%. These bills are at other rates, so they wait To check until their own ledgers are set here (kept in Settings › Ledgers). Then check with Tally again.`;
    const box = (x, k, need) => `<td><input data-rate-k="${k}" data-list="ledgerList" value="${esc(x.row[k] || '')}" autocomplete="off"${need ? '' : ' placeholder="Not needed yet"'} aria-label="${esc(k)} ledger for GST ${esc(x.rate)}%"></td>`;
    $('ratesRows').innerHTML = list.map((x) => `<tr data-rate="${esc(x.rate)}"><td>${esc(x.rate)}%</td><td class="num">${x.invoices}</td>${box(x, 'sales', x.local)}${box(x, 'cgst', x.local)}${box(x, 'sgst', x.local)}${box(x, 'salesIgst', x.inter)}${box(x, 'igst', x.inter)}<td><button type="button" class="small" data-save-rate="${esc(x.rate)}">Save</button></td></tr>`).join('');
  }
  $('ratesRows').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-save-rate]'); if (!b) return;
    const tr = b.closest('tr'); const row = { rate: tr.dataset.rate };
    for (const i of tr.querySelectorAll('[data-rate-k]')) row[i.dataset.rateK] = i.value.trim();
    try { state.settings = await api.setRate(row); await load(true); toast(`Ledgers for GST ${row.rate}% saved. Check with Tally again.`); }
    catch (err) { toast(err.message, true); }
  });
  $('openRegister').addEventListener('click', async () => {
    busy(true); say('Reading the tax register…');
    try {
      const r = await api.openRegister();
      if (!r) { say(''); return; }
      const c = r.counts || {};
      say(`${r.fileName}: ${r.bills} bill${r.bills === 1 ? '' : 's'} read${r.period ? `, period ${dmy(r.period.from)} to ${dmy(r.period.to)}` : ''}. ${c.matched || 0} matched, ${c.registerOnly || 0} only in the tax register, ${c.warehouseOnly || 0} only in the warehouse Excel.${r.warningCount ? ` The counts or totals do not add up in ${r.warningCount} place${r.warningCount === 1 ? '' : 's'}: see the red note.` : ' The serial numbers and the Total row agree with the bills read.'} Check with Tally next.`, r.warningCount ? 'bad' : 'ok');
      await load();
    } catch (e) { say(e.message, 'bad'); } finally { busy(false); render(); }
  });

  function drawLeftOut() {
    const u = state.view.upload;
    const n = u ? (u.others || 0) + (u.skippedCount || 0) : 0;
    $('leftOut').hidden = !n;
    if (!n) return;
    $('leftOutHead').textContent = `${n} row${n === 1 ? '' : 's'} left out`;
    const extra = [u.repeatedHeadings ? `The heading came again ${u.repeatedHeadings} time${u.repeatedHeadings === 1 ? '' : 's'} (page breaks) and ${u.blankRows || 0} blank row${u.blankRows === 1 ? ' was' : 's were'} passed over.` : u.blankRows ? `${u.blankRows} blank row${u.blankRows === 1 ? ' was' : 's were'} passed over.` : ''].filter(Boolean).join(' ');
    $('leftOutText').textContent = `${u.others ? `${u.others} row${u.others === 1 ? '' : 's'} with bill numbers that do not start with ${u.prefix} (Maruti, accessories or other sales${u.othersSample && u.othersSample.length ? `, as ${u.othersSample.join(', ')}` : ''}). ` : ''}${u.skippedCount ? `${u.skippedCount} row${u.skippedCount === 1 ? '' : 's'} with no bill number, listed below; look at any that has figures, in case a bill's row lost its number in the conversion. ` : ''}${extra}`;
    $('leftOutRows').innerHTML = (u.skipped || []).map((x) => `<tr><td class="num">${x.row}</td><td>${esc(x.invoiceNo || '–')}</td><td>${esc(x.why)}</td></tr>`).join('');
  }

  // ---------- steps ----------
  $('openFile').addEventListener('click', async () => {
    busy(true); say('Reading the file…');
    try {
      const r = await api.openFile();
      if (!r) { say(''); return; }
      say(`${r.fileName}: ${r.invoices} invoice${r.invoices === 1 ? '' : 's'} read${r.period ? `, period ${dmy(r.period.from)} to ${dmy(r.period.to)}` : ', no period in the heading'}${r.others ? `, ${r.others} row${r.others === 1 ? '' : 's'} not ${r.prefix} left out` : ''}${r.skippedCount ? `, ${r.skippedCount} row${r.skippedCount === 1 ? '' : 's'} could not be read` : ''}. Check with Tally next.`, 'ok');
      await load();
    } catch (e) { say(e.message, 'bad'); } finally { busy(false); render(); }
  });
  // How long Tally took, by step (0.1.5), as "Took 4.2 s: invoice numbers 1.1 s, ledgers in use 0.4 s".
  const secs = (ms) => `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
  const tookText = (t) => (t && t.steps ? ` Took ${secs(t.ms)}${t.steps.length ? `: ${t.steps.slice(0, 4).map((x) => `${x.step} ${secs(x.ms)}${x.requests > 1 ? ` (${x.requests} requests)` : ''}`).join(', ')}` : ''}.` : '');
  $('check').addEventListener('click', async () => {
    busy(true); say('Checking with Tally…');
    try { state.view = await api.check(); const ready = new Set(state.view.rows.filter(tickable).map((r) => r.key)); state.ticks = ready; say(`Checked. ${state.view.summary.ready.count} ready to post, ${state.view.summary.inTally.count} already in Tally, ${state.view.summary.toCheck.count} to check.${state.view.savedCodes ? ` Saved the ledger found for ${state.view.savedCodes} dealer code${state.view.savedCodes === 1 ? '' : 's'} or party name${state.view.savedCodes === 1 ? '' : 's'}.` : ''}${tookText(state.view.timing)}`, 'ok'); if (state.view.savedCodes) state.settings = await api.getSettings(); }
    catch (e) { say(e.message, 'bad'); } finally { $('progress').hidden = true; busy(false); render(); }
  });
  $('saveExcel').addEventListener('click', async () => { try { const r = await api.excel(); if (r) toast(`Saved ${r.saved}.`); } catch (e) { toast(e.message, true); } });

  // ---------- post ----------
  function drawPlan(p) {
    state.plan = p;
    const fact = (label, value, small = '', cls = '') => `<div class="fact ${cls}"><span>${esc(label)}</span><strong>${esc(value)}</strong>${small ? `<small>${esc(small)}</small>` : ''}</div>`;
    $('postCards').innerHTML = fact('Company', p.company) + fact('Invoices', String(p.rows.length), p.dates.length ? `${dmy(p.dates[0])} to ${dmy(p.dates[p.dates.length - 1])}` : '') + fact('Total', `₹ ${paise(p.total)}`) + fact('Voucher type', p.types.join(', ') || '–');
    $('postSkipped').hidden = !p.skipped.length;
    $('postSkipped').textContent = p.skipped.length ? `${p.skipped.length} ticked invoice${p.skipped.length === 1 ? ' is' : 's are'} not ready any more and will not be posted: ${p.skipped.slice(0, 5).map((x) => `${x.invoiceNo || x.key}: ${x.why}`).join('; ')}${p.skipped.length > 5 ? '; …' : ''}` : '';
    $('postRows').innerHTML = p.rows.length ? p.rows.map((r) => `<tr><td>${esc(dmy(r.voucher.date))}</td><td>${esc(r.invoiceNo)}</td><td>${esc(r.voucher.party)}<small class="from">${esc(r.code)}${r.voucher.billWise ? ' · bill by bill' : ''}</small></td><td class="debit-lines">${r.voucher.lines.map((l) => `${esc(l.ledger)} ${l.paise < 0 ? 'Dr' : 'Cr'} ${paise(Math.abs(l.paise))}${l.costCentre ? ` <small class="from">${esc(l.costCentre)}</small>` : ''}`).join('<br>')}</td><td>${esc(r.voucher.voucherType)}${r.voucher.number ? ` · ${esc(r.voucher.number)}` : ''}</td><td class="num">${paise(r.voucher.total)}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">Nothing to post.</td></tr>';
    $('backupRow').hidden = !!p.backupConfirmed; $('backupOk').checked = !!p.backupConfirmed;
    $('postGo').disabled = !p.rows.length;
    $('postError').textContent = '';
  }
  $('postTally').addEventListener('click', async () => {
    const keys = [...state.ticks];
    if (!keys.length) { toast('Tick the sales to post first.', true); return; }
    busy(true); say('Reading Tally for the preview…');
    try { const p = await api.preview(keys); drawPlan(p); say(p.timing ? `Preview ready.${tookText(p.timing)}` : ''); $('postDialog').showModal(); $('postGo').focus(); }
    catch (e) { say(e.message, 'bad'); } finally { $('progress').hidden = true; busy(false); }
  });
  $('postGo').addEventListener('click', async () => {
    if (!$('backupRow').hidden && !$('backupOk').checked) { $('postError').textContent = 'Tick that you have a backup of the Tally company first.'; return; }
    posting = true; $('postGo').disabled = true; $('postBack').disabled = true; $('postError').textContent = '';
    try {
      const r = await api.post(state.plan.rows.map((x) => x.key), state.plan.expect);
      if (r.moved) { drawPlan({ ...r.plan, backupConfirmed: true }); $('postError').textContent = 'Tally or the file changed since the preview. Here is the new preview; press Post again if it is right.'; return; }
      $('postDialog').close();
      state.view = r.view;
      state.ticks = new Set(state.view.rows.filter(tickable).map((x) => x.key));
      render();
      showDone({ ...r.result, timing: r.timing });
    } catch (e) { $('postError').textContent = e.message; }
    finally { posting = false; $('postBack').disabled = false; $('postGo').disabled = !(state.plan && state.plan.rows.length); $('postProgress').hidden = true; }
  });
  function showDone(res) {
    const landed = res.landed ? res.landed.filter((l) => l.found).length : null;
    const fact = (label, value, cls = '') => `<div class="fact ${cls}"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`;
    const took = res.timing ? `<p class="hint">${esc(tookText(res.timing).trim())}</p>` : '';
    $('doneBody').innerHTML = `<section class="fact-grid three">${fact('Posted', String(res.done.length), 'ok')}${fact('Refused by Tally', String(res.failed.length), res.failed.length ? 'bad' : '')}${fact('Seen in Tally after', landed === null ? 'Could not read back' : `${landed} of ${res.done.length}`)}</section>`
      + (res.failed.length ? `<p class="hint">Refused: ${res.failed.map((f) => `${esc(f.invoiceNo)} (${esc(f.why)})`).join('; ')}</p>` : '')
      + (res.stopped ? `<p class="message bad">Stopped at ${esc(res.stopped.invoiceNo)}: ${esc(res.stopped.why)}${res.notTried.length ? ` ${res.notTried.length} not tried.` : ''}</p>` : '') + took;
    $('doneDialog').showModal(); $('doneOk').focus();
  }

  // ---------- dealer codes page ----------
  function drawCodes() {
    const codes = state.view ? state.view.codes : [];
    const names = state.view ? state.view.names || [] : [];
    $('namesPanel').hidden = !names.length;
    $('nameRows').innerHTML = names.map((c) => `<tr><td>${esc(c.name)}</td><td class="num">${c.invoices}</td><td><input class="party-input${c.ledger ? '' : ' bad'}" data-list="ledgerList" data-name="${esc(c.name)}" value="${esc(c.ledger)}" placeholder="Type the Tally ledger" aria-label="Party ledger for ${esc(c.name)}"></td><td class="hint">${esc(FROM_NAME[c.from] || 'Not found')}</td></tr>`).join('');
    $('codeRows').innerHTML = codes.length ? codes.map((c) => `<tr><td class="code">${esc(c.code)}</td><td>${esc(c.name || '–')}</td><td class="num">${c.invoices}</td><td><input class="party-input${c.ledger ? '' : ' bad'}" data-list="ledgerList" data-code="${esc(c.code)}" value="${esc(c.ledger)}" placeholder="Type the Tally ledger" aria-label="Party ledger for dealer code ${esc(c.code)}"></td><td class="hint">${esc(FROM[c.from] || 'Not found')}</td></tr>`).join('') : '<tr><td colspan="5" class="empty">Upload the sales Excel first.</td></tr>';
    const missing = codes.filter((c) => !c.ledger).length;
    const unsaved = codes.filter((c) => c.from === 'tally').length;
    $('codesSave').hidden = !unsaved;
    $('codesSave').textContent = `Save ${unsaved} found ledger${unsaved === 1 ? '' : 's'}`;
    $('codesInfo').textContent = codes.length ? `${codes.length} code${codes.length === 1 ? '' : 's'}${missing ? `, ${missing} without a ledger` : ', all with a ledger'}.${state.masters ? ` ${state.masters.ledgers.length} ledgers read from Tally${state.masters.ms ? ` in ${secs(state.masters.ms)}` : ''}.` : state.view && state.view.checkedAt ? '' : ' Check with Tally, or read the ledgers from Tally, to find codes in ledger names.'}` : '';
  }
  $('codesSave').addEventListener('click', async () => {
    try { const r = await api.saveFound(); state.settings = r.settings; await load(true); toast(r.saved ? 'Saved. Later imports use these ledgers straight away.' : 'Check with Tally first, then save the ledgers it finds.'); }
    catch (e) { toast(e.message, true); }
  });
  $('codeRows').addEventListener('change', async (e) => { if (e.target.dataset.code !== undefined) await setLedger(e.target.dataset.code, e.target.value); });
  $('nameRows').addEventListener('change', async (e) => { if (e.target.dataset.name !== undefined) await setPartyLedger(e.target.dataset.name, e.target.value); });
  $('codesMatch').addEventListener('click', async () => { $('codesInfo').textContent = 'Reading every ledger from Tally…'; await loadMasters(false, true); await load(true); });

  // ---------- activity ----------
  const RESULT = { posted: ['Posted', 'ok'], refused: ['Refused', 'attn'], stopped: ['Stopped', 'attn'], notTried: ['Not tried', ''] };
  async function showActivity() {
    $('activityList').innerHTML = '<p class="hint">Reading…</p>';
    let log = [];
    try { log = await api.log(); } catch (e) { $('activityList').innerHTML = `<p class="message bad">${esc(e.message)}</p>`; return; }
    if (!log.length) { $('activityList').innerHTML = '<div class="empty-panel"><strong>Nothing posted yet</strong><span>Each post to Tally shows here, with what went in and what did not.</span></div>'; return; }
    const day = (at) => { const d = new Date(at); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
    const days = new Map();
    for (const e of log) { const d = day(e.at); if (!days.has(d)) days.set(d, []); days.get(d).push(e); }
    let first = true;
    $('activityList').innerHTML = [...days].map(([d, posts]) => {
      const body = posts.map((p) => {
        const ok = p.bills.filter((b) => b.result === 'posted');
        return `<article class="activity-post"><header><strong>${esc(new Date(p.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }))} · ${ok.length} of ${p.bills.length} posted · ₹ ${paise(ok.reduce((x, b) => x + b.amount, 0))}</strong><span class="hint">${p.by ? `by ${esc(p.by)}` : ''}${p.company ? ` · ${esc(p.company)}` : ''}${p.seconds ? ` · ${esc(p.seconds)} s` : ''}</span></header>`
          + (p.stopped ? `<p class="issue"><strong>Stopped:</strong> ${esc(p.stopped)}</p>` : '')
          + `<div class="table-wrap activity-table"><table><thead><tr><th>Invoice date</th><th>Invoice No.</th><th>Dealer code</th><th>Party ledger</th><th class="num">Amount</th><th>Result</th><th>Reason</th></tr></thead><tbody>`
          + p.bills.map((b) => { const [label, cls] = RESULT[b.result] || [b.result, '']; return `<tr><td>${esc(dmy(b.date))}</td><td>${esc(b.invoiceNo)}</td><td class="code">${esc(b.code)}</td><td>${esc(b.party || '–')}</td><td class="num">${paise(b.amount)}</td><td><span class="pill ${cls}">${esc(label)}</span></td><td class="note${b.why ? ' bad' : ''}">${esc(b.why || '')}</td></tr>`; }).join('')
          + '</tbody></table></div></article>';
      }).join('');
      const html = `<details class="activity-day"${first ? ' open' : ''}><summary><strong>${esc(dmy(d))}</strong><span>${posts.length} post${posts.length === 1 ? '' : 's'}</span></summary>${body}</details>`;
      first = false; return html;
    }).join('');
  }

  // ---------- settings ----------
  const LEDGER_IDS = ['salesLedger', 'salesIgstLedger', 'cgstLedger', 'sgstLedger', 'igstLedger', 'roundLedger'];
  function showPanel(name) {
    if (name === 'look') showLook();
    for (const p of document.querySelectorAll('.set-panel')) p.hidden = p.dataset.panel !== name;
    for (const b of $('setNav').querySelectorAll('[data-panel]')) b.classList.toggle('current', b.dataset.panel === name);
  }
  $('setNav').addEventListener('click', (e) => { const b = e.target.closest('[data-panel]'); if (b) showPanel(b.dataset.panel); });
  const rateRow = (r) => `<tr><td><input data-r="rate" value="${esc(r.rate)}" inputmode="decimal" autocomplete="off"></td>${['sales', 'salesIgst', 'cgst', 'sgst', 'igst'].map((k) => `<td><input data-r="${k}" data-list="ledgerList" value="${esc(r[k])}" autocomplete="off"></td>`).join('')}<td><button type="button" class="small secondary" data-remove>Remove</button></td></tr>`;
  const dealerRow = (d) => `<tr data-from="${d.from === 'found' ? 'found' : 'set'}"><td class="code" data-d="code">${esc(d.code)}</td><td><input data-d="ledger" data-list="ledgerList" value="${esc(d.ledger)}" data-was="${esc(d.ledger)}" autocomplete="off" aria-label="Ledger for ${esc(d.code)}"></td><td class="hint">${d.from === 'found' ? 'Saved from Tally' : 'Set'}</td><td><button type="button" class="small secondary" data-remove>Remove</button></td></tr>`;
  function fillSettings() {
    const s = state.settings;
    $('host').value = s.tally.host; $('port').value = s.tally.port; $('company').value = s.tally.company;
    $('voucherType').value = s.voucherType; $('numbering').value = s.numbering; $('prefix').value = s.prefix; $('homeState').value = s.homeState;
    $('costCentre').value = s.costCentre;
    $('narration').value = s.narration; $('taxMode').value = s.taxMode; $('roundTotal').checked = s.roundTotal;
    for (const id of LEDGER_IDS) $(id).value = s[id];
    $('rateRows').innerHTML = s.rates.map(rateRow).join('');
    $('columnRows').innerHTML = state.info.fields.map((f) => `<tr><td>${esc(f.label)}${f.needed ? ' <span class="hint">(needed)</span>' : ''}</td><td><input data-col="${esc(f.key)}" value="${esc(s.columns[f.key] || '')}" autocomplete="off" placeholder="Usual names" aria-label="Heading for ${esc(f.label)}"></td><td class="usual">${esc(f.names.slice(0, 6).join(', '))}</td></tr>`).join('');
    const u = state.view && state.view.upload;
    $('columnsSeen').textContent = u && u.columns ? `In ${u.fileName}: ${Object.entries(u.columns).map(([k, at]) => `${(state.info.fields.find((f) => f.key === k) || {}).label || k} in column ${at}`).join(', ')}.` : '';
    $('dealerRows').innerHTML = s.dealers.map(dealerRow).join('');
    $('keepFound').checked = s.keepFound;
    $('needRegister').checked = s.needRegister; $('defaultRate').value = s.defaultRate;
  }
  function readSettings() {
    const columns = {};
    for (const i of $('columnRows').querySelectorAll('[data-col]')) columns[i.dataset.col] = i.value;
    return {
      tally: { host: $('host').value, port: $('port').value, company: $('company').value },
      voucherType: $('voucherType').value, numbering: $('numbering').value, prefix: $('prefix').value, homeState: $('homeState').value,
      costCentre: $('costCentre').value,
      narration: $('narration').value, taxMode: $('taxMode').value, roundTotal: $('roundTotal').checked,
      ...Object.fromEntries(LEDGER_IDS.map((id) => [id, $(id).value])),
      rates: [...$('rateRows').querySelectorAll('tr')].map((tr) => Object.fromEntries([...tr.querySelectorAll('[data-r]')].map((i) => [i.dataset.r, i.value]))).filter((r) => String(r.rate).trim()),
      columns,
      keepFound: $('keepFound').checked,
      needRegister: $('needRegister').checked, defaultRate: $('defaultRate').value,
      // A saved ledger typed over here becomes one set for the code.
      dealers: [...$('dealerRows').querySelectorAll('tr')].map((tr) => { const l = tr.querySelector('[data-d="ledger"]'); return { code: tr.querySelector('[data-d="code"]').textContent, ledger: l.value, from: tr.dataset.from === 'found' && l.value === l.dataset.was ? 'found' : 'set' }; }),
    };
  }
  $('addRate').addEventListener('click', () => $('rateRows').insertAdjacentHTML('beforeend', rateRow({ rate: '', sales: '', salesIgst: '', cgst: '', sgst: '', igst: '' })));
  $('addDealer').addEventListener('click', () => {
    const code = $('newCode').value.trim().toUpperCase().replace(/\s+/g, ''), ledger = $('newLedger').value.trim();
    if (!code || !ledger) { $('settingsError').textContent = 'Type the dealer code and the ledger.'; return; }
    for (const tr of [...$('dealerRows').querySelectorAll('tr')]) if (tr.querySelector('[data-d="code"]').textContent === code) tr.remove();
    $('dealerRows').insertAdjacentHTML('beforeend', dealerRow({ code, ledger }));
    $('newCode').value = ''; $('newLedger').value = ''; $('settingsError').textContent = ''; $('newCode').focus();
  });
  $('setPanels').addEventListener('click', (e) => { const b = e.target.closest('[data-remove]'); if (b) b.closest('tr').remove(); });
  let mastersAsked = null;
  const needMasters = () => { if (!state.masters && !mastersAsked) mastersAsked = loadMasters(true).finally(() => { mastersAsked = null; }); };
  function suggestLedgers(box) {
    const list = state.masters ? state.masters.ledgers : [];
    const q = String(box.value || '').trim().toUpperCase();
    const starts = [], has = [];
    for (const l of list) { const n = l.name.toUpperCase(); if (!q || n.startsWith(q)) starts.push(l); else if (n.includes(q)) has.push(l); if (starts.length >= 60) break; }
    $('ledgerList').innerHTML = starts.concat(has).slice(0, 60).map((l) => `<option value="${esc(l.name)}">${esc(l.group)}</option>`).join('');
  }
  // A box's suggestions hang on it only while it has the cursor (as Purchase Import): 0.1.3, they never showed before.
  document.addEventListener('focusin', (e) => { const t = e.target; if (t && t.dataset && t.dataset.list) t.setAttribute('list', t.dataset.list); });
  document.addEventListener('focusout', (e) => { const t = e.target; if (t && t.dataset && t.dataset.list) t.removeAttribute('list'); });
  let suggestTimer = null;
  document.addEventListener('focusin', (e) => { const t = e.target; if (t && t.dataset && t.dataset.list === 'ledgerList') { needMasters(); suggestLedgers(t); } });
  document.addEventListener('input', (e) => { const t = e.target; if (t && t.dataset && t.dataset.list === 'ledgerList') { clearTimeout(suggestTimer); suggestTimer = setTimeout(() => suggestLedgers(t), 80); } });
  async function loadMasters(quiet, fresh) {
    try {
      const m = await api.masters(!!fresh);
      state.masters = m;
      if (document.activeElement && document.activeElement.dataset && document.activeElement.dataset.list === 'ledgerList') suggestLedgers(document.activeElement);
      $('typeList').innerHTML = m.types.map((x) => `<option value="${esc(x)}"></option>`).join('');
      $('costCentreList').innerHTML = (m.costCentres || []).slice(0, 300).map((x) => `<option value="${esc(x)}"></option>`).join('');
      if (!quiet) $('tallyResult').textContent = `${m.company}: ${m.ledgers.length} ledgers, ${m.types.length} sales voucher types. They now show as suggestions under the boxes.`;
    } catch (e) { if (!quiet) { $('tallyResult').textContent = e.message; $('codesInfo').textContent = e.message; } }
  }
  $('openSettings').addEventListener('click', () => { needMasters(); fillSettings(); showPanel('tally'); $('settingsError').textContent = ''; $('settingsDialog').showModal(); });
  $('testTally').addEventListener('click', async () => {
    $('tallyResult').textContent = 'Asking Tally…';
    try { const r = await api.testTally({ host: $('host').value, port: $('port').value, company: $('company').value }); $('tallyResult').textContent = r.companies.length ? `Tally answered. Open: ${r.companies.join(', ')}.` : 'Tally answered, but no company is open.'; } catch (e) { $('tallyResult').textContent = e.message; }
  });
  $('readMasters').addEventListener('click', async () => { await api.saveSettings({ tally: { host: $('host').value, port: $('port').value, company: $('company').value } }).catch(() => {}); $('tallyResult').textContent = 'Reading…'; loadMasters(false, true); });
  $('saveSettings').addEventListener('click', async () => {
    try {
      const before = JSON.stringify([state.settings.columns, state.settings.prefix]);
      state.settings = await api.saveSettings(readSettings());
      $('settingsDialog').close();
      toast(before !== JSON.stringify([state.settings.columns, state.settings.prefix]) && state.view && state.view.rows.length ? 'Settings saved. Upload the file again to read it with the new columns or series.' : 'Settings saved.');
      await load(true);
    } catch (e) { $('settingsError').textContent = e.message; }
  });

  // ---------- people, session ----------
  async function drawPeople() { try { $('people').innerHTML = (await api.listUsers()).map((u) => `<tr><td>${esc(u.name)}${u.you ? ' <span class="hint inline">(you)</span>' : ''}</td><td>${u.you ? '' : `<button type="button" class="small danger" data-user="${esc(u.name)}">Remove</button>`}</td></tr>`).join('') || '<tr><td class="empty" colspan="2">Nobody yet.</td></tr>'; } catch (e) { $('peopleMsg').textContent = e.message; } }
  $('people').addEventListener('click', async (e) => { const b = e.target.closest('[data-user]'); if (!b) return; e.stopPropagation(); try { await api.removeUser(b.dataset.user); $('peopleMsg').textContent = `Removed ${b.dataset.user}.`; drawPeople(); } catch (x) { $('peopleMsg').textContent = x.message; } });
  $('addUser').addEventListener('click', async () => { try { await api.addUser($('newUser').value, $('newPass').value, $('newPass2').value); $('peopleMsg').textContent = `Added ${$('newUser').value.trim()}.`; for (const id of ['newUser', 'newPass', 'newPass2']) $(id).value = ''; drawPeople(); } catch (e) { $('peopleMsg').textContent = e.message; } });
  $('setNav').addEventListener('click', (e) => { const b = e.target.closest('[data-panel="people"]'); if (b) { $('peopleMsg').textContent = ''; drawPeople(); } });
  $('signOut').addEventListener('click', () => api.signOut());
  api.onSession((p) => { $('whoName').textContent = p.name; });

  // ---------- scrolling (0.1.3, karty 28 Dec 2026: the page kept getting stuck, as in the other apps) ----------
  // Only the page (.view) scrolls; the wheel over the top bar or the space around a table did nothing, and a table kept
  // the wheel once it reached its end. Now the wheel anywhere on the page scrolls the page. Over a table, scrolling down
  // first brings the whole table into view, then scrolls the table; at its top or bottom the page carries on. As
  // Purchase Import (BOH 1.0.238) and Bank Receipt Check 0.23.1.
  function pageWheel(area, pageOf, tables) {
    const can = (el, down) => (down ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0);
    area.addEventListener('wheel', (e) => {
      if (!e.deltaY || e.ctrlKey || e.defaultPrevented) return;
      const page = pageOf(); if (!page) return;
      const down = e.deltaY > 0;
      if (!can(page, down)) return;
      if (page.contains(e.target)) {
        const table = e.target.closest(tables);
        if (!table) return; // the page scrolls by itself here
        const hidden = down && table.getBoundingClientRect().bottom > page.getBoundingClientRect().bottom + 1;
        if (!hidden && can(table, down)) return;
      }
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaMode === 2 ? e.deltaY * page.clientHeight : e.deltaY;
      page.scrollBy({ top: dy });
    }, { passive: false });
  }
  pageWheel(document.querySelector('.main'), () => [...document.querySelectorAll('.main > .view')].find((v) => !v.hidden) || null, '.table-wrap');
  pageWheel($('postDialog'), () => $('postDialog').querySelector('form'), '.post-table');

  // ---------- keys ----------
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    if (e.altKey && ['1', '2'].includes(e.key)) { e.preventDefault(); showPage(e.key === '1' ? 'sales' : 'codes'); }
    if (e.key === '/' && !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) { e.preventDefault(); showPage('sales'); $('find').focus(); }
  });

  // ---------- start ----------
  Promise.all([api.info(), api.getSettings(), api.who()]).then(async ([info, settings, who]) => {
    state.info = info; state.settings = settings;
    $('version').textContent = `Version ${info.version}`; $('whoName').textContent = who.name;
    themeButton();
    await load();
    document.body.classList.remove('booting');
  }).catch((err) => { document.body.classList.remove('booting'); say(err.message, 'bad'); });
})();
