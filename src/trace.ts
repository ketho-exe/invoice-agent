// Short, readable descriptions of tool calls and results, for the step trace the demo prints.

type Data = Record<string, unknown>;

// The parts of each tool result that the trace reads.
interface LookupResult {
  found: boolean;
  matchedBy?: string;
  nameMatchedAs?: string | null;
  supplier?: { name: string };
}
interface ValidateResult {
  ok: boolean;
  computed: { totalPence: number };
  differences: { message: string }[];
}

// "1 line", "3 lines"
function lines(count: number): string {
  return `${count} line${count === 1 ? "" : "s"}`;
}

// How many items are in an array field of the input?
function countOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

// Cut long text so each trace line stays on one screen line.
function shorten(text: string, max = 70): string {
  return text.length > max ? text.slice(0, max - 3) + "..." : text;
}

// Say how the supplier was matched, e.g. "matched by VAT number, name is an alias".
function describeMatch(result: LookupResult): string {
  if (result.matchedBy === "name") return "matched by name";
  if (result.nameMatchedAs === "name") return "matched by VAT number, name matches";
  if (result.nameMatchedAs === "alias") return "matched by VAT number, name is an alias";
  return "matched by VAT number, but the NAME DOES NOT MATCH";
}

export function describeInput(tool: string, input: Data): string {
  switch (tool) {
    case "read_pdf":
      return `file ${String(input.fileName)}`;
    case "lookup_supplier":
      return shorten(`name "${String(input.name)}", VAT ${String(input.vatNumber)}`);
    case "validate_totals":
      return `${lines(countOf(input.lineItems))}, stated total ${Number(input.statedTotal).toFixed(2)}`;
    case "create_draft_bill":
      return shorten(`invoice ${String(input.invoiceNumber)}, ${lines(countOf(input.lineItems))}`);
    case "request_human_review":
      return shorten(`reasons: ${Array.isArray(input.reasons) ? input.reasons.join(", ") : ""}`);
    default:
      return shorten(JSON.stringify(input));
  }
}

export function describeResult(tool: string, result: Data): string {
  switch (tool) {
    case "read_pdf":
      return `${String(result.text).length} characters of text`;
    case "lookup_supplier": {
      const lookup = result as unknown as LookupResult;
      return lookup.found
        ? shorten(`found ${lookup.supplier?.name} (${describeMatch(lookup)})`, 100)
        : "no match on the supplier list";
    }
    case "validate_totals": {
      const validate = result as unknown as ValidateResult;
      return validate.ok
        ? `totals OK (recomputed total ${(validate.computed.totalPence / 100).toFixed(2)})`
        : shorten(`MISMATCH: ${validate.differences.map((d) => d.message).join("; ")}`, 90);
    }
    case "create_draft_bill":
      return `draft bill ${String(result.billId)} (status ${String(result.status)})`;
    case "request_human_review":
      return `queued for a person as ${String(result.reviewId)}`;
    default:
      return shorten(JSON.stringify(result));
  }
}
