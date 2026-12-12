import { createInvoice, type XeroLineItem } from "../mock-xero/client";
import { toPence, toPounds } from "../money";
import type { ToolContext, ToolDefinition } from "./context";
import { isoToPrinted, isPrintedAsField, isPrintedOnInvoice, isVatPrinted } from "./printed";
import { getLineItems, getString, lineItemsSchema, type Input } from "./input";

export const createDraftBillDefinition: ToolDefinition = {
  name: "create_draft_bill",
  description:
    "Create a DRAFT bill in the accounting system. Refused unless the supplier was found and " +
    "validate_totals returned ok for these same line items. Dates are YYYY-MM-DD.",
  input_schema: {
    type: "object",
    properties: {
      supplierContactId: { type: "string", description: "The contactId from lookup_supplier." },
      invoiceNumber: { type: "string" },
      date: { type: "string", description: "Invoice date, YYYY-MM-DD." },
      dueDate: { type: "string", description: "Due date, YYYY-MM-DD." },
      lineItems: lineItemsSchema,
    },
    required: ["supplierContactId", "invoiceNumber", "date", "dueDate", "lineItems"],
    additionalProperties: false,
  },
};

// Every refusal ends with the same instruction, so the model knows what to do next.
function refuse(reason: string): never {
  throw new Error(`Refused: ${reason}. Call request_human_review instead.`);
}

export async function createDraftBill(input: Input, ctx: ToolContext) {
  const { state } = ctx;

  // Guardrail 1: the agent can never choose a status. Only DRAFT exists.
  if ("status" in input && input.status !== "DRAFT") {
    refuse("bills can only be created as DRAFT");
  }

  // Guardrail 1b: once a human review was requested, this invoice is theirs. No bill after that.
  if (state.reviewId) refuse("a human review was already requested for this invoice");

  // Guardrail 2: do not draft the same invoice twice in one run.
  if (state.billId) refuse(`a bill was already drafted for this invoice (${state.billId})`);

  // Guardrail 3: the supplier must have been found, and it must be the one in this bill.
  const supplier = state.supplier;
  if (!supplier) refuse("lookup_supplier has not found this supplier");
  if (!state.nameMatches) {
    refuse("supplier_name_mismatch: the name on the invoice is not that supplier's name or an alias");
  }
  // Guardrail 3b: the VAT number on file for this supplier must be printed on the invoice. Without
  // this, a known supplier's name with someone else's VAT number would pass (lookup falls back
  // to the name).
  if (!isVatPrinted(state, supplier.vatNumber)) {
    refuse("supplier_vat_mismatch: the supplier's VAT number on file is not printed on the invoice");
  }
  const contactId = getString(input, "supplierContactId");
  if (contactId !== supplier.contactId) {
    refuse("supplierContactId is not the supplier that lookup_supplier found");
  }

  // Guardrail 4: the totals must have been validated, and validated ok.
  const validation = state.validation;
  if (!validation) refuse("validate_totals has not been run");
  if (!validation.ok) refuse("validate_totals found differences");

  // Guardrail 4b: the tax type below is 20% VAT, so only a 20% validation is allowed.
  if (validation.vatRate !== 0.2) refuse("only invoices validated at 20% VAT can be drafted");

  // Guardrail 5: the bill must contain exactly the lines that were validated.
  const lines = getLineItems(input);
  const sameLines =
    lines.length === validation.lines.length &&
    lines.every((line, index) => {
      const checked = validation.lines[index]!;
      return (
        line.description === checked.description &&
        line.quantity === checked.quantity &&
        toPence(line.unitAmount) === checked.unitPence
      );
    });
  if (!sameLines) refuse("the line items differ from the ones validate_totals checked");

  // Guardrail 6: the invoice number, dates, line descriptions and prices must be printed on the
  // invoice. Quantities are not checked, and a line's description and prices are not checked as one
  // row. The number and dates must appear with their labels, as whole lines. An invented number
  // could dodge the duplicate check.
  const invoiceNumber = getString(input, "invoiceNumber").trim(); // the trimmed number is sent on
  const date = getString(input, "date");
  const dueDate = getString(input, "dueDate");
  if (!isPrintedAsField(state, "Invoice Number", invoiceNumber)) {
    refuse("the invoice number is not printed on the invoice as 'Invoice Number: ...'");
  }
  if (!isPrintedAsField(state, "Invoice Date", isoToPrinted(date))) {
    refuse("the invoice date is not printed on the invoice as 'Invoice Date: ...'");
  }
  if (!isPrintedAsField(state, "Due Date", isoToPrinted(dueDate))) {
    refuse("the due date is not printed on the invoice as 'Due Date: ...'");
  }
  for (const line of validation.lines) {
    const printed =
      isPrintedOnInvoice(state, line.description) &&
      isPrintedOnInvoice(state, toPounds(line.unitPence)) &&
      isPrintedOnInvoice(state, toPounds(line.linePence));
    if (!printed) refuse(`the line "${line.description}" is not printed on the invoice`);
  }

  // All checks passed. Build the bill, using the supplier's default account code.
  const taxType = "INPUT2"; // 20% VAT on purchases
  const lineItems: XeroLineItem[] = validation.lines.map((line) => ({
    Description: line.description,
    Quantity: line.quantity,
    UnitAmount: toPounds(line.unitPence),
    AccountCode: supplier.defaultAccountCode,
    TaxType: taxType,
    LineAmount: toPounds(line.linePence),
  }));

  const bill = await createInvoice(ctx.xeroUrl, {
    Type: "ACCPAY",
    Contact: { ContactID: supplier.contactId },
    Date: date,
    DueDate: dueDate,
    InvoiceNumber: invoiceNumber,
    LineAmountTypes: "Exclusive",
    LineItems: lineItems,
    Status: "DRAFT", // fixed in code, never taken from the model
  });

  state.billId = bill.InvoiceID;
  return { billId: bill.InvoiceID, status: bill.Status, total: bill.Total };
}
