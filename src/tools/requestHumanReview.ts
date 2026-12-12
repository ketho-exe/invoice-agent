import fs from "node:fs";
import path from "node:path";
import type { ToolContext, ToolDefinition } from "./context";
import { asObject, getArray, getOptionalNumber, getOptionalString, getString, nullable, type Input } from "./input";

export const requestHumanReviewDefinition: ToolDefinition = {
  name: "request_human_review",
  description:
    "Send the invoice to a person instead of drafting a bill. Use it when anything is uncertain " +
    "or does not match. Give short reason codes such as unknown_supplier or total_mismatch.",
  input_schema: {
    type: "object",
    properties: {
      fileName: { type: "string" },
      reasons: { type: "array", items: { type: "string" }, description: "Why a human is needed." },
      extracted: {
        type: "object",
        description: "What you could read from the invoice. Use null for anything missing.",
        properties: {
          supplierName: nullable({ type: "string" }),
          vatNumber: nullable({ type: "string" }),
          invoiceNumber: nullable({ type: "string" }),
          total: nullable({ type: "number", description: "Total printed on the invoice, in pounds." }),
        },
        required: ["supplierName", "vatNumber", "invoiceNumber", "total"],
        additionalProperties: false,
      },
    },
    required: ["fileName", "reasons", "extracted"],
    additionalProperties: false,
  },
};

interface QueueEntry {
  id: string;
  fileName: string;
  reasons: string[];
  extracted: Record<string, unknown>;
}

// Read the existing queue file, or start with an empty list.
function readQueue(queueFile: string): QueueEntry[] {
  if (!fs.existsSync(queueFile)) return [];
  return JSON.parse(fs.readFileSync(queueFile, "utf8")) as QueueEntry[];
}

export async function requestHumanReview(input: Input, ctx: ToolContext) {
  const fileName = getString(input, "fileName");
  const reasons = getArray(input, "reasons").map(String);
  if (reasons.length === 0) throw new Error('"reasons" must list at least one reason');

  // Keep only the four fields we expect, so the queue file stays tidy.
  const raw = asObject(input.extracted ?? {}, '"extracted"');
  const extracted = {
    supplierName: getOptionalString(raw, "supplierName") ?? null,
    vatNumber: getOptionalString(raw, "vatNumber") ?? null,
    invoiceNumber: getOptionalString(raw, "invoiceNumber") ?? null,
    total: getOptionalNumber(raw, "total") ?? null,
  };

  // Append to output/review-queue.json. The id is the next number in the queue.
  const queueFile = path.join(ctx.outputDir, "review-queue.json");
  const queue = readQueue(queueFile);
  const id = `REV-${String(queue.length + 1).padStart(4, "0")}`;
  queue.push({ id, fileName, reasons, extracted });
  fs.mkdirSync(ctx.outputDir, { recursive: true });
  fs.writeFileSync(queueFile, JSON.stringify(queue, null, 2) + "\n");

  ctx.state.reviewId = id;
  ctx.state.reviewReasons = reasons;
  return { reviewId: id, queued: true };
}
