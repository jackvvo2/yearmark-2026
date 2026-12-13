import { describe, expect, it } from "vitest";
import { PRESETS, PRESET_IDS, getPreset, presetStory } from "../src/lib/presets.ts";
import { MONTHS, formatNum, monthFromToken, monthName } from "../src/lib/months.ts";
import { monthsToText, normalizeStoryInput, parseCustomText, parseValue, sanitizeText } from "../src/lib/parse.ts";
import { archetypeFor, computeStats, isValidSlug, lagDeltas, longestStreak, makeSlug, slugify, steadyShare, storyIsPresetUnmodified, strongestQuarterNote, strongestQuarters, turningPoint } from "../src/lib/stats.ts";
import { whoLine } from "../src/lib/labels.ts";
import { collectNumbers, extractNumbers, isGrounded, validateNarrativeNumbers } from "../src/lib/validate.ts";
import { buildFacts, deterministicNarrative, standingCaption, validateAiNarrative } from "../src/lib/narrative.ts";
import type { MonthEntry, Standing } from "../src/lib/types.ts";
import { formatMs, latencyLabel } from "../src/lib/latency.ts";
import { readFileSync } from "node:fs";

const months = (vals: number[]): MonthEntry[] => vals.map((value) => ({ value, milestone: "" }));
const STAND: Standing = { steadiness: 60, steadinessPercentile: 50, steadinessRank: 2, finishShare: 55, finishPercentile: 75, finishRank: 2, streakRank: 2, poolSize: 4 };

describe("presets", () => {
  it("ships exactly the 3 fictional presets", () => expect(PRESET_IDS).toEqual(["indie-maker", "bookstore", "runner"]));
  it.each(PRESET_IDS)("%s has 12 months, a unit and a seed slug", (id) => {
    const p = PRESETS[id];
    expect(p.months).toHaveLength(12);
    expect(p.months.every((m) => m.value > 0 && m.milestone.length > 0)).toBe(true);
    expect(p.unit.length).toBeGreaterThan(0);
    expect(isValidSlug(p.seedSlug)).toBe(true);
  });
  it("uses the agreed personas and units", () => {
    expect([PRESETS["indie-maker"].alias, PRESETS["indie-maker"].unit]).toEqual(["Mina Chen", "releases"]);
    expect([PRESETS.bookstore.alias, PRESETS.bookstore.unit]).toEqual(["Cedar & Page Books", "books sold"]);
    expect([PRESETS.runner.alias, PRESETS.runner.unit]).toEqual(["Devon Brooks", "miles"]);
  });
  it("getPreset rejects unknown and prototype keys", () => {
    expect(getPreset("runner")?.alias).toBe("Devon Brooks");
    expect(getPreset("nope")).toBeNull();
    expect(getPreset("__proto__")).toBeNull();
  });
  it("presetStory returns a detached copy", () => {
    const s = presetStory("runner");
    s.months[0].value = 1;
    expect(PRESETS.runner.months[0].value).toBe(96);
    expect(Object.keys(s).sort()).toEqual(["alias", "category", "months", "presetId", "title", "unit"]);
  });
  it("milestones mention the brief's key moments", () => {
    const all = PRESET_IDS.flatMap((id) => PRESETS[id].months.map((m) => m.milestone)).join(" | ");
    for (const k of ["v1 launch", "Show HN surge", "$1k MRR", "Indie Bookstore Day", "Autumn author series", "Holiday rush", "Base-building winter", "Summer heat block", "Sub-3:30 October marathon PR"]) expect(all).toContain(k);
  });
});

describe("months", () => {
  it.each([["Jan", 1], ["january", 1], ["Sept", 9], ["sep.", 9], ["12", 12], ["03", 3], ["Dec", 12]])("monthFromToken(%s) = %i", (t, m) => expect(monthFromToken(t as string)).toBe(m));
  it.each(["13", "0", "Ja", "hello", "42"])("monthFromToken(%s) is null", (t) => expect(monthFromToken(t)).toBeNull());
  it("names and formats", () => {
    expect(monthName(10)).toBe("October");
    expect(monthName(null)).toBe("—");
    expect(MONTHS).toHaveLength(12);
    expect(formatNum(19635)).toBe("19,635");
    expect(formatNum(4.75)).toBe("4.8");
  });
});

