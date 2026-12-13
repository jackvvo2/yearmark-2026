/**
 * Runs the real migrations and every store query against an in-process
 * Postgres (PGlite), drives the HTTP handlers end-to-end, and checks the
 * local-preview store answers the same contract.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { Q } from "../src/server/db.ts";
import { MemStore, PgStore, seededMemStore, type Store } from "../src/server/store.ts";
import { buildSeedRecords, seedSql } from "../src/server/seed.ts";
import { handleAnalyze, handleArchive, handleHealth, handleNarrate, handlePublish, handleStory, PUBLISH_LIMIT_PER_MIN } from "../src/server/handlers.ts";
import { AI_LIMIT_PER_MIN, cacheKey, minuteWindow, type ChatFn } from "../src/server/ai.ts";
import { buildFacts, deterministicNarrative, NARRATE_SYSTEM } from "../src/lib/narrative.ts";
import { computeStats, steadyShare } from "../src/lib/stats.ts";
import { presetStory } from "../src/lib/presets.ts";
import { MIGRATIONS } from "../src/lib/migrations.ts";
import { contentHash, ipHash } from "../src/server/hash.ts";
import type { StoryInput, StoryPayload } from "../src/lib/types.ts";

const DIR = new URL("../netlify/database/migrations/", import.meta.url);
const migrate = async (pg: PGlite) => { for (const f of MIGRATIONS) await pg.exec(readFileSync(new URL(f, DIR), "utf8")); };
const qFor = (pg: PGlite) => new Q(async (strings, values) => {
  const text = strings.reduce((a, s, i) => a + s + (i < values.length ? "$" + (i + 1) : ""), "");
  return (await pg.query<Record<string, unknown>>(text, values as unknown[])).rows;
});

let pg: PGlite;
const pgStore = () => new PgStore(qFor(pg));
const post = (url: string, body: unknown) => new Request("http://x" + url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const get = (url: string) => new Request("http://x" + url);
const custom = (alias: string, vals: number[]): StoryInput => ({ presetId: "custom", title: alias + " 2026", alias, category: "Test", unit: "wins", months: vals.map((value, i) => ({ value, milestone: i === 0 ? "kickoff" : "" })) });

/** Not a key: a placeholder so gatewayStatus().canCall is true while the chat function is mocked. */
const FAKE = "test-placeholder";
const enableFakeGateway = () => { process.env.OPENAI_API_KEY = FAKE; };
const AI_ENV = ["OPENAI_API_KEY", "OPENAI_BASE_URL", "NETLIFY_AI_GATEWAY_KEY", "NETLIFY_AI_GATEWAY_URL"];
const keepEnv = { ...process.env };
afterEach(() => { for (const k of AI_ENV) { if (keepEnv[k] === undefined) delete process.env[k]; else process.env[k] = keepEnv[k]; } });

beforeAll(async () => {
  for (const k of AI_ENV) delete process.env[k];
  pg = new PGlite();
  await migrate(pg);
});

describe("migrations + seed", () => {
  it("migration files on disk match the MIGRATIONS list", () => {
    expect(readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort()).toEqual(MIGRATIONS);
  });
  it("creates exactly the 4 tables", async () => {
    const r = await pg.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1");
    expect(r.rows.map((x) => x.table_name)).toEqual(["ai_cache", "rate_limits", "yearmark_months", "yearmarks"]);
  });
  it("seeds the 3 community stories with 36 months", async () => {
    const r = await pg.query<{ slug: string; is_seed: boolean }>("SELECT slug, is_seed FROM yearmarks ORDER BY created_at");
    expect(r.rows.map((x) => x.slug)).toEqual(["mina-2026", "cedar-page-2026", "devon-miles-2026"]);
    expect(r.rows.every((x) => x.is_seed)).toBe(true);
    expect((await pg.query<{ c: number }>("SELECT COUNT(*)::int c FROM yearmark_months")).rows[0].c).toBe(36);
  });
  it("re-running every migration is a no-op (idempotent seed)", async () => {
    await migrate(pg);
    await migrate(pg);
    expect((await pg.query<{ c: number }>("SELECT COUNT(*)::int c FROM yearmarks")).rows[0].c).toBe(3);
    expect((await pg.query<{ c: number }>("SELECT COUNT(*)::int c FROM yearmark_months")).rows[0].c).toBe(36);
  });
  it("0002_seed_community.sql is in sync with the presets generator", async () => {
    expect(readFileSync(new URL("0002_seed_community.sql", DIR), "utf8")).toBe(seedSql(await buildSeedRecords()));
  });
  it("seeded stats equal the app's own math", async () => {
    const r = await pg.query<Record<string, unknown>>("SELECT total_value, longest_streak, peak_month, turning_point_month FROM yearmarks WHERE slug = 'cedar-page-2026'");
    const s = computeStats(presetStory("bookstore").months);
    expect(Number(r.rows[0].total_value)).toBe(s.total);
    expect([r.rows[0].longest_streak, r.rows[0].peak_month, r.rows[0].turning_point_month]).toEqual([s.longestStreak, s.peakMonth, s.turningPointMonth]);
  });
  it("cascades month rows when a story is deleted and enforces constraints", async () => {
    const tmp = new PGlite();
    await migrate(tmp);
    await tmp.query("DELETE FROM yearmarks WHERE slug = 'mina-2026'");
    expect((await tmp.query<{ c: number }>("SELECT COUNT(*)::int c FROM yearmark_months")).rows[0].c).toBe(24);
    await expect(tmp.query("INSERT INTO yearmark_months (yearmark_id, month_num, value) SELECT id, 13, 1 FROM yearmarks LIMIT 1")).rejects.toThrow();
    await expect(tmp.query("INSERT INTO ai_cache (cache_key, model, response_json) VALUES ('short', 'm', '{}')")).rejects.toThrow();
  });
});

