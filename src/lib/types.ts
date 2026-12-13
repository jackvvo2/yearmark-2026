export type PresetId = "indie-maker" | "bookstore" | "runner";
export type StoryPresetId = PresetId | "custom";

export interface MonthEntry { value: number; milestone: string }

/** What a person types or picks: 12 months of one number + optional milestone. */
export interface StoryInput {
  presetId: StoryPresetId;
  title: string;
  alias: string;
  category: string;
  unit: string;
  months: MonthEntry[]; // exactly 12, Jan..Dec 2026
}

export interface Stats {
  total: number;
  activeMonths: number;
  average: number;
  peakMonth: number; // 1..12
  peakValue: number;
  longestStreak: number;
  streakStart: number | null;
  streakEnd: number | null;
  turningPointMonth: number | null; // month with the biggest month-over-month jump
  turningPointDelta: number | null;
  quarters: [number, number, number, number];
  quarterShares: [number, number, number, number]; // % of total, 1 decimal
}

export interface Standing {
  steadiness: number; // 0..100, this story's average month as % of its peak month (unit-free)
  steadinessPercentile: number; // PERCENT_RANK() by steadiness (unit-free), * 100
  steadinessRank: number; // DENSE_RANK() by steadiness, 1 = steadiest
  finishShare: number; // 0..100, share of the year earned Jul–Dec (unit-free)
  finishRank: number; // DENSE_RANK() by second-half share, 1 = strongest finish
  streakRank: number; // DENSE_RANK() by longest streak (1 = longest)
  poolSize: number; // stories ranked, including this one
  finishPercentile: number; // PERCENT_RANK() by second-half share (unit-free), * 100
}

export interface SeasonPoint { month: number; avgSharePct: number; stories: number }
export interface LagPoint { month: number; value: number; delta: number | null }

export type NarrativeSource = "ai-gateway" | "ai-cache" | "deterministic";

export interface Narrative {
  headline: string;
  captions: string[]; // 5, one per card
  archetypeTitle: string;
  archetypeTagline: string;
  source: NarrativeSource;
  model: string | null;
  validated: boolean;
  cacheHit: boolean;
  note?: string;
}

export interface QueryLog { label: string; sql: string; ms: number; rows: number; error?: string }

export interface AiStatus {
  model: string;
  injected: boolean;
  outcome: "fresh" | "cache-hit" | "fallback";
  detail: string;
  /** Gateway generation time of the copy (the original call, also on a cache hit). */
  latencyMs: number | null;
  /** Cache hit only: how long this request's ai_cache lookup took. */
  cacheLatencyMs?: number | null;
  /** Cache hit only: how long the original gateway call took. */
  originalLatencyMs?: number | null;
}

export interface Hood {
  mode: "postgres" | "local-preview";
  queries: QueryLog[];
  counts: { yearmarks: number; yearmark_months: number; ai_cache: number };
  ai?: AiStatus;
  migrations: string[];
}

export interface StoryPayload {
  story: StoryInput;
  stats: Stats;
  lag: LagPoint[];
  standing: Standing;
  seasonality: SeasonPoint[];
  narrative: Narrative;
  slug: string | null;
  publishedAt: string | null;
  hood: Hood;
}

export interface ArchiveItem {
  slug: string;
  presetId: string;
  title: string;
  alias: string;
  category: string;
  unit: string;
  total: number;
  peakMonth: number;
  longestStreak: number;
  archetypeTitle: string;
  isSeed: boolean;
  createdAt: string;
}
