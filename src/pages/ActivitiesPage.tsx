import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { KIND_LABEL } from "../analytics/running";
import { Chart } from "../components/Chart";
import { DataState, RangeControl, Section } from "../components/PageUI";
import type { Activity } from "../data/types";
import { formatDuration, formatPace } from "../lib/dates";
import { earliestDate, inRange, useRange } from "../lib/range";
import { useAnalysis } from "../lib/useAnalysis";

const TYPES: (Activity["type"] | "all")[] = ["all", "running", "strength", "cycling", "walking", "other"];

export function ActivitiesPage() {
  const { data, analysis } = useAnalysis();
  const navigate = useNavigate();
  const [type, setType] = useState<Activity["type"] | "all">("running");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const end = analysis?.end ?? "";
  const { range, state, setState } = useRange(earliestDate(data.activities), end, "all");
  const kinds = useMemo(() => new Map(analysis?.runs.map((r) => [r.run.id, r]) ?? []), [analysis]);
  const rows = inRange(data.activities, range).filter((a) => (type === "all" || a.type === type) && a.title.toLowerCase().includes(query.toLowerCase()) && (kind === "all" || kinds.get(a.id)?.kind === kind));
  const runs = rows.filter((a) => a.type === "running" && kinds.has(a.id)).sort((a, b) => a.date.localeCompare(b.date));
  const totalKm = rows.reduce((s, a) => s + (a.distanceKm ?? 0), 0);
  const totalTime = rows.reduce((s, a) => s + (a.durationSeconds ?? 0), 0);
  const open = (id: string) => navigate(`/activities/${encodeURIComponent(id)}`);
  return (
    <div className="page">
      <h1>Activities <small>{rows.length} shown · {totalKm.toFixed(0)} km · {formatDuration(totalTime)}</small></h1>
      <div className="filters">
        <RangeControl state={state} onChange={setState} range={range} />
        <select aria-label="Activity type" value={type} onChange={(e) => setType(e.target.value as typeof type)}>{TYPES.map((t) => <option key={t} value={t}>{t === "all" ? "All types" : t}</option>)}</select>
        <select aria-label="Run type" value={kind} onChange={(e) => setKind(e.target.value)} disabled={type !== "running"}><option value="all">All run types</option>{Object.entries(KIND_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select>
        <input type="search" placeholder="Search titles" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search activities" />
      </div>
      <DataState {...data} empty={!data.activities.length} />
      {runs.length > 2 && (
        <Section title="Heart rate against expected, every run" note="Below zero: lower heart rate than your recent runs predict for that speed (fitter, or easier conditions). Easy-to-steady runs only. Click a point to open the run.">
          <Chart label="Heart rate versus expected for each run" height={170} zoomable onSelect={open} yFormat={(v) => `${v > 0 ? "+" : ""}${v.toFixed(0)} bpm`} bands={[{ from: -2, to: 2 }]}
            series={[{ name: "Heart rate vs expected", type: "scatter", trend: true, color: "var(--accent)", points: runs.map((a) => ({ x: a.date, y: data.reportSummaries.get(a.id)?.hrResidual ?? null, id: a.id, note: a.title })) }]}
            emptyText="Needs at least 8 earlier easy runs before the first comparison." />
        </Section>
      )}
      <Section title="Log" note="Verdict: positive (+) and negative (−) findings from each run's post-processing.">
        <div className="scroll">
          <table className="t hover">
            <thead><tr><th>Date</th><th>Activity</th><th className="hide-sm">Type</th><th className="num">Km</th><th className="num hide-sm">Time</th><th className="num">Pace</th><th className="num hide-sm">HR</th><th className="num hide-sm">HR vs exp.</th><th className="num hide-sm">Load</th><th>Verdict</th></tr></thead>
            <tbody>
              {rows.map((a) => {
                const summary = data.reportSummaries.get(a.id);
                const classified = kinds.get(a.id);
                return (
                  <tr key={a.id} onClick={() => open(a.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && open(a.id)}>
                    <td className="nowrap"><span className="hide-sm">{a.date}</span><span className="show-sm">{a.date.slice(5).replace("-", "/")}</span></td>
                    <td>{a.title}</td>
                    <td className="muted hide-sm">{classified ? KIND_LABEL[classified.kind] : a.sport ?? a.type}</td>
                    <td className="num">{a.distanceKm ? a.distanceKm.toFixed(1) : "—"}</td>
                    <td className="num hide-sm">{formatDuration(a.durationSeconds)}</td>
                    <td className="num">{a.avgPaceSecondsPerKm ? formatPace(a.avgPaceSecondsPerKm).replace(" /km", "") : "—"}</td>
                    <td className="num hide-sm">{a.avgHeartRate ?? "—"}</td>
                    <td className={`num hide-sm ${summary?.hrResidual == null ? "" : summary.hrResidual < -1 ? "good" : summary.hrResidual > 1 ? "bad" : ""}`}>{summary?.hrResidual == null ? "—" : `${summary.hrResidual > 0 ? "+" : ""}${summary.hrResidual.toFixed(0)}`}</td>
                    <td className="num hide-sm">{a.trainingLoad?.toFixed(0) ?? "—"}</td>
                    <td className="nowrap">{summary ? <><span className="good">+{summary.positives}</span> <span className="bad">−{summary.negatives}</span></> : <span className="muted">—</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}
