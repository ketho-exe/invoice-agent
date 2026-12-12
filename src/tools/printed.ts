import { formatPounds, toPence } from "../money";
import type { RunState } from "./context";

// The rule behind most guardrails: the values the bill uses must be printed on the invoice.
// isPrintedOnInvoice answers "is this value in the PDF text that read_pdf extracted?"
// It checks that a value appears somewhere. It does not check that values belong to the same row.
//
// - A number is an amount in pounds. It must appear with two decimals ("77.64"), and not only
//   inside a longer number such as "177.64". Commas are ignored, so "1,234.50" matches 1234.5.
// - A string is compared ignoring upper/lower case and extra spaces or line breaks. It must be
//   a whole value: it has to start and end at a space or line break, so neither "PO-25-041"
//   nor "25-0412" matches the printed "PO-25-0412".
// Returns false if read_pdf has not been called yet.
export function isPrintedOnInvoice(state: RunState, value: string | number): boolean {
  if (state.pdfText === undefined) return false;

  if (typeof value === "number") {
    const wanted = formatPounds(toPence(value)).replace(".", "\\.");
    return new RegExp(`(?<![\\d.])${wanted}(?!\\d)`).test(state.pdfText.replace(/,/g, ""));
  }

  const tidy = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
  const wanted = tidy(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); // escape regex symbols
  if (wanted === "") return false;
  return new RegExp(`(?<!\\S)${wanted}(?!\\S)`).test(tidy(state.pdfText));
}

// Turn an ISO date (2025-03-03) into the form printed on the invoices (03/03/2025).
export function isoToPrinted(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`"${iso}" is not a YYYY-MM-DD date`);
  return `${match[3]}/${match[2]}/${match[1]}`;
}

// Is this VAT number printed on the invoice? Spaces are removed from both sides first, so
// "GB 991 0001 01" matches GB991000101. Case is ignored. The match must be the whole number.
export function isVatPrinted(state: RunState, vatNumber: string): boolean {
  if (state.pdfText === undefined) return false;
  const wanted = vatNumber.replace(/\s+/g, "").toLowerCase();
  if (wanted === "") return false;
  const text = state.pdfText.replace(/\s+/g, "").toLowerCase();
  // With spaces gone, the next line's words run on after the number, so only digits, and
  // letters or digits before it, are treated as part of a longer number.
  // This can wrongly say no (e.g. a label with no colon). That is safe: the invoice goes to review.
  return new RegExp(`(?<![a-z0-9])${wanted}(?!\\d)`).test(text);
}

// Is "<label>: <value>" printed as a whole line, with this exact case?
// A bare value is not enough: the word INVOICE, or a date, is not an invoice number.
// This relies on the labels the sample invoices use (Invoice Number, Invoice Date, Due Date).
export function isPrintedAsField(state: RunState, label: string, value: string): boolean {
  if (state.pdfText === undefined || value.trim() === "") return false;
  const wanted = `${label}: ${value.trim()}`;
  return state.pdfText.split("\n").some((line) => line.trim() === wanted);
}
