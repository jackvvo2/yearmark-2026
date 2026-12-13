import type { Narrative, Stats, StoryInput } from "../lib/types.ts";
import type { InsertRow } from "./queries.ts";

/** Bump when the copy contract changes so older stored AI captions are re-hydrated from ai_cache (v2: quarter ties). */
export const CAPTIONS_V = 2;

export interface StoredCaptions { headline: string; captions: string[]; source: Narrative["source"]; model: string | null; validated: boolean; v?: number }

/** Deterministic copy, or AI copy written before the current contract: hydrate from ai_cache when possible. */
export const captionsNeedUpgrade = (c: StoredCaptions) => c.source === "deterministic" || (c.v ?? 1) < CAPTIONS_V;

export interface PublishRecord extends InsertRow { values: number[]; milestones: string[]; createdAt?: string }

export function toPublishRecord(story: StoryInput, stats: Stats, narrative: Narrative, slug: string, hash: string, isSeed = false): PublishRecord {
  const captions: StoredCaptions = { headline: narrative.headline, captions: narrative.captions, source: narrative.source, model: narrative.model, validated: narrative.validated, ...(isSeed ? {} : { v: CAPTIONS_V }) };
  return {
    slug, hash, presetId: story.presetId, title: story.title, alias: story.alias, category: story.category, unit: story.unit,
    total: stats.total, activeMonths: stats.activeMonths, peakMonth: stats.peakMonth, peakValue: stats.peakValue,
    longestStreak: stats.longestStreak, turningPointMonth: stats.turningPointMonth, turningPointDelta: stats.turningPointDelta,
    archetypeTitle: narrative.archetypeTitle, archetypeTagline: narrative.archetypeTagline,
    captionsJson: JSON.stringify(captions), isSeed,
    values: story.months.map((m) => m.value), milestones: story.months.map((m) => m.milestone),
  };
}
