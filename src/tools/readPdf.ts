import fs from "node:fs";
import path from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import type { ToolContext, ToolDefinition } from "./context";
import { getString, type Input } from "./input";

export const readPdfDefinition: ToolDefinition = {
  name: "read_pdf",
  description:
    "Read a supplier invoice PDF from the inbox folder and return its text. Always call this first.",
  input_schema: {
    type: "object",
    properties: {
      fileName: { type: "string", description: "The PDF file name, e.g. invoice-01-clean.pdf" },
    },
    required: ["fileName"],
    additionalProperties: false,
  },
};

// Work out the full path of an inbox file, or throw if the name is not allowed.
// This is the path traversal check: "../secret.pdf" or "C:\\x.pdf" must never get through.
export function resolveInboxFile(samplesDir: string, fileName: string): string {
  // A plain file name has no folder part, so it equals its own basename.
  // Checking both "/" and "\" styles means the rule is the same on every OS.
  const baseName = path.posix.basename(path.win32.basename(fileName));
  if (baseName !== fileName) {
    throw new Error("Only plain file names are allowed, not paths");
  }
  if (!fileName.toLowerCase().endsWith(".pdf")) {
    throw new Error("Only .pdf files can be read");
  }

  // Second check: after joining, the file must still be inside the inbox folder.
  const root = path.resolve(samplesDir);
  const fullPath = path.resolve(root, fileName);
  if (path.dirname(fullPath) !== root) {
    throw new Error("File is outside the inbox folder");
  }
  return fullPath;
}

export async function readPdf(input: Input, ctx: ToolContext) {
  const fileName = getString(input, "fileName");
  // Guardrail: a run may only read its own invoice, not any other file in the inbox.
  if (fileName !== ctx.state.fileName) {
    throw new Error(`This run may only read its own invoice (${ctx.state.fileName})`);
  }
  const fullPath = resolveInboxFile(ctx.samplesDir, fileName);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`File not found in the inbox: ${fileName}`);
  }

  // unpdf wants a Uint8Array. mergePages gives us one string for the whole document.
  const bytes = new Uint8Array(fs.readFileSync(fullPath));
  const pdf = await getDocumentProxy(bytes);
  const { text } = await extractText(pdf, { mergePages: true });
  // Remember the text. validate_totals checks the stated amounts against it.
  ctx.state.pdfText = text;
  return { fileName, text };
}
