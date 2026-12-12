// Money helpers.
//
// All money maths in this project is done in whole pence (integers).
// Floating point numbers cannot store 0.1 exactly, so adding prices as
// pounds can drift by a penny. Whole pence never drift.

// Turn a pounds amount such as 24.5 into whole pence (2450).
export function toPence(pounds: number): number {
  // Math.round removes the tiny floating point error (e.g. 12.34 * 100 = 1233.9999999999998,
  // which Math.round turns into 1234).
  return Math.round(pounds * 100);
}

// Turn whole pence back into a pounds number, only for showing or sending.
export function toPounds(pence: number): number {
  return pence / 100;
}

// Format whole pence as text for people to read, e.g. 13872 -> "138.72".
export function formatPounds(pence: number): string {
  return toPounds(pence).toFixed(2);
}
