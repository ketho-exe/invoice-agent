import type { ToolContext, ToolDefinition } from "./context";
import type { Input } from "./input";
import { createDraftBill, createDraftBillDefinition } from "./createDraftBill";
import { lookupSupplier, lookupSupplierDefinition } from "./lookupSupplier";
import { readPdf, readPdfDefinition } from "./readPdf";
import { requestHumanReview, requestHumanReviewDefinition } from "./requestHumanReview";
import { validateTotals, validateTotalsDefinition } from "./validateTotals";

// The five tool definitions that are sent to the model.
export const toolDefinitions: ToolDefinition[] = [
  readPdfDefinition,
  lookupSupplierDefinition,
  validateTotalsDefinition,
  createDraftBillDefinition,
  requestHumanReviewDefinition,
];

// Run one tool by name. Throws if the name is unknown or the tool fails.
export async function runTool(name: string, input: Input, ctx: ToolContext): Promise<unknown> {
  switch (name) {
    case "read_pdf":
      return readPdf(input, ctx);
    case "lookup_supplier":
      return lookupSupplier(input, ctx);
    case "validate_totals":
      return validateTotals(input, ctx);
    case "create_draft_bill":
      return createDraftBill(input, ctx);
    case "request_human_review":
      return requestHumanReview(input, ctx);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
