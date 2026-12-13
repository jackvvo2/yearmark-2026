import { useState, type ReactNode } from "react";
import type { Hood, QueryLog } from "../lib/types.ts";
import { latencyLabel } from "../lib/latency.ts";

interface Group { label: string; sql: string; count: number; rows: number; ms: number; error?: string }

export function groupQueries(logs: QueryLog[]): Group[] {
  const out: Group[] = [];
  for (const l of logs) {
    const g = out.find((x) => x.label === l.label && x.sql === l.sql);
    if (g) { g.count++; g.rows = l.rows; g.ms += l.ms; }
    else out.push({ label: l.label, sql: l.sql, count: 1, rows: l.rows, ms: l.ms, error: l.error });
  }
  return out;
}

/** Browsers may break after a hyphen; keep tokens like '~this-story' whole so SQL only wraps at spaces. */
export function noHyphenBreaks(sql: string): ReactNode[] {
  return sql.split(/(\S*-\S*)/).map((part, i) => (i % 2 === 1 ? <span key={i} className="nobr">{part}</span> : part));
}

export function UnderTheHood({ hood, queries, busy }: { hood: Hood | null; queries: QueryLog[]; busy: boolean }) {
  const [open, setOpen] = useState(() => typeof window === "undefined" || window.matchMedia("(min-width: 768px)").matches);
  const groups = groupQueries(queries);
  const pg = hood?.mode === "postgres";
  const ai = hood?.ai;
  return (
    <details className="hood" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} data-testid="hood">
      <summary>
        <span className="hood-title">Under the Hood</span>
        <span className={"pill " + (pg ? "pill-gold" : "pill-ivory")}>{hood ? (pg ? "mode: postgres" : "mode: local-preview") : "loading"}</span>
      </summary>
      <div className="hood-body" aria-busy={busy}>
        <p className="hood-lede">
          {pg
            ? "Netlify Database (Postgres) answered every number on these cards. These are the exact statements that ran."
            : "Local preview: no NETLIFY_DB_URL on this machine, so an in-memory store answers the same API and logs the same SQL. On Netlify it switches to Postgres automatically."}
        </p>

        <h3>Live row counts</h3>
        <div className="counts">
          {(["yearmarks", "yearmark_months", "ai_cache"] as const).map((k) => (
            <div className="count" key={k}><b>{hood ? hood.counts[k].toLocaleString("en-US") : "…"}</b><span>{k}</span></div>
          ))}
        </div>

        <h3>Netlify AI Gateway</h3>
        <div className="ai-box">
          <div className="ai-line"><span className="mono">{ai?.model ?? "gpt-5.4-nano"}</span>
            {ai && <span className={"pill " + (ai.outcome === "fallback" ? "pill-ivory" : "pill-gold")}>{ai.outcome === "fresh" ? "fresh call" : ai.outcome === "cache-hit" ? "cache hit" : "deterministic copy"}</span>}
            {ai && ai.outcome !== "fallback" && <span className="pill pill-ok">validated ✓</span>}
          </div>
          <p>{ai ? ai.detail : "Captions are requested after the cards load."}</p>
          {ai && latencyLabel(ai) && <p className="ai-latency mono" data-testid="ai-latency">{latencyLabel(ai)}</p>}
          <p className="muted">Zero API keys in this repo · sha256 cache in ai_cache · invented-number validator.</p>
        </div>

        <h3>SQL · {queries.length} statements in {groups.length} groups</h3>
        <ol className="queries">
          {groups.map((g, i) => (
            <li key={i} className={g.error ? "q err" : "q"}>
              <div className="q-head"><span>{g.label}</span><span className="q-meta">{g.count > 1 ? "×" + g.count + " · " : ""}{g.rows} {g.rows === 1 ? "row" : "rows"}{pg ? " · " + g.ms + " ms" : ""}</span></div>
              <pre>{noHyphenBreaks(g.sql)}</pre>
              {g.error && <p className="q-error">{g.error}</p>}
            </li>
          ))}
        </ol>

        <h3>Migrations</h3>
        <ul className="migs">{(hood?.migrations ?? []).map((m) => <li key={m} className="mono">netlify/database/migrations/{m}</li>)}</ul>
      </div>
    </details>
  );
}
