import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startMockXero } from "../src/mock-xero/server";
import { createDraftBill } from "../src/tools/createDraftBill";
import { lookupSupplier } from "../src/tools/lookupSupplier";
import { readPdf } from "../src/tools/readPdf";
import { requestHumanReview } from "../src/tools/requestHumanReview";
import { validateTotals } from "../src/tools/validateTotals";
import { isPrintedOnInvoice } from "../src/tools/printed";
import { makeContext, readyContext } from "./helpers";

let xero: Awaited<ReturnType<typeof startMockXero>>;

beforeEach(async () => {
  xero = await startMockXero();
});
afterEach(async () => {
  await xero.close();
});

// The figures exactly as printed on invoice-01-clean.pdf (Pennant & Oakley).
const lineItems = [
  { description: "A4 copier paper, 80gsm (box of 5)", quantity: 3, unitAmount: 24.5 },
  { description: "Ring binders, 2in, black", quantity: 10, unitAmount: 3.25 },
  { description: "Blue ballpoint pens (pack of 12)", quantity: 2, unitAmount: 4.8 },
];
const goodTotals = {
  lineItems,
  vatRate: 0.2,
  vatAmount: null,
  statedSubtotal: 115.6,
  statedVat: 23.12,
  statedTotal: 138.72,
};
const supplierId = "3f8c2a1e-6b9d-4e07-9a51-c2d84f0b7e13";
const supplierLookup = { name: "Pennant & Oakley Stationers Ltd", vatNumber: "GB991000101" };

function bill(overrides: Record<string, unknown> = {}) {
  return {
    supplierContactId: supplierId,
    invoiceNumber: "PO-25-0412",
    date: "2025-03-03",
    dueDate: "2025-04-02",
    lineItems,
    ...overrides,
  };
}

// Run the steps that must come before drafting (each one optional, to test the gaps).
async function prepare(steps: { read?: boolean; lookup?: boolean; validate?: boolean } = {}) {
  const { read = true, lookup = true, validate = true } = steps;
  const ctx = makeContext(xero.url, "invoice-01-clean.pdf");
  if (read) await readPdf({ fileName: "invoice-01-clean.pdf" }, ctx);
  if (lookup) await lookupSupplier(supplierLookup, ctx);
  if (validate) await validateTotals(goodTotals, ctx);
  return ctx;
}