describe("Postgres analytics (window functions)", () => {
  it("LAG() turning point over a draft story matches the JS math", async () => {
    const s = pgStore();
    const lag = await s.lagDraft([1, 5, 2, 6, 1, 0, 0, 0, 0, 0, 0, 9]);
    expect(lag.map((p) => p.delta)).toEqual([null, 4, -3, 4, -5, -1, 0, 0, 0, 0, 0, 9]);
    expect(s.logs[0].sql).toContain("LAG(value) OVER (PARTITION BY yearmark_id ORDER BY month_num)");
  });
  it("PERCENT_RANK() + DENSE_RANK() across the archive", async () => {
    const s = pgStore();
    const top = await s.standing(1, 12, 0.9, "");
    expect(top).toEqual({ steadiness: 100, steadinessPercentile: 100, steadinessRank: 1, finishShare: 90, finishPercentile: 100, finishRank: 1, streakRank: 1, poolSize: 4 });
    const bottom = await s.standing(0.01, 3, 0.1, "");
    expect(bottom).toEqual({ steadiness: 1, steadinessPercentile: 0, steadinessRank: 4, finishShare: 10, finishPercentile: 0, finishRank: 4, streakRank: 2, poolSize: 4 });
    expect(s.logs[0].sql).toContain("PERCENT_RANK() OVER (ORDER BY steadiness)");
    expect(s.logs[0].sql).not.toContain("ORDER BY total_value");
    expect(s.logs[0].sql).toContain("DENSE_RANK() OVER (ORDER BY longest_streak DESC)");
  });
  it("an untouched preset ranks as its seeded story (no double counting)", async () => {
    const book = presetStory("bookstore");
    const st = await pgStore().standing(steadyShare(book.months.map((m) => m.value)), 12, 11790 / 20585, "cedar-page-2026");
    expect(st).toMatchObject({ poolSize: 3, steadiness: 58 });
  });
  it("finish-strength PERCENT_RANK() is unit-free (Jul–Dec share)", async () => {
    const runner = await pgStore().standing(1518, 12, 779 / 1518, "devon-miles-2026");
    const book = await pgStore().standing(20585, 12, 11790 / 20585, "cedar-page-2026");
    expect([runner.finishPercentile, book.finishPercentile]).toEqual([0, 100]);
  });
  it("community seasonality GROUP BY month_num", async () => {
    const season = await pgStore().seasonality();
    expect(season).toHaveLength(12);
    expect(season[0].stories).toBe(3);
    expect(season.reduce((a, p) => a + p.avgSharePct, 0)).toBeCloseTo(100, 0);
  });
  it("live row counts", async () => {
    expect(await pgStore().counts()).toMatchObject({ yearmarks: 3, yearmark_months: 36 });
  });
  it("stored story LAG() reload", async () => {
    const st = await pgStore().findStory("devon-miles-2026");
    expect(st?.story.alias).toBe("Devon Brooks");
    expect(st?.story.months).toEqual(presetStory("runner").months);
    expect(st?.lag[2]).toEqual({ month: 3, value: 128, delta: 24 });
    expect(await pgStore().findStory("missing-2026")).toBeNull();
  });
});

