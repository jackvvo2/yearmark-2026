import type { Hood, Narrative, StoryInput, StoryPayload } from "../lib/types.ts";
import { MIGRATIONS } from "../lib/migrations.ts";
import { getPreset, presetStory } from "../lib/presets.ts";
import { normalizeStoryInput } from "../lib/parse.ts";
import { computeStats, finishShare, isValidSlug, makeSlug, steadyShare, storyIsPresetUnmodified, strongestQuarters, turningPoint } from "../lib/stats.ts";
import type { AiNarrative } from "../lib/narrative.ts";
import { buildFacts, deterministicNarrative, NARRATE_SYSTEM, standingCaption, validateAiNarrative } from "../lib/narrative.ts";
import type { PresetId, LagPoint, AiStatus } from "../lib/types.ts";
import { json, readJson } from "./http.ts";
import { allow, cachedAi, cacheLookup, gatewayStatus, MODEL, type ChatFn } from "./ai.ts";
import { contentHash } from "./hash.ts";
import { CAPTIONS_V, captionsNeedUpgrade, toPublishRecord, type StoredCaptions } from "./records.ts";
import type { Store } from "./store.ts";
import { getStore } from "./runtime.ts";

export interface Deps { store?: Store; chat?: ChatFn }
export const PUBLISH_LIMIT_PER_MIN = 5;

async function hood(store: Store, ai?: AiStatus): Promise<Hood> {
  const counts = await store.counts().catch(() => ({ yearmarks: 0, yearmark_months: 0, ai_cache: 0 }));
  return { mode: store.mode, queries: store.logs, counts, ai, migrations: MIGRATIONS };
}

/** Body {presetId} or {story}. */
async function readStory(req: Request): Promise<{ story: StoryInput } | { error: Response }> {
  if (req.method !== "POST") return { error: json({ error: "use POST" }, 405) };
  const body = await readJson(req);
  if (body === "too-large") return { error: json({ error: "story is too large" }, 413) };
  if (!body) return { error: json({ error: "send a JSON object" }, 400) };
  if (typeof body.presetId === "string" && body.story === undefined) {
    const p = getPreset(body.presetId);
    return p ? { story: presetStory(p.presetId as PresetId) } : { error: json({ error: "unknown preset" }, 404) };
  }
  const norm = normalizeStoryInput(body.story);
  return norm.ok ? { story: norm.story } : { error: json({ error: norm.error }, 422) };
}

/** Which stored row this draft replaces in the ranking (an untouched preset == its seeded story). */
function excludeFor(story: StoryInput, slug: string | null): string {
  if (slug) return slug;
  const p = story.presetId === "custom" ? null : getPreset(story.presetId);
  return p && storyIsPresetUnmodified(story, p) ? p.seedSlug : "";
}

async function analyzeCore(store: Store, story: StoryInput, slug: string | null, storedLag?: LagPoint[]) {
  const stats = computeStats(story.months);
  const lag = storedLag ?? (await store.lagDraft(story.months.map((m) => m.value)));
  const tp = turningPoint(lag); // Postgres LAG() is the source of truth for the turning point
  stats.turningPointMonth = tp?.month ?? null;
  stats.turningPointDelta = tp?.delta ?? null;
  const standing = await store.standing(steadyShare(story.months.map((m) => m.value)), stats.longestStreak, finishShare(story.months.map((m) => m.value)), excludeFor(story, slug));
  return { stats, lag, standing };
}

type AiCopy = AiNarrative;

function aiNarrative(story: StoryInput, standing: StoryPayload["standing"], v: AiCopy, status: AiStatus): Narrative {
  return {
    headline: v.headline,
    captions: [v.captions[0], v.captions[1], v.captions[2], standingCaption(story, standing), v.captions[3]],
    archetypeTitle: v.archetypeTitle, archetypeTagline: v.archetypeTagline,
    source: status.outcome === "cache-hit" ? "ai-cache" : "ai-gateway", model: status.model, validated: true, cacheHit: status.outcome === "cache-hit",
  };
}

