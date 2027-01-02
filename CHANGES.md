# 0.1.7 — the tax register (not released yet)
- The tax register (karty, 2 Jan 2027): after the warehouse Excel, upload the COUNTER SALES TAX REGISTER for the same days (step 02). It is the original bill register, so its figures are what go to Tally: Taxable Part Basic less Taxable Part Discount, the CGST, SGST or IGST at each rate (one column per rate, read from headings such as "CGST @ 9%"), and Total Bill Amount. Its title rows and Total row are passed over; its period is read from "From: … To: …".
- Matched by number without the warehouse's code: warehouse 16/RS/26002001 is tax register RS/26002001. A matched bill takes the register's figures and date, and the warehouse bill's dealer code for its party; where the warehouse figures or date differ, the note says so.
- A bill only in the tax register goes to Tally too, as 16/RS/… like the others, with its party found by its Party Name (set on the Dealer codes page, or the one Tally ledger with that name, saved after a check). A bill only in the warehouse Excel posts from the warehouse figures. Either waits To check until you look it over and press Checked (or Mark shown as checked); then the usual check with Tally and the ledger check apply.
- Nothing posts before the tax register is in (Settings › Voucher can turn this off). A new warehouse Excel clears the tax register.
- A sale already in Tally under the register's number (RS/…, entered by hand) is found too.
- GST rates (karty: no ledger is guessed): the ledgers in Settings › Ledgers are for one rate (18% unless set). A bill at any other rate needs that rate's own ledgers, set under Ledgers needed on the page or in Settings › Ledgers; until then it waits To check.
- The round off is what the total leaves over taxable and GST (at most 51 paise); the register's Rounded Off Amount is not posted, since it can read 0.00 on a bill whose total is a few paise off.
- Only rows with a serial number in Srl. are bills (karty, 2 Jan 2027: the register is a PDF forced into Excel). Dealer Name & City lines, page text and raw data rows are left out and never added up; a bill number with no serial, or a serial with no bill number, is listed and warned about.
- The counts and totals are checked: in each part of the register, up to its Total row, the serial numbers must run without a gap or a repeat, and the bills read must add up to the Total row (basic, discount, each tax column, round off, total); a total at the bottom of the file after the parts' own totals is checked against every bill. Anything off shows in red after the upload.
- A tax register amount in any other column (labour, TCS, cess…) holds the bill To check. A bill written twice in the register waits To check.

# 0.1.6 — no party GST read (28 Dec 2026)
- The party ledgers' GST details are no longer read from Tally (karty, 28 Dec 2026: only the ledger name and dealer code need to be right). A sale entered in Tally by hand carries no party GSTIN, state or place of supply on the voucher, and neither does one posted from here: Tally takes them from the party ledger. One request less on each check, and Settings no longer has "Send each party's GSTIN".
- The check that compared the party ledger's GST state with the file's IGST or CGST + SGST is gone; the tax comes from the file's columns, or from Settings › Ledgers, Tax. A file with a single GST column posts CGST + SGST unless Tax is set to IGST only.

