import type { MonthEntry, StoryInput, StoryPresetId } from "./types.ts";
import { MONTHS_SHORT, monthFromToken } from "./months.ts";
import { PRESET_IDS } from "./presets.ts";

export const MAX_VALUE = 1_000_000_000;
export const LIMITS = { title: 60, alias: 40, category: 40, unit: 24, milestone: 80 } as const;

/** Strip control characters / markup brackets, collapse whitespace, trim, cap length. */
export function sanitizeText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

export function parseValue(raw: string): number | null {
  const t = raw.trim().replace(/^\$/, "");
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

export interface ParseResult { months: MonthEntry[]; errors: string[]; filled: number }

/**
 * Parses quick paste like:
 *   Jan, 42, Launched v1
 *   Feb	38	Beta
 *   March 51 Show HN
 *   4, 60
 *   75            (no month -> next month in order)
 */
export function parseCustomText(text: string): ParseResult {
  const months: MonthEntry[] = Array.from({ length: 12 }, () => ({ value: 0, milestone: "" }));
  const errors: string[] = [];
  const seen = new Set<number>();
  let next = 1;
  const lines = String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > 40) errors.push("Too many lines — paste at most 12 months.");
  for (const [i, line] of lines.slice(0, 40).entries()) {
    if (i === 0 && /^month\b/i.test(line)) continue; // header row
    let parts = line.split(/\s*[,\t;|]\s*/);
    if (parts.length === 1) {
      const sp = line.match(/^(\S+)\s+(\S+)\s*(.*)$/);
      parts = sp ? [sp[1], sp[2], sp[3]] : [line];
    }
    let month = monthFromToken(parts[0] ?? "");
    let rest = parts.slice(1);
    // "4, 60" is month 4 = 60, but a lone "75" is a value for the next month
    if (month !== null && rest.length === 0) { month = null; rest = parts; }
    if (month === null) {
      if (parseValue(parts[0] ?? "") === null) { errors.push("Line " + (i + 1) + ": couldn't read a month or number in \"" + line.slice(0, 40) + "\"."); continue; }
      month = next;
      rest = parts;
    }
    if (month > 12) { errors.push("Line " + (i + 1) + ": more than 12 months."); continue; }
    const value = parseValue(rest[0] ?? "");
    if (value === null) { errors.push("Line " + (i + 1) + " (" + MONTHS_SHORT[month - 1] + "): value must be a number."); continue; }
    if (value < 0) { errors.push("Line " + (i + 1) + " (" + MONTHS_SHORT[month - 1] + "): value can't be negative."); continue; }
    if (value > MAX_VALUE) { errors.push("Line " + (i + 1) + " (" + MONTHS_SHORT[month - 1] + "): value is too large."); continue; }
    if (seen.has(month)) errors.push(MONTHS_SHORT[month - 1] + " appears twice — the last line wins.");
    seen.add(month);
    months[month - 1] = { value, milestone: sanitizeText(rest.slice(1).join(", "), LIMITS.milestone) };
    next = month + 1;
  }
  return { months, errors, filled: seen.size };
}

export function monthsToText(months: MonthEntry[]): string {
  return months.map((m, i) => [MONTHS_SHORT[i], m.value, m.milestone].filter((x) => x !== "").join(", ")).join("\n");
}

export type NormalizeResult = { ok: true; story: StoryInput } | { ok: false; error: string };

/** Validates untrusted JSON from the client into a clean StoryInput. */
export function normalizeStoryInput(raw: unknown): NormalizeResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "story must be an object" };
  const r = raw as Record<string, unknown>;
  const presetId: StoryPresetId = (PRESET_IDS as string[]).includes(String(r.presetId)) ? (r.presetId as StoryPresetId) : "custom";
  const title = sanitizeText(r.title, LIMITS.title);
  const alias = sanitizeText(r.alias, LIMITS.alias);
  if (!title) return { ok: false, error: "title is required" };
  if (!alias) return { ok: false, error: "alias is required" };
  if (!Array.isArray(r.months) || r.months.length !== 12) return { ok: false, error: "months must have exactly 12 entries" };
  const months: MonthEntry[] = [];
  for (const [i, m] of r.months.entries()) {
    const mm = (m ?? {}) as Record<string, unknown>;
    const value = typeof mm.value === "number" ? mm.value : typeof mm.value === "string" ? parseValue(mm.value) : null;
    if (value === null || !Number.isFinite(value) || value < 0 || value > MAX_VALUE) return { ok: false, error: "month " + (i + 1) + " needs a number between 0 and " + MAX_VALUE };
    months.push({ value: Math.round(value * 100) / 100, milestone: sanitizeText(mm.milestone, LIMITS.milestone) });
  }
  if (months.every((m) => m.value === 0)) return { ok: false, error: "add at least one month above zero" };
  return {
    ok: true,
    story: { presetId, title, alias, category: sanitizeText(r.category, LIMITS.category) || "Personal", unit: sanitizeText(r.unit, LIMITS.unit) || "wins", months },
  };
}
