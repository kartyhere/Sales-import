'use strict';
// Kept on this computer under <userData>, one JSON file each:
//   import.json  the invoices of the last sales Excel (a new file replaces them) and the files' notes
//   posted.json  every invoice this app posted, by invoice key (never offered again, whichever file it comes from)
//   check.json   the last check with Tally
//   failed.json  the invoices Tally refused, with Tally's reason
//   log.json     every post, newest first (at most 500)
const fs = require('node:fs');
const path = require('node:path');
const MAX_INVOICES = 40000, MAX_UPLOADS = 30;
function store(root) {
  const f = (n) => path.join(root, n);
  const read = (n, d) => {
    let s; try { s = fs.readFileSync(f(n), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return d; throw e; }
    try { const v = JSON.parse(s); return v === null || v === undefined ? d : v; } catch { throw new Error(`${n} on this computer can't be read. Nothing was posted. Ask Karthik before going on.`); }
  };
  const write = (n, v) => { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(`${f(n)}.tmp`, JSON.stringify(v)); fs.renameSync(`${f(n)}.tmp`, f(n)); };
  const file = () => { const d = read('import.json', null); return d && Array.isArray(d.invoices) ? d : { uploads: [], invoices: [] }; };
  function addFile(upload, invoices) {
    const d = file();
    const old = new Map(d.invoices.map((i) => [i.key, i]));
    let added = 0, same = 0, changed = 0;
    for (const inv of invoices) { const o = old.get(inv.key); if (!o) added += 1; else if (o.taxable === inv.taxable && o.gst === inv.gst && o.total === inv.total && o.code === inv.code) same += 1; else changed += 1; }
    write('import.json', { uploads: [{ ...upload, invoices: invoices.length }, ...d.uploads].slice(0, MAX_UPLOADS), invoices: invoices.slice(0, MAX_INVOICES).map((i) => ({ ...i, fileName: upload.fileName })) });
    write('check.json', null);
    return { added, same, changed, dropped: d.invoices.filter((i) => !invoices.some((x) => x.key === i.key)).length };
  }
  const posted = () => read('posted.json', {});
  function markPosted(k, info) { const p = posted(); p[k] = { ...info, at: new Date().toISOString() }; write('posted.json', p); }
  const log = () => { const l = read('log.json', []); return Array.isArray(l) ? l : []; };
  return {
    file, addFile, posted, markPosted,
    lastCheck: () => read('check.json', null), saveCheck: (c) => write('check.json', { ...c, at: new Date().toISOString() }),
    failed: () => read('failed.json', {}), saveFailed: (m) => write('failed.json', m),
    log, addLog: (entry) => write('log.json', [entry, ...log()].slice(0, 500)),
  };
}
module.exports = { store };
