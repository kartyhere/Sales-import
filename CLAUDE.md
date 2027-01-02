# Sales Import: instructions for Claude
Owner: Karthik (karty, IST). Electron Windows app, sibling of Purchase Import and Credit Note Import; first built as a section of BOH (1.0.239, branch claude/sales-import-1.0.239, never released there) and made its own app at karty's word (28 Dec 2026). `src/tally.cjs`, `src/style.css`, `src/purchase.css`, `src/theme.js` are copies from BOH's Purchase Import; `src/login`, `src/license` from Credit Note Import. Look: simple block design.
## What it does
Co-dealer spare sales only (no Maruti, no accessories): invoice numbers starting with 16/RS (Settings › Voucher). Party = the ledger for the row's dealer code (set in Settings › Dealer codes or on the page, else the one Tally ledger whose name carries the code). Sales voucher (Accounting Invoice): party Dr total (bill-wise New Ref = invoice no.), sales Cr taxable (per GST rate), CGST + SGST or IGST Cr, round off ≤ 51 paise (karty). Voucher no. and reference = invoice no.; date = invoice date; narration "Counter Sales(Spare)".
## Tally rules (never break)
- Reads pass `assertReadOnly` (Export only), ONE date per request; the one exception is the read of sales by invoice number (`SISalesByNumber`, only the vouchers carrying the given numbers, at most 400 days). It and the quick read of a date's sales are used only once proven against the full read (`readTally`, `quick.json`). The one write is a new voucher (`assertCreateVouchersOnly`, one per request). Never alter, delete or create masters.
- Post only after the preview; a fresh check at Post must match it (`expect`), else nothing is posted.
## Privacy
Never put real file values in code, tests, notes or commits: `test/fixtures.cjs` is made up. Party GSTINs are not read from Tally (0.1.6, karty); never store one.
## Map
`sales.cjs` reads the file (headings by usual names or Settings › Columns) · `register.cjs` reads the tax register and matches it to the warehouse bills (0.1.7: register figures post; one-file bills need Checked) · `settings.cjs` · `plan.cjs` party by code, voucher, XML, duplicate check, post · `store.cjs` JSON files under userData · `controller.cjs` the handlers (no Electron) · `main.cjs` windows, sign-in, IPC · `renderer.js` page.
## Release
Bump `package.json`, add to `CHANGES.md`, run `npm test` and the window test (`npm run smoke` under xvfb). Release only after karty says so: bump the version and push to main; GitHub Actions builds the .exe and makes Release v<version> with it (public repo kartyhere/Sales-import).
