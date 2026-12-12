import type { Supplier } from "../types";
import type { ToolContext, ToolDefinition } from "./context";
import { getOptionalString, nullable, type Input } from "./input";
import { isPrintedOnInvoice, isVatPrinted } from "./printed";

export const lookupSupplierDefinition: ToolDefinition = {
  name: "lookup_supplier",
  description:
    "Find the supplier on the approved supplier list. Matches the VAT number first, then the " +
    "name or an alias (ignoring upper/lower case). Pass null for a value that is not on the invoice.",
  input_schema: {
    type: "object",
    properties: {
      name: nullable({ type: "string", description: "Supplier name as printed on the invoice." }),
      vatNumber: nullable({ type: "string", description: "VAT number as printed, e.g. GB991234567." }),
    },
    required: ["name", "vatNumber"],
    additionalProperties: false,
  },
};

// Make VAT numbers comparable: "gb 991000101" and "GB991000101" are the same.
function cleanVat(vat: string): string {
  return vat.replace(/\s+/g, "").toUpperCase();
}

// Make names comparable: trim and lower-case.
function cleanName(name: string): string {
  return name.trim().toLowerCase();
}

// Does the printed name match this supplier's official name or one of its aliases?
function matchNameAs(supplier: Supplier, name: string | undefined): "name" | "alias" | undefined {
  if (!name) return undefined;
  const wanted = cleanName(name);
  if (cleanName(supplier.name) === wanted) return "name";
  if (supplier.aliases.some((alias) => cleanName(alias) === wanted)) return "alias";
  return undefined;
}

export interface SupplierMatch {
  supplier: Supplier;
  matchedBy: "vatNumber" | "name";
  // Does the printed name match the supplier that was found? A VAT match alone is not enough:
  // a different name on the invoice is a warning sign.
  nameMatchedAs?: "name" | "alias";
}

// Pure function (no ToolContext) so it is easy to test.
export function findSupplier(
  suppliers: Supplier[],
  name: string | undefined,
  vatNumber: string | undefined,
): SupplierMatch | undefined {
  // 1. Exact VAT number match is the strongest signal.
  if (vatNumber) {
    const byVat = suppliers.find((s) => cleanVat(s.vatNumber) === cleanVat(vatNumber));
    if (byVat) {
      return { supplier: byVat, matchedBy: "vatNumber", nameMatchedAs: matchNameAs(byVat, name) };
    }
  }

  // 2. Otherwise match the official name or any alias.
  if (name) {
    const wanted = cleanName(name);
    const byName = suppliers.find(
      (s) => cleanName(s.name) === wanted || s.aliases.some((a) => cleanName(a) === wanted),
    );
    if (byName) return { supplier: byName, matchedBy: "name", nameMatchedAs: matchNameAs(byName, name) };
  }

  return undefined;
}

export async function lookupSupplier(input: Input, ctx: ToolContext) {
  const name = getOptionalString(input, "name");
  const vatNumber = getOptionalString(input, "vatNumber");
  if (!name && !vatNumber) throw new Error("Give at least a name or a vatNumber");

  // Guardrail: only look up what is really printed on this invoice, so the model cannot
  // look up a supplier it picked itself. The error tells it what to do next.
  if (ctx.state.pdfText === undefined) {
    throw new Error("read_pdf has not been called yet. Call request_human_review if you cannot read the invoice");
  }
  if (vatNumber && !isVatPrinted(ctx.state, vatNumber)) {
    throw new Error("That VAT number is not printed on the invoice. Call request_human_review");
  }
  if (name && !isPrintedOnInvoice(ctx.state, name)) {
    throw new Error("That supplier name is not printed on the invoice. Call request_human_review");
  }

  // Forget any earlier match first, so a failed lookup cannot leave an old supplier behind.
  ctx.state.supplier = undefined;
  ctx.state.nameMatches = undefined;

  const match = findSupplier(ctx.suppliers, name, vatNumber);
  if (!match) return { found: false };

  // Remember the match in the run state. The create_draft_bill guardrail checks this.
  const nameMatches = match.nameMatchedAs !== undefined;
  ctx.state.supplier = match.supplier;
  ctx.state.nameMatches = nameMatches;
  return {
    found: true,
    matchedBy: match.matchedBy,
    nameMatches,
    nameMatchedAs: match.nameMatchedAs ?? null,
    supplier: match.supplier,
  };
}