describe("custom CSV / text parser", () => {
  it("parses the documented 'Jan, 42, Launched v1' format", () => {
    const r = parseCustomText("Jan, 42, Launched v1\nFeb, 38, Beta\nMar, 51");
    expect(r.errors).toEqual([]);
    expect(r.filled).toBe(3);
    expect(r.months[0]).toEqual({ value: 42, milestone: "Launched v1" });
    expect(r.months[2]).toEqual({ value: 51, milestone: "" });
    expect(r.months[3]).toEqual({ value: 0, milestone: "" });
  });
  it("accepts tabs, semicolons, pipes and space-separated lines", () => {
    const r = parseCustomText("Jan\t10\tA\nFeb; 20; B\nMar | 30 | C\nApril 40 Spring cleaning");
    expect(r.months.slice(0, 4)).toEqual([{ value: 10, milestone: "A" }, { value: 20, milestone: "B" }, { value: 30, milestone: "C" }, { value: 40, milestone: "Spring cleaning" }]);
  });
  it("lone numbers fill the next month in order", () => {
    const r = parseCustomText("5\n6\n7");
    expect(r.months.slice(0, 4).map((m) => m.value)).toEqual([5, 6, 7, 0]);
  });
  it("numeric month first column works and decimals are kept", () => {
    const r = parseCustomText("4, 60.5, mid-spring");
    expect(r.months[3]).toEqual({ value: 60.5, milestone: "mid-spring" });
  });
  it("skips a header row and keeps commas inside milestones", () => {
    const r = parseCustomText("month,value,milestone\nJun, 9, Shipped, finally");
    expect(r.months[5]).toEqual({ value: 9, milestone: "Shipped, finally" });
    expect(r.errors).toEqual([]);
  });
  it("reports negative, non-numeric and unreadable lines", () => {
    const r = parseCustomText("Jan, -4\nFeb, lots\n???");
    expect(r.filled).toBe(0);
    expect(r.errors).toHaveLength(3);
    expect(r.errors[0]).toMatch(/negative/);
    expect(r.errors[1]).toMatch(/number/);
  });
  it("warns on duplicates and lets the last line win", () => {
    const r = parseCustomText("Jan, 1\nJan, 2");
    expect(r.months[0].value).toBe(2);
    expect(r.errors[0]).toMatch(/twice/);
  });
  it("stops past December", () => {
    const r = parseCustomText("Dec, 5\n6");
    expect(r.months[11].value).toBe(5);
    expect(r.errors[0]).toMatch(/more than 12/);
  });
  it("round-trips with monthsToText", () => {
    const text = monthsToText(PRESETS.bookstore.months);
    expect(parseCustomText(text).months).toEqual(PRESETS.bookstore.months);
  });
  it("sanitizes milestone text (control chars, brackets, length)", () => {
    const r = parseCustomText("Jan, 3, <script>alert(1)<\/script>" + "x".repeat(200));
    expect(r.months[0].milestone).not.toMatch(/[<>]/);
    expect(r.months[0].milestone.length).toBeLessThanOrEqual(80);
  });
  it("parseValue / sanitizeText edge cases", () => {
    expect(parseValue("$12")).toBe(12);
    expect(parseValue("1e5")).toBeNull();
    expect(parseValue("")).toBeNull();
    expect(sanitizeText("  a \u0007 b  ", 10)).toBe("a b");
    expect(sanitizeText(42, 10)).toBe("");
  });
});

