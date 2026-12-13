export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
export const MONTHS_SHORT = MONTHS.map((m) => m.slice(0, 3));
export const YEAR = 2026;

/** "Jan", "january", "Sept", "9", "09" -> 1..12, otherwise null. */
export function monthFromToken(token: string): number | null {
  const t = token.trim().toLowerCase().replace(/\.$/, "");
  if (/^\d{1,2}$/.test(t)) {
    const n = Number(t);
    return n >= 1 && n <= 12 ? n : null;
  }
  if (t.length < 3 || !/^[a-z]+$/.test(t)) return null;
  const key = t === "sept" ? "sep" : t;
  const idx = MONTHS.findIndex((m) => m.toLowerCase().startsWith(key));
  return idx >= 0 ? idx + 1 : null;
}

export const monthName = (m: number | null | undefined): string => (m && m >= 1 && m <= 12 ? MONTHS[m - 1] : "—");

export function formatNum(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const r = Math.round(n * 10) / 10;
  return r.toLocaleString("en-US", { maximumFractionDigits: 1 });
}