describe("local-preview store parity", () => {
  it("answers the same contract as Postgres for the seeded archive", async () => {
    const mem = await seededMemStore(await buildSeedRecords());
    const pgs = pgStore();
    const fresh = new PGlite();
    await migrate(fresh);
    const clean = new PgStore(qFor(fresh));
    expect(await mem.counts()).toEqual(await clean.counts());
    expect(await mem.seasonality()).toEqual(await clean.seasonality());
    expect(await mem.standing(1500, 12, 0.5, "")).toEqual(await clean.standing(1500, 12, 0.5, ""));
    expect(await mem.lagDraft([3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8])).toEqual(await pgs.lagDraft([3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8]));
    expect((await mem.archive(10)).items.map((i) => i.slug)).toEqual((await clean.archive(10)).items.map((i) => i.slug));
    expect((await mem.findStory("mina-2026"))?.lag).toEqual((await clean.findStory("mina-2026"))?.lag);
  });
  it("logs the same SQL text, labelled with mode local-preview", async () => {
    const mem = new MemStore();
    await mem.lagDraft([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const p = pgStore();
    await p.lagDraft([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(mem.mode).toBe("local-preview");
    expect(mem.logs[0].sql).toBe(p.logs[0].sql);
  });
  it("sessions share data but not query logs", async () => {
    const a = await seededMemStore(await buildSeedRecords());
    const b = a.session();
    await b.counts();
    expect(a.logs).toHaveLength(0);
    expect(b.logs).toHaveLength(1);
    expect(b.data).toBe(a.data);
  });
});

describe("POST /api/analyze", () => {
  it("analyzes a preset with real SQL and a deterministic draft", async () => {
    const res = await handleAnalyze(post("/api/analyze", { presetId: "runner" }), "1.1.1.1", { store: pgStore() });
    expect(res.status).toBe(200);
    const p = (await res.json()) as StoryPayload;
    expect(p.stats.total).toBe(1518);
    expect(p.standing.poolSize).toBe(3);
    expect(p.lag).toHaveLength(12);
    expect(p.seasonality).toHaveLength(12);
    expect(p.narrative.captions).toHaveLength(5);
    expect(p.hood.mode).toBe("postgres");
    expect(p.hood.queries.map((q) => q.label)).toEqual(expect.arrayContaining(["Turning point · LAG() over this story", "Community standing · PERCENT_RANK() + DENSE_RANK()", "Community seasonality · GROUP BY month_num", "Live row counts"]));
    expect(p.slug).toBeNull();
  });
  it("analyzes a custom story", async () => {
    const res = await handleAnalyze(post("/api/analyze", { story: custom("Zed", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) }), "ip", { store: pgStore() });
    const p = (await res.json()) as StoryPayload;
    expect(p.stats.total).toBe(78);
    expect(p.standing.poolSize).toBe(4);
    expect(p.stats.turningPointMonth).toBe(2);
  });
  it.each([
    [post("/api/analyze", { presetId: "nope" }), 404],
    [post("/api/analyze", { story: { title: "x" } }), 422],
    [new Request("http://x/api/analyze", { method: "POST", body: "not json" }), 400],
    [new Request("http://x/api/analyze", { method: "POST", body: "x".repeat(20_000) }), 413],
    [get("/api/analyze"), 405],
  ])("rejects bad requests %#", async (req, status) => {
    expect((await handleAnalyze(req, "ip", { store: pgStore() })).status).toBe(status);
  });
});

describe("POST /api/narrate + AI Gateway", () => {
  const story = custom("Nora", [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24]);
  const good = (stats = computeStats(story.months)) => JSON.stringify({
    headline: "Nora's climbing 2026", captions: ["Nora logged " + stats.total + " wins across 12 active months.", "December peaked at 24 wins; Q4 led.", "A 12-month streak; every month grew by 2.", "Steady growth fits the shape."],
    archetypeTitle: "The Closer", archetypeTagline: "Saved the best chapter for last.",
  });
  it("falls back to deterministic copy when the gateway is not injected (never cached)", async () => {
    const s = pgStore();
    const before = (await s.counts()).ai_cache;
    const body = await (await handleNarrate(post("/api/narrate", { story }), "ip", { store: s })).json();
    expect(body.narrative.source).toBe("deterministic");
    expect(body.hood.ai.outcome).toBe("fallback");
    expect(body.hood.ai.detail).toMatch(/injected after the first Netlify deploy/);
    expect(body.hood.ai.detail).not.toMatch(/skipped/i);
    expect((await pgStore().counts()).ai_cache).toBe(before);
  });
  it("fresh AI call is validated, cached in ai_cache, then served as a cache hit", async () => {
    enableFakeGateway();
    let calls = 0;
    const chat: ChatFn = async () => { calls++; return { text: good(), model: "gpt-5.4-nano", latencyMs: 420 }; };
    const first = await (await handleNarrate(post("/api/narrate", { story }), "2.2.2.2", { store: pgStore(), chat })).json();
    expect(first.narrative).toMatchObject({ source: "ai-gateway", validated: true, model: "gpt-5.4-nano", cacheHit: false });
    expect(first.hood.ai).toMatchObject({ outcome: "fresh", latencyMs: 420 });
    expect(first.narrative.captions[3]).toMatch(/stories in the 2026 archive/);
    delete process.env.OPENAI_API_KEY;
    const second = await (await handleNarrate(post("/api/narrate", { story }), "2.2.2.2", { store: pgStore(), chat })).json();
    expect(second.narrative).toMatchObject({ source: "ai-cache", cacheHit: true });
    expect(second.hood.ai.outcome).toBe("cache-hit");
    expect(calls).toBe(1);
    const key = await cacheKey(NARRATE_SYSTEM, buildFacts(story, computeStats(story.months)));
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect((await pg.query("SELECT 1 FROM ai_cache WHERE cache_key = $1", [key])).rows).toHaveLength(1);
  });
  it("rejects an AI draft with an invented number and does not cache it", async () => {
    enableFakeGateway();
    const st = custom("Ivo", [1, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144]);
    const chat: ChatFn = async () => ({ text: JSON.stringify({ headline: "Ivo grew 9000%", captions: ["a b c d e f g h", "a b c d e f g h", "a b c d e f g h", "a b c d e f g h"], archetypeTitle: "The Closer", archetypeTagline: "Big finish here." }), model: "gpt-5.4-nano", latencyMs: 300 });
    const body = await (await handleNarrate(post("/api/narrate", { story: st }), "3.3.3.3", { store: pgStore(), chat })).json();
    expect(body.narrative.source).toBe("deterministic");
    expect(body.hood.ai.detail).toMatch(/invented number 9000/);
    const key = await cacheKey(NARRATE_SYSTEM, buildFacts(st, computeStats(st.months)));
    expect((await pg.query("SELECT 1 FROM ai_cache WHERE cache_key = $1", [key])).rows).toHaveLength(0);
  });
  it("handles invalid JSON and gateway errors gracefully", async () => {
    enableFakeGateway();
    const a = await (await handleNarrate(post("/api/narrate", { story: custom("J1", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13]) }), "4.4.4.4", { store: pgStore(), chat: async () => ({ text: "{oops", model: "m", latencyMs: 1 }) })).json();
    expect(a.hood.ai.detail).toMatch(/not valid JSON/);
    const b = await (await handleNarrate(post("/api/narrate", { story: custom("J2", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14]) }), "4.4.4.4", { store: pgStore(), chat: async () => { throw new Error("502 upstream"); } })).json();
    expect(b.hood.ai.detail).toMatch(/AI Gateway error: 502 upstream/);
    expect(b.narrative.source).toBe("deterministic");
  });
  it("rate-limits fresh AI calls per IP per minute", async () => {
    enableFakeGateway();
    const mem = await seededMemStore(await buildSeedRecords());
    const chat: ChatFn = async () => ({ text: "{}", model: "m", latencyMs: 1 });
    const details: string[] = [];
    for (let i = 0; i <= AI_LIMIT_PER_MIN; i++) {
      const b = await (await handleNarrate(post("/api/narrate", { story: custom("R" + i, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 + i]) }), "5.5.5.5", { store: mem.session(), chat })).json();
      details.push(b.hood.ai.detail);
    }
    expect(details.slice(0, AI_LIMIT_PER_MIN).every((d) => !/limit/.test(d))).toBe(true);
    expect(details[AI_LIMIT_PER_MIN]).toMatch(/limit of 6/);
  });
});

describe("rate_limits table", () => {
  it("counts hits per ip_hash + window_key in Postgres", async () => {
    const s = pgStore();
    const h = await ipHash("9.9.9.9");
    expect(h).toMatch(/^[0-9a-f]{32}$/);
    const w = minuteWindow("test", 0);
    expect(w).toBe("test:0");
    expect([await s.rateHit(h, w), await s.rateHit(h, w), await s.rateHit(h, w)]).toEqual([1, 2, 3]);
    expect(await s.rateHit(h, "test:1")).toBe(1);
    expect(minuteWindow("ai", 125_000)).toBe("ai:2");
  });
});

describe("POST /api/publish + GET /api/story", () => {
  it("publishes a custom story to a permanent slug and reloads it from Postgres", async () => {
    const story = custom("Lena Park", [3, 0, 4, 6, 6, 7, 2, 0, 5, 9, 8, 12]);
    const res = await handlePublish(post("/api/publish", { story }), "6.6.6.6", { store: pgStore() });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.slug).toMatch(/^lena-park-2026-[a-z0-9]{4}$/);
    expect(body.url).toBe("/s/" + body.slug);
    expect(body.payload.slug).toBe(body.slug);
    const again = (await (await handleStory(get("/api/story?slug=" + body.slug), { store: pgStore() })).json()) as StoryPayload;
    expect(again.story).toEqual(story);
    expect(again.stats.total).toBe(62);
    expect(again.standing.poolSize).toBeGreaterThanOrEqual(4);
    expect(again.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(again.hood.queries.map((q) => q.label)).toContain("Months + LAG() turning point");
  });
  it("publishing the same story twice reuses the permalink (content hash)", async () => {
    const story = custom("Echo", [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2]);
    const a = await (await handlePublish(post("/api/publish", { story }), "7.7.7.7", { store: pgStore() })).json();
    const resB = await handlePublish(post("/api/publish", { story }), "7.7.7.8", { store: pgStore() });
    expect(resB.status).toBe(200);
    const b = await resB.json();
    expect(b.slug).toBe(a.slug);
    expect(b.created).toBe(false);
    expect((await pg.query<{ c: number }>("SELECT COUNT(*)::int c FROM yearmarks WHERE content_hash = $1", [await contentHash(story)])).rows[0].c).toBe(1);
  });
  it("publishing an untouched preset returns its seeded community permalink", async () => {
    const b = await (await handlePublish(post("/api/publish", { presetId: "bookstore" }), "8.8.8.8", { store: pgStore() })).json();
    expect(b).toMatchObject({ slug: "cedar-page-2026", created: false });
  });
  it("upgrades a stored deterministic narrative once validated AI copy exists", async () => {
    enableFakeGateway();
    const story = custom("Uma", [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 6]);
    const first = await (await handlePublish(post("/api/publish", { story }), "10.0.0.1", { store: pgStore(), chat: async () => { throw new Error("down"); } })).json();
    expect(first.payload.narrative.source).toBe("deterministic");
    const chat: ChatFn = async () => ({ text: JSON.stringify({ headline: "Uma's even year", captions: ["61 wins over 12 active months.", "December peaked at 6.", "A 12-month streak, +1 in December.", "Consistency defines Uma."], archetypeTitle: "The Metronome", archetypeTagline: "Never skipped a beat." }), model: "gpt-5.4-nano", latencyMs: 200 });
    const second = await (await handlePublish(post("/api/publish", { story }), "10.0.0.1", { store: pgStore(), chat })).json();
    expect(second.slug).toBe(first.slug);
    expect(second.payload.narrative).toMatchObject({ source: "ai-gateway", archetypeTitle: "The Metronome", validated: true });
  });
  it("retries with a fresh suffix on a slug collision", async () => {
    const s = pgStore();
    const story = custom("Collide", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 99]);
    const stats = computeStats(story.months);
    const { toPublishRecord } = await import("../src/server/records.ts");
    const { deterministicNarrative } = await import("../src/lib/narrative.ts");
    const rec = toPublishRecord(story, stats, deterministicNarrative(story, stats, { steadiness: 0, steadinessPercentile: 0, steadinessRank: 1, finishShare: 0, finishPercentile: 0, finishRank: 1, streakRank: 1, poolSize: 1 }), "mina-2026", await contentHash(story));
    const r = await s.publish(rec);
    expect(r.created).toBe(true);
    expect(r.slug).not.toBe("mina-2026");
    expect(r.slug).toMatch(/^collide-2026-/);
  });
  it("rate-limits publishing per IP", async () => {
    const mem = await seededMemStore(await buildSeedRecords());
    const statuses: number[] = [];
    for (let i = 0; i <= PUBLISH_LIMIT_PER_MIN; i++) statuses.push((await handlePublish(post("/api/publish", { story: custom("P" + i, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 20 + i]) }), "11.0.0.1", { store: mem.session() })).status);
    expect(statuses.slice(0, PUBLISH_LIMIT_PER_MIN).every((s) => s === 201)).toBe(true);
    expect(statuses[PUBLISH_LIMIT_PER_MIN]).toBe(429);
  });
  it.each([["../../etc/passwd", 400], ["UPPER", 400], ["nobody-2026-zzzz", 404]])("GET /api/story?slug=%s -> %i", async (slug, status) => {
    expect((await handleStory(get("/api/story?slug=" + encodeURIComponent(slug)), { store: pgStore() })).status).toBe(status);
  });
});

