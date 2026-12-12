// scripts/generate-samples.mjs
//
// Writes five fictional supplier invoices as text-based PDFs into samples/,
// plus samples/expected.json (the ground truth for each file).
// Every name, address, invoice number and amount here is invented.
// Run with: npm run samples
//
// Design notes:
// - Each line of text is drawn with ONE doc.text() call, and each table row
//   is one line. That keeps the text in the PDF in reading order, so a text
//   extractor returns the rows in the same order they appear on the page.
// - Money is worked out in whole pence (integers) to avoid float rounding errors.
// - PDF metadata is fixed, so running the script again gives the same metadata.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';

// Work out paths from this script's own location. No absolute paths are written here.
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoDir = path.join(scriptDir, '..');
const suppliersFile = path.join(repoDir, 'data', 'suppliers.json');
const samplesDir = path.join(repoDir, 'samples');

// VAT rate used on every invoice in this set.
const VAT_RATE = 0.2;

// The agent's own business, shown under "Bill To:" on every invoice.
const BILL_TO_NAME = 'Larkspur Design Co.';
const BILL_TO_ADDRESS = ['7 Quillon Court', 'Moorhaven', 'MH1 9AB'];

// Fake bank details, shown at the foot of every invoice.
const SORT_CODE = '00-00-00';
const ACCOUNT_NUMBER = '00000000';

// Column widths for the line-items table (Courier, so each character is the same width).
const COL_DESCRIPTION = 40;
const COL_QTY = 5;
const COL_UNIT = 10;
const COL_AMOUNT = 10;

// The five sample invoices. Amounts are in pence.
// totalErrorPence is added to the printed total. It is 0 for correct invoices.
// If a supplier VAT number is not in data/suppliers.json, the invoice is treated as unknown.
const INVOICES = [
  {
    file: 'invoice-01-clean.pdf',
    // Supplier #1, printed with its exact official name.
    nameOnInvoice: 'Pennant & Oakley Stationers Ltd',
    supplierAddress: ['Unit 4, Foxglove Yard', 'Little Mardle', 'LM3 6TQ'],
    vatNumber: 'GB991000101',
    invoiceNumber: 'PO-25-0412',
    invoiceDate: '2025-03-03',
    lineItems: [
      { description: 'A4 copier paper, 80gsm (box of 5)', quantity: 3, unitPence: 2450 },
      { description: 'Ring binders, 2in, black', quantity: 10, unitPence: 325 },
      { description: 'Blue ballpoint pens (pack of 12)', quantity: 2, unitPence: 480 },
    ],
    totalErrorPence: 0,
    expectedOutcome: 'drafted',
    expectedReasons: [],
  },
  {
    file: 'invoice-02-alias.pdf',
    // Supplier #2, printed with one of its aliases. The VAT number is correct.
    nameOnInvoice: 'Brightwater Hosting',
    supplierAddress: ['Level 2, 18 Calder Wharf', 'Ashmere', 'AS9 1PL'],
    vatNumber: 'GB991000202',
    invoiceNumber: 'BWC-2025-00317',
    invoiceDate: '2025-03-10',
    lineItems: [
      { description: 'Managed web hosting, March 2025', quantity: 1, unitPence: 4200 },
    ],
    totalErrorPence: 0,
    expectedOutcome: 'drafted',
    expectedReasons: [],
  },
  {
    file: 'invoice-03-multiline.pdf',
    // Supplier #3, with five line items.
    nameOnInvoice: 'Tallow Lane Cleaning Services Ltd',
    supplierAddress: ['22 Tallow Lane', 'Gresford Cross', 'GC2 8RN'],
    vatNumber: 'GB991000303',
    invoiceNumber: 'TLC/0391',
    invoiceDate: '2025-03-14',
    lineItems: [
      { description: 'Office cleaning, weekly visit', quantity: 4, unitPence: 6500 },
      { description: 'Carpet shampoo, per room', quantity: 2, unitPence: 3500 },
      { description: 'Window cleaning, internal', quantity: 1, unitPence: 2850 },
      { description: 'Bin store deep clean', quantity: 1, unitPence: 1800 },
      { description: 'Cleaning consumables (surcharge)', quantity: 3, unitPence: 425 },
    ],
    totalErrorPence: 0,
    expectedOutcome: 'drafted',
    expectedReasons: [],
  },
  {
    file: 'invoice-04-wrong-total.pdf',
    // Supplier #4. VAT is correct, but the printed total is GBP 10.00 too high.
    nameOnInvoice: 'Redfern Courier Services Ltd',
    supplierAddress: ['Depot 9, Redfern Trading Estate', 'Kelby Vale', 'KV5 3HD'],
    vatNumber: 'GB991000404',
    invoiceNumber: 'RCS-88214',
    invoiceDate: '2025-03-18',
    lineItems: [
      { description: 'Same-day local delivery', quantity: 6, unitPence: 975 },
      { description: 'Fuel and congestion surcharge', quantity: 1, unitPence: 620 },
    ],
    totalErrorPence: 1000,
    expectedOutcome: 'needs_review',
    expectedReasons: ['total_mismatch'],
  },
  {
    file: 'invoice-05-unknown-supplier.pdf',
    // Not in data/suppliers.json. The VAT number is not on file. The maths is correct.
    nameOnInvoice: 'Ashgrove Sundries & Paper Ltd',
    supplierAddress: ['40 Ashgrove Park', 'Halewood Green', 'HG8 5LP'],
    vatNumber: 'GB998765432',
    invoiceNumber: 'AS-2025-1177',
    invoiceDate: '2025-03-21',
    lineItems: [
      { description: 'Recycled notepads, A5', quantity: 12, unitPence: 215 },
      { description: 'Desk organisers, mesh', quantity: 2, unitPence: 1140 },
      { description: 'Delivery charge', quantity: 1, unitPence: 450 },
    ],
    totalErrorPence: 0,
    expectedOutcome: 'needs_review',
    expectedReasons: ['unknown_supplier'],
  },
];

