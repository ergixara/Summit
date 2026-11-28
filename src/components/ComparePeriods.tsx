import { useMemo, useState } from "react";
import { comparePeriods, type CompareRow, type Period } from "../analytics/compare";
import type { Coaching } from "../analytics/coaching";
import type { Analysis } from "../analytics/performance";
import type { DailyMetric } from "../data/types";
import { formatPace, shiftDate } from "../lib/dates";
import { Section } from "./PageUI";

const PRESETS = [
  { key: "7", label: "Last 7 days" }, { key: "30", label: "Last 30 days" }, { key: "90", label: "Last 90 days" }, { key: "182", label: "Last 6 months" },
  { key: "365", label: "Last year" }, { key: "all", label: "All history" }, { key: "block", label: "This phase vs the one before" }, { key: "custom", label: "Custom" },
] as const;
type Key = (typeof PRESETS)[number]["key"];

const fmt = (f: CompareRow["format"], v: number | null): string => {
  if (v === null) return "—";
  switch (f) {
    case "km": return `${v.toFixed(1)} km`;
    case "kmw": return `${v.toFixed(1)} km/wk`;
    case "pace": return formatPace(v).replace(" /km", "/km");
    case "bpm": return `${v.toFixed(0)} bpm`;
    case "bpmDelta": return `${v > 0 ? "+" : ""}${v.toFixed(1)} bpm`;
    case "spm": return `${v.toFixed(0)} spm`;
    case "m": return `${v.toFixed(2)} m`;
    case "ms": return `${v.toFixed(0)} ms`;
    case "w": return `${v.toFixed(0)} W`;
    case "mkj": return `${v.toFixed(1)} m/kJ`;
    case "pct": return `${v.toFixed(1)}%`;
    case "c": return `${v.toFixed(0)} °C`;
    case "mpkm": return `${v.toFixed(1)} m/km`;
    case "h": return `${v.toFixed(2)} h`;
    case "count": return Number.isInteger(v) ? String(v) : v.toFixed(1);
    default: return v.toFixed(2);
  }
};
function change(r: CompareRow) {
  if (r.a === null || r.b === null) return { text: "", tone: "" };
  const d = r.a - r.b;
  if (Math.abs(d) < 1e-9) return { text: "same", tone: "" };
  const good = r.better === null ? null : (d > 0) === (r.better === "higher");
  const text = r.format === "pace" ? `${d < 0 ? "−" : "+"}${Math.abs(Math.round(d))} s/km` : r.b !== 0 && !["bpmDelta", "pct", "c"].includes(r.format) ? `${d > 0 ? "+" : ""}${Math.round((d / Math.abs(r.b)) * 100)}%` : `${d > 0 ? "+" : ""}${d.toFixed(1)}`;
  return { text, tone: good === null ? "" : good ? "good" : "bad" };
}
function Rows({ rows }: { rows: CompareRow[] }) {
  return (
    <table className="t">
      <tbody>
        {rows.map((r) => { const c = change(r); return (
          <tr key={r.key}><td>{r.label}{r.note && <div className="small muted">{r.note}</div>}</td><td className="num"><b>{fmt(r.format, r.a)}</b></td><td className="num muted">{fmt(r.format, r.b)}</td><td className={`num ${c.tone}`}>{c.text}</td></tr>
        ); })}
      </tbody>
    </table>
  );
}

