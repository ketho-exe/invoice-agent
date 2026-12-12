// The demo: runs the agent on every sample invoice and prints what happened.
// Run it with: npm run demo

import { config } from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { runAgent } from "./agent";
import { createProvider } from "./llm";
import { listInvoices } from "./mock-xero/client";
import { startMockXero } from "./mock-xero/server";
import { formatPounds, toPence } from "./money";
import { outputDir, samplesDir, suppliersFile } from "./paths";
import { loadSuppliers } from "./suppliers";
import type { AgentOutcome } from "./types";

// Print one invoice's step trace.
function printTrace(outcome: AgentOutcome): void {
  console.log(`--- ${outcome.fileName} ---`);
  outcome.steps.forEach((step, index) => {
    const number = String(index + 1).padStart(2, " ");
    console.log(`${number}. ${step.tool.padEnd(21)} ${step.input}`);
    console.log(`    -> ${step.result}`);
  });
  if (outcome.summary) console.log(`Agent says: ${outcome.summary}`);
  console.log("");
}

interface Expected {
  file: string;
  expectedOutcome: string;
  expectedReasons: string[];
}

// Does the outcome have the status and reasons that samples/expected.json says it should?
function matchesExpected(outcome: AgentOutcome, expected: Expected[]): boolean {
  const want = expected.find((item) => item.file === outcome.fileName);
  return (
    want !== undefined &&
    want.expectedOutcome === outcome.status &&
    JSON.stringify(want.expectedReasons) === JSON.stringify(outcome.reasons)
  );
}

// Print the final table: one row per file, then how many matched. Returns true if all did.
function printSummary(outcomes: AgentOutcome[], expected: Expected[]): boolean {
  console.log("=== Summary ===");
  const width = Math.max(...outcomes.map((o) => o.fileName.length));
  let matched = 0;
  for (const outcome of outcomes) {
    const result =
      outcome.status === "drafted"
        ? `DRAFTED       bill ${outcome.billId}`
        : `NEEDS REVIEW  ${outcome.reviewId} (${outcome.reasons.join(", ")})`;
    const ok = matchesExpected(outcome, expected);
    if (ok) matched += 1;
    console.log(`${outcome.fileName.padEnd(width)}  ${(ok ? "OK" : "MISMATCH").padEnd(8)} ${result}`);
  }
  console.log("");
  console.log(`${matched}/${outcomes.length} matched expected`);
  console.log("");
  return matched === outcomes.length;
}

async function main(): Promise<void> {
  config({ quiet: true }); // load a .env file if there is one (optional)

  const provider = createProvider();
  const suppliers = loadSuppliers(suppliersFile);
  const files = fs.readdirSync(samplesDir).filter((f) => f.endsWith(".pdf")).sort();

  // Start from a clean output folder, so the review queue only holds this run.
  fs.mkdirSync(outputDir, { recursive: true });
  fs.rmSync(path.join(outputDir, "review-queue.json"), { force: true });

  const xero = await startMockXero(); // port 0: any free port
  console.log("Invoice agent demo");
  console.log(`LLM provider: ${provider.name}`);
  console.log(`Mock accounting API: ${xero.url}`);
  console.log(`Invoices to process: ${files.length}`);
  console.log("");

  try {
    const outcomes: AgentOutcome[] = [];
    for (const file of files) {
      const outcome = await runAgent(file, {
        provider,
        suppliers,
        samplesDir,
        outputDir,
        xeroUrl: xero.url,
      });
      printTrace(outcome);
      outcomes.push(outcome);
    }
    const expected = JSON.parse(fs.readFileSync(path.join(samplesDir, "expected.json"), "utf8")) as Expected[];
    const allMatched = printSummary(outcomes, expected);

    // Ask the accounting API what it holds, to show the drafts really exist.
    const bills = await listInvoices(xero.url);
    console.log(`=== Draft bills held by the accounting API (${bills.length}) ===`);
    for (const bill of bills) {
      console.log(
        `${bill.InvoiceID}  ${bill.InvoiceNumber.padEnd(15)} ${bill.Status}  total ${formatPounds(toPence(bill.Total))}`,
      );
    }
    console.log("");

    fs.writeFileSync(
      path.join(outputDir, "run-summary.json"),
      JSON.stringify({ provider: provider.name, outcomes }, null, 2) + "\n",
    );
    console.log("Wrote output/review-queue.json and output/run-summary.json");

    // A mismatch fails the run, so CI catches regressions.
    if (!allMatched) process.exitCode = 1;
  } finally {
    await xero.close(); // always stop the server
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
