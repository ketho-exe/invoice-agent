import type { ToolCall, ToolResult } from "../types";
import type { AgentTurn, LlmProvider } from "./types";

// A deterministic stand-in for a real LLM. It makes NO network calls.
//
// It follows the same steps the system prompt asks a real model to follow:
// read_pdf, lookup_supplier, validate_totals, then create_draft_bill or request_human_review,
// then a short summary. It uses plain regular expressions instead of language understanding.
// It exists so the demo and the tests run without API keys. It is not an AI.

interface ParsedInvoice {
  supplierName: string;
  vatNumber: string;
  invoiceNumber: string;
  date: string; // YYYY-MM-DD
  dueDate: string; // YYYY-MM-DD
  lineItems: { description: string; quantity: number; unitAmount: number }[];
  subtotal: number;
  vat: number;
  vatRate: number; // as a fraction, e.g. 0.2
  total: number;
}

// "03/03/2025" -> "2025-03-03"
function isoDate(text: string): string {
  const [day, month, year] = text.split("/");
  return `${year}-${month}-${day}`;
}

// "£1,234.50" -> 1234.5
function pounds(text: string): number {
  return Number(text.replace(/[£,]/g, ""));
}

// Find the first capture group of a regex in the text, or throw naming what is missing.
function find(text: string, regex: RegExp, what: string): string {
  const match = regex.exec(text);
  if (!match || match[1] === undefined) throw new Error(`could not find ${what}`);
  return match[1].trim();
}

// Read the invoice text into fields. Throws if something is missing.
export function parseInvoiceText(text: string): ParsedInvoice {
  const lines = text.split("\n").map((line) => line.trim());

  // Table rows sit between the header row and the "Subtotal:" row.
  const headerIndex = lines.findIndex((line) => line.startsWith("Description Qty"));
  const subtotalIndex = lines.findIndex((line) => line.startsWith("Subtotal:"));
  if (headerIndex < 0 || subtotalIndex < 0) throw new Error("could not find the line items table");

  // Each row ends with: quantity, unit price, amount. The description is everything before.
  // It can contain commas and brackets, so the row is read from the right.
  const rowPattern = /^(.+?)\s+(\d+(?:\.\d+)?)\s+(£[\d,]+\.\d{2})\s+(£[\d,]+\.\d{2})$/;
  const lineItems = lines.slice(headerIndex + 1, subtotalIndex).map((row) => {
    const match = rowPattern.exec(row);
    if (!match) throw new Error(`could not read line item: ${row}`);
    return {
      description: match[1]!,
      quantity: Number(match[2]),
      unitAmount: pounds(match[3]!),
    };
  });
  if (lineItems.length === 0) throw new Error("no line items found");

  return {
    supplierName: lines[0] ?? "",
    vatNumber: find(text, /VAT Number:\s*(\S+)/, "the VAT number"),
    invoiceNumber: find(text, /Invoice Number:\s*(.+)/, "the invoice number"),
    date: isoDate(find(text, /Invoice Date:\s*(\d{2}\/\d{2}\/\d{4})/, "the invoice date")),
    dueDate: isoDate(find(text, /Due Date:\s*(\d{2}\/\d{2}\/\d{4})/, "the due date")),
    lineItems,
    subtotal: pounds(find(text, /^Subtotal:\s*(£[\d,]+\.\d{2})/m, "the subtotal")),
    vat: pounds(find(text, /^VAT \(\d+%\):\s*(£[\d,]+\.\d{2})/m, "the VAT amount")),
    vatRate: Number(find(text, /^VAT \((\d+)%\)/m, "the VAT rate")) / 100,
    total: pounds(find(text, /^Total:\s*(£[\d,]+\.\d{2})/m, "the total")),
  };
}

export class MockProvider implements LlmProvider {
  name = "mock (scripted stand-in, no network)";

  private fileName = "";
  private invoice?: ParsedInvoice;
  private lastTool = ""; // the tool called in the previous turn
  private callCount = 0; // used to make tool call ids
  private supplierContactId = ""; // from the lookup_supplier result
  private reviewReasons: string[] = [];

