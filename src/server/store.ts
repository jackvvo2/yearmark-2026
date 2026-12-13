/**
 * Store = the app's whole data contract. PgStore runs the real SQL on Netlify
 * Database; MemStore (local preview / tests without Postgres) evaluates the
 * same contract in memory and logs the same SQL text, labelled local-preview.
 */
import type { ArchiveItem, Hood, LagPoint, MonthEntry, QueryLog, SeasonPoint, Standing, StoryInput, StoryPresetId } from "../lib/types.ts";
import { finishShare, lagDeltas, makeSlug, steadyShare } from "../lib/stats.ts";
import { Queries } from "./queries.ts";
import { previewSql, type SqlQuery } from "./sql.ts";
import { errCode, n, nOrNull, type Q } from "./db.ts";
import { captionsNeedUpgrade, type PublishRecord, type StoredCaptions } from "./records.ts";

export interface StoredStory {
  id: number;
  slug: string;
  story: StoryInput;
  archetypeTitle: string;
  archetypeTagline: string;
  captions: StoredCaptions;
  createdAt: string;
  lag: LagPoint[];
}

export interface PublishResult { slug: string; created: boolean; publishedAt: string }

export interface Store {
  readonly mode: Hood["mode"];
  readonly logs: QueryLog[];
  lagDraft(values: number[]): Promise<LagPoint[]>;
  standing(steady: number, streak: number, finish: number, excludeSlug: string): Promise<Standing>;
  seasonality(): Promise<SeasonPoint[]>;
  counts(): Promise<Hood["counts"]>;
  archive(limit: number): Promise<{ items: ArchiveItem[]; total: number }>;
  findStory(slug: string): Promise<StoredStory | null>;
  publish(rec: PublishRecord): Promise<PublishResult>;
  /** Replace a stored deterministic narrative with validated AI copy. Returns false when nothing was upgraded. */
  upgradeCaptions(slug: string, captions: StoredCaptions, archetypeTitle: string, archetypeTagline: string): Promise<boolean>;
  cacheGet(key: string): Promise<{ response: unknown; model: string; latencyMs: number | null } | null>;
  cachePut(key: string, model: string, response: unknown, latencyMs: number | null): Promise<void>;
  rateHit(ipHash: string, windowKey: string): Promise<number>;
}

const iso = (v: unknown) => new Date(String(v)).toISOString();
const parseJson = <T>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;
const toStanding = (steady: number, pr: number, steadyTier: number, sr: number, size: number, finish: number, fr: number, finishTier: number): Standing => ({
  steadiness: Math.round(steady * 100), steadinessPercentile: Math.round(pr * 100), steadinessRank: steadyTier,
  finishShare: Math.round(finish * 100), finishPercentile: Math.round(fr * 100), finishRank: finishTier, streakRank: sr, poolSize: size,
});

/* ----------------------------- Postgres ----------------------------- */

export class PgStore implements Store {
  readonly mode = "postgres" as const;
  private readonly q: Q;
  constructor(q: Q) { this.q = q; }
  get logs() { return this.q.logs; }

  async lagDraft(values: number[]) {
    const rows = await this.q.run("Turning point · LAG() over this story", Queries.draftLag(values));
    return rows.map((r) => ({ month: n(r.month_num), value: n(r.value), delta: nOrNull(r.delta) }));
  }

  async standing(steady: number, streak: number, finish: number, excludeSlug: string) {
    const r = (await this.q.run("Community standing · PERCENT_RANK() + DENSE_RANK()", Queries.standing(steady, streak, finish, excludeSlug)))[0];
    return toStanding(steady, n(r?.steady_rank ?? 0), n(r?.steady_tier ?? 1), n(r?.streak_rank ?? 1), n(r?.pool_size ?? 1), finish, n(r?.finish_rank ?? 0), n(r?.finish_tier ?? 1));
  }

  async seasonality() {
    const rows = await this.q.run("Community seasonality · GROUP BY month_num", Queries.seasonality());
    return rows.map((r) => ({ month: n(r.month_num), avgSharePct: n(r.avg_share_pct ?? 0), stories: n(r.stories) }));
  }

