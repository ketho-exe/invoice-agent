import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInvoice, listInvoices, type XeroInvoiceInput } from "../src/mock-xero/client";
import { startMockXero } from "../src/mock-xero/server";

let xero: Awaited<ReturnType<typeof startMockXero>>;

beforeEach(async () => {
  xero = await startMockXero(); // port 0: a random free port
});
afterEach(async () => {
  await xero.close();
});

function validBill(overrides: Partial<XeroInvoiceInput> = {}): XeroInvoiceInput {
  return {
    Type: "ACCPAY",
    Contact: { ContactID: "contact-1" },
    Date: "2025-03-03",
    DueDate: "2025-04-02",
    InvoiceNumber: "INV-1",
    LineAmountTypes: "Exclusive",
    LineItems: [
      { Description: "Widget", Quantity: 3, UnitAmount: 24.5, AccountCode: "429", TaxType: "INPUT2", LineAmount: 73.5 },
    ],
    Status: "DRAFT",
    ...overrides,
  };
}

describe("mock accounting API", () => {
  it("listens on 127.0.0.1", () => {
    expect(xero.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it("creates a draft bill and works out the totals", async () => {
    const bill = await createInvoice(xero.url, validBill());
    expect(bill.InvoiceID).toMatch(/^[0-9a-f-]{36}$/);
    expect(bill.Status).toBe("DRAFT");
    expect(bill.SubTotal).toBe(73.5);
    expect(bill.TotalTax).toBe(14.7);
    expect(bill.Total).toBe(88.2);
  });

  it("lists the bills it holds", async () => {
    expect(await listInvoices(xero.url)).toHaveLength(0);
    await createInvoice(xero.url, validBill());
    const bills = await listInvoices(xero.url);
    expect(bills).toHaveLength(1);
    expect(bills[0]?.InvoiceNumber).toBe("INV-1");
  });

  it("rejects a bill with no contact (400, Xero-style body)", async () => {
    const response = await fetch(`${xero.url}/api.xro/2.0/Invoices`, {
      method: "POST",
      body: JSON.stringify({ Invoices: [{ ...validBill(), Contact: {} }] }),
    });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.Type).toBe("ValidationException");
    expect(body.Elements[0].ValidationErrors[0].Message).toMatch(/Contact/);
  });

  it("rejects a status other than DRAFT", async () => {
    await expect(createInvoice(xero.url, validBill({ Status: "AUTHORISED" }))).rejects.toThrow(/DRAFT/);
  });

  it("rejects a duplicate invoice number for the same supplier", async () => {
    await createInvoice(xero.url, validBill());
    await expect(createInvoice(xero.url, validBill())).rejects.toThrow(/unique/);
  });

  it("rejects a body that is not JSON", async () => {
    const response = await fetch(`${xero.url}/api.xro/2.0/Invoices`, { method: "POST", body: "not json" });
    expect(response.status).toBe(400);
  });

  it("returns 404 for other paths", async () => {
    const response = await fetch(`${xero.url}/nothing`);
    expect(response.status).toBe(404);
  });
});