  async start(_system: string, userMessage: string): Promise<AgentTurn> {
    // Reset, so one provider object can process many invoices.
    this.invoice = undefined;
    this.callCount = 0;

    // The agent's user message names the file in double quotes.
    this.fileName = /"([^"]+)"/.exec(userMessage)?.[1] ?? "";
    return this.call("read_pdf", { fileName: this.fileName });
  }

  async continueWith(results: ToolResult[]): Promise<AgentTurn> {
    const result = results[0];
    if (!result) return this.finish("No tool result came back, so I stopped.");

    // If the review request itself failed, there is nothing more to try.
    if (result.isError && this.lastTool === "request_human_review") {
      return this.finish(`I could not send ${this.fileName} to a person: ${result.content}`);
    }
    // Any other tool error means something is wrong. Hand over to a human.
    // (A refused draft is also an error result, and it also ends in a review.)
    if (result.isError) {
      return this.review([this.lastTool === "create_draft_bill" ? "draft_refused" : "tool_error"]);
    }
    const data = JSON.parse(result.content) as Record<string, any>;

    switch (this.lastTool) {
      case "read_pdf":
        return this.afterRead(String(data.text));
      case "lookup_supplier":
        return this.afterLookup(data);
      case "validate_totals":
        return this.afterValidate(data);
      case "create_draft_bill":
        return this.finish(
          `I read ${this.fileName}, found the supplier, checked the totals and drafted ` +
            `bill ${data.billId} in the accounting system.`,
        );
      default:
        // After request_human_review: we are done.
        return this.finish(
          `I could not draft ${this.fileName} safely, so I sent it to a person ` +
            `(${data.reviewId}). Reasons: ${this.reviewReasons.join(", ")}.`,
        );
    }
  }

  // Step 2: parse the text, then look the supplier up.
  private afterRead(text: string): AgentTurn {
    try {
      this.invoice = parseInvoiceText(text);
    } catch (error) {
      return this.review(["could_not_read_invoice", (error as Error).message]);
    }
    return this.call("lookup_supplier", {
      name: this.invoice.supplierName,
      vatNumber: this.invoice.vatNumber,
    });
  }

  // Step 3: unknown supplier or a name that does not match means a human; otherwise check the maths.
  private afterLookup(data: Record<string, any>): AgentTurn {
    if (!data.found) return this.review(["unknown_supplier"]);
    // A VAT match with a different printed name is suspicious: let a person look.
    if (!data.nameMatches) return this.review(["supplier_name_mismatch"]);
    // Found by name, not by VAT number: the printed VAT number is not this supplier's.
    if (data.matchedBy !== "vatNumber") return this.review(["supplier_vat_mismatch"]);
    this.supplierContactId = data.supplier.contactId;
    const invoice = this.invoice!;
    return this.call("validate_totals", {
      lineItems: invoice.lineItems,
      vatRate: invoice.vatRate,
      vatAmount: null,
      statedSubtotal: invoice.subtotal,
      statedVat: invoice.vat,
      statedTotal: invoice.total,
    });
  }

  // Step 4: wrong maths means a human; otherwise draft the bill.
  private afterValidate(data: Record<string, any>): AgentTurn {
    const invoice = this.invoice!;
    if (!data.ok) {
      const differences = data.differences as { field: string }[];
      return this.review(differences.map((difference) => `${difference.field}_mismatch`));
    }
    return this.call("create_draft_bill", {
      supplierContactId: this.supplierContactId,
      invoiceNumber: invoice.invoiceNumber,
      date: invoice.date,
      dueDate: invoice.dueDate,
      lineItems: invoice.lineItems,
    });
  }

  // Ask for request_human_review with the given reasons.
  private review(reasons: string[]): AgentTurn {
    this.reviewReasons = reasons;
    const invoice = this.invoice;
    return this.call("request_human_review", {
      fileName: this.fileName,
      reasons,
      extracted: {
        supplierName: invoice?.supplierName ?? null,
        vatNumber: invoice?.vatNumber ?? null,
        invoiceNumber: invoice?.invoiceNumber ?? null,
        total: invoice?.total ?? null,
      },
    });
  }

  // Build a turn with one tool call.
  private call(name: string, input: Record<string, unknown>): AgentTurn {
    this.lastTool = name;
    this.callCount += 1;
    const toolCall: ToolCall = { id: `mock-call-${this.callCount}`, name, input };
    return { toolCalls: [toolCall] };
  }

  // Build the final turn: no tool calls, just text.
  private finish(text: string): AgentTurn {
    this.lastTool = "";
    return { toolCalls: [], text };
  }
}
