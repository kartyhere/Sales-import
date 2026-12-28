'use strict';
// Tally connection (XML over HTTP), taken from Bank Receipt Check's src/tally.cjs (itself from BOH).
// Reads pass assertReadOnly (Export only). The one write is creating new purchase vouchers, which must pass
// assertCreateVouchersOnly: Import Data, Vouchers, ACTION="Create" only, no masters. Never alter or delete anything.
// Every voucher read asks Tally for ONE date per request, never a range (a range can be hundreds of vouchers and
// freeze Tally or the app: Bank Receipt Check, 17 Dec 2026).
const http = require('node:http');

const DEFAULTS = Object.freeze({ host: '127.0.0.1', port: 9007, company: '' });
const MAX_BYTES = 80 * 1024 * 1024;
const TIMEOUT_MS = 90000;

// Control characters other than tab and line breaks are not allowed in XML, so Tally would refuse the whole voucher; a stray one
// from a DMS cell becomes a space (0.4.1, as Bank Receipt Check and BOH send).
const xmlEscape = (v) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const paise = (v) => Math.round(Number(v || 0) * 100);
const ledgerKey = (v) => String(v || '').replace(/\s+/g, ' ').trim().toUpperCase();

function isoToTally(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) throw new Error('Pick a valid date.');
  return `${m[1]}${m[2]}${m[3]}`;
}
function tallyToIso(value) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(value || '').trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}
function connection(input = {}) {
  const port = Number(input.port);
  return {
    host: String(input.host || DEFAULTS.host).trim().slice(0, 120) || DEFAULTS.host,
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULTS.port,
    company: String(input.company || '').trim().slice(0, 200),
  };
}

// ---------- XML ----------
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(t) {
  return t.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return n >= 32 || n === 9 || n === 10 || n === 13 ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[code.toLowerCase()] ?? all;
  });
}
function parseXml(source) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!(?:[^>]*)>|<\/\s*([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(source))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) { top.text += m[1]; continue; }
    if (m[2] !== undefined) {
      const name = m[2].toUpperCase();
      for (let i = stack.length - 1; i > 0; i -= 1) if (stack[i].name === name) { stack.length = i; break; }
      continue;
    }
    if (m[3] !== undefined) {
      const node = { name: m[3].toUpperCase(), attrs: {}, children: [], text: '' };
      const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let a;
      while ((a = attrRe.exec(m[4] || ''))) node.attrs[a[1].toUpperCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
      top.children.push(node);
      if (!m[5]) stack.push(node);
      continue;
    }
    if (m[6] !== undefined && stack.length > 1) top.text += decodeEntities(m[6]);
  }
  return root;
}
const kids = (node, name) => (node?.children || []).filter((c) => c.name === name);
const kid = (node, name) => (node?.children || []).find((c) => c.name === name);
const val = (node, name) => (kid(node, name)?.text || '').trim();
function findAll(node, name, out = []) {
  for (const c of node.children) { if (c.name === name) out.push(c); else findAll(c, name, out); }
  return out;
}
const yes = (v) => /^yes$/i.test(String(v || '').trim());
function tallyError(root) {
  const line = findAll(root, 'LINEERROR')[0];
  if (line && line.text.trim()) return line.text.trim();
  const status = val(kid(root, 'ENVELOPE') && kid(kid(root, 'ENVELOPE'), 'HEADER'), 'STATUS');
  if (status === '0') { const desc = findAll(root, 'DATA')[0]; return (desc && desc.text.trim()) || 'Tally refused the request.'; }
  return '';
}

// ---------- requests (export only) ----------
function staticVars(extra, company) {
  return `<STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company ? `<SVCURRENTCOMPANY>${xmlEscape(company)}</SVCURRENTCOMPANY>` : ''}${extra || ''}</STATICVARIABLES>`;
}
function collectionRequest(id, type, fetch, company) {
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${id}</ID></HEADER>`
    + `<BODY><DESC>${staticVars('', company)}<TDL><TDLMESSAGE><COLLECTION NAME="${id}" ISMODIFY="No"><TYPE>${type}</TYPE><FETCH>${fetch}</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}