  async counts() {
    const r = (await this.q.run("Live row counts", Queries.counts()))[0] ?? {};
    return { yearmarks: n(r.yearmarks), yearmark_months: n(r.yearmark_months), ai_cache: n(r.ai_cache) };
  }

  async archive(limit: number) {
    const rows = await this.q.run("2026 Community Archive", Queries.archive(limit));
    return {
      total: rows.length ? n(rows[0].total_rows) : 0,
      items: rows.map((r) => ({
        slug: String(r.slug), presetId: String(r.preset_id), title: String(r.title), alias: String(r.owner_alias), category: String(r.category),
        unit: String(r.unit_label), total: n(r.total_value), peakMonth: n(r.peak_month), longestStreak: n(r.longest_streak),
        archetypeTitle: String(r.archetype_title), isSeed: Boolean(r.is_seed), createdAt: iso(r.created_at),
      })),
    };
  }

  async findStory(slug: string): Promise<StoredStory | null> {
    const r = (await this.q.run("Load permalink story", Queries.storyBySlug(slug)))[0];
    if (!r) return null;
    const id = n(r.id);
    const mrows = await this.q.run("Months + LAG() turning point", Queries.storedLag(id));
    const months: MonthEntry[] = mrows.map((m) => ({ value: n(m.value), milestone: String(m.milestone ?? "") }));
    return {
      id, slug: String(r.slug),
      story: { presetId: String(r.preset_id) as StoryPresetId, title: String(r.title), alias: String(r.owner_alias), category: String(r.category), unit: String(r.unit_label), months },
      archetypeTitle: String(r.archetype_title), archetypeTagline: String(r.archetype_tagline),
      captions: parseJson<StoredCaptions>(r.captions_json), createdAt: iso(r.created_at),
      lag: mrows.map((m) => ({ month: n(m.month_num), value: n(m.value), delta: nOrNull(m.delta) })),
    };
  }

  async publish(rec: PublishRecord): Promise<PublishResult> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const slug = attempt === 0 ? rec.slug : makeSlug(rec.alias);
      try {
        const rows = await this.q.run("Publish story · INSERT … ON CONFLICT (content_hash)", Queries.insertYearmark({ ...rec, slug }));
        if (rows.length && rows[0].inserted) {
          await this.q.run("Save 12 months · bulk unnest()", Queries.insertMonths(n(rows[0].id), rec.values, rec.milestones));
          return { slug: String(rows[0].slug), created: true, publishedAt: iso(rows[0].created_at) };
        }
        if (rows.length) return { slug: String(rows[0].slug), created: false, publishedAt: iso(rows[0].created_at) };
        const found = (await this.q.run("Reuse existing permalink", Queries.storyByHash(rec.hash)))[0];
        if (found) return { slug: String(found.slug), created: false, publishedAt: iso(found.created_at) };
      } catch (e) {
        if (errCode(e) !== "23505") throw e; // slug collision -> try a fresh random suffix
      }
    }
    throw new Error("could not allocate a unique slug");
  }

  async upgradeCaptions(slug: string, captions: StoredCaptions, archetypeTitle: string, archetypeTagline: string) {
    const rows = await this.q.run("Hydrate permalink with cached AI copy · UPDATE yearmarks", Queries.upgradeCaptions(slug, JSON.stringify(captions), archetypeTitle, archetypeTagline));
    return rows.length > 0;
  }

  async cacheGet(key: string) {
    const r = (await this.q.run("AI cache lookup", Queries.cacheGet(key)))[0];
    return r ? { response: parseJson<unknown>(r.response_json), model: String(r.model), latencyMs: nOrNull(r.latency_ms) } : null;
  }

  async cachePut(key: string, model: string, response: unknown, latencyMs: number | null) {
    await this.q.run("AI cache write", Queries.cachePut(key, model, JSON.stringify(response), latencyMs));
  }

  async rateHit(ipHash: string, windowKey: string) {
    const r = (await this.q.run("Rate-limit window", Queries.rateHit(ipHash, windowKey)))[0];
    if (Math.random() < 0.02) await this.q.run("Prune old rate-limit windows", Queries.ratePrune()).catch(() => undefined);
    return n(r?.hit_count ?? 1);
  }
}

