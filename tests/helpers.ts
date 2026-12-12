import { readPdf } from "../src/tools/readPdf";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { samplesDir, suppliersFile } from "../src/paths";
import { loadSuppliers } from "../src/suppliers";
import { newRunState, type ToolContext } from "../src/tools/context";

// A fresh temporary folder for output files, so tests never touch the real output/ folder.
export function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "invoice-agent-test-"));
}

// A tool context for tests. The accounting API URL is only needed by create_draft_bill.
export function makeContext(xeroUrl = "http://127.0.0.1:1", fileName = "test.pdf"): ToolContext {
  return {
    samplesDir,
    outputDir: makeTempDir(),
    suppliers: loadSuppliers(suppliersFile),
    xeroUrl,
    state: newRunState(fileName),
  };
}

export const suppliers = loadSuppliers(suppliersFile);

// A context for one sample invoice, with read_pdf already called (as the agent always does first).
export async function readyContext(file: string, xeroUrl?: string): Promise<ToolContext> {
  const ctx = makeContext(xeroUrl, file);
  await readPdf({ fileName: file }, ctx);
  return ctx;
}

// Write a small text-based PDF (one line of text per doc.text call) into a folder.
// Used to make a changed copy of a sample invoice, without adding a sixth sample file.
export async function writeInvoicePdf(dir: string, fileName: string, lines: string[]): Promise<void> {
  const { default: PDFDocument } = await import("pdfkit");
  const doc = new PDFDocument();
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<void>((resolve) => doc.on("end", () => resolve()));
  for (const line of lines) doc.text(line);
  doc.end();
  await finished;
  fs.writeFileSync(path.join(dir, fileName), Buffer.concat(chunks));
}
