# Sales Import

Posts co-dealer spare sales into Tally Prime as sales vouchers.

1. **Upload sales Excel.** Only invoices whose number starts with 16/RS are read; Maruti and accessories rows are left out and counted. Rows of one invoice are added up.
2. **Check with Tally.** Finds the invoices already in Tally, reading one date at a time.
3. **Dealer codes.** Each invoice's party is the ledger set for its dealer code, or the Tally ledger whose name carries the code.
4. **Post ticked sales.** A preview opens first; nothing goes in until you press Post. Each invoice: party Dr, sales ledger Cr, CGST + SGST or IGST Cr, round off, narration "Counter Sales(Spare)".

Settings hold the Tally connection, voucher type, ledgers, the file's column headings and who can sign in.

Download the .exe from the [Releases](https://github.com/kartyhere/Sales-import/releases) page. A new version gets its own Release when `package.json` has a new version and it is pushed to main (see `.github/workflows/release.yml`).

Build it yourself: `npm ci`, then `npm run dist:win`.
