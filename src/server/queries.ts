/**
 * Every SQL statement Yearmark runs. The Postgres store executes these; the
 * local-preview store evaluates the same contract in memory and logs the same text.
 */
import { sql, type SqlQuery } from "./sql.ts";
import { CAPTIONS_V } from "./records.ts";

export const MONTH_NUMS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

export const Queries = {
  draftLag: (values: number[]): SqlQuery => sql`
    WITH draft_months AS (
      SELECT 0 AS yearmark_id, t.month_num, t.value
      FROM unnest(${MONTH_NUMS}::int[], ${values}::numeric[]) AS t(month_num, value)
    )
    SELECT month_num, value,
      value - LAG(value) OVER (PARTITION BY yearmark_id ORDER BY month_num) AS delta
    FROM draft_months ORDER BY month_num`,

  storedLag: (yearmarkId: number): SqlQuery => sql`
    SELECT month_num, value, milestone,
      value - LAG(value) OVER (PARTITION BY yearmark_id ORDER BY month_num) AS delta
    FROM yearmark_months WHERE yearmark_id = ${yearmarkId} ORDER BY month_num`,

  standing: (steady: number, streak: number, finish: number, excludeSlug: string): SqlQuery => sql`
    WITH h2 AS (
      SELECT yearmark_id, SUM(value) FILTER (WHERE month_num > 6) AS h2_value
      FROM yearmark_months GROUP BY yearmark_id
    ), pool AS (
      SELECT y.slug, y.longest_streak,
        COALESCE(y.total_value / 12 / NULLIF(y.peak_value, 0), 0)::numeric AS steadiness,
        COALESCE(h2.h2_value / NULLIF(y.total_value, 0), 0) AS finish_share
      FROM yearmarks y LEFT JOIN h2 ON h2.yearmark_id = y.id
      WHERE y.year = 2026 AND y.slug <> ${excludeSlug}
      UNION ALL SELECT '~this-story', ${streak}::int, ${steady}::numeric, ${finish}::numeric
    ), ranked AS (
      SELECT slug,
        PERCENT_RANK() OVER (ORDER BY steadiness) AS steady_rank,
        DENSE_RANK() OVER (ORDER BY steadiness DESC) AS steady_tier,
        DENSE_RANK() OVER (ORDER BY longest_streak DESC) AS streak_rank,
        PERCENT_RANK() OVER (ORDER BY finish_share) AS finish_rank,
        DENSE_RANK() OVER (ORDER BY finish_share DESC) AS finish_tier,
        COUNT(*) OVER () AS pool_size
      FROM pool
    )
    SELECT steady_rank, steady_tier, streak_rank, finish_rank, finish_tier, pool_size FROM ranked WHERE slug = '~this-story'`,

  seasonality: (): SqlQuery => sql`
    SELECT m.month_num,
      ROUND(AVG(m.value / NULLIF(y.total_value, 0)) * 100, 1) AS avg_share_pct,
      COUNT(DISTINCT y.id) AS stories
    FROM yearmark_months m JOIN yearmarks y ON y.id = m.yearmark_id
    WHERE y.year = 2026
    GROUP BY m.month_num ORDER BY m.month_num`,

  counts: (): SqlQuery => sql`
    SELECT (SELECT COUNT(*) FROM yearmarks)::int AS yearmarks,
      (SELECT COUNT(*) FROM yearmark_months)::int AS yearmark_months,
      (SELECT COUNT(*) FROM ai_cache)::int AS ai_cache`,

  archive: (limit: number): SqlQuery => sql`
    SELECT slug, preset_id, title, owner_alias, category, unit_label, total_value,
      peak_month, longest_streak, archetype_title, is_seed, created_at,
      COUNT(*) OVER () AS total_rows
    FROM yearmarks WHERE year = 2026
    ORDER BY created_at DESC, id DESC LIMIT ${limit}`,

  storyBySlug: (slug: string): SqlQuery => sql`
    SELECT id, slug, preset_id, title, owner_alias, category, unit_label,
      archetype_title, archetype_tagline, captions_json, created_at
    FROM yearmarks WHERE slug = ${slug}`,

  storyByHash: (hash: string): SqlQuery => sql`
    SELECT id, slug, created_at FROM yearmarks WHERE content_hash = ${hash}`,

  insertYearmark: (r: InsertRow): SqlQuery => sql`
    INSERT INTO yearmarks (slug, content_hash, preset_id, title, owner_alias, category, unit_label, year,
      total_value, active_months, peak_month, peak_value, longest_streak, turning_point_month,
      turning_point_delta, archetype_title, archetype_tagline, captions_json, is_seed)
    VALUES (${r.slug}, ${r.hash}, ${r.presetId}, ${r.title}, ${r.alias}, ${r.category}, ${r.unit}, 2026,
      ${r.total}, ${r.activeMonths}, ${r.peakMonth}, ${r.peakValue}, ${r.longestStreak}, ${r.turningPointMonth},
      ${r.turningPointDelta}, ${r.archetypeTitle}, ${r.archetypeTagline}, ${r.captionsJson}::jsonb, ${r.isSeed})
    ON CONFLICT (content_hash) DO UPDATE SET
      captions_json = EXCLUDED.captions_json,
      archetype_title = EXCLUDED.archetype_title,
      archetype_tagline = EXCLUDED.archetype_tagline
    WHERE yearmarks.captions_json->>'source' = 'deterministic'
      AND EXCLUDED.captions_json->>'source' <> 'deterministic'
    RETURNING id, slug, created_at, (xmax = 0) AS inserted`,

  /** Permalink hydration: swap deterministic (or pre-v2 AI) copy for validated cached AI copy. Idempotent, never touches current AI copy. */
  upgradeCaptions: (slug: string, captionsJson: string, archetypeTitle: string, archetypeTagline: string): SqlQuery => sql`
    UPDATE yearmarks SET captions_json = ${captionsJson}::jsonb,
      archetype_title = ${archetypeTitle}, archetype_tagline = ${archetypeTagline}
    WHERE slug = ${slug} AND (captions_json->>'source' = 'deterministic' OR COALESCE((captions_json->>'v')::int, 1) < ${CAPTIONS_V}::int)
    RETURNING id`,

  insertMonths: (yearmarkId: number, values: number[], milestones: string[]): SqlQuery => sql`
    INSERT INTO yearmark_months (yearmark_id, month_num, value, milestone)
    SELECT ${yearmarkId}::int, t.month_num, t.value, t.milestone
    FROM unnest(${MONTH_NUMS}::int[], ${values}::numeric[], ${milestones}::text[]) AS t(month_num, value, milestone)
    ON CONFLICT (yearmark_id, month_num) DO NOTHING`,

  cacheGet: (key: string): SqlQuery => sql`
    UPDATE ai_cache SET hit_count = hit_count + 1
    WHERE cache_key = ${key} RETURNING model, response_json, latency_ms`,

  cachePut: (key: string, model: string, json: string, latencyMs: number | null): SqlQuery => sql`
    INSERT INTO ai_cache (cache_key, model, response_json, latency_ms)
    VALUES (${key}, ${model}, ${json}::jsonb, ${latencyMs})
    ON CONFLICT (cache_key) DO NOTHING`,

  rateHit: (ipHash: string, windowKey: string): SqlQuery => sql`
    INSERT INTO rate_limits (ip_hash, window_key, hit_count, updated_at)
    VALUES (${ipHash}, ${windowKey}, 1, NOW())
    ON CONFLICT (ip_hash, window_key) DO UPDATE SET
      hit_count = rate_limits.hit_count + 1, updated_at = NOW()
    RETURNING hit_count`,

  ratePrune: (): SqlQuery => sql`
    DELETE FROM rate_limits WHERE updated_at < NOW() - interval '1 day'`,
};

export interface InsertRow {
  slug: string; hash: string; presetId: string; title: string; alias: string; category: string; unit: string;
  total: number; activeMonths: number; peakMonth: number; peakValue: number; longestStreak: number;
  turningPointMonth: number | null; turningPointDelta: number | null;
  archetypeTitle: string; archetypeTagline: string; captionsJson: string; isSeed: boolean;
}
