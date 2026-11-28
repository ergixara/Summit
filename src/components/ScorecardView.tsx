import { useState } from "react";
import type { Analysis } from "../analytics/performance";
import { formatMetric, type Habit, type KeyMetric, type State } from "../analytics/state";
import { ExplainPanel, type Explanation } from "./Explain";
import { Section, SourceTag } from "./PageUI";
import { Sparkline } from "./Sparkline";
import { DeltaPill, PetalChart, ScoreBar } from "./Viz";

function delta(m: KeyMetric): { text: string; good: boolean | null } {
  if (m.current === null || m.previous === null || m.previous === 0) return { text: "—", good: null };
  const change = m.current - m.previous;
  const pct = (change / Math.abs(m.previous)) * 100;
  if (Math.abs(pct) < 1) return { text: "±0%", good: null };
  return { text: `${pct > 0 ? "+" : ""}${pct.toFixed(0)}%`, good: m.better ? (change > 0) === (m.better === "higher") : null };
}
const habitExplanation = (h: Habit): Explanation => ({ title: h.label, now: [{ label: "You, last 4 weeks", value: h.current }], instead: h.target, why: h.why, evidence: h.evidence });

/** Scorecard against your own history, habits against evidence-based targets, and key metrics with one-year trends. */
export function ScorecardView({ analysis, state }: { analysis: Analysis; state: State }) {
  const [category, setCategory] = useState<string | null>(null);
  const [explain, setExplain] = useState<Explanation | null>(null);
  const selected = analysis.scorecard.find((c) => c.key === category);
  return (
    <>
      <Section title="Scorecard" note="Each petal is 0–100 against your own last 12 months. Select a category for what drives it.">
        <div className="petals">
          <PetalChart categories={analysis.scorecard} selected={category} onSelect={(k) => setCategory(k === category ? null : k)} />
          <div>
            <ul className="score-list">
              {analysis.scorecard.map((c) => (
                <li key={c.key} className={c.key === category ? "on" : ""} onClick={() => setCategory(c.key === category ? null : c.key)}>
                  <span>{c.label} {c.trend === "up" ? <span className="good">↑</span> : c.trend === "down" ? <span className="bad">↓</span> : null}</span>
                  <ScoreBar score={c.score} />
                  <span className="num"><b>{c.score ?? "—"}</b></span>
                </li>
              ))}
            </ul>
            {selected && (
              <div className="effect mt">
                <header><b>{selected.label}</b><span className="muted small">{selected.status}</span></header>
                <p>{selected.definition}</p>
                {selected.components.map((c) => <div key={c.key} className="row small" style={{ marginTop: 4 }}><span className="muted">{c.label}</span><span className="num">{c.display} <span className="muted">(6 wk ago {c.previousDisplay})</span></span></div>)}
              </div>
            )}
          </div>
        </div>
      </Section>
      <Section title="What you do vs what works" note="Your last 4 complete weeks against evidence-based targets. Select one for the reasoning.">
        <div className="rows rows-2">
          {state.habits.map((h) => (
            <button className="rowcard habit" key={h.key} onClick={() => setExplain(habitExplanation(h))}>
              <span className={`dot ${h.ok === null ? "" : h.ok ? "dot-good" : "dot-bad"}`} aria-label={h.ok === null ? "unknown" : h.ok ? "on target" : "off target"} />
              <div><div className="title">{h.label}</div><div className={`you ${h.ok === false ? "bad" : h.ok ? "good" : ""}`}>You: {h.current}</div><div className="desc">Target: {h.target}</div></div>
            </button>
          ))}
        </div>
      </Section>
      <Section title="Key metrics" note="Last 28 days, change against the 28 days before, and the 28-day value every 2 weeks over the past year.">
        <div className="stat-grid">
          {state.keyMetrics.map((m) => {
            const d = delta(m);
            return (
              <div className="stat" key={m.key}>
                <span className="stat-label">{m.label}<SourceTag source={m.source} /></span>
                <div className="row" style={{ alignItems: "baseline" }}><strong>{m.current === null ? "—" : formatMetric(m.format, m.current)}</strong><DeltaPill text={d.text} good={d.good} /></div>
                <Sparkline data={m.trend.map((p) => p.value)} width={180} height={26} color="var(--accent)" />
                <small>before: {m.previous === null ? "—" : formatMetric(m.format, m.previous)}</small>
              </div>
            );
          })}
        </div>
      </Section>
      <ExplainPanel explanation={explain} onClose={() => setExplain(null)} />
    </>
  );
}