# 0.1.5 — Check with Tally reads only what it needs, and says how long each step took (28 Dec 2026)
- Faster (karty, 28 Dec 2026: a check still took 1 to 2 minutes, the Dealer codes page stayed on "Reading"): every check read every ledger of the company, then every ledger again for the GST details, then the voucher types and cost centres. Now:
  - When every dealer code of the file has a ledger set or saved, Tally is asked only for the ledgers in use, by name (the parties and Settings' sales, tax and round-off ledgers). If one of them is renamed or gone, the whole list is read and the code is found again.
  - The whole ledger list is read only when a code has no ledger yet, or by Read ledgers from Tally; it is kept in memory for 10 minutes (the ledgers it gives are still asked for by name, to see they are there).
  - The GST details are read for the party ledgers in use only, and kept in memory for 30 minutes. Read ledgers from Tally on the Dealer codes page no longer reads them at all (that was the long "Reading").
  - Voucher types and cost centres are kept in memory for 30 minutes.
  - Nothing about a party is written to disk.
- Times: after a check, a preview and a post the message says how long Tally took for each step (as "Took 4.2 s: invoice numbers 1.1 s, ledgers in use 0.4 s"); the check keeps them, and each post on the Activity page shows its seconds. Read ledgers from Tally shows how long it took.
- A long message wraps instead of running over the line below it.

# 0.1.4 — dealer ledgers found again (28 Dec 2026)
- Fixed (karty, 28 Dec 2026: no ledgers were found in 0.1.3): 0.1.3 read the ledger list together with the party ledgers' GST details, most likely, their Tally could not give those GST fields and so sent no ledgers at all, and no dealer code found its ledger. The ledger list is its own plain read again, as in 0.1.2, and the GST details are read after it; when Tally can't give them, the check goes on without them, as in 0.1.2.
- When Tally sends no ledgers at all, the check stops with a plain message, instead of showing every dealer code as not found.

# 0.1.3 — faster check and post, saved dealer ledgers, SPARE PARTS cost centre, scrolling (28 Dec 2026)
- Faster with Tally (karty, 28 Dec 2026: the check took long and posting one invoice took about two minutes). Tally is asked only for what the invoices being checked or posted need:
  - The invoice number is what counts (karty): once proven for the company, Tally is asked only for the sales carrying the invoices' numbers (a few numbers per request, 45 days either side of their dates), in place of every date's vouchers. A sale with the same number on another date is found too. It is proven on a check whose date reads found invoices of the file already in Tally, when the read by number found every one of them; a sale found only by its bill name keeps the date reads.
  - Until then each date is read from Tally's own list of sales, once that gave exactly the sales of the full read (the full read went through every voucher of the year for each date).
  - What was proven is remembered on this computer for a week (company name and date only).
  - The ledger list and the party ledgers' GST details come in one read, where they were two (undone in 0.1.4).
  - Post looks up only the invoices being posted, uses the ledger list read for the preview (at most 3 minutes old; Tally refuses a voucher whose ledger is gone), and reads back only those invoices.
- Saved dealer ledgers (karty, 28 Dec 2026): the ledger found in Tally for each dealer code is saved after each check (Settings › Dealer codes, on by default; "Save found ledgers" on the Dealer codes page when it is off). Each check still confirms the ledger is in Tally; a saved one that is gone is looked for again. A ledger typed for a code is never replaced.
- Cost centre (karty, 28 Dec 2026, from a sale entered by hand): the sales amount goes to the SPARE PARTS cost centre (Primary Cost Category), in Settings › Ledgers; empty for none. Only when the sales ledger has cost centres on in Tally; a cost centre missing in Tally holds the invoice To check.
- Scrolling (karty, 28 Dec 2026): the wheel over the top bar, beside a table or on a table scrolls the page; over a table, down first brings the whole table into view, then the table, then the page again. The post window scrolls when it is taller than the screen.
- Ledger and voucher type suggestions now show under the boxes (they never did).

# 0.1.2 — GST check, 51 paise round off, two sales ledgers (28 Dec 2026)
- Two sales ledgers (karty, 28 Dec 2026): one for sales within the state (CGST + SGST), another for sales to other states (IGST), in Settings › Ledgers and per GST rate.
- Round off at most 51 paise (karty, 28 Dec 2026), was ₹1: a bill whose taxable and GST are further from its Net Bill Amount waits To check.
- Each row's GST is checked against its taxable (Part Amount less Discount Amount) at the file's rate, or 18% (IGST 18%, CGST 9% + SGST 9%) when the row has none, within 10 paise (karty, 28 Dec 2026). A row that doesn't match, or has both IGST and CGST/SGST, or no GST, holds its bill To check.

# 0.1.1 — the Purchase Import look, with its colours (28 Dec 2026)
- Settings › Colours, as in BOH's Purchase Import (karty, 28 Dec 2026): Graphite, Black, Blue and green, or Custom (background, primary and highlight picked, text colours chosen to stay readable), light or dark, with a preview. A choice shows at once, is kept on this computer and also colours the sign-in window. Everything else already uses Purchase Import's own style sheet and block look.

# 0.1.0 — first version (28 Dec 2026)
- Sales Import as its own app (karty, 28 Dec 2026), from the Sales Import section first built inside BOH (1.0.239, never released there).
- Upload the co-dealer spare sales Excel; only invoices starting with 16/RS are read. Maruti, accessories and other rows are left out, counted and listed.
- Each invoice's party ledger from its dealer code: set on the Dealer codes page (kept in Settings), else the one Tally ledger whose name carries the code.
- Check with Tally (one invoice date per request) finds invoices already there; ticked ready invoices post as Sales vouchers after a preview: party Dr, sales Cr, CGST + SGST or IGST Cr, round off up to ₹1 (51 paise from 0.1.2), voucher number = invoice number, narration "Counter Sales(Spare)". The party's GSTIN, state and registration type go with each voucher from its Tally ledger.
- Settings: Tally, voucher type and invoice series, ledgers (per GST rate too), the file's column headings, dealer codes, people who can sign in.
- Reads karty's DMS counter sale report as it comes (format sent 28 Dec 2026): Party Code, Bill Number/ Ref Number, Bill Date, Part Amount less Discount Amount as taxable, the parts' CGS/SGS/IGS, Round Off Amount, Net Bill Amount (repeated on each row of a bill, taken once). Labour, labour GST or TCS on an invoice holds it To check. GST Number, PAN and VIN columns are never read. Headings can still be set in Settings › Columns.
- Made for a PDF forced into Excel (karty, 28 Dec 2026): the heading coming again after a page break (columns taken afresh, also when they move), blank rows and page text are passed over; every row under the heading with words or figures but no bill number is listed under Lines left out; a row whose bill number sits in another column, or a bill with no date or dealer code on any row, still shows and waits To check. A bill whose rows don't add up to its Net Bill Amount waits To check, so a part row lost in the conversion can't post a short bill.
- The report's period from the rows above the table, as Purchase Import reads it (karty, 28 Dec 2026), shown as Period in the file; a bill dated outside it waits To check.
- Each entry's own bill date is the voucher date (karty, 28 Dec 2026: dates on each entry). When the Bill Date cell is empty or shifted, the one date written elsewhere on the row is taken (figures are never read as dates); more than one, or none on any row of the bill, waits To check. A period above the table is used only when the file has one.
