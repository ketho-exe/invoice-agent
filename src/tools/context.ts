import type { Supplier } from "../types";

// A tool's description, shared by every LLM provider.
// The input_schema is JSON Schema. Every property is listed in "required", and extra
// properties are not allowed. Values that may be missing are written with anyOf and a null type (see nullable() in input.ts).
export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: false;
  };
}

// One invoice line, with money in whole pence.
export interface PenceLine {
  description: string;
  quantity: number;
  unitPence: number;
  linePence: number;
}

// What validate_totals found out. create_draft_bill checks the bill against this.
export interface ValidationRecord {
  ok: boolean;
  lines: PenceLine[];
  subtotalPence: number;
  vatPence: number;
  totalPence: number;
  vatRate?: number; // the rate the model validated with (undefined if it gave a VAT amount)
}

// The run state: a small record of what has happened so far for ONE invoice.
// The guardrails read it. The model cannot change it directly.
export interface RunState {
  fileName: string;
  pdfText?: string; // the text read_pdf extracted from this run's own file
  supplier?: Supplier; // set when lookup_supplier found a match
  nameMatches?: boolean; // did the printed name match that supplier (name or alias)?
  validation?: ValidationRecord; // set by the latest validate_totals call
  billId?: string; // set when a draft bill was created
  reviewId?: string; // set when the invoice was sent to a human
  reviewReasons: string[];
}

// Everything a tool needs to do its job.
export interface ToolContext {
  samplesDir: string; // the only folder read_pdf may read from
  outputDir: string; // where the review queue file is written
  suppliers: Supplier[];
  xeroUrl: string; // base URL of the (mock) accounting API
  state: RunState;
}

export function newRunState(fileName: string): RunState {
  return { fileName, reviewReasons: [] };
}
