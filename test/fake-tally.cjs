'use strict';
// A pretend Tally for tests: answers the app's XML requests from a small made-up company. Can run as an HTTP server
// (for the window smoke) or be called directly (unit tests). Keeps the vouchers it was sent.
const http = require('node:http');
const Tally = require('../src/tally.cjs');

function createFake({ company = 'TEST MOTORS 2026-27', ledgers, types, vouchers = {} } = {}) {
  const state = {
    company,
    ledgers: ledgers || [
      { name: 'Maruti Suzuki India Ltd', group: 'Sundry Creditors', billWise: true, gstin: '06ZZZPZ0000Z1Z0', state: 'Haryana' },
      { name: 'Test Codealer One', group: 'Sundry Creditors', billWise: true, gstin: '32ZZZPZ0000Z1Z0' },
      { name: 'Test Codealer Two', group: 'Sundry Creditors', billWise: false },
      { name: 'Purchase Spares 18%', group: 'Purchase Accounts' }, { name: 'Purchase Spares 28%', group: 'Purchase Accounts' },
      { name: 'Input CGST', group: 'Duties & Taxes' }, { name: 'Input SGST', group: 'Duties & Taxes' }, { name: 'Input IGST', group: 'Duties & Taxes' },
      { name: 'TCS on Purchase', group: 'Duties & Taxes' }, { name: 'Round Off', group: 'Indirect Expenses' },
    ],
    types: types || [{ name: 'Purchase', parent: 'Purchase' }, { name: 'Spares Purchase', parent: 'Purchase' }, { name: 'Journal', parent: 'Journal' }],
    costCentres: ['SPARES', 'SERVICE CENTRE'],
    vouchers, // { 'YYYY-MM-DD': [xml voucher strings] }
    posted: [], altered: [], requests: [], refuse: null, refuseAlter: null, delayMs: 0,
  };
  const x = Tally.xmlEscape;
  function answer(xml) {
    state.requests.push(xml);
    if (/<TALLYREQUEST>Import Data<\/TALLYREQUEST>/.test(xml) && /ACTION="Alter"/.test(xml)) {
      // 1.0.237: a voucher sent again whole, found by its Guid; it replaces the stored one as Tally does.
      Tally.assertAlterOneVoucher(xml);
      state.altered.push(xml);
      if (state.refuseAlter && state.refuseAlter(xml)) return '<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS><LINEERROR>Could not alter</LINEERROR></RESPONSE>';
      const guid = /REMOTEID="([^"]+)"/.exec(xml)[1];
      for (const day of Object.keys(state.vouchers)) {
        const i = state.vouchers[day].findIndex((v) => v.includes(`<GUID>${guid}</GUID>`));
        if (i < 0) continue;
        const old = state.vouchers[day][i];
        const mid = (/<MASTERID>([^<]*)<\/MASTERID>/.exec(old) || [])[1] || '';
        const v = /<VOUCHER[\s\S]*<\/VOUCHER>/.exec(xml)[0].replace(/ ACTION="Alter"/, '').replace(/<VOUCHER([^>]*)>/, `<VOUCHER$1><GUID>${guid}</GUID><MASTERID>${mid}</MASTERID>`);
        state.vouchers[day][i] = v;
        return '<RESPONSE><CREATED>0</CREATED><ALTERED>1</ALTERED><ERRORS>0</ERRORS></RESPONSE>';
      }
      return '<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS><LINEERROR>Voucher not found</LINEERROR></RESPONSE>';
    }
    if (/<TALLYREQUEST>Import Data<\/TALLYREQUEST>/.test(xml)) {
      Tally.assertCreateVouchersOnly(xml);
      if (state.refuse && state.refuse(xml)) return '<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Ledger does not exist!</LINEERROR></RESPONSE>';
      const v = /<VOUCHER[\s\S]*<\/VOUCHER>/.exec(xml)[0];
      const day = Tally.tallyToIso(/<DATE>(\d{8})<\/DATE>/.exec(v)[1]);
      const n = state.posted.length + 1;
      (state.vouchers[day] ||= []).push(v.replace(/ ACTION="Create"/, '').replace(/<VOUCHER([^>]*)>/, `<VOUCHER$1><GUID>fake-guid-${n}</GUID><MASTERID>${n}</MASTERID>`));
      state.posted.push(v);
      return `<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><LASTVCHID>${state.posted.length}</LASTVCHID></RESPONSE>`;
    }
    Tally.assertReadOnly(xml);
    const id = (/<ID>([^<]+)<\/ID>/.exec(xml) || [])[1];
    (state.asked ||= []).push(id);
    if (id === 'PICompanyList') return `<ENVELOPE><BODY><DATA><COLLECTION><COMPANY NAME="${x(state.company)}"/></COLLECTION></DATA></BODY></ENVELOPE>`;
    if (id === 'PILedgerList') return `<ENVELOPE><BODY><DATA><COLLECTION>${state.ledgers.map((l) => `<LEDGER NAME="${x(l.name)}"><PARENT>${x(l.group)}</PARENT><ISBILLWISEON>${l.billWise ? 'Yes' : 'No'}</ISBILLWISEON><ISCOSTCENTRESON>${l.costCentres ? 'Yes' : 'No'}</ISCOSTCENTRESON></LEDGER>`).join('')}</COLLECTION></DATA></BODY></ENVELOPE>`;
    if (id === 'SINamedLedgers' || id === 'SINamedGst') {
      if (state.noNamed) return '<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><DATA>Unknown request</DATA></BODY></ENVELOPE>';
      if (id === 'SINamedGst' && state.gstFails) return '<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><DATA>Could not fetch the fields</DATA></BODY></ENVELOPE>';
      const un = (v) => v.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      const want = new Set([...xml.matchAll(/\$Name = "([^"]*)"/g)].map((m) => un(m[1]).toUpperCase()));
      (state.namedAsked ||= []).push(...want);
      const list = state.ledgers.filter((l) => want.has(l.name.toUpperCase()));
      if (id === 'SINamedLedgers') return `<ENVELOPE><BODY><DATA><COLLECTION>${list.map((l) => `<LEDGER NAME="${x(l.name)}"><PARENT>${x(l.group)}</PARENT><ISBILLWISEON>${l.billWise ? 'Yes' : 'No'}</ISBILLWISEON><ISCOSTCENTRESON>${l.costCentres ? 'Yes' : 'No'}</ISCOSTCENTRESON></LEDGER>`).join('')}</COLLECTION></DATA></BODY></ENVELOPE>`;
      return `<ENVELOPE><BODY><DATA><COLLECTION>${list.map((l) => `<LEDGER NAME="${x(l.name)}"><PARENT>${x(l.group)}</PARENT>${l.gstin ? `<LEDGSTREGDETAILS.LIST><APPLICABLEFROM>20170701</APPLICABLEFROM><GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE><GSTIN>${x(l.gstin)}</GSTIN></LEDGSTREGDETAILS.LIST>` : ''}${l.state ? `<LEDMAILINGDETAILS.LIST><STATE>${x(l.state)}</STATE></LEDMAILINGDETAILS.LIST>` : ''}</LEDGER>`).join('')}</COLLECTION></DATA></BODY></ENVELOPE>`;
    }
    if (id === 'PIPartyGst' && state.gstFails) return '<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><DATA>Could not fetch the fields</DATA></BODY></ENVELOPE>';
    if (id === 'PIPartyGst') return `<ENVELOPE><BODY><DATA><COLLECTION>${state.ledgers.map((l) => `<LEDGER NAME="${x(l.name)}"><PARENT>${x(l.group)}</PARENT>${l.gstin ? `<LEDGSTREGDETAILS.LIST><APPLICABLEFROM>20170701</APPLICABLEFROM><GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE><GSTIN>${x(l.gstin)}</GSTIN></LEDGSTREGDETAILS.LIST>` : ''}${l.state ? `<LEDMAILINGDETAILS.LIST><STATE>${x(l.state)}</STATE></LEDMAILINGDETAILS.LIST>` : ''}</LEDGER>`).join('')}</COLLECTION></DATA></BODY></ENVELOPE>`;
    if (id === 'PICostCentres') return `<ENVELOPE><BODY><DATA><COLLECTION>${state.costCentres.map((c) => `<COSTCENTRE NAME="${x(c)}"><CATEGORY>Primary Cost Category</CATEGORY></COSTCENTRE>`).join('')}</COLLECTION></DATA></BODY></ENVELOPE>`;
    if (id === 'PIVoucherTypes') return `<ENVELOPE><BODY><DATA><COLLECTION>${state.types.map((t) => `<VOUCHERTYPE NAME="${x(t.name)}"><PARENT>${x(t.parent)}</PARENT></VOUCHERTYPE>`).join('')}</COLLECTION></DATA></BODY></ENVELOPE>`;
    if (id === 'SIDaySales') {
      if (state.noQuick) return '<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><DATA>Unknown request</DATA></BODY></ENVELOPE>';
      const day = Tally.tallyToIso(/<SVFROMDATE[^>]*>(\d{8})/.exec(xml)[1]);
      const list = (state.vouchers[day] || []).filter((v) => Tally.isKindType(/<VOUCHERTYPENAME>([^<]*)</.exec(v)[1], state.types, 'sales') && !(state.hideFromQuick && v.includes(`<VOUCHERNUMBER>${state.hideFromQuick}<`)));
      return `<ENVELOPE><BODY><DATA><COLLECTION>${list.join('')}</COLLECTION></DATA></BODY></ENVELOPE>`;
    }
    if (id === 'SISalesByNumber') {
      if (state.noNumbers) return '<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><DATA>Unknown request</DATA></BODY></ENVELOPE>';
      const from = Tally.tallyToIso(/<SVFROMDATE[^>]*>(\d{8})/.exec(xml)[1]), to = Tally.tallyToIso(/<SVTODATE[^>]*>(\d{8})/.exec(xml)[1]);
      const want = new Set([...xml.matchAll(/\$VoucherNumber = "([^"]+)"/g)].map((m) => m[1].toUpperCase()));
      const tag = (v, t) => ((new RegExp(`<${t}>([^<]*)</${t}>`).exec(v) || [])[1] || '').toUpperCase();
      const list = Object.entries(state.vouchers).filter(([d]) => d >= from && d <= to).flatMap(([, vs]) => vs)
        .filter((v) => Tally.isKindType(/<VOUCHERTYPENAME>([^<]*)</.exec(v)[1], state.types, 'sales') && (want.has(tag(v, 'VOUCHERNUMBER')) || want.has(tag(v, 'REFERENCE'))));
      return `<ENVELOPE><BODY><DATA><COLLECTION>${list.join('')}</COLLECTION></DATA></BODY></ENVELOPE>`;
    }
    if (id === 'PIDayPurchases' || id === 'PIDayJournals') {
      if (state.noQuick) return '<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><DATA>Unknown request</DATA></BODY></ENVELOPE>';
      const day = Tally.tallyToIso(/<SVFROMDATE[^>]*>(\d{8})/.exec(xml)[1]);
      const want = id === 'PIDayJournals' ? 'journal' : 'purchase';
      const list = (state.vouchers[day] || []).filter((v) => Tally.isKindType(/<VOUCHERTYPENAME>([^<]*)</.exec(v)[1], state.types, want) && !(state.hideFromQuick && v.includes(`<VOUCHERNUMBER>${state.hideFromQuick}<`)));
      return `<ENVELOPE><BODY><DATA><COLLECTION>${list.join('')}</COLLECTION></DATA></BODY></ENVELOPE>`;
    }
    if (id === 'PIDayVouchers') {
      const day = Tally.tallyToIso(/<SVFROMDATE[^>]*>(\d{8})/.exec(xml)[1]);
      return `<ENVELOPE><BODY><DATA><COLLECTION>${(state.vouchers[day] || []).join('')}</COLLECTION></DATA></BODY></ENVELOPE>`;
    }
    return '<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><DATA>Unknown request</DATA></BODY></ENVELOPE>';
  }
  const tally = async (settings, xml) => {
    const root = Tally.parseXml(answer(xml));
    return root;
  };
  const send = async (settings, xml) => Tally.readImportResponse(answer(xml));
  function listen(port = 0) {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        let body;
        try { body = answer(Buffer.concat(chunks).toString('utf8')); } catch (e) { body = `<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><DATA>${x(e.message)}</DATA></BODY></ENVELOPE>`; }
        // delayMs: a Tally that takes a little time to answer, as a real one does (speed test).
        setTimeout(() => { res.writeHead(200, { 'Content-Type': 'text/xml' }); res.end(body); }, state.delayMs || 0);
      });
    });
    return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
  }
  // A voucher already in Tally, as a test sets it up.
  const voucher = ({ date, type = 'Purchase', number = '', reference = '', party, amount, narration = '', bill = '' }) =>
    `<VOUCHER VCHTYPE="${x(type)}"><DATE>${Tally.isoToTally(date)}</DATE><VOUCHERTYPENAME>${x(type)}</VOUCHERTYPENAME><VOUCHERNUMBER>${x(number)}</VOUCHERNUMBER><REFERENCE>${x(reference)}</REFERENCE><PARTYLEDGERNAME>${x(party)}</PARTYLEDGERNAME><NARRATION>${x(narration)}</NARRATION>`
    + `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${x(party)}</LEDGERNAME><AMOUNT>${amount.toFixed(2)}</AMOUNT>${bill ? `<BILLALLOCATIONS.LIST><NAME>${x(bill)}</NAME></BILLALLOCATIONS.LIST>` : ''}</ALLLEDGERENTRIES.LIST><ALLLEDGERENTRIES.LIST><LEDGERNAME>Purchase</LEDGERNAME><AMOUNT>-${amount.toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>`;
  return { state, answer, tally, send, listen, voucher };
}
module.exports = { createFake };