async function narrate(store: Store, story: StoryInput, core: Awaited<ReturnType<typeof analyzeCore>>, ip: string, chat?: ChatFn): Promise<{ narrative: Narrative; ai: AiStatus }> {
  const det = deterministicNarrative(story, core.stats, core.standing);
  const facts = buildFacts(story, core.stats);
  const r = await cachedAi({ store, ip, chat, system: NARRATE_SYSTEM, input: facts, validate: (raw) => validateAiNarrative(raw, facts) });
  if (!r.ok || !r.value) return { narrative: { ...det, note: r.status.detail }, ai: r.status };
  return { narrative: aiNarrative(story, core.standing, r.value, r.status), ai: r.status };
}

/**
 * Permalink hydration: a stored story that carries deterministic copy (e.g. the seeded community stories) or AI copy
 * from before the current contract (captions v below CAPTIONS_V) is upgraded from ai_cache when validated AI copy for the same
 * facts exists. Current stored AI copy is kept as is, but the ai_cache lookup still runs so the permalink shows the same
 * cache-hit latency proof as the main app. Read-only toward the gateway (never spends a call on GET); the Postgres row
 * is upgraded once so later loads are plain reads.
 */
async function hydrateFromCache(store: Store, stored: NonNullable<Awaited<ReturnType<Store["findStory"]>>>, core: Awaited<ReturnType<typeof analyzeCore>>): Promise<{ narrative: Narrative | null; ai: AiStatus } | null> {
  const facts = buildFacts(stored.story, core.stats);
  const r = await cacheLookup({ store, system: NARRATE_SYSTEM, input: facts, validate: (raw) => validateAiNarrative(raw, facts) });
  if (!r || !r.ok || !r.value) return null;
  if (!captionsNeedUpgrade(stored.captions)) return { narrative: null, ai: { ...r.status, detail: "Stored AI copy · re-verified against ai_cache · numbers validated ✓" } };
  const narrative = aiNarrative(stored.story, core.standing, r.value, r.status);
  const caps: StoredCaptions = { headline: narrative.headline, captions: narrative.captions, source: narrative.source, model: narrative.model, validated: true, v: CAPTIONS_V };
  await store.upgradeCaptions(stored.slug, caps, narrative.archetypeTitle, narrative.archetypeTagline).catch(() => false);
  return { narrative, ai: { ...r.status, detail: "Hydrated from ai_cache · numbers validated ✓" } };
}

const fail = (e: unknown) => {
  console.error("[yearmark]", e);
  return json({ error: "database error — please retry" }, 500);
};

export async function handleAnalyze(req: Request, _ip: string, deps: Deps = {}): Promise<Response> {
  const input = await readStory(req);
  if ("error" in input) return input.error;
  try {
    const store = deps.store ?? (await getStore());
    const core = await analyzeCore(store, input.story, null);
    const [seasonality] = await Promise.all([store.seasonality()]);
    const payload: StoryPayload = {
      story: input.story, ...core, seasonality, narrative: deterministicNarrative(input.story, core.stats, core.standing),
      slug: null, publishedAt: null, hood: await hood(store),
    };
    return json(payload);
  } catch (e) { return fail(e); }
}

export async function handleNarrate(req: Request, ip: string, deps: Deps = {}): Promise<Response> {
  const input = await readStory(req);
  if ("error" in input) return input.error;
  try {
    const store = deps.store ?? (await getStore());
    const core = await analyzeCore(store, input.story, null);
    const { narrative, ai } = await narrate(store, input.story, core, ip, deps.chat);
    return json({ narrative, hood: await hood(store, ai) });
  } catch (e) { return fail(e); }
}

