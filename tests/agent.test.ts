import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent, type AgentDeps } from "../src/agent";
import { MockProvider } from "../src/llm/mockProvider";
import type { AgentTurn, LlmProvider } from "../src/llm/types";
import { startMockXero } from "../src/mock-xero/server";
import { samplesDir } from "../src/paths";
import { makeTempDir, suppliers, writeInvoicePdf } from "./helpers";
import { readPdf } from "../src/tools/readPdf";
import { makeContext } from "./helpers";

let xero: Awaited<ReturnType<typeof startMockXero>>;

beforeEach(async () => {
  xero = await startMockXero();
});
afterEach(async () => {
  await xero.close();
});

function makeDeps(provider: LlmProvider, maxIterations?: number, inbox = samplesDir): AgentDeps {
  return { provider, suppliers, samplesDir: inbox, outputDir: makeTempDir(), xeroUrl: xero.url, maxIterations };
}

const expected = JSON.parse(fs.readFileSync(path.join(samplesDir, "expected.json"), "utf8"));

describe("agent with the mock provider", () => {
  it("gets every sample invoice right (outcome and reasons match expected.json)", async () => {
    const deps = makeDeps(new MockProvider());
    for (const item of expected) {
      const outcome = await runAgent(item.file, deps);
      expect(outcome.status, item.file).toBe(item.expectedOutcome);
      expect(outcome.reasons, item.file).toEqual(item.expectedReasons);
      if (item.expectedOutcome === "drafted") {
        expect(outcome.billId, item.file).toBeTruthy();
      } else {
        expect(outcome.reviewId, item.file).toBeTruthy();
      }
    }
  });

  it("drafts the bill with the right supplier and total", async () => {
    const outcome = await runAgent("invoice-01-clean.pdf", makeDeps(new MockProvider()));
    expect(outcome.steps.map((s) => s.tool)).toEqual([
      "read_pdf",
      "lookup_supplier",
      "validate_totals",
      "create_draft_bill",
    ]);
    const bills = (await (await fetch(`${xero.url}/api.xro/2.0/Invoices`)).json()).Invoices;
    expect(bills).toHaveLength(1);
    expect(bills[0].Contact.ContactID).toBe(expected[0].supplierContactId);
    expect(bills[0].Total).toBe(138.72);
    expect(bills[0].Status).toBe("DRAFT");
  });

  it("creates no bill for the wrong-total or unknown-supplier invoices", async () => {
    const deps = makeDeps(new MockProvider());
    await runAgent("invoice-04-wrong-total.pdf", deps);
    await runAgent("invoice-05-unknown-supplier.pdf", deps);
    const bills = (await (await fetch(`${xero.url}/api.xro/2.0/Invoices`)).json()).Invoices;
    expect(bills).toHaveLength(0);
  });
});

// A fake model that tries to draft a bill without checking anything.
class RecklessProvider implements LlmProvider {
  name = "reckless";
  private step = 0;
  async start(): Promise<AgentTurn> {
    return this.next();
  }
  async continueWith(): Promise<AgentTurn> {
    return this.next();
  }
  private next(): AgentTurn {
    this.step += 1;
    if (this.step === 1) {
      const input = {
        supplierContactId: "x",
        invoiceNumber: "1",
        date: "2025-01-01",
        dueDate: "2025-02-01",
        lineItems: [{ description: "a", quantity: 1, unitAmount: 1 }],
      };
      return { toolCalls: [{ id: "c1", name: "create_draft_bill", input }] };
    }
    return { toolCalls: [], text: "done" };
  }
}

describe("agent with a known name and someone else's VAT number", () => {
  it("sends it to review as supplier_vat_mismatch and drafts nothing", async () => {
    // A changed copy of invoice-01 in a temporary inbox: same name, different VAT number.
    const inbox = makeTempDir();
    const original = await readPdf({ fileName: "invoice-01-clean.pdf" }, makeContext(undefined, "invoice-01-clean.pdf"));
    const lines = original.text.replace("GB991000101", "GB998765432").split("\n");
    await writeInvoicePdf(inbox, "invoice-x-wrong-vat.pdf", lines);

    const outcome = await runAgent("invoice-x-wrong-vat.pdf", makeDeps(new MockProvider(), undefined, inbox));
    expect(outcome.status).toBe("needs_review");
    expect(outcome.reasons).toEqual(["supplier_vat_mismatch"]);
    const bills = (await (await fetch(`${xero.url}/api.xro/2.0/Invoices`)).json()).Invoices;
    expect(bills).toHaveLength(0);
  });
});

describe("agent safety nets", () => {
  it("a model that skips the checks cannot draft a bill", async () => {
    const outcome = await runAgent("invoice-01-clean.pdf", makeDeps(new RecklessProvider()));
    expect(outcome.status).toBe("needs_review");
    expect(outcome.steps[0]?.isError).toBe(true);
    // It also finished without deciding, so the agent escalated for it.
    expect(outcome.reasons).toEqual(["finished_without_decision"]);
  });

  it("escalates after the maximum number of iterations", async () => {
    // A model that calls read_pdf forever.
    const looping: LlmProvider = {
      name: "looping",
      start: async () => ({ toolCalls: [{ id: "c", name: "read_pdf", input: { fileName: "invoice-01-clean.pdf" } }] }),
      continueWith: async () => ({ toolCalls: [{ id: "c", name: "read_pdf", input: { fileName: "invoice-01-clean.pdf" } }] }),
    };
    const outcome = await runAgent("invoice-01-clean.pdf", makeDeps(looping, 10));
    expect(outcome.status).toBe("needs_review");
    expect(outcome.reasons).toEqual(["max_iterations_reached"]);
    expect(outcome.steps.filter((s) => s.tool === "read_pdf")).toHaveLength(10);
  });

  it("escalates when the provider says the model refused", async () => {
    const refusing: LlmProvider = {
      name: "refusing",
      start: async () => ({ toolCalls: [], escalateReason: "model_stopped_refusal" }),
      continueWith: async () => ({ toolCalls: [] }),
    };
    const outcome = await runAgent("invoice-01-clean.pdf", makeDeps(refusing));
    expect(outcome.status).toBe("needs_review");
    expect(outcome.reasons).toEqual(["model_stopped_refusal"]);
  });

  it("escalates when the provider throws", async () => {
    const broken: LlmProvider = {
      name: "broken",
      start: async () => {
        throw new Error("network down");
      },
      continueWith: async () => ({ toolCalls: [] }),
    };
    const outcome = await runAgent("invoice-01-clean.pdf", makeDeps(broken));
    expect(outcome.status).toBe("needs_review");
    expect(outcome.reasons[0]).toMatch(/network down/);
  });
});