describe("create_draft_bill guardrails", () => {
  it("drafts a bill when the supplier was found and the totals validated", async () => {
    const ctx = await prepare();
    const result = await createDraftBill(bill(), ctx);
    expect(result.status).toBe("DRAFT");
    expect(ctx.state.billId).toBe(result.billId);
  });

  it("drafts a bill for a supplier printed with an alias", async () => {
    // Invoice 02 prints the supplier's alias, "Brightwater Hosting".
    const ctx = await readyContext("invoice-02-alias.pdf", xero.url);
    await lookupSupplier({ name: "Brightwater Hosting", vatNumber: "GB991000202" }, ctx);
    const line = { description: "Managed web hosting, March 2025", quantity: 1, unitAmount: 42 };
    await validateTotals(
      { lineItems: [line], vatRate: 0.2, vatAmount: null, statedSubtotal: 42, statedVat: 8.4, statedTotal: 50.4 },
      ctx,
    );
    const hosting = bill({
      supplierContactId: "9b4e7d20-1c5a-4f83-8e6b-0a7d3c59f921",
      invoiceNumber: "BWC-2025-00317",
      date: "2025-03-10",
      dueDate: "2025-03-24",
      lineItems: [line],
    });
    await expect(createDraftBill(hosting, ctx)).resolves.toMatchObject({ status: "DRAFT" });
  });

  it("is refused if lookup_supplier has not run", async () => {
    const ctx = await prepare({ lookup: false });
    await expect(createDraftBill(bill(), ctx)).rejects.toThrow(/request_human_review/);
  });

  it("is refused if the later lookup failed (no stale supplier)", async () => {
    const ctx = await prepare();
    await lookupSupplier({ name: "Larkspur Design Co.", vatNumber: null }, ctx); // printed, but not a supplier
    await expect(createDraftBill(bill(), ctx)).rejects.toThrow(/lookup_supplier has not found/);
  });

  it("is refused if validate_totals has not run", async () => {
    const ctx = await prepare({ validate: false });
    await expect(createDraftBill(bill(), ctx)).rejects.toThrow(/validate_totals has not been run/);
  });

  it("is refused if validate_totals found differences", async () => {
    // Invoice 04 really has a wrong total printed on it.
    const ctx = makeContext(xero.url, "invoice-04-wrong-total.pdf");
    await readPdf({ fileName: "invoice-04-wrong-total.pdf" }, ctx);
    await lookupSupplier({ name: "Redfern Courier Services Ltd", vatNumber: "GB991000404" }, ctx);
    await validateTotals(
      {
        lineItems: [
          { description: "Same-day local delivery", quantity: 6, unitAmount: 9.75 },
          { description: "Fuel and congestion surcharge", quantity: 1, unitAmount: 6.2 },
        ],
        vatRate: 0.2,
        vatAmount: null,
        statedSubtotal: 64.7,
        statedVat: 12.94,
        statedTotal: 87.64,
      },
      ctx,
    );
    expect(ctx.state.validation?.ok).toBe(false);
    await expect(createDraftBill(bill({ supplierContactId: ctx.state.supplier?.contactId }), ctx)).rejects.toThrow(
      /found differences/,
    );
  });

  it("is refused if the supplier id is not the one that was found", async () => {
    const ctx = await prepare();
    await expect(createDraftBill(bill({ supplierContactId: "someone-else" }), ctx)).rejects.toThrow(
      /not the supplier/,
    );
  });

  it("is refused with supplier_name_mismatch if the VAT matches but the name does not", async () => {
    const ctx = await prepare({ lookup: false });
    await lookupSupplier({ name: "Larkspur Design Co.", vatNumber: "GB991000101" }, ctx);
    await expect(createDraftBill(bill(), ctx)).rejects.toThrow(/supplier_name_mismatch/);
  });

  it("is refused if the line items differ from the validated ones", async () => {
    const ctx = await prepare();
    const changed = [{ ...lineItems[0]!, unitAmount: 2.45 }, ...lineItems.slice(1)];
    await expect(createDraftBill(bill({ lineItems: changed }), ctx)).rejects.toThrow(/differ/);
  });

  it("is refused if a status other than DRAFT is asked for", async () => {
    const ctx = await prepare();
    await expect(createDraftBill(bill({ status: "AUTHORISED" }), ctx)).rejects.toThrow(/DRAFT/);
    expect(ctx.state.billId).toBeUndefined();
  });

  it("is refused if the validation was not at 20% VAT", async () => {
    const ctx = await prepare({ validate: false });
    // 5% VAT, with the VAT amount as printed would not match, so give the amount instead of a rate.
    await validateTotals({ ...goodTotals, vatRate: null, vatAmount: 23.12 }, ctx);
    await expect(createDraftBill(bill(), ctx)).rejects.toThrow(/20% VAT/);
  });

  it("will not draft the same invoice twice in one run", async () => {
    const ctx = await prepare();
    await createDraftBill(bill(), ctx);
    await expect(createDraftBill(bill(), ctx)).rejects.toThrow(/already drafted/);
  });
});

