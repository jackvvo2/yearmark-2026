import type { Narrative, Stats, StoryInput } from "../lib/types.ts";
import type { InsertRow } from "./queries.ts";

export interface StoredCaptions { headline: string; captions: string[]; source: Narrative["source"]; model: string | null; validated: boolean }

export interface PublishRecord extends InsertRow { values: number[]; milestones: string[]; createdAt?: string }

export function toPublishRecord(story: StoryInput, stats: Stats, narrative: Narrative, slug: string, hash: string, isSeed = false): PublishRecord {
  const captions: StoredCaptions = { headline: narrative.headline, captions: narrative.captions, source: narrative.source, model: narrative.model, validated: narrative.validated };
  return {
    slug, hash, presetId: story.presetId, title: story.title, alias: story.alias, category: story.category, unit: story.unit,
    total: stats.total, activeMonths: stats.activeMonths, peakMonth: stats.peakMonth, peakValue: stats.peakValue,
    longestStreak: stats.longestStreak, turningPointMonth: stats.turningPointMonth, turningPointDelta: stats.turningPointDelta,
    archetypeTitle: narrative.archetypeTitle, archetypeTagline: narrative.archetypeTagline,
    captionsJson: JSON.stringify(captions), isSeed,
    values: story.months.map((m) => m.value), milestones: story.months.map((m) => m.milestone),
  };
}
