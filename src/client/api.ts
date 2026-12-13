import type { ArchiveItem, Hood, Narrative, StoryInput, StoryPayload } from "../lib/types.ts";

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error || "Request failed (" + res.status + ")");
  return body;
}
const post = <T>(url: string, body: unknown) => call<T>(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

type StoryReq = { presetId: string } | { story: StoryInput };

export const api = {
  analyze: (b: StoryReq) => post<StoryPayload>("/api/analyze", b),
  narrate: (b: StoryReq) => post<{ narrative: Narrative; hood: Hood }>("/api/narrate", b),
  publish: (b: StoryReq) => post<{ slug: string; url: string; created: boolean; payload: StoryPayload }>("/api/publish", b),
  story: (slug: string) => call<StoryPayload>("/api/story?slug=" + encodeURIComponent(slug)),
  archive: (limit = 24) => call<{ items: ArchiveItem[]; total: number; hood: Hood }>("/api/archive?limit=" + limit),
};