describe("normalizeStoryInput", () => {
  const base = { presetId: "custom", title: "T", alias: "A", category: "", unit: "", months: months([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) };
  it("accepts a valid story and fills defaults", () => {
    const r = normalizeStoryInput(base);
    expect(r.ok && r.story.unit).toBe("wins");
    expect(r.ok && r.story.category).toBe("Personal");
  });
  it.each([
    [{ ...base, title: "" }, /title/],
    [{ ...base, alias: "   " }, /alias/],
    [{ ...base, months: months([1, 2]) }, /12/],
    [{ ...base, months: months(new Array(12).fill(0)) }, /above zero/],
    [{ ...base, months: [...months(new Array(11).fill(1)), { value: -1, milestone: "" }] }, /month 12/],
    [null, /object/],
  ])("rejects invalid input %#", (input, re) => {
    const r = normalizeStoryInput(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(re);
  });
  it("coerces unknown presetId to custom and numeric strings to numbers", () => {
    const r = normalizeStoryInput({ ...base, presetId: "hacker", months: base.months.map((m) => ({ ...m, value: String(m.value) })) });
    expect(r.ok && r.story.presetId).toBe("custom");
    expect(r.ok && r.story.months[11].value).toBe(12);
  });
});

describe("streak, turning point, stats", () => {
  it("longest streak ignores zero months", () => {
    expect(longestStreak([1, 1, 0, 1, 1, 1, 0, 0, 1, 0, 0, 0])).toEqual({ length: 3, start: 4, end: 6 });
    expect(longestStreak(new Array(12).fill(0))).toEqual({ length: 0, start: null, end: null });
    expect(longestStreak(new Array(12).fill(2)).length).toBe(12);
  });
  it("lag deltas match LAG() semantics (first month null)", () => {
    const l = lagDeltas([5, 7, 4]);
    expect(l).toEqual([{ month: 1, value: 5, delta: null }, { month: 2, value: 7, delta: 2 }, { month: 3, value: 4, delta: -3 }]);
  });
  it("turning point is the biggest positive jump, first wins ties, null if never up", () => {
    expect(turningPoint(lagDeltas([1, 5, 2, 6, 1]))).toEqual({ month: 2, delta: 4 });
    expect(turningPoint(lagDeltas([9, 8, 7]))).toBeNull();
  });
  it("computes the indie-maker year", () => {
    const s = computeStats(PRESETS["indie-maker"].months);
    expect(s).toMatchObject({ total: 57, activeMonths: 12, peakMonth: 10, peakValue: 8, longestStreak: 12, turningPointMonth: 5, turningPointDelta: 3 });
    expect(s.quarters).toEqual([10, 17, 13, 17]);
  });
  it("computes the bookstore year (Q4 heavy)", () => {
    const s = computeStats(PRESETS.bookstore.months);
    expect(s.total).toBe(20585);
    expect(s.peakMonth).toBe(12);
    expect(s.turningPointMonth).toBe(12);
    expect(s.turningPointDelta).toBe(730);
    expect(s.quarterShares.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 0);
  });
  it("computes the runner year", () => {
    const s = computeStats(PRESETS.runner.months);
    expect(s).toMatchObject({ total: 1518, peakMonth: 8, peakValue: 182, longestStreak: 12, turningPointMonth: 3, turningPointDelta: 24 });
  });
  it("handles a sparse year", () => {
    const s = computeStats(months([0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    expect(s).toMatchObject({ total: 3, activeMonths: 1, peakMonth: 3, longestStreak: 1, turningPointMonth: 3, turningPointDelta: 3 });
  });
  it("archetypes differ across the 3 presets", () => {
    const a = PRESET_IDS.map((id) => archetypeFor(computeStats(PRESETS[id].months)).title);
    expect(a).toEqual(["The Metronome", "The Closer", "The Summer Surge"]);
    expect(archetypeFor(computeStats(months([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 100]))).title).toBe("The Breakout");
    expect(archetypeFor(computeStats(months([9, 9, 9, 1, 1, 1, 1, 1, 1, 0, 1, 1]))).title).toBe("The Fast Starter");
  });
  it("detects untouched presets", () => {
    expect(storyIsPresetUnmodified(presetStory("runner"), PRESETS.runner)).toBe(true);
    const s = presetStory("runner");
    s.months[3].value = 1;
    expect(storyIsPresetUnmodified(s, PRESETS.runner)).toBe(false);
  });
});

describe("slugs", () => {
  it.each([["Cedar & Page Books", "cedar-and-page-books"], ["  Ünïcödé  Runner!! ", "unicode-runner"], ["", "yearmark"], ["---", "yearmark"]])("slugify(%s)", (a, b) => expect(slugify(a)).toBe(b));
  it("makeSlug appends the year and a random suffix", () => {
    expect(makeSlug("Mina Chen", () => "ab12")).toBe("mina-chen-2026-ab12");
    expect(makeSlug("Run 2026", () => "zz00")).toBe("run-2026-zz00");
    expect(isValidSlug(makeSlug("x".repeat(200)))).toBe(true);
  });
  it("random suffixes are url-safe and vary", () => {
    const set = new Set(Array.from({ length: 50 }, () => makeSlug("a")));
    expect(set.size).toBeGreaterThan(45);
    for (const s of set) expect(s).toMatch(/^a-2026-[a-z0-9]{4}$/);
  });
  it("isValidSlug rejects traversal and junk", () => {
    for (const bad of ["../etc", "A-B", "-a", "a-", "", "a b", "x".repeat(70), 7]) expect(isValidSlug(bad)).toBe(false);
    expect(isValidSlug("devon-miles-2026")).toBe(true);
  });
});

describe("invented-number validator", () => {
  const facts = buildFacts(presetStory("bookstore"), computeStats(PRESETS.bookstore.months));
  it("extracts numbers with thousands separators and decimals", () => {
    expect(extractNumbers("sold 2,940 books, up 14.3% vs 1,180")).toEqual([2940, 14.3, 1180]);
  });
  it("collects numbers from nested facts and milestone strings", () => {
    const set = collectNumbers({ a: 1, b: ["x 3:30 y", { c: 20585 }] });
    expect([...set].sort((x, y) => x - y)).toEqual([1, 3, 30, 20585]);
  });
  it("accepts copy that only uses grounded numbers", () => {
    expect(validateNarrativeNumbers(["Cedar & Page sold 20,585 books sold in 2026, peaking at 2,940 in December; Q4 carried the year."], facts)).toEqual({ ok: true, invented: [] });
  });
  it("rejects invented numbers", () => {
    const r = validateNarrativeNumbers(["Sales grew 312% to 25,000 books."], facts);
    expect(r.ok).toBe(false);
    expect(r.invented).toEqual([312, 25000]);
  });
  it("allows readable rounding of grounded decimals but not new values", () => {
    const allowed = new Set([4.75]);
    expect(isGrounded(4.8, allowed)).toBe(true);
    expect(isGrounded(5, allowed)).toBe(true);
    expect(isGrounded(6, allowed)).toBe(false);
  });
  it("ignores the year and quarter labels", () => {
    expect(validateNarrativeNumbers(["In 2026, Q1 through Q4 told one story."], { x: 0 }).ok).toBe(true);
  });
  it("validateAiNarrative checks shape and numbers", () => {
    const good = { headline: "A Closer's Year", captions: ["20,585 books sold over 12 active months.", "December peaked at 2,940.", "A 12-month streak with a +730 December jump.", "Holiday rush sealed it."], archetypeTitle: "The Closer", archetypeTagline: "Saved the best for last." };
    expect(validateAiNarrative(good, facts).ok).toBe(true);
    expect(validateAiNarrative({ ...good, captions: good.captions.slice(0, 3) }, facts)).toMatchObject({ ok: false });
    expect(validateAiNarrative({ ...good, headline: "Up 999 percent" }, facts)).toEqual({ ok: false, reason: "invented number 999" });
    expect(validateAiNarrative("nope", facts).ok).toBe(false);
  });
});

describe("deterministic narrative", () => {
  it("is fully grounded by the validator", () => {
    for (const id of PRESET_IDS) {
      const story = presetStory(id);
      const stats = computeStats(story.months);
      const n = deterministicNarrative(story, stats, STAND);
      expect(n.captions).toHaveLength(5);
      expect(n.source).toBe("deterministic");
      const facts = { ...buildFacts(story, stats), standing: STAND };
      expect(validateNarrativeNumbers([n.headline, ...n.captions], facts)).toEqual({ ok: true, invented: [] });
    }
  });
  it("standing caption covers the empty-archive case", () => {
    const s = presetStory("runner");
    expect(standingCaption(s, { ...STAND, poolSize: 1 })).toMatch(/first story/);
    expect(standingCaption(s, STAND)).toContain("average month ran at 60% of the peak month (steadiness #2 of 4 stories in the 2026 archive), 55% of the year landed Jul–Dec (finish strength #2) and the longest streak holds tier #2.");
    expect(standingCaption(s, STAND)).not.toMatch(/out-totaled/);
  });
});

describe("cache-hit latency label", () => {
  it("formats sub-millisecond, single-digit and larger values", () => {
    expect([formatMs(0.4), formatMs(3.26), formatMs(8), formatMs(114.6), formatMs(2007)]).toEqual(["<1", "3.3", "8", "115", "2007"]);
  });
  it("shows cached vs original on a hit, one number on a fresh call, nothing on fallback", () => {
    const base = { latencyMs: 2007, cacheLatencyMs: null, originalLatencyMs: null } as const;
    expect(latencyLabel({ ...base, outcome: "cache-hit", cacheLatencyMs: 8, originalLatencyMs: 2007 })).toBe("cached 8 ms · originally 2007 ms");
    expect(latencyLabel({ ...base, outcome: "cache-hit", cacheLatencyMs: 0.3, originalLatencyMs: 2007 })).toBe("cached <1 ms · originally 2007 ms");
    expect(latencyLabel({ ...base, outcome: "cache-hit", cacheLatencyMs: null, originalLatencyMs: null })).toBe("originally 2007 ms");
    expect(latencyLabel({ ...base, outcome: "fresh" })).toBe("2007 ms");
    expect(latencyLabel({ ...base, outcome: "fallback" })).toBe("");
  });
});

describe("Netlify badge clearance", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  it("reserves >= 96px above the bottom-right 192x64 badge for the deck nav, sticky hood and page", () => {
    expect(css).toMatch(/--badge-clear: 96px/);
    expect(css).toMatch(/max-width: 1100px\) \{[^@]*\.deck-nav \{ position: sticky; bottom: var\(--badge-clear\)/);
    expect(css).toMatch(/\.side-col \{[^}]*max-height: calc\(100vh - 140px - var\(--badge-clear\)\)/);
    expect(css).toMatch(/\.shell \{[^}]*padding: 22px 24px calc\(var\(--badge-clear\) \+ 32px\)/);
  });
});

describe("quarter ties and unit-free steadiness", () => {
  it("strongestQuarters returns every tied quarter (1-based) and nothing when the year is empty", () => {
    expect(strongestQuarters([10, 17, 9, 17])).toEqual([2, 4]);
    expect(strongestQuarters([1, 2, 3, 9])).toEqual([4]);
    expect(strongestQuarters([5, 5, 5, 5])).toEqual([1, 2, 3, 4]);
    expect(strongestQuarters([0, 0, 0, 0])).toEqual([]);
  });
  it("strongestQuarterNote is honest on ties", () => {
    const mina = computeStats(presetStory("indie-maker").months);
    expect(strongestQuarterNote(mina)).toBe("Q2 and Q4 tied as the strongest quarters");
    expect(strongestQuarterNote(computeStats(presetStory("bookstore").months))).toBe("Q4 was the strongest quarter");
    expect(strongestQuarterNote({ quarters: [5, 5, 9, 9] })).toBe("Q3 and Q4 tied as the strongest quarters");
    expect(strongestQuarterNote({ quarters: [9, 9, 9, 2] })).toBe("Q1, Q2 and Q3 tied as the strongest quarters");
    expect(strongestQuarterNote({ quarters: [0, 0, 0, 0] })).toBe("No quarter has led the year yet");
  });
  it("deterministic copy names the tie, and the legacy wording stays available for the frozen seed", () => {
    const story = presetStory("indie-maker");
    const stats = computeStats(story.months);
    const n = deterministicNarrative(story, stats, STAND);
    expect(n.captions[1]).toBe("October peaked at 8 releases, and Q2 and Q4 tied as the strongest quarters at 29.8% of the year each.");
    expect(deterministicNarrative(story, stats, STAND, { legacyQuarterCopy: true }).captions[1]).toBe("October peaked at 8 releases, and Q2 carried 29.8% of the year.");
    const book = deterministicNarrative(presetStory("bookstore"), computeStats(presetStory("bookstore").months), STAND);
    expect(book.captions[1]).toMatch(/and Q4 carried \d+(\.\d)?% of the year\.$/);
  });
  it("steadyShare divides the average month by the peak month (unit-free, never by another story's total)", () => {
    expect(steadyShare([5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5])).toBe(1);
    expect(steadyShare([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 12])).toBeCloseTo(1 / 12, 10);
    expect(steadyShare(Array(12).fill(0))).toBe(0);
    for (const id of PRESET_IDS) expect(steadyShare(presetStory(id).months.map((m) => m.value))).toBeGreaterThan(0.3);
  });
  it("whoLine collapses a title that only repeats the alias", () => {
    expect(whoLine("Cedar & Page Books", "Cedar & Page Books · 2026")).toBe("Cedar & Page Books · 2026");
    expect(whoLine("Mina Chen", "Solo Dev Shipping 2026")).toBe("Mina Chen — Solo Dev Shipping 2026");
  });
});
