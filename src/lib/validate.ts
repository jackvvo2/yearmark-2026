/**
 * Invented-number guard: every number in AI copy must already exist in the
 * facts we computed (Postgres stats, month values, milestone text).
 */
const NUM_RE = /\d+(?:,\d{3})*(?:\.\d+)?/g;

/** Numbers that appear in a piece of text ("1,240" -> 1240, "Q4" and "2026" excluded by the caller). */
export function extractNumbers(text: string): number[] {
  return (String(text).match(NUM_RE) ?? []).map((s) => Number(s.replace(/,/g, ""))).filter((n) => Number.isFinite(n));
}

/** Walks any JSON value and collects every number, including numbers inside strings. */
export function collectNumbers(value: unknown, out: Set<number> = new Set()): Set<number> {
  if (typeof value === "number" && Number.isFinite(value)) out.add(value);
  else if (typeof value === "string") for (const n of extractNumbers(value)) out.add(n);
  else if (Array.isArray(value)) value.forEach((v) => collectNumbers(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectNumbers(v, out));
  return out;
}

const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;

export function isGrounded(n: number, allowed: Set<number>): boolean {
  for (const a of allowed) {
    if (close(n, a) || close(n, Math.abs(a))) return true;
    // a model may round a grounded value for readability: 4.75 -> 4.8 or 5
    if (close(n, Math.round(a)) || close(n, Math.round(a * 10) / 10)) return true;
  }
  return false;
}

/** Strips tokens that are labels, not claims: the year 2026 and quarter names Q1..Q4. */
const scrub = (t: string) => t.replace(/\bQ[1-4]\b/g, " ").replace(/\b2026\b/g, " ");

export function validateNarrativeNumbers(texts: string[], facts: unknown): { ok: boolean; invented: number[] } {
  const allowed = collectNumbers(facts);
  const invented: number[] = [];
  for (const t of texts) for (const n of extractNumbers(scrub(t))) if (!isGrounded(n, allowed) && !invented.includes(n)) invented.push(n);
  return { ok: invented.length === 0, invented };
}