const companiesRequest = () => collectionRequest('PICompanyList', 'Company', 'Name', '');
const ledgersRequest = (company) => collectionRequest('PILedgerList', 'Ledger', 'Name,Parent,IsBillWiseOn,IsCostCentresOn', company);
// 0.1.5 (karty, 28 Dec 2026: a check still took 1 to 2 minutes): only the ledgers a check needs, by name, a few names per
// request, in place of every ledger of the company; and the GST details of the party ledgers in use only. Names with a
// double quote can't be asked for this way (null: the caller reads the whole list).
function namedRequest(id, names, fetch, company) {
  if (!names.length || names.some((n) => /["\r\n]/.test(n) || !n.trim() || n.length > 200)) return null;
  const any = names.map((n) => `$Name = "${xmlEscape(n)}"`).join(' OR ');
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${id}</ID></HEADER>`
    + `<BODY><DESC>${staticVars('', company)}<TDL><TDLMESSAGE>`
    + `<COLLECTION NAME="${id}" ISMODIFY="No"><TYPE>Ledger</TYPE><FETCH>${fetch}</FETCH><FILTER>SINames</FILTER></COLLECTION>`
    + `<SYSTEM TYPE="Formulae" NAME="SINames">${any}</SYSTEM>`
    + `</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}
const LEDGER_FETCH = 'Name,Parent,IsBillWiseOn,IsCostCentresOn';
const GST_FETCH = 'Name,Parent,PartyGSTIN,GSTRegistrationType,LedStateName,StateName,'
  + 'LedGSTRegDetails.GSTIN,LedGSTRegDetails.GSTRegistrationType,LedGSTRegDetails.State,LedGSTRegDetails.ApplicableFrom,LedMailingDetails.State';
const namedLedgersRequest = (names, company) => namedRequest('SINamedLedgers', names, LEDGER_FETCH, company);
const namedGstRequest = (names, company) => namedRequest('SINamedGst', names, GST_FETCH, company);
// 1.0.237: the GST details of the party ledgers (GSTIN, registration type, state), read when posting or fixing bills.
// Old and new TallyPrime keep them in different places; both are asked for. Kept in memory for that run only.
const partyGstRequest = (company) => collectionRequest('PIPartyGst', 'Ledger', 'Name,Parent,PartyGSTIN,GSTRegistrationType,LedStateName,StateName,'
  + 'LedGSTRegDetails.GSTIN,LedGSTRegDetails.GSTRegistrationType,LedGSTRegDetails.State,LedGSTRegDetails.ApplicableFrom,LedMailingDetails.State', company);
const costCentresRequest = (company) => collectionRequest('PICostCentres', 'CostCentre', 'Name,Category', company);
const voucherTypesRequest = (company) => collectionRequest('PIVoucherTypes', 'VoucherType', 'Name,Parent,NumberingMethod', company);

const VOUCHER_FETCH = ['Date', 'VoucherNumber', 'VoucherTypeName', 'Reference', 'ReferenceDate', 'PartyLedgerName', 'Narration',
  'IsCancelled', 'IsOptional', 'IsDeleted', 'AllLedgerEntries.LedgerName', 'AllLedgerEntries.Amount',
  'AllLedgerEntries.BillAllocations.Name',
  // Invoice-mode vouchers (Accounting Invoice, as BOH 1.0.235 posts them) keep their lines under LedgerEntries.
  'LedgerEntries.LedgerName', 'LedgerEntries.Amount', 'LedgerEntries.BillAllocations.Name',
  // 1.0.237: to find a bill posted from here again (Guid, MasterId) and see whether it carries the party's GST details.
  'Guid', 'MasterId', 'PartyGSTIN', 'GSTRegistrationType', 'StateName', 'PlaceOfSupply'].join(',');
// One date's vouchers, with only the fields the duplicate check needs. Tally keeps only that date's vouchers.
function dayVouchersRequest(day, company) {
  const vars = `<SVFROMDATE TYPE="Date">${isoToTally(day)}</SVFROMDATE><SVTODATE TYPE="Date">${isoToTally(day)}</SVTODATE>`;
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>PIDayVouchers</ID></HEADER>`
    + `<BODY><DESC>${staticVars(vars, company)}<TDL><TDLMESSAGE>`
    + `<COLLECTION NAME="PIDayVouchers" ISMODIFY="No"><TYPE>Voucher</TYPE><FETCH>${VOUCHER_FETCH}</FETCH><FILTER>PIInDates</FILTER></COLLECTION>`
    + `<SYSTEM TYPE="Formulae" NAME="PIInDates">$Date &gt;= ##SVFromDate AND $Date &lt;= ##SVToDate</SYSTEM>`
    + `</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}
// The quick read (0.4.0, karty 22 Dec 2026: checks took long): one date's vouchers of one kind (Purchase or Journal and
// the types made under them), from that kind's own list, so Tally doesn't go through every voucher of the year as the
// collection above does. Only used once a check has seen it give the same purchases and journals as that collection.
function dayKindRequest(day, company, kind) {
  const id = kind === 'journal' ? 'PIDayJournals' : kind === 'sales' ? 'SIDaySales' : 'PIDayPurchases';
  const top = kind === 'journal' ? '$$VchTypeJournal' : kind === 'sales' ? '$$VchTypeSales' : '$$VchTypePurchase';
  const vars = `<SVFROMDATE TYPE="Date">${isoToTally(day)}</SVFROMDATE><SVTODATE TYPE="Date">${isoToTally(day)}</SVTODATE>`;
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${id}</ID></HEADER>`
    + `<BODY><DESC>${staticVars(vars, company)}<TDL><TDLMESSAGE>`
    + `<COLLECTION NAME="${id}" ISMODIFY="No"><TYPE>Vouchers : VoucherType</TYPE><CHILDOF>${top}</CHILDOF><BELONGSTO>Yes</BELONGSTO>`
    + `<FETCH>${VOUCHER_FETCH}</FETCH><FILTER>PIInDates</FILTER></COLLECTION>`
    + `<SYSTEM TYPE="Formulae" NAME="PIInDates">$Date &gt;= ##SVFromDate AND $Date &lt;= ##SVToDate</SYSTEM>`
    + `</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}
// Sales Import 0.1.3 (karty, 28 Dec 2026: the invoice number is what matters, and posting one invoice took about two
// minutes): the sales vouchers whose voucher number or reference is one of the given invoice numbers, on any date
// between from and to, from Tally's own list of sales. A few numbers per request; Tally returns only the vouchers that
// match. Numbers may hold letters, digits and / - . _ only (else null: the caller reads by date).
const NUMBER_OK = /^[A-Za-z0-9/._-]{1,60}$/;
function salesByNumberRequest(numbers, from, to, company) {
  if (!numbers.length || numbers.some((n) => !NUMBER_OK.test(n))) return null;
  const vars = `<SVFROMDATE TYPE="Date">${isoToTally(from)}</SVFROMDATE><SVTODATE TYPE="Date">${isoToTally(to)}</SVTODATE>`;
  const any = numbers.map((n) => `$VoucherNumber = "${n}" OR $Reference = "${n}"`).join(' OR ');
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>SISalesByNumber</ID></HEADER>`
    + `<BODY><DESC>${staticVars(vars, company)}<TDL><TDLMESSAGE>`
    + `<COLLECTION NAME="SISalesByNumber" ISMODIFY="No"><TYPE>Vouchers : VoucherType</TYPE><CHILDOF>$$VchTypeSales</CHILDOF><BELONGSTO>Yes</BELONGSTO>`
    + `<FETCH>${VOUCHER_FETCH}</FETCH><FILTER>SIInDates,SINumbers</FILTER></COLLECTION>`
    + `<SYSTEM TYPE="Formulae" NAME="SIInDates">$Date &gt;= ##SVFromDate AND $Date &lt;= ##SVToDate</SYSTEM>`
    + `<SYSTEM TYPE="Formulae" NAME="SINumbers">${any}</SYSTEM>`
    + `</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}
// Fallback when the collection is refused: the Day Book of that one date.
function dayBookRequest(day, company) {
  const vars = `<SVFROMDATE TYPE="Date">${isoToTally(day)}</SVFROMDATE><SVTODATE TYPE="Date">${isoToTally(day)}</SVTODATE><EXPLODEFLAG>Yes</EXPLODEFLAG>`;
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Data</TYPE><ID>Day Book</ID></HEADER>`
    + `<BODY><DESC>${staticVars(vars, company)}</DESC></BODY></ENVELOPE>`;
}

// ---------- guards ----------
function assertReadOnly(xml) {
  const req = /<TALLYREQUEST>\s*([^<]*?)\s*<\/TALLYREQUEST>/i.exec(xml);
  if (!req || !/^export( data)?$/i.test(req[1])) throw new Error('Blocked: only read-only requests can be sent to Tally.');
  if (/<\s*(IMPORTDATA|TALLYMESSAGE|ACTION)\b|ACTION\s*=|ISMODIFY\s*=\s*"yes"/i.test(xml)) throw new Error('Blocked: only read-only requests can be sent to Tally.');
  if (/<SVFROMDATE[^>]*>\s*(\d{8})\s*<\/SVFROMDATE>/i.test(xml)) {
    const from = /<SVFROMDATE[^>]*>\s*(\d{8})/i.exec(xml)[1], to = (/<SVTODATE[^>]*>\s*(\d{8})/i.exec(xml) || [])[1];
    // One date per request, so Tally is never asked for a long list of vouchers. The one exception (0.1.3): the read of
    // sales by invoice number, which asks only for the vouchers carrying the given numbers, over at most 400 days.
    const byNumber = /<ID>SISalesByNumber<\/ID>/.test(xml) && /<FILTER>SIInDates,SINumbers<\/FILTER>/.test(xml) && /NAME="SINumbers">\$VoucherNumber = "/.test(xml);
    const days = to ? (Date.parse(tallyToIso(to)) - Date.parse(tallyToIso(from))) / 864e5 : NaN;
    if (to !== from && !(byNumber && days >= 0 && days <= 400)) throw new Error('Blocked: Tally is asked for one date at a time.');
  }
  return xml;
}
function assertCreateVouchersOnly(xml) {
  const req = /<TALLYREQUEST>\s*([^<]*?)\s*<\/TALLYREQUEST>/i.exec(xml);
  const blocked = 'Blocked: only new vouchers can be sent to Tally.';
  if (!req || !/^import data$/i.test(req[1])) throw new Error(blocked);
  if (!/<REPORTNAME>\s*Vouchers\s*<\/REPORTNAME>/i.test(xml)) throw new Error(blocked);
  const actions = [...xml.matchAll(/\bACTION\s*=\s*"([^"]*)"/gi)].map((m) => m[1].toLowerCase());
  if (actions.length !== 1 || actions[0] !== 'create') throw new Error(blocked); // one voucher per request
  const tags = new Set([...xml.matchAll(/<\s*([A-Z][A-Z0-9.]*)[\s>/]/gi)].map((m) => m[1].toUpperCase()));
  for (const t of ['LEDGER', 'GROUP', 'VOUCHERTYPE', 'COMPANY', 'STOCKITEM', 'COSTCENTRE', 'COSTCATEGORY', 'CURRENCY', 'UNIT', 'GODOWN']) if (tags.has(t)) throw new Error(blocked);
  if ((xml.match(/<VOUCHER\b/gi) || []).length !== 1) throw new Error(blocked);
  return xml;
}

// ---------- transport ----------
function decodeBody(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) { const s = Buffer.from(buffer.subarray(2)); s.swap16(); return s.toString('utf16le'); }
  if (buffer.length >= 4 && buffer[1] === 0 && buffer[3] === 0) return buffer.toString('utf16le');
  return buffer.toString('utf8').replace(/^\uFEFF/, '');
}
function send(settings, xml, { timeout = TIMEOUT_MS, guard = assertReadOnly } = {}) {
  const { host, port } = connection(settings);
  const body = Buffer.from(guard(xml), 'utf8');
  return new Promise((resolve, reject) => {
    const where = `${host}:${port}`;
    const req = http.request({ host, port, method: 'POST', path: '/', headers: { 'Content-Type': 'text/xml; charset=utf-8', 'Content-Length': body.length } }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > MAX_BYTES) { req.destroy(new Error('Tally sent more data than expected.')); return; } chunks.push(c); });
      res.on('end', () => resolve(decodeBody(Buffer.concat(chunks))));
      res.on('error', reject);
    });
    req.setTimeout(timeout, () => req.destroy(Object.assign(new Error(`Tally at ${where} did not answer in ${Math.round(timeout / 1000)} seconds.`), { code: 'TIMEOUT' })));
    req.on('error', (error) => {
      if (error.code === 'ECONNREFUSED') reject(new Error(`Tally is not answering at ${where}. Open Tally Prime with the company loaded, and check F1 Help > Settings > Connectivity: client/server set to "Both" or "Server" on port ${port}.`));
      else if (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN') reject(new Error(`Could not find the computer "${host}". Check the Tally computer name or IP.`));
      else reject(error.code === 'TIMEOUT' ? error : new Error(`Could not reach Tally at ${where}: ${error.message}`));
    });
    req.end(body);
  });
}
async function ask(settings, xml, options) {
  const root = parseXml(await send(settings, xml, options));
  const error = tallyError(root);
  if (error) throw new Error(`Tally says: ${error}`);
  return root;
}
function readImportResponse(t) {
  const root = parseXml(t);
  const resp = findAll(root, 'RESPONSE')[0] || findAll(root, 'IMPORTRESULT')[0] || root;
  const num = (name) => { const n = findAll(resp, name)[0]; return n ? Number(n.text.trim()) || 0 : 0; };
  const errors = findAll(root, 'LINEERROR').map((n) => n.text.trim()).filter(Boolean);
  return { created: num('CREATED'), altered: num('ALTERED'), errors: num('ERRORS') || errors.length, exceptions: num('EXCEPTIONS'), lastId: (findAll(resp, 'LASTVCHID')[0]?.text || '').trim(), messages: errors };
}
// 1.0.237: the one alteration this app makes: a voucher it posted, sent again whole with the party's GST details added,
// found by its Tally Guid. One voucher per request; no masters.
function assertAlterOneVoucher(xml) {
  const req = /<TALLYREQUEST>\s*([^<]*?)\s*<\/TALLYREQUEST>/i.exec(xml);
  const blocked = 'Blocked: only a voucher posted from here can be updated.';
  if (!req || !/^import data$/i.test(req[1])) throw new Error(blocked);
  if (!/<REPORTNAME>\s*Vouchers\s*<\/REPORTNAME>/i.test(xml)) throw new Error(blocked);
  const actions = [...xml.matchAll(/\bACTION\s*=\s*"([^"]*)"/gi)].map((m) => m[1].toLowerCase());
  if (actions.length !== 1 || actions[0] !== 'alter') throw new Error(blocked);
  if ((xml.match(/<VOUCHER\b/gi) || []).length !== 1 || !/<VOUCHER\b[^>]*\bREMOTEID="[^"]+"/i.test(xml)) throw new Error(blocked);
  const tags = new Set([...xml.matchAll(/<\s*([A-Z][A-Z0-9.]*)[\s>/]/gi)].map((m) => m[1].toUpperCase()));
  for (const t of ['LEDGER', 'GROUP', 'VOUCHERTYPE', 'COMPANY', 'STOCKITEM', 'COSTCENTRE', 'COSTCATEGORY', 'CURRENCY', 'UNIT', 'GODOWN']) if (tags.has(t)) throw new Error(blocked);
  return xml;
}
async function alterXml(settings, xml) {
  return readImportResponse(await send(settings, xml, { guard: assertAlterOneVoucher }));
}
async function postXml(settings, xml) {
  return readImportResponse(await send(settings, xml, { guard: assertCreateVouchersOnly }));
}

