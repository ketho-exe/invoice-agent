// Small helpers to read values out of a tool's input.
// The input comes from an LLM, so we never trust its shape: each helper checks the type
// and throws a clear error. The agent turns that error into an error result for the model.

export type Input = Record<string, unknown>;

export function getString(input: Input, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`"${key}" must be a non-empty string`);
  }
  return value;
}

// A string that may be missing: returns undefined for null, undefined or "".
export function getOptionalString(input: Input, key: string): string | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Error(`"${key}" must be a string or null`);
  return value;
}

export function getNumber(input: Input, key: string): number {
  const value = input[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`"${key}" must be a number`);
  }
  return value;
}

// A number that must be more than zero (quantities and money amounts on a normal invoice).
export function getPositiveNumber(input: Input, key: string): number {
  const value = getNumber(input, key);
  if (value <= 0) throw new Error(`"${key}" must be greater than zero`);
  return value;
}

// A number that may be missing: returns undefined for null or undefined.
export function getOptionalNumber(input: Input, key: string): number | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`"${key}" must be a number or null`);
  }
  return value;
}

export function getArray(input: Input, key: string): unknown[] {
  const value = input[key];
  if (!Array.isArray(value)) throw new Error(`"${key}" must be an array`);
  return value;
}

// Check that one array item is an object, so we can read fields from it.
export function asObject(value: unknown, what: string): Input {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${what} must be an object`);
  }
  return value as Input;
}

// The line items shape used by both validate_totals and create_draft_bill.
export interface RawLine {
  description: string;
  quantity: number;
  unitAmount: number; // pounds
}

export function getLineItems(input: Input): RawLine[] {
  const items = getArray(input, "lineItems");
  if (items.length === 0) throw new Error('"lineItems" must not be empty');
  return items.map((item, index) => {
    const line = asObject(item, `lineItems[${index}]`);
    return {
      description: getString(line, "description"),
      quantity: getPositiveNumber(line, "quantity"),
      unitAmount: getPositiveNumber(line, "unitAmount"),
    };
  });
}

// Strict tool schemas express "may be null" with anyOf, so this helper builds that.
// nullable({ type: "string" }) gives { anyOf: [{ type: "string" }, { type: "null" }] }.
export function nullable(schema: Record<string, unknown>): Record<string, unknown> {
  return { anyOf: [schema, { type: "null" }] };
}

// The JSON Schema for one line item. Used by two tools, so defined once here.
export const lineItemsSchema = {
  type: "array",
  description: "The invoice lines, as printed.",
  items: {
    type: "object",
    properties: {
      description: { type: "string" },
      quantity: { type: "number" },
      unitAmount: { type: "number", description: "Price of one unit in pounds, excluding VAT." },
    },
    required: ["description", "quantity", "unitAmount"],
    additionalProperties: false,
  },
};
