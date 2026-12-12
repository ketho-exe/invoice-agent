// A small fake of the accounting system's bills endpoint, built on node:http.
// It keeps bills in memory and checks input the way the real API does: bad input gets a 400
// with a body shaped like Xero's ValidationException. It exists so the demo and tests
// need no real accounting account.

import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { XeroInvoice } from "./client";

// Tax rate for the one tax type this mock knows about (20% VAT on purchases).
const INPUT_TAX_RATE = 0.2;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIsoDate(value: unknown): boolean {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

// Return a list of problems with one incoming invoice. An empty list means it is fine.
function validateInvoice(raw: unknown, existing: XeroInvoice[]): string[] {
  if (!isObject(raw)) return ["Invoice must be an object"];
  const errors: string[] = [];

  if (raw.Type !== "ACCPAY") errors.push("Type must be ACCPAY");
  if (raw.Status !== "DRAFT") errors.push("Status must be DRAFT: this API only creates draft bills");

  const contact = isObject(raw.Contact) ? raw.Contact : undefined;
  const contactId = contact?.ContactID;
  if (typeof contactId !== "string" || contactId === "") errors.push("A Contact is required");

  if (typeof raw.InvoiceNumber !== "string" || raw.InvoiceNumber === "") {
    errors.push("InvoiceNumber is required");
  }
  if (!isIsoDate(raw.Date)) errors.push("Date must be in YYYY-MM-DD format");
  if (!isIsoDate(raw.DueDate)) errors.push("DueDate must be in YYYY-MM-DD format");

  const items = raw.LineItems;
  if (!Array.isArray(items) || items.length === 0) {
    errors.push("One or more line items are required");
  } else {
    items.forEach((item, index) => {
      if (!isObject(item) || typeof item.Description !== "string" || item.Description === "") {
        errors.push(`LineItems[${index}] needs a Description`);
      }
    });
  }

  // The real system rejects a second bill with the same number for the same supplier.
  const duplicate = existing.some(
    (bill) => bill.Contact.ContactID === contactId && bill.InvoiceNumber === raw.InvoiceNumber,
  );
  if (duplicate) errors.push("Invoice # must be unique per supplier");

  return errors;
}

// Build the stored bill. Totals are worked out in whole pence, like the agent does.
function buildInvoice(raw: Json): XeroInvoice {
  const items = (raw.LineItems as Json[]).map((item) => {
    const quantity = Number(item.Quantity);
    const unitAmount = Number(item.UnitAmount);
    return {
      Description: String(item.Description),
      Quantity: quantity,
      UnitAmount: unitAmount,
      AccountCode: String(item.AccountCode ?? ""),
      TaxType: String(item.TaxType ?? ""),
      // The server works out the line amount itself, so the client cannot fake it.
      LineAmount: Math.round(quantity * Math.round(unitAmount * 100)) / 100,
    };
  });

  const subTotalPence = items.reduce((sum, item) => sum + Math.round(item.LineAmount * 100), 0);
  const taxPence = Math.round(subTotalPence * INPUT_TAX_RATE);

  return {
    InvoiceID: crypto.randomUUID(),
    Type: "ACCPAY",
    Contact: { ContactID: String((raw.Contact as Json).ContactID) },
    Date: String(raw.Date),
    DueDate: String(raw.DueDate),
    InvoiceNumber: String(raw.InvoiceNumber),
    ...(typeof raw.Reference === "string" ? { Reference: raw.Reference } : {}),
    LineAmountTypes: "Exclusive",
    LineItems: items,
    Status: "DRAFT",
    SubTotal: subTotalPence / 100,
    TotalTax: taxPence / 100,
    Total: (subTotalPence + taxPence) / 100,
  };
}

function sendJson(response: http.ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

// A Xero-shaped 400 response.
function sendValidationError(response: http.ServerResponse, messages: string[]): void {
  sendJson(response, 400, {
    ErrorNumber: 10,
    Type: "ValidationException",
    Message: "A validation exception occurred",
    Elements: [{ ValidationErrors: messages.map((Message) => ({ Message })) }],
  });
}

// Read the whole request body as text.
function readBody(request: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}

// Start the server on 127.0.0.1. Port 0 means "pick any free port".
export async function startMockXero(port = 0): Promise<{ url: string; close: () => Promise<void> }> {
  const bills: XeroInvoice[] = []; // the in-memory store

  const server = http.createServer(async (request, response) => {
    const path = (request.url ?? "").split("?")[0];
    if (path !== "/api.xro/2.0/Invoices") {
      sendJson(response, 404, { Message: "Not found" });
      return;
    }

    if (request.method === "GET") {
      sendJson(response, 200, { Invoices: bills });
      return;
    }

    if (request.method === "POST") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readBody(request));
      } catch {
        sendValidationError(response, ["Body is not valid JSON"]);
        return;
      }
      const list = isObject(parsed) ? parsed.Invoices : undefined;
      if (!Array.isArray(list) || list.length !== 1) {
        sendValidationError(response, ["Send { Invoices: [ one invoice ] }"]);
        return;
      }
      const errors = validateInvoice(list[0], bills);
      if (errors.length > 0) {
        sendValidationError(response, errors);
        return;
      }
      const bill = buildInvoice(list[0] as Json);
      bills.push(bill);
      sendJson(response, 200, { Invoices: [bill] });
      return;
    }

    sendJson(response, 405, { Message: "Method not allowed" });
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections(); // do not wait for idle keep-alive connections
      }),
  };
}