/** Two periods side by side, run type by run type, with the conditions that make them hard to compare. */
export function ComparePeriods({ analysis, metrics, coaching, residualOf }: { analysis: Analysis; metrics: DailyMetric[]; coaching: Coaching | null; residualOf: (id: string) => number | null }) {
  const end = coaching?.asOf ?? analysis.end;
  const first = analysis.runs[0]?.run.date ?? end;
  const [key, setKey] = useState<Key>("30");
  const [custom, setCustom] = useState({ aStart: shiftDate(end, -29), aEnd: end, bStart: shiftDate(end, -59), bEnd: shiftDate(end, -30) });
  const periods = useMemo((): [Period, Period] | null => {
    if (key === "custom") return [{ start: custom.aStart, end: custom.aEnd, label: "Period A" }, { start: custom.bStart, end: custom.bEnd, label: "Period B" }];
    if (key === "block") {
      const blocks = coaching?.programme.history.blocks ?? [];
      const cur = blocks.find((b) => b.end === null), prev = [...blocks].reverse().find((b) => b.end !== null);
      if (!cur) return null;
      const days = Math.max(7, Math.round((Date.parse(end) - Date.parse(cur.start)) / 86400000) + 1);
      return [{ start: cur.start, end, label: "This phase" }, prev ? { start: prev.start, end: shiftDate(cur.start, -1), label: "Previous phase" } : { start: shiftDate(cur.start, -days), end: shiftDate(cur.start, -1), label: `${days} days before` }];
    }
    if (key === "all") {
      const mid = shiftDate(first, Math.round((Date.parse(end) - Date.parse(first)) / 86400000 / 2));
      return [{ start: shiftDate(mid, 1), end, label: "Second half of history" }, { start: first, end: mid, label: "First half" }];
    }
    const n = Number(key);
    return [{ start: shiftDate(end, -n + 1), end, label: PRESETS.find((p) => p.key === key)!.label.toLowerCase() }, { start: shiftDate(end, -2 * n + 1), end: shiftDate(end, -n), label: `the ${n} days before` }];
  }, [key, custom, coaching, end, first]);
  const result = useMemo(() => (periods ? comparePeriods(analysis.runs, metrics, periods[0], periods[1], residualOf) : null), [periods, analysis, metrics, residualOf]);
  return (
    <>
      <div className="filters">
        <select aria-label="Comparison" value={key} onChange={(e) => setKey(e.target.value as Key)}>{PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>
        {key === "custom" && (
          <>
            <label className="field-label">A from<input type="date" value={custom.aStart} onChange={(e) => setCustom({ ...custom, aStart: e.target.value })} /></label>
            <label className="field-label">A to<input type="date" value={custom.aEnd} onChange={(e) => setCustom({ ...custom, aEnd: e.target.value })} /></label>
            <label className="field-label">B from<input type="date" value={custom.bStart} onChange={(e) => setCustom({ ...custom, bStart: e.target.value })} /></label>
            <label className="field-label">B to<input type="date" value={custom.bEnd} onChange={(e) => setCustom({ ...custom, bEnd: e.target.value })} /></label>
          </>
        )}
        {periods && <span className="small muted">{periods[0].label}: {periods[0].start} → {periods[0].end} · vs {periods[1].label}: {periods[1].start} → {periods[1].end}</span>}
      </div>
      {!result ? <p className="muted">No phase recorded yet.</p> : (
        <>
          <div className="cols-2">
            <Section title="Training" note="All runs. Distance per week makes periods of different length comparable.">
              <div className="scroll"><Rows rows={result.overall} /></div>
            </Section>
            <Section title="Recovery and health" note="Daily averages from Garmin.">
              <div className="scroll"><Rows rows={result.recovery} /></div>
            </Section>
          </div>
          <p className="small muted">Run types are compared only with the same type, so an interval session is never compared with an easy run. Columns: {periods![0].label}, {periods![1].label}, change.</p>
          <div className="cols-2">
            {result.groups.map((g) => (
              <Section key={g.key} title={`${g.label} · ${g.runsA} vs ${g.runsB} runs`}>
                {g.caveats.length > 0 && <ul className="small warn" style={{ marginTop: 0 }}>{g.caveats.map((c) => <li key={c}>{c}</li>)}</ul>}
                <div className="scroll"><Rows rows={g.rows} /></div>
              </Section>
            ))}
          </div>
        </>
      )}
    </>
  );
}
