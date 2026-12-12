# Sample invoices

All data in these files is fictional: suppliers, addresses, invoice numbers, VAT numbers and amounts. Bank details are fake (`00-00-00` / `00000000`). Regenerate everything with `npm run samples` (from the `invoice-agent` folder).

- `invoice-01-clean.pdf`: supplier #1 (Pennant & Oakley Stationers Ltd) by its exact name, 3 line items. Expected: drafted.
- `invoice-02-alias.pdf`: supplier #2 (Brightwater Cloud Hosting Ltd) printed with its alias "Brightwater Hosting", correct VAT number, 1 line item. Expected: drafted.
- `invoice-03-multiline.pdf`: supplier #3 (Tallow Lane Cleaning Services Ltd), 5 line items. Expected: drafted.
- `invoice-04-wrong-total.pdf`: supplier #4 (Redfern Courier Services Ltd), 2 line items. VAT is correct, but the printed total is GBP 10.00 too high. Expected: needs review (`total_mismatch`).
- `invoice-05-unknown-supplier.pdf`: "Ashgrove Sundries & Paper Ltd", which is not in `data/suppliers.json`. Its VAT number is not on file, and the maths is correct. Expected: needs review (`unknown_supplier`).

`expected.json` holds the ground truth for each file. Its `total` is the figure printed on the invoice. For `invoice-04-wrong-total.pdf` that is not subtotal + VAT.
