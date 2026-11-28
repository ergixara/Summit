import { useState, type CSSProperties } from "react";
import type { ScoreCategory } from "../analytics/performance";
import { Icon } from "./Icon";

/** Headline number with faded decimals and unit. */
export function BigNumber({ value, digits = 1, unit, className = "big" }: { value: number | string | null; digits?: number; unit?: string; className?: string }) {
  if (value === null) return <div className={className}>—</div>;
  if (typeof value === "string") {
    const m = value.match(/^([^.:]*)([.:].*)?$/);
    return <div className={className}>{m?.[1] ?? value}<span className="dec">{m?.[2] ?? ""}</span>{unit && <span className="unit">{unit}</span>}</div>;
  }
  const [whole, dec] = value.toFixed(digits).split(".");
  return <div className={className}>{whole}{dec && <span className="dec">.{dec}</span>}{unit && <span className="unit">{unit}</span>}</div>;
}

/** Change pill: green when the change is an improvement, red when it is not, grey when direction has no meaning. */
export function DeltaPill({ text, good }: { text: string; good: boolean | null }) {
  const up = /^\+/.test(text);
  return (
    <span className={`pill ${good === null ? "" : good ? "pill-good" : "pill-bad"}`}>
      {text !== "—" && text !== "±0%" && <Icon name={up ? "up" : "down"} />}
      {text}
    </span>
  );
}

/** Gradient bar from where you are to a goal (Lerno). `value` and `goal` on the same scale. */
export function GoalBar({ value, goal, max, left, right }: { value: number; goal: number; max: number; left: string; right: string }) {
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
  return (
    <>
      <div className="goalbar" role="img" aria-label={`${left}; ${right}`}>
        <span style={{ width: pct(value) }} />
        <i style={{ left: pct(goal) }} />
      </div>
      <div className="goalbar-labels"><span>{left}</span><span>{right}</span></div>
    </>
  );
}

export interface GridDay {
  date: string;
  km: number;
  hard: boolean;
  verdict: "ready" | "easy" | "rest" | "unknown" | null;
}
const VERDICT_COLOR = { ready: "var(--good)", easy: "var(--warn)", rest: "var(--bad)", unknown: "var(--line-strong)" };
/**
 * Dot-matrix calendar (Lerno): one column per week, one dot per day. Dot size is
 * distance, colour is the session (violet easy, magenta hard), and a ring shows
 * that morning's recovery verdict.
 */
export function DotGrid({ days }: { days: GridDay[] }) {
  if (!days.length) return null;
  const max = Math.max(5, ...days.map((d) => d.km));
  // Start on a Monday so rows are weekdays.
  const first = new Date(`${days[0].date}T00:00:00Z`).getUTCDay();
  const pad = (first + 6) % 7;
  const cells: (GridDay | null)[] = [...Array(pad).fill(null), ...days];
  const weeks = Math.ceil(cells.length / 7);
  const months = Array.from({ length: weeks }, (_, w) => {
    const d = cells[w * 7] ?? cells[w * 7 + 6];
    const prev = w ? cells[(w - 1) * 7] ?? cells[(w - 1) * 7 + 6] : null;
    return d && (!prev || prev.date.slice(5, 7) !== d.date.slice(5, 7)) ? new Date(`${d.date}T00:00:00Z`).toLocaleString(undefined, { month: "short", timeZone: "UTC" }) : "";
  });
  return (
    <div>
      <div style={{ overflowX: "auto" }}>
        <div className="monthlabels">{months.map((m, i) => <span key={i}>{m}</span>)}</div>
        <div className="dotgrid" role="img" aria-label="Daily running distance and recovery over the last 26 weeks">
          {cells.map((d, i) => {
            if (!d) return <span key={`p${i}`} style={{ visibility: "hidden" }} />;
            const size = d.km > 0 ? 6 + Math.round((d.km / max) * 8) : 4;
            const color = d.km > 0 ? (d.hard ? "var(--accent-2)" : "var(--accent)") : "var(--line-strong)";
            const ring = d.verdict && d.verdict !== "unknown" ? `0 0 0 2px var(--bg), 0 0 0 3px ${VERDICT_COLOR[d.verdict]}` : "none";
            return <span key={d.date} title={`${d.date}: ${d.km ? `${d.km.toFixed(1)} km${d.hard ? " (hard)" : ""}` : "no run"}${d.verdict ? ` · recovery ${d.verdict}` : ""}`} style={{ "--d": `${size}px`, "--c": color, "--ring": d.km > 0 ? ring : "none" } as CSSProperties} />;
          })}
        </div>
      </div>
      <div className="dotlegend">
        <span><i style={{ background: "var(--accent)" }} />Easy / long run</span>
        <span><i style={{ background: "var(--accent-2)" }} />Hard run</span>
        <span>Bigger dot = longer run</span>
        <span><i style={{ border: "2px solid var(--good)" }} />Ring: recovered that morning</span>
        <span><i style={{ border: "2px solid var(--bad)" }} />Ring: under-recovered</span>
      </div>
    </div>
  );
}

