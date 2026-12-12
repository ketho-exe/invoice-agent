import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findSupplier, lookupSupplier } from "../src/tools/lookupSupplier";
import { readPdf } from "../src/tools/readPdf";
import { requestHumanReview } from "../src/tools/requestHumanReview";
import { checkTotals, validateTotals } from "../src/tools/validateTotals";
import { toPence } from "../src/money";
import { makeContext, readyContext, suppliers } from "./helpers";

describe("read_pdf", () => {
  it("reads the text of an inbox PDF", async () => {
    const ctx = makeContext(undefined, "invoice-01-clean.pdf");
    const result = await readPdf({ fileName: "invoice-01-clean.pdf" }, ctx);
    expect(result.text).toContain("Invoice Number: PO-25-0412");
    expect(result.text).toContain("Total: £138.72");
    expect(ctx.state.pdfText).toBe(result.text); // stored for validate_totals
  });

  it("only reads the run's own file, not another invoice in the inbox", async () => {
    const ctx = makeContext(undefined, "invoice-01-clean.pdf");
    await expect(readPdf({ fileName: "invoice-04-wrong-total.pdf" }, ctx)).rejects.toThrow(/own invoice/);
    expect(ctx.state.pdfText).toBeUndefined();
  });

  it("rejects path traversal and other bad names", async () => {
    const bad = [
      "../package.json",
      "..\\package.json",
      "../samples/invoice-01-clean.pdf",
      "subfolder/invoice-01-clean.pdf",
      "C:\\Windows\\win.pdf",
      "/etc/passwd.pdf",
      "invoice-01-clean.txt",
    ];
    for (const fileName of bad) {
      // The run's own file name is set to the bad name, so the path check itself is tested.
      const ctx = makeContext(undefined, fileName);
      await expect(readPdf({ fileName }, ctx), fileName).rejects.toThrow();
    }
  });

  it("reports a missing file", async () => {
    await expect(readPdf({ fileName: "nope.pdf" }, makeContext(undefined, "nope.pdf"))).rejects.toThrow(/not found/);
  });
});

describe("lookup_supplier", () => {
  it("matches by VAT number first", () => {
    // The name is wrong, but the VAT number is right, so VAT wins.
    const match = findSupplier(suppliers, "Some Other Name", "GB991000101");
    expect(match?.supplier.name).toBe("Pennant & Oakley Stationers Ltd");
    expect(match?.matchedBy).toBe("vatNumber");
  });

  it("matches by name, ignoring case", () => {
    const match = findSupplier(suppliers, "redfern courier services ltd", undefined);
    expect(match?.supplier.vatNumber).toBe("GB991000404");
  });

  it("matches by alias", () => {
    const match = findSupplier(suppliers, "Brightwater Hosting", undefined);
    expect(match?.supplier.name).toBe("Brightwater Cloud Hosting Ltd");
    expect(match?.matchedBy).toBe("name");
    expect(match?.nameMatchedAs).toBe("alias");
  });

  it("reports whether the printed name matches a supplier found by VAT number", () => {
    expect(findSupplier(suppliers, "Brightwater Hosting", "GB991000202")?.nameMatchedAs).toBe("alias");
    expect(findSupplier(suppliers, "Brightwater Cloud Hosting Ltd", "GB991000202")?.nameMatchedAs).toBe("name");
    expect(findSupplier(suppliers, "Totally Different Ltd", "GB991000202")?.nameMatchedAs).toBeUndefined();
    expect(findSupplier(suppliers, undefined, "GB991000202")?.nameMatchedAs).toBeUndefined();
  });

  it("finds nothing for an unknown supplier", () => {
    expect(findSupplier(suppliers, "Ashgrove Sundries & Paper Ltd", "GB998765432")).toBeUndefined();
  });

  it("returns nameMatches: false for a VAT match with a different name", async () => {
    // The printed "Bill To" name is on the invoice, but it is not the supplier's name.
    const ctx = await readyContext("invoice-01-clean.pdf");
    const result = await lookupSupplier({ name: "Larkspur Design Co.", vatNumber: "GB991000101" }, ctx);
    expect(result.found).toBe(true);
    expect(result).toMatchObject({ nameMatches: false });
    expect(ctx.state.nameMatches).toBe(false);
  });

  it("clears an earlier supplier when a later lookup finds nothing", async () => {
    const ctx = await readyContext("invoice-01-clean.pdf");
    await lookupSupplier({ name: null, vatNumber: "GB991000101" }, ctx);
    expect(ctx.state.supplier).toBeDefined();
    await lookupSupplier({ name: "Larkspur Design Co.", vatNumber: null }, ctx);
    expect(ctx.state.supplier).toBeUndefined();
    expect(ctx.state.nameMatches).toBeUndefined();
  });

  it("stores the match in the run state", async () => {
    const ctx = await readyContext("invoice-02-alias.pdf");
    const result = await lookupSupplier({ name: "Brightwater Hosting", vatNumber: "gb 991000202" }, ctx);
    expect(result.found).toBe(true);
    expect(ctx.state.supplier?.name).toBe("Brightwater Cloud Hosting Ltd");
  });

  it("returns found: false and leaves the state empty when there is no match", async () => {
    const ctx = await readyContext("invoice-05-unknown-supplier.pdf");
    const result = await lookupSupplier({ name: "Ashgrove Sundries & Paper Ltd", vatNumber: "GB998765432" }, ctx);
    expect(result.found).toBe(false);
    expect(ctx.state.supplier).toBeUndefined();
  });

  it("needs read_pdf first", async () => {
    const ctx = makeContext(undefined, "invoice-01-clean.pdf");
    await expect(lookupSupplier({ name: null, vatNumber: "GB991000101" }, ctx)).rejects.toThrow(/read_pdf/);
  });

  it("refuses a VAT number or name that is not printed on the invoice", async () => {
    const ctx = await readyContext("invoice-05-unknown-supplier.pdf");
    await expect(lookupSupplier({ name: null, vatNumber: "GB991000101" }, ctx)).rejects.toThrow(/request_human_review/);
    await expect(
      lookupSupplier({ name: "Pennant & Oakley Stationers Ltd", vatNumber: null }, ctx),
    ).rejects.toThrow(/not printed/);
    expect(ctx.state.supplier).toBeUndefined();
  });

  it("needs a name or a VAT number", async () => {
    await expect(lookupSupplier({ name: null, vatNumber: null }, makeContext())).rejects.toThrow();
  });
});

