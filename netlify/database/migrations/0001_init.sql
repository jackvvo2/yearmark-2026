-- Yearmark 2026 schema. Netlify Database applies migrations in this folder on every deploy.
-- Every statement is idempotent so a re-run is a no-op.

-- One published 2026 Year-in-Review story (seeded community stories have is_seed = TRUE).
CREATE TABLE IF NOT EXISTS yearmarks (
  id                  SERIAL PRIMARY KEY,
  slug                TEXT NOT NULL UNIQUE,               -- permanent /s/<slug> permalink
  content_hash        TEXT NOT NULL UNIQUE,               -- sha256 of the story: publishing the same story twice reuses it
  preset_id           TEXT NOT NULL,                      -- indie-maker | bookstore | runner | custom
  title               TEXT NOT NULL,
  owner_alias         TEXT NOT NULL,
  category            TEXT NOT NULL,
  unit_label          TEXT NOT NULL,
  year                INTEGER NOT NULL DEFAULT 2026 CHECK (year = 2026),
  total_value         NUMERIC(14, 2) NOT NULL CHECK (total_value >= 0),
  active_months       INTEGER NOT NULL CHECK (active_months BETWEEN 0 AND 12),
  peak_month          INTEGER NOT NULL CHECK (peak_month BETWEEN 1 AND 12),
  peak_value          NUMERIC(14, 2) NOT NULL,
  longest_streak      INTEGER NOT NULL CHECK (longest_streak BETWEEN 0 AND 12),
  turning_point_month INTEGER CHECK (turning_point_month BETWEEN 2 AND 12),
  turning_point_delta NUMERIC(14, 2),
  archetype_title     TEXT NOT NULL,
  archetype_tagline   TEXT NOT NULL,
  captions_json       JSONB NOT NULL,                     -- {headline, captions[5], source, model, validated}
  is_seed             BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS yearmarks_year_total_idx ON yearmarks (year, total_value);
CREATE INDEX IF NOT EXISTS yearmarks_created_idx ON yearmarks (created_at DESC, id DESC);

-- The 12 monthly values behind each story (LAG() turning points + seasonality rollups read these).
CREATE TABLE IF NOT EXISTS yearmark_months (
  yearmark_id INTEGER NOT NULL REFERENCES yearmarks(id) ON DELETE CASCADE,
  month_num   SMALLINT NOT NULL CHECK (month_num BETWEEN 1 AND 12),
  value       NUMERIC(14, 2) NOT NULL CHECK (value >= 0),
  milestone   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (yearmark_id, month_num)
);

-- Validated AI Gateway replies, keyed by sha256(task | model | prompt | facts). Deterministic copy is never stored here.
CREATE TABLE IF NOT EXISTS ai_cache (
  cache_key     TEXT PRIMARY KEY CHECK (char_length(cache_key) = 64),
  model         TEXT NOT NULL,
  response_json JSONB NOT NULL,
  latency_ms    INTEGER,
  hit_count     INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Fixed-window limiter for AI calls and publishing (ip_hash is a salted sha256, never a raw IP).
CREATE TABLE IF NOT EXISTS rate_limits (
  ip_hash    TEXT NOT NULL,
  window_key TEXT NOT NULL,
  hit_count  INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (ip_hash, window_key)
);
CREATE INDEX IF NOT EXISTS rate_limits_updated_idx ON rate_limits (updated_at);