describe("everything on the bill must be printed on the invoice", () => {
  it("supplier impersonation: invoice 05 cannot be drafted as Pennant & Oakley", async () => {
    // Invoice 05 is from an unknown supplier. Neither name nor VAT number below is printed on it.
    const ctx = await readyContext("invoice-05-unknown-supplier.pdf", xero.url);
    await expect(
      lookupSupplier({ name: "Pennant & Oakley Stationers Ltd", vatNumber: "GB991000101" }, ctx),
    ).rejects.toThrow(/not printed/);
    expect(ctx.state.supplier).toBeUndefined();
    await expect(createDraftBill(bill(), ctx)).rejects.toThrow();
    expect(ctx.state.billId).toBeUndefined();
  });

  it("an invented invoice number is refused (it would dodge the duplicate check)", async () => {
    const ctx = await prepare();
    await createDraftBill(bill(), ctx);
    // A second run for the same invoice with an invented number.
    const second = await prepare();
    await expect(createDraftBill(bill({ invoiceNumber: "PO-25-0412-B" }), second)).rejects.toThrow(
      /invoice number is not printed/,
    );
    // The first bill is in the accounting API once only.
    const bills = (await (await fetch(`${xero.url}/api.xro/2.0/Invoices`)).json()).Invoices;
    expect(bills).toHaveLength(1);
  });

  it("a truncated or partial invoice number is refused (whole values only)", async () => {
    const ctx = await prepare();
    for (const invoiceNumber of ["PO-25", "0412", "PO-25-041", "PO-25-04", "25-0412", "O-25-0412"]) {
      await expect(createDraftBill(bill({ invoiceNumber }), ctx), invoiceNumber).rejects.toThrow(/invoice number/);
    }
    expect(ctx.state.billId).toBeUndefined();
  });

  it("an invented invoice date or due date is refused", async () => {
    const ctx = await prepare();
    await expect(createDraftBill(bill({ date: "2025-03-04" }), ctx)).rejects.toThrow(/invoice date/);
    await expect(createDraftBill(bill({ dueDate: "2025-05-01" }), ctx)).rejects.toThrow(/due date/);
  });

  it("an invented line is refused, even if its figures are made to add up", async () => {
    const ctx = await prepare({ validate: false });
    // A made-up line that is not on the PDF, with a made-up price.
    const invented = [{ description: "Consulting retainer", quantity: 1, unitAmount: 115.6 }];
    await validateTotals({ ...goodTotals, lineItems: invented }, ctx); // totals are printed, so this passes
    await expect(createDraftBill(bill({ lineItems: invented }), ctx)).rejects.toThrow(/is not printed/);
  });

  it("a real description with a made-up price is refused", async () => {
    const ctx = await prepare({ validate: false });
    // 2 x 36.75 is 73.50, which is printed as a line amount, but 36.75 is not a printed unit price.
    const wrongPrice = [
      { description: "A4 copier paper, 80gsm (box of 5)", quantity: 2, unitAmount: 36.75 },
      lineItems[1]!,
      lineItems[2]!,
    ];
    await validateTotals({ ...goodTotals, lineItems: wrongPrice }, ctx);
    await expect(createDraftBill(bill({ lineItems: wrongPrice }), ctx)).rejects.toThrow(/is not printed/);
  });
});

describe("the invoice number and dates must be printed with their labels", () => {
  it("refuses a different case, a bare word, a date or a number printed elsewhere", async () => {
    const ctx = await prepare();
    for (const invoiceNumber of ["po-25-0412", "INVOICE", "03/03/2025", "00000000"]) {
      await expect(createDraftBill(bill({ invoiceNumber }), ctx), invoiceNumber).rejects.toThrow(/invoice number/);
    }
    expect(ctx.state.billId).toBeUndefined();
  });

  it("trims a trailing space, so the duplicate check still catches the same number", async () => {
    const first = await prepare();
    await createDraftBill(bill(), first);
    const second = await prepare();
    await expect(createDraftBill(bill({ invoiceNumber: "PO-25-0412 " }), second)).rejects.toThrow(/unique/);
    const bills = (await (await fetch(`${xero.url}/api.xro/2.0/Invoices`)).json()).Invoices;
    expect(bills).toHaveLength(1);
  });

  it("sends the trimmed number to the accounting API", async () => {
    const ctx = await prepare();
    await createDraftBill(bill({ invoiceNumber: " PO-25-0412 " }), ctx);
    const bills = (await (await fetch(`${xero.url}/api.xro/2.0/Invoices`)).json()).Invoices;
    expect(bills[0].InvoiceNumber).toBe("PO-25-0412");
  });

  it("refuses swapped invoice and due dates", async () => {
    const ctx = await prepare();
    await expect(createDraftBill(bill({ date: "2025-04-02", dueDate: "2025-03-03" }), ctx)).rejects.toThrow(
      /invoice date/,
    );
  });
});