// The figures exactly as printed on invoice-01-clean.pdf.
const invoice01Totals = {
  lineItems: [
    { description: "A4 copier paper, 80gsm (box of 5)", quantity: 3, unitAmount: 24.5 },
    { description: "Ring binders, 2in, black", quantity: 10, unitAmount: 3.25 },
    { description: "Blue ballpoint pens (pack of 12)", quantity: 2, unitAmount: 4.8 },
  ],
  vatRate: 0.2,
  vatAmount: null,
  statedSubtotal: 115.6,
  statedVat: 23.12,
  statedTotal: 138.72,
};

describe("validate_totals", () => {
  const lines = [{ description: "Widget", quantity: 3, unitAmount: 24.5 }];

  it("accepts correct totals", () => {
    const result = checkTotals(lines, { rate: 0.2 }, { subtotal: 73.5, vat: 14.7, total: 88.2 });
    expect(result.ok).toBe(true);
    expect(result.computed).toEqual({ subtotalPence: 7350, vatPence: 1470, totalPence: 8820 });
  });

  it("finds a wrong total", () => {
    const result = checkTotals(lines, { rate: 0.2 }, { subtotal: 73.5, vat: 14.7, total: 98.2 });
    expect(result.ok).toBe(false);
    expect(result.differences.map((d) => d.field)).toEqual(["total"]);
  });

  it("allows 1p of difference but not 2p", () => {
    const oneOff = checkTotals(lines, { rate: 0.2 }, { subtotal: 73.5, vat: 14.7, total: 88.21 });
    const twoOff = checkTotals(lines, { rate: 0.2 }, { subtotal: 73.5, vat: 14.7, total: 88.22 });
    expect(oneOff.ok).toBe(true);
    expect(twoOff.ok).toBe(false);
  });

  it("does money maths in whole pence (no float drift)", () => {
    // In floating point, 0.1 + 0.2 is 0.30000000000000004. In pence it is exactly 30.
    const result = checkTotals(
      [
        { description: "a", quantity: 1, unitAmount: 0.1 },
        { description: "b", quantity: 1, unitAmount: 0.2 },
      ],
      { rate: 0 },
      { subtotal: 0.3, vat: 0, total: 0.3 },
    );
    expect(result.computed.subtotalPence).toBe(30);
    expect(result.ok).toBe(true);
    expect(toPence(0.1 + 0.2)).toBe(30);
  });

  it("rounds VAT to the nearest penny", () => {
    // 33p at 20% is 6.6p, which rounds to 7p.
    const result = checkTotals(
      [{ description: "a", quantity: 1, unitAmount: 0.33 }],
      { rate: 0.2 },
      { subtotal: 0.33, vat: 0.07, total: 0.4 },
    );
    expect(result.computed.vatPence).toBe(7);
    expect(result.ok).toBe(true);
  });

  it("accepts a VAT amount instead of a rate", () => {
    const result = checkTotals(lines, { amount: 14.7 }, { subtotal: 73.5, vat: 14.7, total: 88.2 });
    expect(result.ok).toBe(true);
  });

  it("needs a rate or an amount", () => {
    expect(() => checkTotals(lines, {}, { subtotal: 1, vat: 1, total: 1 })).toThrow();
  });

  it("records the result, including the VAT rate, in the run state", async () => {
    const ctx = makeContext(undefined, "invoice-01-clean.pdf");
    await readPdf({ fileName: "invoice-01-clean.pdf" }, ctx);
    await validateTotals(invoice01Totals, ctx);
    expect(ctx.state.validation?.ok).toBe(true);
    expect(ctx.state.validation?.lines[0]?.unitPence).toBe(2450);
    expect(ctx.state.validation?.vatRate).toBe(0.2);
  });

  it("refuses until read_pdf has been called", async () => {
    const ctx = makeContext(undefined, "invoice-01-clean.pdf");
    await expect(validateTotals(invoice01Totals, ctx)).rejects.toThrow(/read_pdf/);
  });

  it("refuses stated figures that are not printed on the PDF", async () => {
    const ctx = makeContext(undefined, "invoice-01-clean.pdf");
    await readPdf({ fileName: "invoice-01-clean.pdf" }, ctx);
    for (const key of ["statedSubtotal", "statedVat", "statedTotal"]) {
      await expect(validateTotals({ ...invoice01Totals, [key]: 99.99 }, ctx), key).rejects.toThrow(/not printed/);
    }
    // 38.72 only appears inside 138.72, so it must not count as printed.
    await expect(validateTotals({ ...invoice01Totals, statedTotal: 38.72 }, ctx)).rejects.toThrow(/not printed/);
  });

  it("rejects zero or negative quantities and amounts", async () => {
    const ctx = makeContext(undefined, "invoice-01-clean.pdf");
    await readPdf({ fileName: "invoice-01-clean.pdf" }, ctx);
    const zero = [{ description: "x", quantity: 0, unitAmount: 1 }];
    await expect(validateTotals({ ...invoice01Totals, lineItems: zero }, ctx)).rejects.toThrow(/greater than zero/);
    const negative = [{ description: "x", quantity: 1, unitAmount: -5 }];
    await expect(validateTotals({ ...invoice01Totals, lineItems: negative }, ctx)).rejects.toThrow(/greater than zero/);
    await expect(validateTotals({ ...invoice01Totals, statedTotal: -138.72 }, ctx)).rejects.toThrow();
  });
});

describe("request_human_review", () => {
  it("appends to the review queue file and returns an id", async () => {
    const ctx = makeContext();
    const extracted = { supplierName: "X", vatNumber: null, invoiceNumber: "1", total: 5 };
    const first = await requestHumanReview({ fileName: "a.pdf", reasons: ["unknown_supplier"], extracted }, ctx);
    const second = await requestHumanReview({ fileName: "b.pdf", reasons: ["total_mismatch"], extracted }, ctx);
    expect(first.reviewId).toBe("REV-0001");
    expect(second.reviewId).toBe("REV-0002");

    const queue = JSON.parse(fs.readFileSync(path.join(ctx.outputDir, "review-queue.json"), "utf8"));
    expect(queue).toHaveLength(2);
    expect(queue[1].fileName).toBe("b.pdf");
  });

  it("needs at least one reason", async () => {
    await expect(
      requestHumanReview({ fileName: "a.pdf", reasons: [], extracted: {} }, makeContext()),
    ).rejects.toThrow();
  });
});