export async function handlePublish(req: Request, ip: string, deps: Deps = {}): Promise<Response> {
  const input = await readStory(req);
  if ("error" in input) return input.error;
  try {
    const store = deps.store ?? (await getStore());
    if (!(await allow(store, ip, "publish", PUBLISH_LIMIT_PER_MIN))) return json({ error: "Publishing limit reached — try again in a minute." }, 429, { "retry-after": "60" });
    const story = input.story;
    const core = await analyzeCore(store, story, null);
    const { narrative, ai } = await narrate(store, story, core, ip, deps.chat);
    const rec = toPublishRecord(story, core.stats, narrative, makeSlug(story.alias), await contentHash(story));
    const pub = await store.publish(rec);
    const stored = await store.findStory(pub.slug);
    if (!stored) return json({ error: "published but could not reload" }, 500);
    const final = await analyzeCore(store, stored.story, pub.slug, stored.lag);
    const payload: StoryPayload = {
      story: stored.story, ...final, seasonality: await store.seasonality(),
      narrative: storedNarrative(stored, final.standing, stored.story), slug: pub.slug, publishedAt: pub.publishedAt, hood: await hood(store, ai),
    };
    return json({ slug: pub.slug, url: "/s/" + pub.slug, created: pub.created, payload }, pub.created ? 201 : 200);
  } catch (e) { return fail(e); }
}

function storedNarrative(stored: NonNullable<Awaited<ReturnType<Store["findStory"]>>>, standing: StoryPayload["standing"], story: StoryInput): Narrative {
  const c = stored.captions;
  const caps = [...c.captions];
  caps[3] = standingCaption(story, standing);
  return {
    headline: c.headline, captions: caps, archetypeTitle: stored.archetypeTitle, archetypeTagline: stored.archetypeTagline,
    source: c.source, model: c.model, validated: c.validated, cacheHit: false,
  };
}

export async function handleStory(req: Request, deps: Deps = {}): Promise<Response> {
  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  if (!isValidSlug(slug)) return json({ error: "invalid slug" }, 400);
  try {
    const store = deps.store ?? (await getStore());
    const stored = await store.findStory(slug);
    if (!stored) return json({ error: "story not found" }, 404);
    const core = await analyzeCore(store, stored.story, slug, stored.lag);
    const hydrated = await hydrateFromCache(store, stored, core);
    // Stale copy that predates tie handling would still name one "strongest" quarter: serve live tie-aware deterministic copy instead.
    const staleTie = !hydrated?.narrative && captionsNeedUpgrade(stored.captions) && strongestQuarters(core.stats.quarters).length > 1;
    const narrative = hydrated?.narrative ?? (staleTie ? deterministicNarrative(stored.story, core.stats, core.standing) : storedNarrative(stored, core.standing, stored.story));
    const deterministicCopy = narrative.source === "deterministic";
    const payload: StoryPayload = {
      story: stored.story, ...core, seasonality: await store.seasonality(), narrative,
      slug, publishedAt: stored.createdAt,
      hood: await hood(store, hydrated?.ai ?? { model: stored.captions.model ?? MODEL, injected: gatewayStatus().injected, outcome: deterministicCopy ? "fallback" : "cache-hit", detail: deterministicCopy ? "Published with deterministic copy (numbers from Postgres)" : "Published AI copy, stored in Postgres · numbers validated ✓", latencyMs: null }),
    };
    return json(payload);
  } catch (e) { return fail(e); }
}

export async function handleArchive(req: Request, deps: Deps = {}): Promise<Response> {
  const raw = Number(new URL(req.url).searchParams.get("limit") ?? 24);
  const limit = Number.isFinite(raw) ? Math.min(50, Math.max(1, Math.floor(raw))) : 24;
  try {
    const store = deps.store ?? (await getStore());
    const a = await store.archive(limit);
    return json({ ...a, hood: await hood(store) });
  } catch (e) { return fail(e); }
}

export async function handleHealth(deps: Deps = {}): Promise<Response> {
  try {
    const store = deps.store ?? (await getStore());
    const h = await hood(store);
    return json({ ok: true, mode: store.mode, counts: h.counts, ai: gatewayStatus(), migrations: MIGRATIONS, hood: h });
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 160) }, 503);
  }
}
