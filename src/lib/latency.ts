import type { AiStatus } from "./types.ts";

/** 0.4 -> "<1", 3.26 -> "3.3", 8 -> "8", 114.6 -> "115". */
export function formatMs(ms: number): string {
  if (ms < 1) return "<1";
  if (ms < 10) return String(Math.round(ms * 10) / 10);
  return String(Math.round(ms));
}

/** "cached 8 ms · originally 2007 ms" on a cache hit, "1180 ms" on a fresh call, "" otherwise. */
export function latencyLabel(ai: Pick<AiStatus, "outcome" | "latencyMs" | "cacheLatencyMs" | "originalLatencyMs">): string {
  if (ai.outcome === "fallback") return "";
  if (ai.outcome === "cache-hit") {
    const orig = ai.originalLatencyMs ?? ai.latencyMs;
    const parts: string[] = [];
    if (typeof ai.cacheLatencyMs === "number") parts.push("cached " + formatMs(ai.cacheLatencyMs) + " ms");
    if (typeof orig === "number") parts.push("originally " + formatMs(orig) + " ms");
    return parts.join(" · ");
  }
  return typeof ai.latencyMs === "number" ? formatMs(ai.latencyMs) + " ms" : "";
}
