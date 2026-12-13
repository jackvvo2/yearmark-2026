/**
 * Netlify AI Gateway integration — zero API keys in this repo.
 * On Netlify the AI Gateway injects OPENAI_API_KEY + OPENAI_BASE_URL into every
 * function, and the official OpenAI SDK picks them up automatically:
 *   new OpenAI()   // no key, no base URL
 * Before the first production deploy those variables don't exist, so callers get
 * a clean deterministic fallback (which is never written to ai_cache).
 */
import OpenAI from "openai";
import type { AiStatus } from "../lib/types.ts";
import type { Store } from "./store.ts";
import { ipHash, sha256 } from "./hash.ts";

export const MODEL = "gpt-5.4-nano";
export const AI_LIMIT_PER_MIN = 6;
const env = (k: string): string | undefined => (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env?.[k];

export function gatewayStatus() {
  const hasKey = Boolean(env("OPENAI_API_KEY"));
  const viaGateway = Boolean(env("NETLIFY_AI_GATEWAY_KEY") || env("NETLIFY_AI_GATEWAY_URL"));
  return { injected: hasKey || viaGateway || Boolean(env("OPENAI_BASE_URL")), viaNetlifyGateway: viaGateway, canCall: hasKey, model: MODEL };
}

export type ChatFn = (system: string, user: string) => Promise<{ text: string; model: string; latencyMs: number }>;

let client: OpenAI | null = null;
export const gatewayChat: ChatFn = async (system, user) => {
  client ??= new OpenAI({ timeout: 15_000, maxRetries: 0 });
  const t0 = Date.now();
  const res = await client.chat.completions.create({
    model: MODEL,
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    response_format: { type: "json_object" },
    max_completion_tokens: 1200,
    reasoning_effort: "low",
  });
  const text = res.choices[0]?.message?.content ?? "";
  if (!text) throw new Error("empty completion");
  return { text, model: res.model || MODEL, latencyMs: Date.now() - t0 };
};

export const minuteWindow = (scope: string, now = Date.now()) => scope + ":" + Math.floor(now / 60_000);

/** DB-backed fixed window (rate_limits table). Fails open if the limiter itself errors. */
export async function allow(store: Store, ip: string, scope: string, limit: number): Promise<boolean> {
  try {
    return (await store.rateHit(await ipHash(ip), minuteWindow(scope))) <= limit;
  } catch {
    return true;
  }
}

export interface AiResult<T> { ok: boolean; value?: T; status: AiStatus }

export const cacheKey = (system: string, input: unknown) => sha256("narrate:v1:" + MODEL + ":" + system + ":" + JSON.stringify(input));

/** Read-only ai_cache lookup (no gateway call). Returns the validated value + the measured lookup time, or null. */
export async function cacheLookup<T>(opts: {
  store: Store; system: string; input: unknown;
  validate: (raw: unknown) => { ok: true; value: T } | { ok: false; reason: string };
}): Promise<AiResult<T> | null> {
  try {
    const key = await cacheKey(opts.system, opts.input);
    const t0 = performance.now();
    const hit = await opts.store.cacheGet(key);
    const cacheLatencyMs = Math.round((performance.now() - t0) * 10) / 10;
    if (!hit) return null;
    const v = opts.validate(hit.response);
    if (!v.ok) return null;
    return { ok: true, value: v.value, status: { model: hit.model, injected: true, outcome: "cache-hit", detail: "Served from ai_cache · numbers validated ✓", latencyMs: hit.latencyMs, cacheLatencyMs, originalLatencyMs: hit.latencyMs } };
  } catch { return null; /* cache is best-effort */ }
}

/** sha256 cache in Postgres first, the AI Gateway only on a miss (rate-limited), validated output stored back. */
export async function cachedAi<T>(opts: {
  store: Store; ip: string; system: string; input: unknown; chat?: ChatFn;
  validate: (raw: unknown) => { ok: true; value: T } | { ok: false; reason: string };
}): Promise<AiResult<T>> {
  const gw = gatewayStatus();
  const fallback = (detail: string, latencyMs: number | null = null): AiResult<T> => ({ ok: false, status: { model: MODEL, injected: gw.injected, outcome: "fallback", detail, latencyMs } });
  const key = await cacheKey(opts.system, opts.input);
  const cached = await cacheLookup<T>(opts);
  if (cached) return cached;
  if (!gw.canCall) return fallback("Deterministic copy — AI Gateway credentials are injected after the first Netlify deploy");
  if (!(await allow(opts.store, opts.ip, "ai", AI_LIMIT_PER_MIN))) return fallback("Deterministic copy — AI limit of " + AI_LIMIT_PER_MIN + " stories per minute reached");
  try {
    const r = await (opts.chat ?? gatewayChat)(opts.system, JSON.stringify(opts.input));
    let parsed: unknown;
    try { parsed = JSON.parse(r.text); } catch { return fallback("Deterministic copy — AI reply was not valid JSON", r.latencyMs); }
    const v = opts.validate(parsed);
    if (!v.ok) return fallback("Deterministic copy — AI draft rejected (" + v.reason + ")", r.latencyMs);
    await opts.store.cachePut(key, r.model, parsed, r.latencyMs).catch(() => undefined);
    return { ok: true, value: v.value, status: { model: r.model, injected: true, outcome: "fresh", detail: "Fresh AI Gateway call · numbers validated ✓", latencyMs: r.latencyMs, originalLatencyMs: r.latencyMs, cacheLatencyMs: null } };
  } catch (e) {
    return fallback("Deterministic copy — AI Gateway error: " + String((e as Error)?.message ?? e).slice(0, 120));
  }
}