/* --------------------------- Local preview --------------------------- */

interface MemRow extends PublishRecord { id: number; createdAt: string }
export interface MemData { rows: MemRow[]; cache: Map<string, { model: string; response: unknown; latencyMs: number | null; hits: number }>; rates: Map<string, number>; nextId: number }

export class MemStore implements Store {
  readonly mode = "local-preview" as const;
  readonly logs: QueryLog[] = [];
  readonly data: MemData;
  constructor(data: MemData = { rows: [], cache: new Map(), rates: new Map(), nextId: 1 }) { this.data = data; }

  /** Same data, fresh query log (one per request, like a new Postgres session). */
  session(): MemStore { return new MemStore(this.data); }

  private log<T>(label: string, query: SqlQuery, rows: T[]): T[] {
    this.logs.push({ label, sql: previewSql(query), ms: 0, rows: rows.length });
    return rows;
  }

  async lagDraft(values: number[]) {
    return this.log("Turning point · LAG() over this story", Queries.draftLag(values), lagDeltas(values));
  }

  async standing(steady: number, streak: number, finish: number, excludeSlug: string) {
    const pool = this.data.rows.filter((r) => r.slug !== excludeSlug).map((r) => ({ t: steadyShare(r.values), s: r.longestStreak, f: finishShare(r.values) }));
    pool.push({ t: steady, s: streak, f: finish });
    const size = pool.length;
    const pr = (k: "t" | "f", v: number) => (size > 1 ? pool.filter((p) => p[k] < v - 1e-12).length / (size - 1) : 0);
    const dense = 1 + new Set(pool.filter((p) => p.s > streak).map((p) => p.s)).size;
    const tier = (k: "t" | "f", v: number) => 1 + new Set(pool.filter((p) => p[k] > v + 1e-12).map((p) => Math.round(p[k] * 1e9))).size;
    const st = toStanding(steady, pr("t", steady), tier("t", steady), dense, size, finish, pr("f", finish), tier("f", finish));
    this.log("Community standing · PERCENT_RANK() + DENSE_RANK()", Queries.standing(steady, streak, finish, excludeSlug), [st]);
    return st;
  }

  async seasonality() {
    const out: SeasonPoint[] = [];
    for (let m = 1; m <= 12; m++) {
      const rows = this.data.rows;
      if (!rows.length) break;
      const shares = rows.filter((r) => r.total > 0).map((r) => r.values[m - 1] / r.total);
      const avg = shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : 0;
      out.push({ month: m, avgSharePct: Math.round(avg * 1000) / 10, stories: rows.length });
    }
    return this.log("Community seasonality · GROUP BY month_num", Queries.seasonality(), out);
  }

  async counts() {
    const c = { yearmarks: this.data.rows.length, yearmark_months: this.data.rows.length * 12, ai_cache: this.data.cache.size };
    this.log("Live row counts", Queries.counts(), [c]);
    return c;
  }

