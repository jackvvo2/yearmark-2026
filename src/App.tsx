import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { ArchiveItem, Hood, PresetId, QueryLog, StoryInput, StoryPayload } from "./lib/types.ts";
import { PRESETS, PRESET_IDS, presetStory } from "./lib/presets.ts";
import { MONTHS, MONTHS_SHORT, formatNum, monthName } from "./lib/months.ts";
import { LIMITS, monthsToText, normalizeStoryInput, parseCustomText } from "./lib/parse.ts";
import { api } from "./client/api.ts";
import { LagStrip, MonthBars, QuarterBars, Ring, SeasonCompare } from "./components/Charts.tsx";
import { strongestQuarterNote, strongestQuarters } from "./lib/stats.ts";
import { whoLine } from "./lib/labels.ts";
import { UnderTheHood } from "./components/Hood.tsx";

type Tab = PresetId | "custom";
const CARD_TITLES = ["The Headline", "Peak & Rhythm", "Streak & Turning Point", "Community Standing", "2026 Archetype & Share"];
const slugFromPath = () => window.location.pathname.match(/^\/s\/([a-z0-9-]{1,64})\/?$/)?.[1] ?? null;

const BLANK: StoryInput = {
  presetId: "custom", title: "My 2026", alias: "Alex Rivera", category: "Personal", unit: "wins",
  months: [4, 3, 5, 6, 4, 7, 8, 6, 5, 9, 7, 10].map((value, i) => ({ value, milestone: i === 0 ? "Started the year strong" : i === 9 ? "Best month yet" : "" })),
};

