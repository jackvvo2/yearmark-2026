# Yearmark 2026

**Interactive Year-in-Review story studio powered by Netlify Database & Netlify AI Gateway.**
Built for Netlify Unwrapped · Week 2 · theme **Year in review**.

Pick one of three fictional 2026 years (an indie maker, a neighborhood bookstore, a marathon runner) or paste your own twelve months, and Yearmark turns them into a swipeable five-card story:

| Card | What it shows | Where the number comes from |
| --- | --- | --- |
| 01 · The Headline | 2026 total, active months, monthly rhythm | story months |
| 02 · Peak & Rhythm | peak month, Q1–Q4 split, your seasonality vs. the community | Postgres GROUP BY month_num |
| 03 · Streak & Turning Point | longest active streak, biggest month-over-month jump, milestone | Postgres LAG(value) OVER (PARTITION BY yearmark_id ORDER BY month_num) |
| 04 · Community Standing | steadiness ring (average month ÷ peak month), steadiness rank, finish-strength share + rank, streak tier, and the story's own total in its own unit | Postgres PERCENT_RANK() / DENSE_RANK() over unit-free metrics only (raw totals are never ranked across units) |
| 05 · 2026 Archetype & Share | AI-written archetype + tagline, **Publish & Share** → permanent /s/<slug> | Netlify AI Gateway (gpt-5.4-nano) + Postgres |

There's no login wall. Every preset person and place is fictional.

## Primary primitive: Netlify Database (@netlify/database)

- netlify/database/migrations/0001_init.sql creates yearmarks, yearmark_months (FK, ON DELETE CASCADE), ai_cache (sha256 keys) and rate_limits (PRIMARY KEY (ip_hash, window_key)).
- 0002_seed_community.sql idempotently seeds three published stories (mina-2026, cedar-page-2026, devon-miles-2026), so the archive, percentiles and seasonality work on first load. It's generated from src/lib/presets.ts by npm run gen:seed, and a test fails if the SQL and the presets drift apart.
- **Publish & Share** writes the story plus its 12 months in two statements (INSERT … ON CONFLICT (content_hash) and a bulk unnest()). Publishing the same story twice gives back the same permalink.
- /s/<slug> is an SPA rewrite in netlify.toml. Opening it directly reloads the exact story from Postgres through GET /api/story.
- **Under the Hood** is open by default on desktop and tablet and collapsible on mobile. It shows every SQL statement that ran (wrapped, so it never scrolls sideways), grouped counts, live row counts, the data mode (postgres or local-preview) and the AI Gateway status.

## Netlify AI Gateway (zero API keys)

src/server/ai.ts calls new OpenAI() with no key and no base URL. On Netlify, the AI Gateway injects the credentials into every function.

- Replies are cached in ai_cache under sha256(task | model | prompt | facts), so a repeat story is a cache hit with no Gateway call.
- validateNarrativeNumbers rejects any AI draft that contains a number not already present in the computed facts.
- When the Gateway isn't injected yet, the call is rate-limited or a draft is rejected, the app shows clean deterministic copy. That copy is labelled as deterministic in the UI and is never written to the AI cache.
- Card 04's caption is always built from live Postgres ranks, so cached copy can't go stale as the archive grows.

## API (Netlify Functions v2)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | /api/analyze | {presetId} or {story} → stats, LAG() turning point, standing, seasonality, deterministic draft |
| POST | /api/narrate | AI Gateway captions + archetype (cached and validated) |
| POST | /api/publish | permanent slug (5 per minute per IP) |
| GET | /api/story?slug= | reload a published story |
| GET | /api/archive?limit= | 2026 Community Archive, newest first |
| GET | /api/health | mode, row counts, gateway status, migrations |

## Local development

    npm ci
    npm run check          # tsc --noEmit + vitest + vite build
    npm run scan:secrets   # 0 findings expected
    npm run build && npm run preview   # http://localhost:8888 (dist + the same API handlers)

When NETLIFY_DB_URL isn't set, the handlers fall back to a seeded in-memory store. That store answers the same API contract and logs the same SQL text, and Under the Hood labels the mode as local-preview. On Netlify, with Netlify Database enabled, the mode switches to postgres automatically.

The tests run the real migrations and every query against in-process Postgres (PGlite), drive each HTTP handler end to end, and check that the in-memory store gives the same answers as Postgres.

## Deploying (Netlify Free tier)

1. Create a Netlify project from this repo. The build command (npm run build) and publish directory (dist) come from netlify.toml.
2. Enable **Netlify Database** for the project. Migrations in netlify/database/migrations run on deploy.
3. AI Gateway credentials are injected automatically after the first production deploy. No environment variables are needed.

MIT licensed.