// ---------- answers ----------
const nameOf = (node) => (node.attrs.NAME || val(node, 'NAME') || (kid(node, 'NAME.LIST') && val(kid(node, 'NAME.LIST'), 'NAME')) || '').trim();
const readCompanies = (root) => [...new Set(findAll(root, 'COMPANY').map(nameOf).filter(Boolean))];
function readLedgers(root) {
  const seen = new Map();
  for (const node of findAll(root, 'LEDGER')) {
    const name = nameOf(node);
    if (name && !seen.has(ledgerKey(name))) seen.set(ledgerKey(name), { name, group: val(node, 'PARENT'), billWise: yes(val(node, 'ISBILLWISEON')), costCentres: yes(val(node, 'ISCOSTCENTRESON')) });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}
// Party ledger → { gstin, regType, state }. Of several GST registrations the latest with a GSTIN is taken.
function readPartyGst(root) {
  const out = new Map();
  for (const node of findAll(root, 'LEDGER')) {
    const name = nameOf(node); if (!name) continue;
    const regs = kids(node, 'LEDGSTREGDETAILS.LIST').map((r) => ({ from: val(r, 'APPLICABLEFROM'), gstin: val(r, 'GSTIN'), regType: val(r, 'GSTREGISTRATIONTYPE'), state: val(r, 'STATE') }))
      .sort((a, b) => a.from.localeCompare(b.from));
    const reg = [...regs].reverse().find((r) => r.gstin) || regs[regs.length - 1] || {};
    const mail = kids(node, 'LEDMAILINGDETAILS.LIST').map((m) => val(m, 'STATE')).filter(Boolean);
    const gstin = (reg.gstin || val(node, 'PARTYGSTIN') || '').toUpperCase().replace(/\s+/g, '');
    out.set(ledgerKey(name), { gstin, regType: reg.regType || val(node, 'GSTREGISTRATIONTYPE') || (gstin ? 'Regular' : ''), state: reg.state || mail[mail.length - 1] || val(node, 'LEDSTATENAME') || val(node, 'STATENAME') || '' });
  }
  return out;
}
async function readPartyGstFrom(settings, { tally = ask } = {}) { const s = connection(settings); return readPartyGst(await tally(s, partyGstRequest(s.company))); }
const readCostCentres = (root) => [...new Set(findAll(root, 'COSTCENTRE').map(nameOf).filter(Boolean))];
function readVoucherTypes(root) {
  const seen = new Map();
  for (const node of findAll(root, 'VOUCHERTYPE')) {
    const name = nameOf(node);
    if (name && !seen.has(ledgerKey(name))) seen.set(ledgerKey(name), { name, parent: val(node, 'PARENT'), numbering: val(node, 'NUMBERINGMETHOD') });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}
// A voucher type is a purchase type when it is Purchase or made under Purchase (one level is enough in practice; the
// chain is followed up to 10 levels).
function isPurchaseType(name, types) {
  const by = new Map((types || []).map((t) => [ledgerKey(t.name), t]));
  let k = ledgerKey(name);
  for (let i = 0; i < 10 && k; i += 1) {
    if (k === 'PURCHASE') return true;
    const t = by.get(k); if (!t) return false;
    const p = ledgerKey(t.parent); if (!p || p === k) return false;
    k = p;
  }
  return false;
}
function readVouchers(root) {
  return findAll(root, 'VOUCHER').map((v) => {
    // A voucher's lines come under ALLLEDGERENTRIES (voucher mode) or LEDGERENTRIES (invoice mode). Tally can answer with
    // both for one voucher; the lines are then read once, from the list that has them.
    const all = kids(v, 'ALLLEDGERENTRIES.LIST').filter((e) => val(e, 'LEDGERNAME'));
    const entries = (all.length ? all : kids(v, 'LEDGERENTRIES.LIST')).map((e) => {
      const amt = paise(val(e, 'AMOUNT'));
      return { ledger: val(e, 'LEDGERNAME'), amount: Math.abs(amt), side: amt < 0 ? 'Dr' : 'Cr', bills: kids(e, 'BILLALLOCATIONS.LIST').map((b) => val(b, 'NAME')).filter(Boolean) };
    }).filter((e) => e.ledger);
    return {
      date: tallyToIso(val(v, 'DATE')), number: val(v, 'VOUCHERNUMBER'), type: v.attrs.VCHTYPE || val(v, 'VOUCHERTYPENAME'),
      reference: val(v, 'REFERENCE'), referenceDate: tallyToIso(val(v, 'REFERENCEDATE')), party: val(v, 'PARTYLEDGERNAME'),
      narration: val(v, 'NARRATION'), cancelled: yes(val(v, 'ISCANCELLED')) || yes(val(v, 'ISDELETED')), optional: yes(val(v, 'ISOPTIONAL')), entries,
      guid: val(v, 'GUID') || v.attrs.REMOTEID || '', masterId: val(v, 'MASTERID'),
      gst: { gstin: val(v, 'PARTYGSTIN'), regType: val(v, 'GSTREGISTRATIONTYPE'), state: val(v, 'STATENAME'), placeOfSupply: val(v, 'PLACEOFSUPPLY') },
    };
  });
}

// ---------- operations ----------
async function testConnection(settings) {
  return { companies: readCompanies(await ask(connection(settings), companiesRequest(), { timeout: 15000 })) };
}
// One date's vouchers (all types; the check keeps purchase-like ones itself). Collection first, Day Book as fallback.
async function fetchDayVouchers(settings, day, { tally = ask } = {}) {
  const s = connection(settings);
  isoToTally(day);
  let vouchers;
  try { vouchers = readVouchers(await tally(s, dayVouchersRequest(day, s.company))); }
  catch (e) { vouchers = readVouchers(await tally(s, dayBookRequest(day, s.company))); }
  return vouchers.filter((v) => !v.date || v.date === day);
}
// One date's purchases and journals by the quick read (two requests, one per kind).
async function fetchDayQuick(settings, day, { tally = ask } = {}) {
  const s = connection(settings);
  const out = [];
  for (const kind of ['purchase', 'journal']) out.push(...readVouchers(await tally(s, dayKindRequest(day, s.company, kind))));
  return out.filter((v) => !v.date || v.date === day);
}
// Sales Import 0.1.3: one date's sales (Sales and the types made under it) by the quick read, from Tally's own list of
// sales, so Tally doesn't go through every voucher of the year for each date.
async function fetchDaySales(settings, day, { tally = ask } = {}) {
  const s = connection(settings);
  return readVouchers(await tally(s, dayKindRequest(day, s.company, 'sales'))).filter((v) => !v.date || v.date === day);
}
// The sales with these invoice numbers, BATCH numbers per request. Throws when a number can't be asked for this way.
const BATCH = 40;
async function fetchSalesByNumber(settings, numbers, from, to, { tally = ask } = {}) {
  const s = connection(settings);
  const list = [...new Set(numbers.map((n) => String(n || '').trim()).filter(Boolean))];
  const out = []; const seen = new Set();
  for (let i = 0; i < list.length; i += BATCH) {
    const xml = salesByNumberRequest(list.slice(i, i + BATCH), from, to, s.company);
    if (!xml) throw new Error('An invoice number has characters the number read cannot ask for.');
    for (const v of readVouchers(await tally(s, xml))) { const k = v.guid || `${v.date}|${v.type}|${v.number}`; if (!seen.has(k)) { seen.add(k); out.push(v); } }
  }
  return out;
}
// The ledgers with these names (0.1.5), NAMES_BATCH names per request. Throws when a name can't be asked for this way.
const NAMES_BATCH = 40;
async function namedRead(settings, names, make, read, { tally = ask } = {}) {
  const s = connection(settings);
  const list = [...new Set(names.map((n) => String(n || '').trim()).filter(Boolean))];
  const out = [];
  for (let i = 0; i < list.length; i += NAMES_BATCH) {
    const xml = make(list.slice(i, i + NAMES_BATCH), s.company);
    if (!xml) throw new Error('A ledger name has characters the read by name cannot ask for.');
    out.push(await tally(s, xml));
  }
  return out.map(read);
}
async function readLedgersNamed(settings, names, opts) {
  const seen = new Map();
  for (const list of await namedRead(settings, names, namedLedgersRequest, readLedgers, opts)) for (const l of list) seen.set(ledgerKey(l.name), l);
  return [...seen.values()];
}
async function readPartyGstNamed(settings, names, opts) {
  const out = new Map();
  for (const m of await namedRead(settings, names, namedGstRequest, readPartyGst, opts)) for (const [k, v] of m) out.set(k, v);
  return out;
}
const readTypesFrom = async (settings, { tally = ask } = {}) => { const s = connection(settings); return readVoucherTypes(await tally(s, voucherTypesRequest(s.company))); };
async function readCostCentresFrom(settings, { tally = ask } = {}) { const s = connection(settings); try { return readCostCentres(await tally(s, costCentresRequest(s.company))); } catch (e) { return null; } }
async function readAllLedgers(settings, { tally = ask } = {}) {
  const s = connection(settings);
  const ledgers = readLedgers(await tally(s, ledgersRequest(s.company)));
  if (!ledgers.length) throw new Error(`Tally sent no ledgers for ${s.company}. Nothing was checked or posted. Check that the company is open in Tally, then try again.`);
  return ledgers;
}
// A voucher type made under a kind (Purchase or Journal), as Tally's own lists put it.
function isKindType(name, types, kind) {
  const by = new Map((types || []).map((t) => [ledgerKey(t.name), t]));
  const top = kind === 'journal' ? 'JOURNAL' : kind === 'sales' ? 'SALES' : 'PURCHASE';
  let k = ledgerKey(name);
  for (let i = 0; i < 10 && k; i += 1) {
    if (k === top) return true;
    const t = by.get(k); if (!t) return false;
    const p = ledgerKey(t.parent); if (!p || p === k) return false;
    k = p;
  }
  return false;
}
// Which company: the one in Settings if it is open, else the only one open.
async function pickCompany(settings, { tally = ask } = {}) {
  const s = connection(settings);
  const open = readCompanies(await tally(s, companiesRequest()));
  if (s.company) {
    const c = open.find((x) => ledgerKey(x) === ledgerKey(s.company));
    if (!c) throw new Error(`The company "${s.company}" in Settings is not open in Tally${open.length ? ` (open: ${open.join(', ')})` : ''}.`);
    return c;
  }
  if (open.length === 1) return open[0];
  if (!open.length) throw new Error('Tally has no company open.');
  throw new Error(`Tally has ${open.length} companies open (${open.join(', ')}). Type the one to post into in Settings › Tally.`);
}
// Company, ledgers, voucher types, cost centres, and the party ledgers' GST details (kept in memory only).
// 0.1.4 (karty, 28 Dec 2026: 0.1.3 found no ledgers): the ledger list is its own plain read again, as in 0.1.2. 0.1.3
// asked for the GST details in the same read, and a Tally that can't give those fields gave no ledgers at all. The GST
// details are read on their own after it; if Tally can't give them, the check goes on without them, as before.
async function readMasters(settings, { tally = ask } = {}) {
  const company = await pickCompany(settings, { tally });
  const s = { ...connection(settings), company };
  const ledgers = readLedgers(await tally(s, ledgersRequest(company)));
  if (!ledgers.length) throw new Error(`Tally sent no ledgers for ${company}. Nothing was checked or posted. Check that the company is open in Tally, then try again.`);
  let partyGst = null;
  try { partyGst = readPartyGst(await tally(s, partyGstRequest(company))); } catch (e) { partyGst = null; }
  const types = readVoucherTypes(await tally(s, voucherTypesRequest(company)));
  let costCentres = null;
  try { costCentres = readCostCentres(await tally(s, costCentresRequest(company))); } catch (e) { costCentres = null; }
  return { company, ledgers, types, partyGst, costCentres };
}

module.exports = {
  DEFAULTS, connection, xmlEscape, paise, ledgerKey, isoToTally, tallyToIso, parseXml, findAll,
  companiesRequest, ledgersRequest, voucherTypesRequest, costCentresRequest, readCostCentres, dayVouchersRequest, dayKindRequest, dayBookRequest, salesByNumberRequest,
  assertReadOnly, assertCreateVouchersOnly, assertAlterOneVoucher, send, ask, postXml, alterXml, readImportResponse, partyGstRequest, readPartyGst, readPartyGstFrom,
  readCompanies, readLedgers, readVoucherTypes, readVouchers, isPurchaseType,
  testConnection, fetchDayVouchers, fetchDayQuick, fetchDaySales, fetchSalesByNumber, isKindType, pickCompany, readMasters,
  namedLedgersRequest, namedGstRequest, readLedgersNamed, readPartyGstNamed, readTypesFrom, readCostCentresFrom, readAllLedgers,
};
