import { formatPounds, toPence } from "../money";
import { isPrintedOnInvoice } from "./printed";
import type { PenceLine, ToolContext, ToolDefinition, ValidationRecord } from "./context";
import {
  getLineItems,
  getPositiveNumber,
  getOptionalNumber,
  lineItemsSchema,
  nullable,
  type Input,
  type RawLine,
} from "./input";

export const validateTotalsDefinition: ToolDefinition = {
  name: "validate_totals",
  description:
    "Recompute the line amounts, subtotal, VAT and total in whole pence and compare them with the " +
    "figures printed on the invoice (1p tolerance). Give either vatRate (e.g. 0.2) or vatAmount, " +
    "and null for the other. All amounts are in pounds.",
  input_schema: {
    type: "object",
    properties: {
      lineItems: lineItemsSchema,
      vatRate: nullable({ type: "number", description: "VAT rate as a fraction, e.g. 0.2 for 20%." }),
      vatAmount: nullable({ type: "number", description: "VAT amount in pounds, if no rate is given." }),
      statedSubtotal: { type: "number", description: "Subtotal printed on the invoice." },
      statedVat: { type: "number", description: "VAT amount printed on the invoice." },
      statedTotal: { type: "number", description: "Total printed on the invoice." },
    },
    required: ["lineItems", "vatRate", "vatAmount", "statedSubtotal", "statedVat", "statedTotal"],
    additionalProperties: false,
  },
};

// Two amounts match if they are within one penny of each other.
const TOLERANCE_PENCE = 1;

export interface Difference {
  field: "subtotal" | "vat" | "total";
  statedPence: number;
  computedPence: number;
  message: string;
}

// Compare one stated amount with the computed one. Returns a Difference or nothing.
function compare(
  field: Difference["field"],
  statedPence: number,
  computedPence: number,
): Difference[] {
  if (Math.abs(statedPence - computedPence) <= TOLERANCE_PENCE) return [];
  const message =
    `${field}: invoice says ${formatPounds(statedPence)}, ` +
    `recomputed ${formatPounds(computedPence)}`;
  return [{ field, statedPence, computedPence, message }];
}

// Pure maths, no I/O, so it is easy to test.
export function checkTotals(
  lines: RawLine[],
  vat: { rate?: number; amount?: number },
  stated: { subtotal: number; vat: number; total: number },
) {
  // Convert each line to pence first, then add up the whole numbers.
  const penceLines: PenceLine[] = lines.map((line) => {
    const unitPence = toPence(line.unitAmount);
    return {
      description: line.description,
      quantity: line.quantity,
      unitPence,
      linePence: Math.round(line.quantity * unitPence),
    };
  });
  const subtotalPence = penceLines.reduce((sum, line) => sum + line.linePence, 0);

  // VAT is either calculated from the rate, or taken as given.
  let vatPence: number;
  if (vat.rate !== undefined) {
    vatPence = Math.round(subtotalPence * vat.rate);
  } else if (vat.amount !== undefined) {
    vatPence = toPence(vat.amount);
  } else {
    throw new Error("Give either vatRate or vatAmount");
  }
  const totalPence = subtotalPence + vatPence;

  const differences = [
    ...compare("subtotal", toPence(stated.subtotal), subtotalPence),
    ...compare("vat", toPence(stated.vat), vatPence),
    ...compare("total", toPence(stated.total), totalPence),
  ];

  return {
    ok: differences.length === 0,
    computed: { subtotalPence, vatPence, totalPence },
    differences,
    penceLines,
    vatRate: vat.rate,
  };
}

export async function validateTotals(input: Input, ctx: ToolContext) {
  // Guardrail: the stated figures must really be on the invoice, not made up by the model.
  if (ctx.state.pdfText === undefined) throw new Error("read_pdf has not been called yet");
  for (const key of ["statedSubtotal", "statedVat", "statedTotal"]) {
    if (!isPrintedOnInvoice(ctx.state, getPositiveNumber(input, key))) {
      throw new Error(`${key} is not printed on the invoice. Use the figures exactly as printed`);
    }
  }

  const result = checkTotals(
    getLineItems(input),
    { rate: getOptionalNumber(input, "vatRate"), amount: getOptionalNumber(input, "vatAmount") },
    {
      subtotal: getPositiveNumber(input, "statedSubtotal"),
      vat: getPositiveNumber(input, "statedVat"),
      total: getPositiveNumber(input, "statedTotal"),
    },
  );

  // Remember what was validated. create_draft_bill must match this exactly.
  const record: ValidationRecord = {
    ok: result.ok,
    lines: result.penceLines,
    ...result.computed,
    vatRate: result.vatRate,
  };
  ctx.state.validation = record;

  return { ok: result.ok, computed: result.computed, differences: result.differences };
}