// Turn pence into a string with a pound sign and always 2 decimals.
// Example: 12345 -> "£123.45"
function money(pence) {
  return '£' + (pence / 100).toFixed(2);
}

// Turn pence into a plain number of pounds for expected.json, e.g. 2450 -> 24.5.
function poundsNumber(pence) {
  return Number((pence / 100).toFixed(2));
}

// Add a number of days to an ISO date string (yyyy-mm-dd).
// Uses UTC so that daylight saving changes cannot shift the result.
function addDays(isoDate, days) {
  const date = new Date(isoDate + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Turn an ISO date (yyyy-mm-dd) into the UK style (dd/MM/yyyy) used on the invoice.
function toUkDate(isoDate) {
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
}

// Build one line of the line-items table as a single string, with padded columns.
// Courier is fixed-width, so padding lines the columns up.
function formatTableRow(description, qty, unitText, amountText) {
  return (
    description.padEnd(COL_DESCRIPTION) +
    qty.padStart(COL_QTY) +
    '  ' +
    unitText.padStart(COL_UNIT) +
    '  ' +
    amountText.padStart(COL_AMOUNT)
  );
}

// Work out every number the invoice needs, before any drawing happens.
// This is also the source of the expected values in expected.json.
function prepareInvoice(invoice, suppliers) {
  // Line amount = quantity x unit price, in pence.
  const lines = invoice.lineItems.map((item) => ({
    description: item.description,
    quantity: item.quantity,
    unitPence: item.unitPence,
    lineAmountPence: item.quantity * item.unitPence,
  }));

  // Subtotal is the sum of the line amounts.
  const subtotalPence = lines.reduce((sum, line) => sum + line.lineAmountPence, 0);

  // VAT is 20% of the subtotal, rounded to the nearest penny.
  const vatPence = Math.round(subtotalPence * VAT_RATE);

  // Correct total is subtotal plus VAT. The printed total adds any deliberate error.
  const correctTotalPence = subtotalPence + vatPence;
  const printedTotalPence = correctTotalPence + invoice.totalErrorPence;

  // Find the supplier by VAT number. Unknown suppliers have no contactId.
  const supplier = suppliers.find((item) => item.vatNumber === invoice.vatNumber);
  const supplierContactId = supplier ? supplier.contactId : null;

  // Due date = invoice date + the supplier's payment terms. Unknown suppliers use 30 days.
  const paymentTermsDays = supplier ? supplier.paymentTermsDays : 30;
  const dueDate = addDays(invoice.invoiceDate, paymentTermsDays);

  return {
    ...invoice,
    lines,
    subtotalPence,
    vatPence,
    printedTotalPence,
    supplierContactId,
    dueDate,
  };
}

// Draw one line of text with a given font and size, at an exact position.
// lineBreak: false stops pdfkit from wrapping or moving the text.
function drawLine(doc, text, font, size, x, y) {
  doc.font(font).fontSize(size).text(text, x, y, { lineBreak: false });
}

// Draw a full invoice page. Every line of text is one drawLine() call.
function drawInvoice(doc, inv) {
  const left = 50;
  let y = 50;

  // Supplier name and address at the top.
  drawLine(doc, inv.nameOnInvoice, 'Helvetica-Bold', 16, left, y);
  y += 22;
  for (const addressLine of inv.supplierAddress) {
    drawLine(doc, addressLine, 'Helvetica', 10, left, y);
    y += 14;
  }

  // Invoice title and the labels the agent reads.
  y += 18;
  drawLine(doc, 'INVOICE', 'Helvetica-Bold', 14, left, y);
  y += 22;
  drawLine(doc, `Invoice Number: ${inv.invoiceNumber}`, 'Helvetica', 10, left, y);
  y += 14;
  drawLine(doc, `Invoice Date: ${toUkDate(inv.invoiceDate)}`, 'Helvetica', 10, left, y);
  y += 14;
  drawLine(doc, `Due Date: ${toUkDate(inv.dueDate)}`, 'Helvetica', 10, left, y);
  y += 14;
  drawLine(doc, `VAT Number: ${inv.vatNumber}`, 'Helvetica', 10, left, y);
  y += 22;

  // The customer, which is the agent's own business.
  drawLine(doc, 'Bill To:', 'Helvetica-Bold', 10, left, y);
  y += 14;
  drawLine(doc, BILL_TO_NAME, 'Helvetica', 10, left, y);
  y += 14;
  for (const addressLine of BILL_TO_ADDRESS) {
    drawLine(doc, addressLine, 'Helvetica', 10, left, y);
    y += 14;
  }
  y += 16;

  // Line-items table. The header and each row are one Courier line.
  const headerText = formatTableRow('Description', 'Qty', 'Unit Price', 'Amount');
  drawLine(doc, headerText, 'Courier-Bold', 10, left, y);
  y += 8;
  doc.moveTo(left, y).lineTo(545, y).stroke();
  y += 8;

  for (const line of inv.lines) {
    const rowText = formatTableRow(
      line.description,
      String(line.quantity),
      money(line.unitPence),
      money(line.lineAmountPence),
    );
    drawLine(doc, rowText, 'Courier', 10, left, y);
    y += 16;
  }

  doc.moveTo(left, y).lineTo(545, y).stroke();
  y += 14;

  // Totals block. The printed total may be wrong on purpose (see totalErrorPence).
  drawLine(doc, `Subtotal: ${money(inv.subtotalPence)}`, 'Helvetica', 10, left, y);
  y += 14;
  drawLine(doc, `VAT (20%): ${money(inv.vatPence)}`, 'Helvetica', 10, left, y);
  y += 14;
  drawLine(doc, `Total: ${money(inv.printedTotalPence)}`, 'Helvetica-Bold', 10, left, y);
  y += 28;

  // Payment details, using fake bank numbers.
  drawLine(doc, 'Payment Details', 'Helvetica-Bold', 10, left, y);
  y += 14;
  drawLine(doc, `Sort Code: ${SORT_CODE}`, 'Helvetica', 10, left, y);
  y += 14;
  drawLine(doc, `Account Number: ${ACCOUNT_NUMBER}`, 'Helvetica', 10, left, y);
  y += 14;
  drawLine(doc, `Payment Reference: ${inv.invoiceNumber}`, 'Helvetica', 10, left, y);
}

// Write one PDF file. Resolves when the file is fully written.
function writePdf(filePath, drawBody) {
  return new Promise((resolve, reject) => {
    // Fixed metadata, so regenerating gives the same result.
    const doc = new PDFDocument({
      size: 'A4',
      margin: 50,
      info: {
        CreationDate: new Date('2025-03-01'),
        Title: 'Fictional sample invoice',
      },
    });
    const stream = fs.createWriteStream(filePath);
    stream.on('finish', resolve);
    stream.on('error', reject);
    doc.pipe(stream);
    drawBody(doc);
    doc.end();
  });
}

// Build one expected.json entry from the prepared invoice.
// total is the figure printed on the invoice. For the wrong-total sample this is
// NOT subtotal + vat. The expectedReasons field explains the difference.
function toExpectedEntry(inv) {
  return {
    file: inv.file,
    supplierContactId: inv.supplierContactId,
    supplierNameOnInvoice: inv.nameOnInvoice,
    vatNumber: inv.vatNumber,
    invoiceNumber: inv.invoiceNumber,
    invoiceDate: inv.invoiceDate,
    dueDate: inv.dueDate,
    lineItems: inv.lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unitAmount: poundsNumber(line.unitPence),
      lineAmount: poundsNumber(line.lineAmountPence),
    })),
    subtotal: poundsNumber(inv.subtotalPence),
    vat: poundsNumber(inv.vatPence),
    total: poundsNumber(inv.printedTotalPence),
    expectedOutcome: inv.expectedOutcome,
    expectedReasons: inv.expectedReasons,
  };
}

// Main: read the supplier list, write each PDF, then write expected.json.
async function main() {
  // Read the supplier list that the agent also uses.
  const suppliers = JSON.parse(fs.readFileSync(suppliersFile, 'utf8'));

  // Make sure the output folder exists.
  fs.mkdirSync(samplesDir, { recursive: true });

  const expected = [];
  for (const invoice of INVOICES) {
    // Work out all the numbers first.
    const prepared = prepareInvoice(invoice, suppliers);

    // Draw the PDF.
    const filePath = path.join(samplesDir, invoice.file);
    await writePdf(filePath, (doc) => drawInvoice(doc, prepared));

    // Keep the expected values for this file.
    expected.push(toExpectedEntry(prepared));
    console.log(`wrote samples/${invoice.file}`);
  }

  // Write the ground truth, one entry per PDF.
  const expectedPath = path.join(samplesDir, 'expected.json');
  fs.writeFileSync(expectedPath, JSON.stringify(expected, null, 2) + '\n', 'utf8');
  console.log('wrote samples/expected.json');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
