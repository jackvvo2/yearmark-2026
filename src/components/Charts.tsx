import type { LagPoint, SeasonPoint, StoryInput } from "../lib/types.ts";
import { MONTHS_SHORT, formatNum, monthName } from "../lib/months.ts";

export function MonthBars({ story, peakMonth, turnMonth }: { story: StoryInput; peakMonth: number; turnMonth: number | null }) {
  const vals = story.months.map((m) => m.value);
  const max = Math.max(1, ...vals);
  const W = 480, H = 130, gap = 8, bw = (W - gap * 11) / 12;
  return (
    <svg className="bars" viewBox={"0 0 " + W + " " + (H + 18)} role="img" aria-label={"Monthly " + story.unit + " for 2026, peak in " + monthName(peakMonth)}>
      {vals.map((v, i) => {
        const h = Math.max(2, (v / max) * H);
        const cls = i + 1 === peakMonth ? "bar peak" : i + 1 === turnMonth ? "bar turn" : "bar";
        return (
          <g key={i}>
            <title>{MONTHS_SHORT[i] + ": " + formatNum(v) + " " + story.unit}</title>
            <rect className={cls} x={i * (bw + gap)} y={H - h} width={bw} height={h} rx={3} />
            <text className="bar-label" x={i * (bw + gap) + bw / 2} y={H + 14} textAnchor="middle">{MONTHS_SHORT[i][0]}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function QuarterBars({ shares, quarters, unit }: { shares: number[]; quarters: number[]; unit: string }) {
  const max = Math.max(1, ...shares);
  return (
    <div className="quarters">
      {shares.map((s, i) => (
        <div className="q-row" key={i}>
          <span className="q-name">Q{i + 1}</span>
          <span className="q-track"><span className="q-fill" style={{ width: (s / max) * 100 + "%" }} /></span>
          <span className="q-val">{s}% <small>· {formatNum(quarters[i])} {unit}</small></span>
        </div>
      ))}
    </div>
  );
}

export function SeasonCompare({ story, season }: { story: StoryInput; season: SeasonPoint[] }) {
  const total = story.months.reduce((a, m) => a + m.value, 0) || 1;
  const mine = story.months.map((m) => (m.value / total) * 100);
  const theirs = MONTHS_SHORT.map((_, i) => season.find((s) => s.month === i + 1)?.avgSharePct ?? 0);
  const max = Math.max(1, ...mine, ...theirs);
  const W = 480, H = 100, slot = W / 12, bw = slot / 2 - 3;
  return (
    <figure className="season">
      <svg viewBox={"0 0 " + W + " " + (H + 16)} role="img" aria-label="Your monthly share of the year compared with the community average">
        {mine.map((v, i) => (
          <g key={i}>
            <rect className="s-mine" x={i * slot + 2} y={H - (v / max) * H} width={bw} height={Math.max(1, (v / max) * H)} rx={2} />
            <rect className="s-comm" x={i * slot + 2 + bw + 2} y={H - (theirs[i] / max) * H} width={bw} height={Math.max(1, (theirs[i] / max) * H)} rx={2} />
            <text className="bar-label" x={i * slot + slot / 2} y={H + 13} textAnchor="middle">{MONTHS_SHORT[i][0]}</text>
          </g>
        ))}
      </svg>
      <figcaption><span className="lg"><span className="key mine" /> This story</span><span className="lg"><span className="key comm" /> Community avg · {season[0]?.stories ?? 0} stories · GROUP BY month</span></figcaption>
    </figure>
  );
}

/** Month-over-month change. Rises grow up from a zero line, dips hang below it (the line sits at the bottom when nothing ever fell). */
export function LagStrip({ lag, unit }: { lag: LagPoint[]; unit: string }) {
  const deltas = lag.map((p) => p.delta ?? 0);
  const max = Math.max(1, ...deltas.map(Math.abs));
  const best = deltas.indexOf(Math.max(...deltas));
  const hasDip = deltas.some((d) => d < 0);
  const zero = hasDip ? 50 : 100; // % from the top of the plot where the zero line sits
  const span = hasDip ? 50 : 100;
  return (
    <figure className="lag-fig">
      <div className="lag" role="img" aria-label={"Month-over-month change in " + unit + ", rises above the zero line and dips below it"}>
        <span className="lag-zero" style={{ top: zero + "%" }} aria-hidden="true" />
        {lag.slice(1).map((p) => {
          const d = p.delta ?? 0;
          const h = Math.max(d === 0 ? 0 : 3, (Math.abs(d) / max) * span);
          return (
            <span key={p.month} className={"lag-cell" + (p.month - 1 === best ? " best" : "") + (d < 0 ? " down" : "")} title={monthName(p.month) + ": " + (d >= 0 ? "+" : "") + formatNum(d)}>
              <span className="lag-bar" style={d < 0 ? { top: zero + "%", height: h + "%" } : { bottom: 100 - zero + "%", height: h + "%" }} />
              <span className="lag-m" style={{ top: "calc(100% + 3px)" }}>{MONTHS_SHORT[p.month - 1][0]}</span>
            </span>
          );
        })}
      </div>
      <figcaption>change vs prior month · line = zero{hasDip ? " · dips hang below it" : ""}</figcaption>
    </figure>
  );
}

export function Ring({ pct, label = "steadiness" }: { pct: number; label?: string }) {
  const r = 52, c = 2 * Math.PI * r;
  return (
    <svg className="ring" viewBox="0 0 128 128" role="img" aria-label={"Steadiness " + pct + " percent: the average month as a share of the peak month"}>
      <circle cx="64" cy="64" r={r} className="ring-bg" />
      <circle cx="64" cy="64" r={r} className="ring-fg" strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} transform="rotate(-90 64 64)" />
      <text x="64" y="62" textAnchor="middle" className="ring-num">{pct}%</text>
      <text x="64" y="82" textAnchor="middle" className="ring-sub">{label}</text>
    </svg>
  );
}
