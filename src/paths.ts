import path from "node:path";
import { fileURLToPath } from "node:url";

// The repo root, worked out from this file's own location (src/..).
// path.join keeps this working on both Windows and Linux.
const thisDir = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.join(thisDir, "..");

export const samplesDir = path.join(repoRoot, "samples");
export const suppliersFile = path.join(repoRoot, "data", "suppliers.json");
export const outputDir = path.join(repoRoot, "output");