/**
 * Petal chart (Lerno): one petal per scorecard category, length = score 0–100 against
 * your own last 12 months. The selected petal is highlighted with the gradient.
 */
export function PetalChart({ categories, onSelect, selected }: { categories: ScoreCategory[]; onSelect?: (key: string) => void; selected?: string | null }) {
  const [hover, setHover] = useState<string | null>(null);
  const active = hover ?? selected ?? null;
  const n = categories.length;
  const R = 104, inner = 20;
  const scored = categories.filter((c) => c.score !== null);
  const overall = scored.length ? Math.round(scored.reduce((s, c) => s + c.score!, 0) / scored.length) : null;
  const focus = categories.find((c) => c.key === active);
  return (
    <svg viewBox="-150 -150 300 300" role="img" aria-label="Scorecard by category">
      <defs>
        <linearGradient id="petal-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#7c5cff" />
          <stop offset="60%" stopColor="#c650f0" />
          <stop offset="100%" stopColor="#ff5c8a" />
        </linearGradient>
      </defs>
      {[25, 50, 75, 100].map((p) => <circle key={p} r={inner + ((R - inner) * p) / 100} fill="none" stroke="var(--chart-grid)" strokeDasharray={p === 100 ? "0" : "2 4"} />)}
      {categories.map((c, i) => {
        const angle = (i / n) * Math.PI * 2 - Math.PI / 2;
        const width = (Math.PI * 2) / n / 1.9;
        const len = inner + ((R - inner) * (c.score ?? 0)) / 100;
        const p = (a: number, r: number) => `${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`;
        const path = c.score === null ? "" : `M${p(angle - width, inner)} Q${p(angle - width * 1.15, len)} ${p(angle, len)} Q${p(angle + width * 1.15, len)} ${p(angle + width, inner)} Z`;
        const lx = Math.cos(angle) * (R + 24), ly = Math.sin(angle) * (R + 24);
        const on = active === c.key;
        const fill = on ? "url(#petal-grad)" : c.tone === "bad" ? "rgba(255,92,122,.55)" : c.tone === "good" ? "rgba(139,124,255,.75)" : "rgba(139,124,255,.4)";
        return (
          <g key={c.key} style={{ cursor: onSelect ? "pointer" : undefined }} onMouseEnter={() => setHover(c.key)} onMouseLeave={() => setHover(null)} onClick={() => onSelect?.(c.key)}>
            {path ? <path d={path} fill={fill} stroke={on ? "#fff" : "none"} strokeWidth={on ? 1 : 0} /> : <circle cx={Math.cos(angle) * (inner + 8)} cy={Math.sin(angle) * (inner + 8)} r={3} fill="var(--line-strong)" />}
            <text className="petal-label" x={lx} y={ly - 5} textAnchor="middle">{c.label.length > 12 ? c.label.split(" ")[0] : c.label}</text>
            <text className="petal-value" x={lx} y={ly + 11} textAnchor="middle" style={{ fontSize: 12 }}>{c.score ?? "—"}</text>
          </g>
        );
      })}
      <circle r={inner - 2} fill="var(--card-solid)" stroke="var(--line-strong)" />
      <text className="petal-value" textAnchor="middle" y={focus ? 2 : 5} style={{ fontSize: 15 }}>{focus ? focus.score ?? "—" : overall ?? "—"}</text>
      {focus && <text className="petal-label" textAnchor="middle" y={13} style={{ fontSize: 7 }}>{focus.label.split(" ")[0]}</text>}
    </svg>
  );
}

/** Horizontal score bar used beside the petal chart. */
export function ScoreBar({ score }: { score: number | null }) {
  return <div className="bar-track"><div style={{ width: `${score ?? 0}%` }} /></div>;
}