describe("GET /api/archive + /api/health", () => {
  it("lists newest first with a total and clamps limit", async () => {
    const body = await (await handleArchive(get("/api/archive?limit=500"), { store: pgStore() })).json();
    expect(body.total).toBeGreaterThanOrEqual(6);
    expect(body.items.length).toBeLessThanOrEqual(50);
    const times = body.items.map((i: { createdAt: string }) => Date.parse(i.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(body.items.at(-1).slug).toBe("mina-2026");
    const one = await (await handleArchive(get("/api/archive?limit=abc"), { store: pgStore() })).json();
    expect(one.items.length).toBeLessThanOrEqual(24);
  });
  it("health reports mode, counts, gateway status and migrations", async () => {
    const h = await (await handleHealth({ store: pgStore() })).json();
    expect(h).toMatchObject({ ok: true, mode: "postgres", migrations: MIGRATIONS });
    expect(h.ai).toMatchObject({ injected: false, canCall: false, model: "gpt-5.4-nano" });
    expect(h.counts.yearmarks).toBeGreaterThanOrEqual(3);
  });
  it("health in local preview says local-preview (no database needed)", async () => {
    const h = await (await handleHealth({ store: await seededMemStore(await buildSeedRecords()) })).json();
    expect(h.mode).toBe("local-preview");
    expect(h.counts).toEqual({ yearmarks: 3, yearmark_months: 36, ai_cache: 0 });
  });
  it("handlers default to the seeded local-preview store without NETLIFY_DB_URL", async () => {
    delete process.env.NETLIFY_DB_URL;
    const p = (await (await handleAnalyze(post("/api/analyze", { presetId: "indie-maker" }), "ip")).json()) as StoryPayload;
    expect(p.hood.mode).toBe("local-preview");
    expect(p.standing.poolSize).toBe(3);
    const a = await (await handleArchive(get("/api/archive"))).json();
    expect(a.items.map((i: { slug: string }) => i.slug)).toEqual(["devon-miles-2026", "cedar-page-2026", "mina-2026"]);
  });
});

describe("store contract", () => {
  it("both stores implement every method", async () => {
    const methods: (keyof Store)[] = ["lagDraft", "standing", "seasonality", "counts", "archive", "findStory", "publish", "upgradeCaptions", "cacheGet", "cachePut", "rateHit"];
    for (const s of [pgStore(), new MemStore()] as Store[]) for (const m of methods) expect(typeof s[m]).toBe("function");
  });
  it("MemStore AI cache round-trips and counts hits", async () => {
    const m = new MemStore();
    expect(await m.cacheGet("k")).toBeNull();
    await m.cachePut("k", "gpt-5.4-nano", { a: 1 }, 12);
    expect(await m.cacheGet("k")).toEqual({ response: { a: 1 }, model: "gpt-5.4-nano", latencyMs: 12 });
    expect(m.data.cache.get("k")?.hits).toBe(1);
  });
});

/** Grounded AI copy for a preset, built from its own deterministic captions so the number validator accepts it. */
function presetAi(presetId: "indie-maker" | "bookstore" | "runner", tag: string): ChatFn {
  const story = presetStory(presetId);
  const stats = computeStats(story.months);
  const det = deterministicNarrative(story, stats, { steadiness: 0, steadinessPercentile: 0, steadinessRank: 1, finishShare: 0, finishPercentile: 0, finishRank: 1, streakRank: 1, poolSize: 1 });
  return async () => ({
    text: JSON.stringify({ headline: det.headline, captions: [det.captions[0], det.captions[1], det.captions[2], det.captions[4]], archetypeTitle: "The " + tag, archetypeTagline: "Written by the gateway, cached for judges." }),
    model: "gpt-5.4-nano", latencyMs: 2007,
  });
}

describe("cache-hit latency (polish 3)", () => {
  it("a cache hit reports its own fast lookup time next to the original generation time", async () => {
    enableFakeGateway();
    const story = custom("Latency Larry", [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    const stats = computeStats(story.months);
    const chat: ChatFn = async () => ({ text: JSON.stringify({ headline: "Larry's climb", captions: ["Larry logged " + stats.total + " wins across 12 active months.", "December peaked at 13 wins; Q4 led.", "A 12-month streak; every month grew by 1.", "Steady growth fits the shape."], archetypeTitle: "The Climber", archetypeTagline: "Up every single month." }), model: "gpt-5.4-nano", latencyMs: 2007 });
    const fresh = await (await handleNarrate(post("/api/narrate", { story }), "21.0.0.1", { store: pgStore(), chat })).json();
    expect(fresh.hood.ai).toMatchObject({ outcome: "fresh", latencyMs: 2007, originalLatencyMs: 2007, cacheLatencyMs: null });
    const hit = await (await handleNarrate(post("/api/narrate", { story }), "21.0.0.1", { store: pgStore(), chat })).json();
    expect(hit.hood.ai).toMatchObject({ outcome: "cache-hit", originalLatencyMs: 2007 });
    expect(typeof hit.hood.ai.cacheLatencyMs).toBe("number");
    expect(hit.hood.ai.cacheLatencyMs).toBeGreaterThanOrEqual(0);
    expect(hit.hood.ai.cacheLatencyMs).toBeLessThan(2007);
  });
});

describe("permalink AI-cache hydration (polish 1)", () => {
  it("serves deterministic copy on /s/<seed> until ai_cache has validated copy, never calling the gateway", async () => {
    const before = (await (await handleStory(get("/api/story?slug=cedar-page-2026"), { store: pgStore() })).json()) as StoryPayload;
    expect(before.narrative.source).toBe("deterministic");
    expect(before.hood.ai?.detail).toMatch(/deterministic copy/);
  });
  it("hydrates seeded permalinks from ai_cache, upgrades the Postgres row once, and stays idempotent", async () => {
    enableFakeGateway();
    const out = [] as StoryPayload[];
    for (const [preset, slug, tag] of [["indie-maker", "mina-2026", "Maker"], ["bookstore", "cedar-page-2026", "Bookseller"], ["runner", "devon-miles-2026", "Pacer"]] as const) {
      enableFakeGateway();
      const n = await (await handleNarrate(post("/api/narrate", { presetId: preset }), "22.0.0." + tag.length, { store: pgStore(), chat: presetAi(preset, tag) })).json();
      expect(n.narrative.source).toBe("ai-gateway");
      delete process.env.OPENAI_API_KEY; // GET must hydrate from the cache alone
      const p = (await (await handleStory(get("/api/story?slug=" + slug), { store: pgStore() })).json()) as StoryPayload;
      out.push(p);
      expect(p.narrative).toMatchObject({ source: "ai-cache", validated: true, archetypeTitle: "The " + tag });
      expect(p.narrative.captions).toHaveLength(5);
      expect(p.narrative.captions[3]).toMatch(/stories in the 2026 archive/);
      expect(p.hood.ai).toMatchObject({ outcome: "cache-hit", detail: "Hydrated from ai_cache · numbers validated ✓", originalLatencyMs: 2007 });
      expect(typeof p.hood.ai?.cacheLatencyMs).toBe("number");
      expect(p.hood.queries.map((q) => q.label)).toContain("Hydrate permalink with cached AI copy · UPDATE yearmarks");
      const row = (await pg.query<{ s: string; t: string }>("SELECT captions_json->>'source' s, archetype_title t FROM yearmarks WHERE slug = $1", [slug])).rows[0];
      expect(row).toEqual({ s: "ai-cache", t: "The " + tag });
      enableFakeGateway();
      const again = (await (await handleStory(get("/api/story?slug=" + slug), { store: pgStore() })).json()) as StoryPayload;
      delete process.env.OPENAI_API_KEY;
      expect(again.narrative).toMatchObject({ source: "ai-cache", validated: true, archetypeTitle: "The " + tag });
      expect(again.hood.queries.map((q) => q.label)).not.toContain("Hydrate permalink with cached AI copy · UPDATE yearmarks");
    }
    expect(out).toHaveLength(3);
  });
  it("the local-preview store hydrates the same way", async () => {
    enableFakeGateway();
    const mem = await seededMemStore(await buildSeedRecords());
    await handleNarrate(post("/api/narrate", { presetId: "runner" }), "23.0.0.1", { store: mem.session(), chat: presetAi("runner", "Pacer") });
    const p = (await (await handleStory(get("/api/story?slug=devon-miles-2026"), { store: mem.session() })).json()) as StoryPayload;
    expect(p.narrative).toMatchObject({ source: "ai-cache", validated: true, archetypeTitle: "The Pacer" });
    expect(p.hood.ai?.outcome).toBe("cache-hit");
    const cold = (await (await handleStory(get("/api/story?slug=mina-2026"), { store: mem.session() })).json()) as StoryPayload;
    expect(cold.narrative.source).toBe("deterministic");
  });
  it("never hydrates from a cache row that fails the number validator", async () => {
    const mem = await seededMemStore(await buildSeedRecords());
    const story = presetStory("bookstore");
    const facts = buildFacts(story, computeStats(story.months));
    await mem.cachePut(await cacheKey(NARRATE_SYSTEM, facts), "gpt-5.4-nano", { headline: "Invented 9000% growth", captions: ["a b c d e f g h", "a b c d e f g h", "a b c d e f g h", "a b c d e f g h"], archetypeTitle: "The Liar", archetypeTagline: "Not grounded in anything." }, 5);
    const p = (await (await handleStory(get("/api/story?slug=cedar-page-2026"), { store: mem.session() })).json()) as StoryPayload;
    expect(p.narrative.source).toBe("deterministic");
  });
});

describe("consensus fixes: unit-free standing + quarter ties + permalink proof line", () => {
  const rowSql = (slug: string) => pg.query<{ s: string; v: string | null; cap: string }>("SELECT captions_json->>'source' s, captions_json->>'v' v, captions_json->'captions'->>1 cap FROM yearmarks WHERE slug = $1", [slug]);

  it("Card 4 never ranks unlike units: every seeded story shows a real steadiness ring, not 0%", async () => {
    for (const [preset, min] of [["indie-maker", 50], ["bookstore", 50], ["runner", 30]] as const) {
      const p = (await (await handleAnalyze(post("/api/analyze", { presetId: preset }), "1.1.1.1", { store: pgStore() })).json()) as StoryPayload;
      expect(p.standing.steadiness).toBeGreaterThanOrEqual(min);
      expect(p.standing.steadiness).toBeLessThanOrEqual(100);
      expect(p.narrative.captions[3]).not.toMatch(/out-totaled/);
      expect(p.narrative.captions[3]).toContain("average month ran at " + p.standing.steadiness + "% of the peak month (steadiness #" + p.standing.steadinessRank + " of " + p.standing.poolSize + " stories");
      expect(p.standing.finishShare).toBeGreaterThan(0);
    }
  });
  it("Mina's Q2/Q4 tie is stated honestly in the deterministic caption", async () => {
    const p = (await (await handleAnalyze(post("/api/analyze", { presetId: "indie-maker" }), "1.1.1.2", { store: pgStore() })).json()) as StoryPayload;
    expect(p.stats.quarterShares[1]).toBe(p.stats.quarterShares[3]);
    expect(p.narrative.captions[1]).toContain("Q2 and Q4 tied as the strongest quarters at 29.8% of the year each");
    expect(p.narrative.captions[1]).not.toMatch(/Q2 carried/);
  });
  it("the AI narrator is told about the tie, and the cache key moved off the pre-tie facts", async () => {
    const story = presetStory("indie-maker");
    const facts = buildFacts(story, computeStats(story.months));
    expect(facts).toMatchObject({ strongestQuarters: ["Q2", "Q4"], strongestQuartersTied: true });
    expect(NARRATE_SYSTEM).toMatch(/tied/);
    const { strongestQuarters: _a, strongestQuartersTied: _b, ...old } = facts;
    expect(await cacheKey(NARRATE_SYSTEM, facts)).not.toBe(await cacheKey(NARRATE_SYSTEM, old));
    const single = buildFacts(presetStory("bookstore"), computeStats(presetStory("bookstore").months));
    expect(single).toMatchObject({ strongestQuarters: ["Q4"], strongestQuartersTied: false });
  });
  it("a current stored AI permalink still shows the cached latency proof line", async () => {
    enableFakeGateway();
    await handleNarrate(post("/api/narrate", { presetId: "indie-maker" }), "24.0.0.1", { store: pgStore(), chat: presetAi("indie-maker", "Maker") });
    delete process.env.OPENAI_API_KEY;
    const p = (await (await handleStory(get("/api/story?slug=mina-2026"), { store: pgStore() })).json()) as StoryPayload;
    expect(p.hood.ai).toMatchObject({ outcome: "cache-hit", originalLatencyMs: 2007 });
    expect(typeof p.hood.ai?.cacheLatencyMs).toBe("number");
    expect(p.narrative.captions[1]).toContain("tied");
  });
  it("stale pre-v2 AI captions (no tie handling) are replaced from the new cache entry", async () => {
    enableFakeGateway();
    await handleNarrate(post("/api/narrate", { presetId: "indie-maker" }), "24.0.0.2", { store: pgStore(), chat: presetAi("indie-maker", "Maker") });
    delete process.env.OPENAI_API_KEY;
    const stale = JSON.stringify({ headline: "Old headline for Mina", captions: ["a b c d e f g h", "October peaked at 8 releases, and Q2 carried 29.8% of the year.", "a b c d e f g h", "a b c d e f g h", "a b c d e f g h"], source: "ai-cache", model: "gpt-5.4-nano", validated: true });
    await pg.query("UPDATE yearmarks SET captions_json = $1::jsonb WHERE slug = 'mina-2026'", [stale]);
    const p = (await (await handleStory(get("/api/story?slug=mina-2026"), { store: pgStore() })).json()) as StoryPayload;
    expect(p.narrative.captions[1]).toContain("tied");
    expect(p.narrative.captions[1]).not.toMatch(/Q2 carried/);
    expect(p.hood.ai?.detail).toBe("Hydrated from ai_cache · numbers validated ✓");
    const row = (await rowSql("mina-2026")).rows[0];
    expect(row).toMatchObject({ s: "ai-cache", v: "2" });
    expect(row.cap).toContain("tied");
  });
  it("stale tie copy with no cache entry falls back to live tie-aware deterministic copy", async () => {
    const mem = await seededMemStore(await buildSeedRecords());
    const row = mem.data.rows.find((r) => r.slug === "mina-2026")!;
    row.captionsJson = JSON.stringify({ headline: "Old", captions: ["a b c d e f g h", "Q2 was strongest", "a b c d e f g h", "a b c d e f g h", "a b c d e f g h"], source: "ai-cache", model: "gpt-5.4-nano", validated: true });
    const p = (await (await handleStory(get("/api/story?slug=mina-2026"), { store: mem.session() })).json()) as StoryPayload;
    expect(p.narrative.source).toBe("deterministic");
    expect(p.narrative.captions[1]).toContain("Q2 and Q4 tied as the strongest quarters");
    expect(p.hood.ai?.outcome).toBe("fallback");
  });
  it("the frozen 0002 seed keeps its legacy bytes; new publishes carry the caption version", async () => {
    const seed = (await buildSeedRecords())[0];
    expect(JSON.parse(seed.captionsJson).v).toBeUndefined();
    const story = custom("Versioned", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const res = await (await handlePublish(post("/api/publish", { story }), "25.0.0.1", { store: pgStore() })).json();
    const row = (await rowSql(res.slug)).rows[0];
    expect(row.v).toBe("2");
  });
});