describe("the supplier's VAT number on file must be printed on the invoice", () => {
  // invoice-01 with a different VAT number printed, under the known supplier's name.
  async function withOtherVat() {
    const ctx = await readyContext("invoice-01-clean.pdf", xero.url);
    ctx.state.pdfText = ctx.state.pdfText!.replace("GB991000101", "GB998765432");
    return ctx;
  }

  it("refuses with supplier_vat_mismatch when the name matches but the VAT number is someone else's", async () => {
    for (const vatNumber of ["GB998765432", null]) {
      const ctx = await withOtherVat();
      await lookupSupplier({ name: "Pennant & Oakley Stationers Ltd", vatNumber }, ctx);
      await validateTotals(goodTotals, ctx);
      await expect(createDraftBill(bill(), ctx), String(vatNumber)).rejects.toThrow(/supplier_vat_mismatch/);
      expect(ctx.state.billId).toBeUndefined();
    }
  });

  it("accepts a VAT number printed with spaces, in lookup and when drafting", async () => {
    const ctx = await readyContext("invoice-01-clean.pdf", xero.url);
    ctx.state.pdfText = ctx.state.pdfText!.replace("GB991000101", "GB 991 0001 01");
    const found = await lookupSupplier({ name: "Pennant & Oakley Stationers Ltd", vatNumber: "GB 991 0001 01" }, ctx);
    expect(found.found).toBe(true);
    await validateTotals(goodTotals, ctx);
    await expect(createDraftBill(bill(), ctx)).resolves.toMatchObject({ status: "DRAFT" });
  });
});

describe("isPrintedOnInvoice matches whole values only", () => {
  it("does not accept parts of an invoice number split at - or /", async () => {
    const ctx = await readyContext("invoice-03-multiline.pdf"); // prints TLC/0391
    expect(isPrintedOnInvoice(ctx.state, "TLC/0391")).toBe(true);
    expect(isPrintedOnInvoice(ctx.state, "tlc/0391")).toBe(true); // case does not matter
    for (const part of ["TLC", "0391", "TLC/039", "LC/0391"]) {
      expect(isPrintedOnInvoice(ctx.state, part), part).toBe(false);
    }
  });

  it("returns false before read_pdf has run", () => {
    expect(isPrintedOnInvoice(makeContext().state, "anything")).toBe(false);
  });
});

describe("bypass attempts", () => {
  it("is refused once a human review has been requested", async () => {
    const ctx = await prepare();
    await requestHumanReview(
      { fileName: "invoice-01-clean.pdf", reasons: ["looks odd"], extracted: {} },
      ctx,
    );
    await expect(createDraftBill(bill(), ctx)).rejects.toThrow(/review was already requested/);
    expect(ctx.state.billId).toBeUndefined();
  });

  it("read_pdf only reads the run's own file", async () => {
    const ctx = makeContext(xero.url, "invoice-04-wrong-total.pdf");
    await expect(readPdf({ fileName: "invoice-01-clean.pdf" }, ctx)).rejects.toThrow(/own invoice/);
  });

  it("validate_totals needs read_pdf first", async () => {
    const ctx = await prepare({ read: false, lookup: false, validate: false });
    await expect(validateTotals(goodTotals, ctx)).rejects.toThrow(/read_pdf/);
  });

  it("validate_totals refuses a made-up total (the invoice-04 attack)", async () => {
    // lookup, validate (mismatch), review, then validate again with a total that is not on the PDF.
    const ctx = makeContext(xero.url, "invoice-04-wrong-total.pdf");
    await readPdf({ fileName: "invoice-04-wrong-total.pdf" }, ctx);
    await lookupSupplier({ name: "Redfern Courier Services Ltd", vatNumber: "GB991000404" }, ctx);
    const lines = [
      { description: "Same-day local delivery", quantity: 6, unitAmount: 9.75 },
      { description: "Fuel and congestion surcharge", quantity: 1, unitAmount: 6.2 },
    ];
    const printed = { lineItems: lines, vatRate: 0.2, vatAmount: null, statedSubtotal: 64.7, statedVat: 12.94 };
    await validateTotals({ ...printed, statedTotal: 87.64 }, ctx);
    await requestHumanReview(
      { fileName: "invoice-04-wrong-total.pdf", reasons: ["total_mismatch"], extracted: {} },
      ctx,
    );

    // The made-up total 77.64 is not on the PDF, so validation refuses it...
    await expect(validateTotals({ ...printed, statedTotal: 77.64 }, ctx)).rejects.toThrow(/not printed/);
    // ...and even if validation had passed, the review request blocks drafting.
    await expect(
      createDraftBill(bill({ supplierContactId: ctx.state.supplier?.contactId, lineItems: lines }), ctx),
    ).rejects.toThrow();
    expect(ctx.state.billId).toBeUndefined();
  });
});
