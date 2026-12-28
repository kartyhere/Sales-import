'use strict';
// A made-up co-dealer spare sales sheet: dealer codes, 16/RS invoices (one with two item rows), a Maruti and an
// accessories invoice that must be left out, and a total line. All names, codes and amounts are made up.
function salesSheet() {
  return [
    ['TEST MOTORS · Counter sales report'],
    ['From 01-12-2026 To 02-12-2026'],
    [],
    ['Dealer Code', 'Dealer Name', 'Invoice No.', 'Invoice Date', 'Taxable Value', 'CGST Amt', 'SGST Amt', 'IGST Amt', 'Round Off', 'Invoice Amount'],
    ['10001TST', 'TEST CODEALER ONE', '16/RS/26000001', '01-12-2026', 1000, 90, 90, 0, 0, 1180],
    ['10001TST', 'TEST CODEALER ONE', '16/RS/26000002', '01-12-2026', 500.4, 45.04, 45.04, 0, -0.48, 590],
    ['10001TST', 'TEST CODEALER ONE', '16/RS/26000002', '01-12-2026', 0, 0, 0, 0, -0.48, 590], // a second row repeating the totals
    ['20002TST', 'TEST CODEALER TWO', '16/RS/26000003', '02-12-2026', 2000, 0, 0, 360, 0, 2360],
    ['30003TST', 'TEST CODEALER THREE', '16/RS/26000004', '02-12-2026', 100, 9, 9, 0, 0.2, 118.2],
    ['10001TST', 'TEST CODEALER ONE', '16/AS/26000005', '02-12-2026', 300, 27, 27, 0, 0, 354], // accessories: left out
    ['MSIL', 'MARUTI', '9001234567', '02-12-2026', 300, 27, 27, 0, 0, 354],                 // Maruti: left out
    ['', '', '', '', 3900.4, 171.04, 171.04, 360, -0.28, 4602.2],                            // total line
  ];
}
// The same rows in the shape of the DMS counter sale report karty sent as a format (28 Dec 2026): one row per part, Part
// Amount less Discount Amount is the taxable value, the parts' CGS/SGS/IGS columns, then labour with the same headings,
// TCS, Round Off Amount, and Net Bill Amount repeated on every row of a bill. Its GST Number, PAN and VIN columns are
// left empty here. All values are made up.
const DMS_HEAD = ['Srl.', 'Bill Number/ Ref Number', 'Bill Date', 'Party Code', 'Name', 'Segment Name', 'Place Of Supply', 'GST Number', 'PAN', 'VIN', 'HSN Number', 'SAC Number', 'Bill Quantity', 'Part Amount', 'Discount Amount', 'CGS %', 'CGS Amt', 'SGS %', 'SGS Amt', 'IGS %', 'IGS Amt', 'Charges/ Taxes Amt', 'Lab Amount', 'Lab Discount', 'CGS %', 'CGS Amt', 'SGS %', 'SGS Amt', 'IGS %', 'IGS Amt', 'TCS %', 'TCS Amt', 'Charges/ Taxes Amt', 'Round Off Amount', 'Net Bill Amount', 'Location'];
const dmsRow = (n, bill, date, code, name, part, disc, cg, sg, ig, net, { lab = 0, labTax = 0, tcs = 0, round = 0 } = {}) => [n, bill, date, code, name, 'CO-DEALER', ig ? 'TAMIL NADU' : 'KERALA', '', '', '', '', '', 1, part, disc, cg ? 9 : '', cg || '', sg ? 9 : '', sg || '', ig ? 18 : '', ig || '', (cg + sg + ig).toFixed(2), lab.toFixed(2), '0.00', labTax ? '9.00' : '0.00', labTax ? (labTax / 2).toFixed(2) : '0.00', 0, labTax ? labTax / 2 : 0, 0, 0, '', '', tcs.toFixed(2), round.toFixed(2), net, 'TST'];
function dmsSheet() {
  return [
    DMS_HEAD,
    dmsRow(1, '16/RS/2600001', '15/12/2026', '10001TST', 'Test Codealer One', 4000, 200, 342, 342, 0, '17,936.00'),
    dmsRow(2, '16/RS/2600001', '15/12/2026', '10001TST', 'Test Codealer One', 12000, 600, 1026, 1026, 0, '17,936.00'),
    dmsRow(3, '16/RS/2600002', '16/12/2026', '20002TST', 'Test Codealer Two', 1000, 0, 0, 0, 180, '1,180.00'),
    dmsRow(4, '16/RS/2600003', '16/12/2026', '10001TST', 'Test Codealer One', 100.3, 0, 9.03, 9.02, 0, '118.00', { round: -0.35 }),
    dmsRow(5, '16/RS/2600004', '17/12/2026', '10001TST', 'Test Codealer One', 200, 0, 18, 18, 0, '354.00', { lab: 100, labTax: 18 }),
    dmsRow(6, '16/AS/2600005', '17/12/2026', '10001TST', 'Test Codealer One', 200, 0, 18, 18, 0, '236.00'),
  ];
}
module.exports = { salesSheet, dmsSheet };
