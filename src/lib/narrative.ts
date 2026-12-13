import type { Narrative, Standing, Stats, StoryInput } from "./types.ts";
import { formatNum, monthName } from "./months.ts";
import { archetypeFor, strongestQuarters } from "./stats.ts";
import { validateNarrativeNumbers } from "./validate.ts";

/** The numbers + text the AI is allowed to use. Standing is excluded on purpose (it changes as the archive grows). */
export function buildFacts(story: StoryInput, stats: Stats) {
  const hint = archetypeFor(stats);
  return {
    year: 2026,
    title: story.title,
    owner: story.alias,
    category: story.category,
    unit: story.unit,
    total: stats.total,
    activeMonths: stats.activeMonths,
    averagePerMonth: stats.average,
    peak: { month: monthName(stats.peakMonth), value: stats.peakValue },
    longestStreakMonths: stats.longestStreak,
    streakFrom: monthName(stats.streakStart),
    streakTo: monthName(stats.streakEnd),
    biggestJump: stats.turningPointMonth ? { month: monthName(stats.turningPointMonth), delta: stats.turningPointDelta } : null,
    quarters: { Q1: stats.quarters[0], Q2: stats.quarters[1], Q3: stats.quarters[2], Q4: stats.quarters[3] },
    quarterSharePct: { Q1: stats.quarterShares[0], Q2: stats.quarterShares[1], Q3: stats.quarterShares[2], Q4: stats.quarterShares[3] },
    strongestQuarters: strongestQuarters(stats.quarters).map((q) => "Q" + q),
    strongestQuartersTied: strongestQuarters(stats.quarters).length > 1,
    months: story.months.map((m, i) => ({ month: monthName(i + 1), value: m.value, milestone: m.milestone })),
    archetypeHint: hint.title,
  };
}
export type Facts = ReturnType<typeof buildFacts>;

/** Card 04 is always written from live Postgres ranks, never cached copy. Ranks use unit-free metrics only (never raw totals across units). */
export function standingCaption(story: StoryInput, standing: Standing): string {
  if (standing.poolSize <= 1) return "The first story in the 2026 archive — every future wrap is ranked against this one.";
  return story.alias + "'s average month ran at " + standing.steadiness + "% of the peak month (steadiness #" + standing.steadinessRank + " of " + standing.poolSize + " stories in the 2026 archive), " + standing.finishShare + "% of the year landed Jul–Dec (finish strength #" + standing.finishRank + ") and the longest streak holds tier #" + standing.streakRank + ".";
}

/** "Q2 carried 29.8% of the year" or, on a tie, "Q2 and Q4 tied as the strongest quarters at 29.8% of the year each". */
function quarterLeadClause(stats: Stats, legacy: boolean): string {
  const qs = strongestQuarters(stats.quarters);
  if (legacy || qs.length === 1) {
    const maxQ = stats.quarterShares.indexOf(Math.max(...stats.quarterShares));
    return "Q" + (maxQ + 1) + " carried " + stats.quarterShares[maxQ] + "% of the year";
  }
  if (qs.length === 0) return "no quarter has led the year yet";
  const names = qs.slice(0, -1).map((q) => "Q" + q).join(", ") + " and Q" + qs[qs.length - 1];
  return names + " tied as the strongest quarters at " + stats.quarterShares[qs[0] - 1] + "% of the year each";
}

/** legacyQuarterCopy reproduces the pre-tie wording; only the frozen 0002 seed migration needs it. */
export function deterministicNarrative(story: StoryInput, stats: Stats, standing: Standing, opts: { legacyQuarterCopy?: boolean } = {}): Narrative {
  const a = archetypeFor(stats);
  const u = story.unit;
  const streak = stats.longestStreak > 0
    ? "A " + stats.longestStreak + "-month streak (" + monthName(stats.streakStart) + "–" + monthName(stats.streakEnd) + ")"
    : "No active streak yet";
  const jump = stats.turningPointMonth
    ? ", and the biggest jump landed in " + monthName(stats.turningPointMonth) + ": +" + formatNum(stats.turningPointDelta ?? 0) + " " + u + "."
    : ", with no month-over-month jump.";
  return {
    headline: story.alias + "'s 2026 in " + formatNum(stats.total) + " " + u,
    captions: [
      formatNum(stats.total) + " " + u + " across " + stats.activeMonths + " active months — about " + formatNum(stats.average) + " a month.",
      monthName(stats.peakMonth) + " peaked at " + formatNum(stats.peakValue) + " " + u + ", and " + quarterLeadClause(stats, opts.legacyQuarterCopy === true) + ".",
      streak + jump,
      standingCaption(story, standing),
      a.title + ": " + a.tagline,
    ],
    archetypeTitle: a.title,
    archetypeTagline: a.tagline,
    source: "deterministic",
    model: null,
    validated: true,
    cacheHit: false,
  };
}

export interface AiNarrative { headline: string; captions: string[]; archetypeTitle: string; archetypeTagline: string }

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[*_#`<>]/g, "").replace(/\s+/g, " ").trim() : "").slice(0, max);

/** Shape + invented-number validation for the model's JSON: {headline, captions[4], archetypeTitle, archetypeTagline}. */
export function validateAiNarrative(raw: unknown, facts: Facts): { ok: true; value: AiNarrative } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "AI reply was not an object" };
  const r = raw as Record<string, unknown>;
  const headline = clean(r.headline, 120);
  const archetypeTitle = clean(r.archetypeTitle, 40);
  const archetypeTagline = clean(r.archetypeTagline, 120);
  const caps = Array.isArray(r.captions) ? r.captions.map((c) => clean(c, 220)) : [];
  if (headline.length < 6) return { ok: false, reason: "AI headline missing" };
  if (caps.length !== 4 || caps.some((c) => c.length < 8)) return { ok: false, reason: "AI must return exactly 4 captions" };
  if (archetypeTitle.length < 3 || archetypeTagline.length < 6) return { ok: false, reason: "AI archetype missing" };
  const check = validateNarrativeNumbers([headline, ...caps, archetypeTitle, archetypeTagline], facts);
  if (!check.ok) return { ok: false, reason: "invented number " + check.invented.slice(0, 3).join(", ") };
  return { ok: true, value: { headline, captions: caps, archetypeTitle, archetypeTagline } };
}

export const NARRATE_SYSTEM = [
  "You are the copy editor of a celebratory Year-in-Review story for 2026.",
  "Input JSON has facts that code and Postgres already computed for one fictional person or business.",
  "Write warm, specific, editorial copy in plain English. No emojis, no markdown, no hashtags.",
  "Return JSON {\"headline\": string (max 90 chars), \"captions\": [4 strings, each max 180 chars], \"archetypeTitle\": string (2-4 words, starts with 'The'), \"archetypeTagline\": string (max 90 chars)}.",
  "captions[0] = the headline total and active months; captions[1] = peak month and seasonal rhythm by quarter (when strongestQuartersTied is true the strongestQuarters tied: say they tied and never name a single strongest quarter);",
  "captions[2] = longest streak, biggest jump and one milestone; captions[3] = why the archetype fits.",
  "Use ONLY numbers that appear in the input, copied exactly. Never compute, round, estimate or invent a number or percentage.",
].join(" ");