export default function App() {
  const [tab, setTab] = useState<Tab>("indie-maker");
  const [custom, setCustom] = useState<StoryInput>(BLANK);
  const [payload, setPayload] = useState<StoryPayload | null>(null);
  const [hood, setHood] = useState<Hood | null>(null);
  const [queries, setQueries] = useState<QueryLog[]>([]);
  const [card, setCard] = useState(0);
  const [busy, setBusy] = useState(false);
  const [narrating, setNarrating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [published, setPublished] = useState<{ slug: string; created: boolean } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [archive, setArchive] = useState<{ items: ArchiveItem[]; total: number }>({ items: [], total: 0 });
  const [permalink, setPermalink] = useState<string | null>(slugFromPath());
  const reqId = useRef(0);

  const refreshArchive = useCallback(() => {
    api.archive(24).then((a) => setArchive({ items: a.items, total: a.total })).catch(() => undefined);
  }, []);

  const build = useCallback(async (req: { presetId: string } | { story: StoryInput }) => {
    const id = ++reqId.current;
    setBusy(true); setError(null); setPublished(null);
    try {
      const p = await api.analyze(req);
      if (id !== reqId.current) return;
      setPayload(p); setHood(p.hood); setQueries(p.hood.queries); setCard(0);
      setBusy(false); setNarrating(true);
      const n = await api.narrate(req);
      if (id !== reqId.current) return;
      setPayload((cur) => (cur ? { ...cur, narrative: n.narrative } : cur));
      setHood(n.hood); setQueries((q) => [...q, ...n.hood.queries]);
    } catch (e) {
      if (id === reqId.current) setError((e as Error).message);
    } finally {
      if (id === reqId.current) { setBusy(false); setNarrating(false); }
    }
  }, []);

  const openPermalink = useCallback(async (slug: string) => {
    const id = ++reqId.current;
    setBusy(true); setError(null);
    try {
      const p = await api.story(slug);
      if (id !== reqId.current) return;
      setPayload(p); setHood(p.hood); setQueries(p.hood.queries); setCard(0);
      setPublished({ slug, created: false });
      if (p.story.presetId !== "custom") setTab(p.story.presetId);
    } catch (e) {
      if (id === reqId.current) setError((e as Error).message === "story not found" ? "That story link doesn't exist (yet). Build your own below." : (e as Error).message);
    } finally {
      if (id === reqId.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    refreshArchive();
    if (permalink) void openPermalink(permalink);
    else void build({ presetId: "indie-maker" });
    const onPop = () => {
      const s = slugFromPath();
      setPermalink(s);
      if (s) void openPermalink(s); else void build({ presetId: "indie-maker" });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const leavePermalink = () => {
    if (permalink) { window.history.pushState({}, "", "/"); setPermalink(null); }
  };

  const pick = (t: Tab) => {
    setTab(t);
    leavePermalink();
    if (t !== "custom") void build({ presetId: t });
  };

  const publish = async () => {
    if (!payload) return;
    setPublishing(true); setError(null);
    try {
      const res = await api.publish({ story: payload.story });
      setPayload(res.payload); setHood(res.payload.hood); setQueries(res.payload.hood.queries);
      setPublished({ slug: res.slug, created: res.created });
      window.history.pushState({}, "", res.url);
      setPermalink(res.slug);
      refreshArchive();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="shell">
      <header className="masthead">
        <a className="brand" href="/" onClick={(e) => { e.preventDefault(); setTab("indie-maker"); leavePermalink(); void build({ presetId: "indie-maker" }); }}>
          <img src="/favicon.svg" alt="" width={40} height={40} />
          <span>Yearmark <em>2026</em></span>
        </a>
        <p className="tagline">Turn twelve months into a five-card Year in Review — computed in <b>Netlify Database</b>, captioned by <b>Netlify AI Gateway</b>.</p>
      </header>

      {permalink && payload?.slug === permalink && (
        <div className="permabar" role="status">
          <span className="perma-text"><b>Permanent story</b><span className="perma-slug"> · /s/{permalink}</span> · published {new Date(payload.publishedAt ?? Date.now()).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
          <button className="btn ghost sm" onClick={() => { setTab("custom"); leavePermalink(); setPublished(null); }}>Make your own 2026</button>
        </div>
      )}

      <main className="layout">
        <div className="main-col">
          {!permalink && <Studio tab={tab} onPick={pick} custom={custom} setCustom={setCustom} onBuildCustom={(s) => { leavePermalink(); void build({ story: s }); }} busy={busy} />}
          {error && <p className="error" role="alert">{error}</p>}
          {payload ? (
            <Deck payload={payload} card={card} setCard={setCard} narrating={narrating} busy={busy}
              published={published} publishing={publishing} onPublish={publish} />
          ) : (
            <div className="deck skeleton" aria-busy="true"><p>Building your 2026…</p></div>
          )}
        </div>
        <SideCol><UnderTheHood hood={hood} queries={queries} busy={busy || narrating} /></SideCol>
      </main>

      <Archive items={archive.items} total={archive.total} current={payload?.slug ?? null} onOpen={(slug) => { window.history.pushState({}, "", "/s/" + slug); setPermalink(slug); void openPermalink(slug); window.scrollTo({ top: 0, behavior: "smooth" }); }} />

      <footer className="footer">
        <p>Yearmark 2026 · every preset person and place is fictional · built for Netlify Unwrapped (Year in review).</p>
        <p className="muted">Stack: Vite + React · Netlify Functions · Netlify Database (Postgres) · Netlify AI Gateway (gpt-5.4-nano) · zero API keys.</p>
      </footer>
    </div>
  );
}

/** Sticky Under the Hood column: on desktop it scrolls inside itself, so show a fade while more SQL is below. */
function SideCol({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLElement | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setMore(el.scrollHeight - el.clientHeight - el.scrollTop > 8);
    check();
    el.addEventListener("scroll", check, { passive: true });
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    window.addEventListener("resize", check);
    return () => { el.removeEventListener("scroll", check); ro.disconnect(); window.removeEventListener("resize", check); };
  }, []);
  return <aside className={"side-col" + (more ? " more" : "")} ref={ref} data-more={more ? "true" : "false"}>{children}</aside>;
}

function Studio({ tab, onPick, custom, setCustom, onBuildCustom, busy }: {
  tab: Tab | null; onPick: (t: Tab) => void; custom: StoryInput; setCustom: (s: StoryInput) => void; onBuildCustom: (s: StoryInput) => void; busy: boolean;
}) {
  const [paste, setPaste] = useState("");
  const [msgs, setMsgs] = useState<string[]>([]);
  const setField = (k: "title" | "alias" | "category" | "unit", v: string) => setCustom({ ...custom, [k]: v });
  const setMonth = (i: number, k: "value" | "milestone", v: string) => {
    const months = custom.months.map((m, j) => (j !== i ? m : k === "value" ? { ...m, value: v === "" ? 0 : Math.max(0, Number(v)) } : { ...m, milestone: v }));
    setCustom({ ...custom, months });
  };
  const applyPaste = () => {
    const r = parseCustomText(paste);
    if (r.filled === 0) { setMsgs(r.errors.length ? r.errors : ["Nothing to read yet — try lines like: Jan, 42, Launched v1"]); return; }
    setCustom({ ...custom, months: r.months });
    setMsgs(["Filled " + r.filled + " of 12 months from your paste.", ...r.errors]);
  };
  const submit = () => {
    const norm = normalizeStoryInput(custom);
    if (!norm.ok) { setMsgs([norm.error]); return; }
    setMsgs([]);
    onBuildCustom(norm.story);
  };
  return (
    <section className="studio" aria-label="Choose a 2026 story">
      <div className="picker" role="tablist">
        {PRESET_IDS.map((id) => (
          <button key={id} role="tab" aria-selected={tab === id} className={"pick" + (tab === id ? " on" : "")} onClick={() => onPick(id)} disabled={busy && tab === id}>
            <span className="pick-k">{PRESETS[id].category}</span>
            <span className="pick-t">{PRESETS[id].alias}</span>
            <span className="pick-u">{PRESETS[id].unit}</span>
          </button>
        ))}
        <button role="tab" aria-selected={tab === "custom"} className={"pick custom" + (tab === "custom" ? " on" : "")} onClick={() => onPick("custom")}>
          <span className="pick-k">Your own</span>
          <span className="pick-t">Custom 2026</span>
          <span className="pick-u">paste or edit</span>
        </button>
      </div>
      {tab && tab !== "custom" && <p className="blurb">{PRESETS[tab].blurb}</p>}
      {tab === "custom" && (
        <div className="editor">
          <div className="fields">
            {(["title", "alias", "category", "unit"] as const).map((k) => (
              <label key={k}><span>{k === "alias" ? "Name or alias" : k[0].toUpperCase() + k.slice(1)}</span>
                <input value={custom[k]} maxLength={LIMITS[k]} onChange={(e) => setField(k, e.target.value)} /></label>
            ))}
          </div>
          <details className="paste">
            <summary>Quick paste (CSV or text)</summary>
            <textarea rows={5} value={paste} placeholder={"Jan, 42, Launched v1\nFeb, 38\nMarch 51 Show HN"} onChange={(e) => setPaste(e.target.value)} aria-label="Paste monthly values" />
            <div className="row"><button className="btn ghost" onClick={applyPaste}>Fill months from paste</button>
              <button className="btn link" onClick={() => setPaste(monthsToText(custom.months))}>Copy current months into the box</button></div>
          </details>
          <div className="months">
            {custom.months.map((m, i) => (
              <div className="month" key={i}>
                <span className="m-name" title={MONTHS[i]}>{MONTHS_SHORT[i]}</span>
                <input type="number" min={0} inputMode="decimal" aria-label={MONTHS[i] + " value"} value={m.value} onChange={(e) => setMonth(i, "value", e.target.value)} />
                <input aria-label={MONTHS[i] + " milestone"} placeholder="milestone (optional)" maxLength={LIMITS.milestone} value={m.milestone} onChange={(e) => setMonth(i, "milestone", e.target.value)} />
              </div>
            ))}
          </div>
          {msgs.length > 0 && <ul className="msgs">{msgs.map((x, i) => <li key={i}>{x}</li>)}</ul>}
          <div className="row"><button className="btn gold" onClick={submit} disabled={busy}>Build my 2026 story</button>
            <button className="btn link" onClick={() => setCustom(presetStory("runner"))}>Start from a preset</button></div>
        </div>
      )}
    </section>
  );
}

function Deck({ payload, card, setCard, narrating, busy, published, publishing, onPublish }: {
  payload: StoryPayload; card: number; setCard: (n: number) => void; narrating: boolean; busy: boolean;
  published: { slug: string; created: boolean } | null; publishing: boolean; onPublish: () => void;
}) {
  const { story, stats, standing, narrative: nar } = payload;
  const start = useRef<number | null>(null);
  const go = useCallback((d: number) => setCard(Math.min(4, Math.max(0, card + d))), [card, setCard]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);
  const spotlightMonth = stats.turningPointMonth ?? stats.peakMonth;
  const spotlight = story.months[spotlightMonth - 1]?.milestone || story.months[stats.peakMonth - 1]?.milestone || "";
  const aiLabel = nar.source === "deterministic" ? "Deterministic copy · grounded ✓" : "AI · validated ✓";
  const link = published ? window.location.origin + "/s/" + published.slug : "";
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { setCopied(false); }
  };

  return (
    <section className={"deck" + (busy ? " dim" : "")} aria-roledescription="carousel" aria-label={story.alias + " 2026 story"}>
      <div className="progress" role="tablist" aria-label="Story cards">
        {CARD_TITLES.map((t, i) => (
          <button key={t} role="tab" aria-selected={card === i} aria-label={"Card " + (i + 1) + " of 5: " + t} title={t} className={"seg" + (i <= card ? " done" : "")} onClick={() => setCard(i)}><span /></button>
        ))}
      </div>
      <div className="deck-meta">
        <span className="eyebrow">{story.category} · {story.unit}</span>
        <span className="who">{whoLine(story.alias, story.title)}</span>
      </div>
      <article className="card" data-card={card + 1}
        onPointerDown={(e) => { start.current = e.clientX; }}
        onPointerUp={(e) => { if (start.current !== null) { const dx = e.clientX - start.current; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); } start.current = null; }}>
        <p className="card-k">{String(card + 1).padStart(2, "0")} · {CARD_TITLES[card]}</p>
        {card === 0 && (
          <div className="c-body">
            <h2 className="headline">{nar.headline}</h2>
            <div className="hero-num"><b>{formatNum(stats.total)}</b><span>{story.unit} in 2026 · {stats.activeMonths} active months</span></div>
            <MonthBars story={story} peakMonth={stats.peakMonth} turnMonth={stats.turningPointMonth} />
          </div>
        )}
        {card === 1 && (
          <div className="c-body">
            <div className="callout"><span className="big">{monthName(stats.peakMonth)}</span><span>peak month · {formatNum(stats.peakValue)} {story.unit}</span></div>
            <QuarterBars shares={stats.quarterShares} quarters={stats.quarters} unit={story.unit} />
            <SeasonCompare story={story} season={payload.seasonality} />
            <p className="note" data-testid="quarter-note">{strongestQuarterNote(stats)}{strongestQuarters(stats.quarters).length > 1 ? " (" + stats.quarterShares[strongestQuarters(stats.quarters)[0] - 1] + "% each)" : ""}.</p>
          </div>
        )}
        {card === 2 && (
          <div className="c-body">
            <div className="duo">
              <div className="stat"><b>{stats.longestStreak}</b><span>month streak{stats.streakStart ? " · " + MONTHS_SHORT[stats.streakStart - 1] + "–" + MONTHS_SHORT[(stats.streakEnd ?? 1) - 1] : ""}</span></div>
              <div className="stat coral"><b>{stats.turningPointDelta !== null ? "+" + formatNum(stats.turningPointDelta) : "—"}</b><span>biggest jump · {monthName(stats.turningPointMonth)}</span></div>
            </div>
            <LagStrip lag={payload.lag} unit={story.unit} />
            <p className="sql-note">Turning point from Postgres <code>LAG(value) OVER (PARTITION BY yearmark_id ORDER BY month_num)</code></p>
            {spotlight && <blockquote className="spot"><span>{monthName(spotlightMonth)} milestone</span>“{spotlight}”</blockquote>}
          </div>
        )}
        {card === 3 && (
          <div className="c-body standing">
            <Ring pct={standing.steadiness} label="steadiness" />
            <div className="stand-facts">
              <div className="stat"><b>#{standing.steadinessRank}</b><span>steadiness rank of {standing.poolSize} stories (avg month ÷ peak month)</span></div>
              <div className="stat"><b>{standing.finishShare}%</b><span>of the year landed Jul–Dec · finish rank #{standing.finishRank} of {standing.poolSize}</span></div>
              <div className="stat"><b>#{standing.streakRank}</b><span>streak tier of {standing.poolSize} stories</span></div>
              <div className="stat total"><b>{formatNum(stats.total)}</b><span>{story.unit} in 2026 · shown in its own unit, never ranked against other units</span></div>
              <p className="sql-note">Ranks use unit-free metrics only: <code>PERCENT_RANK() OVER (ORDER BY steadiness)</code>, <code>PERCENT_RANK() OVER (ORDER BY finish_share)</code> and <code>DENSE_RANK() OVER (ORDER BY longest_streak DESC)</code> across the live archive.</p>
            </div>
          </div>
        )}
        {card === 4 && (
          <div className="c-body share">
            <div className="badge"><span className="badge-k">2026 archetype</span><span className="badge-t">{nar.archetypeTitle}</span><span className="badge-s">{nar.archetypeTagline}</span></div>
            <div className="mini-stats">
              <div><b>{formatNum(stats.total)}</b><span>{story.unit}</span></div>
              <div><b>{monthName(stats.peakMonth)}</b><span>peak month</span></div>
              <div><b>{stats.longestStreak}</b><span>month streak</span></div>
            </div>
            <span className={"pill " + (nar.source === "deterministic" ? "pill-ivory" : "pill-ok")} data-testid="validated-pill">{narrating ? "writing captions…" : aiLabel}</span>
            <div className="share-box">
              {!published && <button className="btn gold" onClick={onPublish} disabled={publishing || busy} data-testid="publish">{publishing ? "Publishing…" : "Publish & Share"}</button>}
              {published && (
                <>
                  <p className="share-ok">{published.created ? "Published to the 2026 Community Archive." : "This story is already in the archive — here's its permanent link."}</p>
                  <div className="linkrow"><code data-testid="permalink">{link}</code><button className="btn ghost" onClick={copy}>{copied ? "Copied ✓" : "Copy Link"}</button></div>
                </>
              )}
            </div>
          </div>
        )}
        <p className="caption">{nar.captions[card]}</p>
      </article>
      <div className="deck-nav">
        <button className="btn ghost" onClick={() => go(-1)} disabled={card === 0} aria-label="Previous card">← Prev</button>
        <span className="count-label" data-testid="count">{card + 1} / 5<span className="hint"> · swipe or use ← →</span></span>
        <button className="btn ghost" onClick={() => go(1)} disabled={card === 4} aria-label="Next card">Next →</button>
      </div>
    </section>
  );
}

function Archive({ items, total, current, onOpen }: { items: ArchiveItem[]; total: number; current: string | null; onOpen: (slug: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, 5);
  return (
    <section className="archive" aria-label="2026 Community Archive">
      <div className="archive-head"><h2>2026 Community Archive</h2><span className="muted">{total} published {total === 1 ? "story" : "stories"} · newest first · from Postgres</span></div>
      <div className="wall">
        {shown.map((it) => (
          <a key={it.slug} href={"/s/" + it.slug} className={"tile" + (it.slug === current ? " current" : "")} onClick={(e) => { e.preventDefault(); onOpen(it.slug); }}>
            <span className="tile-k">{it.category}{it.isSeed ? " · seed" : ""}</span>
            <span className="tile-t">{it.alias}</span>
            <span className="tile-n">{formatNum(it.total)} <small>{it.unit}</small></span>
            <span className="tile-a">{it.archetypeTitle} · peak {MONTHS_SHORT[it.peakMonth - 1]}</span>
          </a>
        ))}
      </div>
      {items.length > 5 && <button className="btn ghost" onClick={() => setAll(!all)}>{all ? "Show fewer" : "Show all " + items.length}</button>}
    </section>
  );
}
