import type { LagPoint, MonthEntry, Stats, StoryInput } from "./types.ts";
import { YEAR } from "./months.ts";

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Longest run of consecutive months with a value above zero. */
export function longestStreak(values: number[]): { length: number; start: number | null; end: number | null } {
  let best = { length: 0, start: null as number | null, end: null as number | null };
  let runStart = -1;
  values.forEach((v, i) => {
    if (v > 0) {
      if (runStart < 0) runStart = i;
      const len = i - runStart + 1;
      if (len > best.length) best = { length: len, start: runStart + 1, end: i + 1 };
    } else runStart = -1;
  });
  return best;
}

/** Month-over-month deltas, the same numbers Postgres LAG() returns. */
export function lagDeltas(values: number[]): LagPoint[] {
  return values.map((v, i) => ({ month: i + 1, value: v, delta: i === 0 ? null : r2(v - values[i - 1]) }));
}

/** Biggest positive month-over-month jump (first one wins ties). Null when nothing ever went up. */
export function turningPoint(lag: LagPoint[]): { month: number; delta: number } | null {
  let best: { month: number; delta: number } | null = null;
  for (const p of lag) if (p.delta !== null && p.delta > 0 && (!best || p.delta > best.delta)) best = { month: p.month, delta: p.delta };
  return best;
}

export function computeStats(months: MonthEntry[]): Stats {
  const values = months.map((x) => x.value);
  const total = r2(values.reduce((a, b) => a + b, 0));
  const activeMonths = values.filter((v) => v > 0).length;
  let peakMonth = 1;
  values.forEach((v, i) => { if (v > values[peakMonth - 1]) peakMonth = i + 1; });
  const streak = longestStreak(values);
  const tp = turningPoint(lagDeltas(values));
  const quarters = [0, 1, 2, 3].map((q) => r2(values.slice(q * 3, q * 3 + 3).reduce((a, b) => a + b, 0))) as Stats["quarters"];
  const quarterShares = quarters.map((q) => (total > 0 ? r1((q / total) * 100) : 0)) as Stats["quarterShares"];
  return {
    total, activeMonths, average: r1(total / 12), peakMonth, peakValue: values[peakMonth - 1] ?? 0,
    longestStreak: streak.length, streakStart: streak.start, streakEnd: streak.end,
    turningPointMonth: tp?.month ?? null, turningPointDelta: tp?.delta ?? null, quarters, quarterShares,
  };
}

/** Share of the year earned Jul–Dec (unit-free, so a bookstore and a runner compare fairly). */
export function finishShare(values: number[]): number {
  const total = values.reduce((a, b) => a + b, 0);
  return total > 0 ? values.slice(6).reduce((a, b) => a + b, 0) / total : 0;
}

/** Average month as a share of the peak month (0..1). Unit-free, so releases, books and miles compare fairly. */
export function steadyShare(values: number[]): number {
  const total = values.reduce((a, b) => a + b, 0);
  const peak = Math.max(0, ...values);
  return peak > 0 ? total / values.length / peak : 0;
}

/** 1-based quarters that share the maximum total (all of them on a tie). Empty when nothing was earned. */
export function strongestQuarters(quarters: readonly number[]): number[] {
  const max = Math.max(...quarters);
  if (!(max > 0)) return [];
  return quarters.flatMap((q, i) => (Math.abs(q - max) < 1e-9 ? [i + 1] : []));
}

const joinQuarters = (qs: number[]) => (qs.length === 1 ? "Q" + qs[0] : qs.slice(0, -1).map((q) => "Q" + q).join(", ") + " and Q" + qs[qs.length - 1]);

/** "Q2 was the strongest quarter" / "Q2 and Q4 tied as the strongest quarters" (honest on ties). */
export function strongestQuarterNote(stats: Pick<Stats, "quarters">): string {
  const qs = strongestQuarters(stats.quarters);
  if (qs.length === 0) return "No quarter has led the year yet";
  return qs.length === 1 ? "Q" + qs[0] + " was the strongest quarter" : joinQuarters(qs) + " tied as the strongest quarters";
}

/** Deterministic archetype from the shape of the year. */
export function archetypeFor(stats: Stats): { title: string; tagline: string } {
  if (stats.total <= 0) return { title: "The Blank Page", tagline: "Every great year starts with month one." };
  const q = stats.quarterShares;
  const maxQ = q.indexOf(Math.max(...q));
  if (stats.turningPointDelta !== null && stats.peakValue > 0 && stats.turningPointDelta >= stats.peakValue * 0.6) return { title: "The Breakout", tagline: "One leap changed the whole year." };
  if (maxQ === 3) return { title: "The Closer", tagline: "Saved the best chapter for last." };
  if (maxQ === 0) return { title: "The Fast Starter", tagline: "Came out of January already moving." };
  if ((maxQ === 1 || maxQ === 2) && stats.peakMonth >= 6 && stats.peakMonth <= 9) return { title: "The Summer Surge", tagline: "Built momentum and peaked mid-year." };
  if (stats.longestStreak === 12) return { title: "The Metronome", tagline: "Twelve months, zero skipped beats." };
  return { title: "The Steady Builder", tagline: "Stacked good months into a great year." };
}

const slugBase = (s: string) =>
  s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");

export function slugify(s: string): string {
  return slugBase(s) || "yearmark";
}

/** "<alias>-2026-<4 random chars>" — random part from crypto, injectable for tests. */
export function makeSlug(base: string, rand: () => string = randomSuffix): string {
  const b = slugify(base).replace(new RegExp("-?" + YEAR + "$"), "");
  return (b || "yearmark") + "-" + YEAR + "-" + rand();
}

export function randomSuffix(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return [...bytes].map((x) => (x % 36).toString(36)).join("");
}

export const isValidSlug = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(s);

export function storyIsPresetUnmodified(story: StoryInput, preset: StoryInput): boolean {
  const pick = (s: StoryInput) => JSON.stringify([s.title, s.alias, s.category, s.unit, s.months.map((x) => [x.value, x.milestone])]);
  return pick(story) === pick(preset);
}
