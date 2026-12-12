// A tiny client for the mock accounting API. It only wraps fetch.

export interface XeroLineItem {
  Description: string;
  Quantity: number;
  UnitAmount: number;
  AccountCode: string;
  TaxType: string;
  LineAmount: number;
}

export interface XeroInvoiceInput {
  Type: "ACCPAY";
  Contact: { ContactID: string };
  Date: string;
  DueDate: string;
  InvoiceNumber: string;
  Reference?: string;
  LineAmountTypes: "Exclusive";
  LineItems: XeroLineItem[];
  Status: string; // the API only accepts "DRAFT"
}

export interface XeroInvoice extends XeroInvoiceInput {
  InvoiceID: string;
  SubTotal: number;
  TotalTax: number;
  Total: number;
}

// Pull the readable messages out of a Xero-style error body.
function describeErrors(body: unknown): string {
  const messages: string[] = [];
  const elements = (body as { Elements?: { ValidationErrors?: { Message: string }[] }[] }).Elements;
  for (const element of elements ?? []) {
    for (const error of element.ValidationErrors ?? []) messages.push(error.Message);
  }
  return messages.length > 0 ? messages.join("; ") : JSON.stringify(body);
}

// Create one bill. Throws an Error with the API's validation messages if it is rejected.
export async function createInvoice(baseUrl: string, invoice: XeroInvoiceInput): Promise<XeroInvoice> {
  const response = await fetch(`${baseUrl}/api.xro/2.0/Invoices`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ Invoices: [invoice] }),
  });
  const body = (await response.json()) as { Invoices?: XeroInvoice[] };
  if (!response.ok || !body.Invoices?.[0]) {
    throw new Error(`Accounting API rejected the bill (${response.status}): ${describeErrors(body)}`);
  }
  return body.Invoices[0];
}

// List every bill the API holds.
export async function listInvoices(baseUrl: string): Promise<XeroInvoice[]> {
  const response = await fetch(`${baseUrl}/api.xro/2.0/Invoices`, {
    headers: { Accept: "application/json" },
  });
  const body = (await response.json()) as { Invoices: XeroInvoice[] };
  return body.Invoices;
}
