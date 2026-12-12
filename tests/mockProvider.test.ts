import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MockProvider, parseInvoiceText } from "../src/llm/mockProvider";
import { samplesDir } from "../src/paths";
import { readPdf } from "../src/tools/readPdf";
import { makeContext } from "./helpers";

const expected = JSON.parse(fs.readFileSync(path.join(samplesDir, "expected.json"), "utf8"));

describe("mock provider", () => {
  it("parses every sample PDF the same way as expected.json", async () => {
    for (const item of expected) {
      const { text } = await readPdf({ fileName: item.file }, makeContext(undefined, item.file));
      const parsed = parseInvoiceText(text);
      expect(parsed.invoiceNumber, item.file).toBe(item.invoiceNumber);
      expect(parsed.date, item.file).toBe(item.invoiceDate);
      expect(parsed.dueDate, item.file).toBe(item.dueDate);
      expect(parsed.vatNumber, item.file).toBe(item.vatNumber);
      expect(parsed.total, item.file).toBe(item.total);
      expect(parsed.lineItems.length, item.file).toBe(item.lineItems.length);
      expect(parsed.lineItems.map((l) => l.description), item.file).toEqual(
        item.lineItems.map((l: { description: string }) => l.description),
      );
    }
  });

  it("starts by asking for read_pdf, every time", async () => {
    const provider = new MockProvider();
    const first = await provider.start("system", 'Process the supplier invoice file "invoice-01-clean.pdf".');
    const second = await provider.start("system", 'Process the supplier invoice file "invoice-01-clean.pdf".');
    expect(first).toEqual(second); // deterministic
    expect(first.toolCalls[0]?.name).toBe("read_pdf");
    expect(first.toolCalls[0]?.input).toEqual({ fileName: "invoice-01-clean.pdf" });
  });

  it("asks for a human review when the PDF text cannot be read", async () => {
    const provider = new MockProvider();
    await provider.start("system", 'Process "x.pdf"');
    const turn = await provider.continueWith([
      { toolCallId: "mock-call-1", content: JSON.stringify({ text: "garbage" }), isError: false },
    ]);
    expect(turn.toolCalls[0]?.name).toBe("request_human_review");
    expect(turn.toolCalls[0]?.input.reasons).toContain("could_not_read_invoice");
  });
});

describe("mock provider and a name mismatch", () => {
  it("asks for review with supplier_name_mismatch when the VAT matched but the name did not", async () => {
    const provider = new MockProvider();
    await provider.start("system", 'Process "invoice-01-clean.pdf"');
    const { text } = await readPdf({ fileName: "invoice-01-clean.pdf" }, makeContext(undefined, "invoice-01-clean.pdf"));
    await provider.continueWith([{ toolCallId: "mock-call-1", content: JSON.stringify({ text }), isError: false }]);
    const turn = await provider.continueWith([
      {
        toolCallId: "mock-call-2",
        content: JSON.stringify({ found: true, nameMatches: false, supplier: { contactId: "x" } }),
        isError: false,
      },
    ]);
    expect(turn.toolCalls[0]?.name).toBe("request_human_review");
    expect(turn.toolCalls[0]?.input.reasons).toEqual(["supplier_name_mismatch"]);
  });
});
