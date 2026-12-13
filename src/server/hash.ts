import type { StoryInput } from "../lib/types.ts";

export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Same story text + numbers => same hash => one archive row (presetId is ignored on purpose). */
export function contentHash(s: StoryInput): Promise<string> {
  return sha256("yearmark:v1|" + JSON.stringify([s.title, s.alias, s.category, s.unit, s.months.map((m) => [m.value, m.milestone])]));
}

export const ipHash = (ip: string) => sha256("yearmark-2026-ip|" + ip).then((h) => h.slice(0, 32));