  async archive(limit: number) {
    const sorted = [...this.data.rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
    const items: ArchiveItem[] = sorted.slice(0, limit).map((r) => ({
      slug: r.slug, presetId: r.presetId, title: r.title, alias: r.alias, category: r.category, unit: r.unit, total: r.total,
      peakMonth: r.peakMonth, longestStreak: r.longestStreak, archetypeTitle: r.archetypeTitle, isSeed: r.isSeed, createdAt: r.createdAt,
    }));
    this.log("2026 Community Archive", Queries.archive(limit), items);
    return { items, total: sorted.length };
  }

  async findStory(slug: string): Promise<StoredStory | null> {
    const r = this.data.rows.find((x) => x.slug === slug);
    this.log("Load permalink story", Queries.storyBySlug(slug), r ? [r] : []);
    if (!r) return null;
    const lag = lagDeltas(r.values);
    this.log("Months + LAG() turning point", Queries.storedLag(r.id), lag);
    return {
      id: r.id, slug: r.slug,
      story: { presetId: r.presetId as StoryPresetId, title: r.title, alias: r.alias, category: r.category, unit: r.unit, months: r.values.map((value, i) => ({ value, milestone: r.milestones[i] })) },
      archetypeTitle: r.archetypeTitle, archetypeTagline: r.archetypeTagline, captions: JSON.parse(r.captionsJson) as StoredCaptions, createdAt: r.createdAt, lag,
    };
  }

  async publish(rec: PublishRecord): Promise<PublishResult> {
    const q = Queries.insertYearmark(rec);
    const existing = this.data.rows.find((r) => r.hash === rec.hash);
    if (existing) {
      const oldSrc = (JSON.parse(existing.captionsJson) as StoredCaptions).source;
      const newSrc = (JSON.parse(rec.captionsJson) as StoredCaptions).source;
      if (oldSrc === "deterministic" && newSrc !== "deterministic") Object.assign(existing, { captionsJson: rec.captionsJson, archetypeTitle: rec.archetypeTitle, archetypeTagline: rec.archetypeTagline });
      this.log("Publish story · INSERT … ON CONFLICT (content_hash)", q, []);
      return { slug: existing.slug, created: false, publishedAt: existing.createdAt };
    }
    let slug = rec.slug;
    for (let i = 0; this.data.rows.some((r) => r.slug === slug); i++) {
      if (i > 3) throw new Error("could not allocate a unique slug");
      slug = makeSlug(rec.alias);
    }
    const row: MemRow = { ...rec, slug, id: this.data.nextId++, createdAt: rec.createdAt ?? new Date().toISOString() };
    this.data.rows.push(row);
    this.log("Publish story · INSERT … ON CONFLICT (content_hash)", q, [row]);
    this.log("Save 12 months · bulk unnest()", Queries.insertMonths(row.id, rec.values, rec.milestones), []);
    return { slug, created: true, publishedAt: row.createdAt };
  }

  async upgradeCaptions(slug: string, captions: StoredCaptions, archetypeTitle: string, archetypeTagline: string) {
    const row = this.data.rows.find((r) => r.slug === slug);
    const ok = Boolean(row) && captionsNeedUpgrade(JSON.parse(row!.captionsJson) as StoredCaptions);
    if (ok && row) Object.assign(row, { captionsJson: JSON.stringify(captions), archetypeTitle, archetypeTagline });
    this.log("Hydrate permalink with cached AI copy · UPDATE yearmarks", Queries.upgradeCaptions(slug, JSON.stringify(captions), archetypeTitle, archetypeTagline), ok ? [row] : []);
    return ok;
  }

  async cacheGet(key: string) {
    const hit = this.data.cache.get(key);
    if (hit) hit.hits++;
    this.log("AI cache lookup", Queries.cacheGet(key), hit ? [hit] : []);
    return hit ? { response: structuredClone(hit.response), model: hit.model, latencyMs: hit.latencyMs } : null;
  }

  async cachePut(key: string, model: string, response: unknown, latencyMs: number | null) {
    if (!this.data.cache.has(key)) this.data.cache.set(key, { model, response: structuredClone(response), latencyMs, hits: 0 });
    this.log("AI cache write", Queries.cachePut(key, model, JSON.stringify(response), latencyMs), []);
  }

  async rateHit(ipHash: string, windowKey: string) {
    const k = ipHash + "|" + windowKey;
    const hits = (this.data.rates.get(k) ?? 0) + 1;
    this.data.rates.set(k, hits);
    if (this.data.rates.size > 5000) this.data.rates.clear();
    this.log("Rate-limit window", Queries.rateHit(ipHash, windowKey), [hits]);
    return hits;
  }
}

/** A local-preview store pre-loaded with the same 3 seeded community stories as migration 0002. */
export async function seededMemStore(records: PublishRecord[]): Promise<MemStore> {
  const s = new MemStore();
  for (const r of records) await s.publish(r);
  s.logs.length = 0;
  return s;
}
