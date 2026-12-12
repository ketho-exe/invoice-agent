import fs from "node:fs";
import type { Supplier } from "./types";

// Read the supplier list from a JSON file.
export function loadSuppliers(file: string): Supplier[] {
  const text = fs.readFileSync(file, "utf8");
  return JSON.parse(text) as Supplier[];
}
