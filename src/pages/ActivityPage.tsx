import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { activityEvidence } from "../analytics/activity";
import type { Source } from "../analytics/performance";
import { READINESS_RULES } from "../analytics/recovery";
import type { ActivityReport, Comparison } from "../analytics/report";
import { downsample, type RunDynamics } from "../analytics/streams";
import { Chart } from "../components/Chart";
import { ExplainPanel, type Explanation } from "../components/Explain";
import { DataState, EmptyView, EvidenceList, Section, SourceTag } from "../components/PageUI";
import { Sparkline } from "../components/Sparkline";
import { BigNumber } from "../components/Viz";
import { provider } from "../data";
import { analyseActivity as requestNarrative, getStatus } from "../data/api";
import type { Activity, ActivityDetail, Streams } from "../data/types";
import { useSummitData } from "../data/useSummitData";
import { formatDuration, formatPace } from "../lib/dates";
import { isMeasured } from "../lib/measurements";

const paceKm = (seconds: number) => formatPace(seconds).replace(" /km", "/km");
const VERDICT = { ready: "ready for quality", easy: "easy only", rest: "rest or very easy", unknown: "not enough overnight data" };

/** The recorded route drawn to scale. No map tiles are requested, so your locations never leave this computer. */
function RouteMap({ streams }: { streams: Streams }) {
  const path = useMemo(() => {
    const points: [number, number][] = [];
    for (let i = 0; i < streams.t.length; i++) {
      const lat = streams.lat?.[i], lon = streams.lon?.[i];
      if (lat != null && lon != null) points.push([lon, lat]);
    }
    if (points.length < 2) return null;
    const scale = Math.cos((points[0][1] * Math.PI) / 180);
    const xs = points.map((p) => p[0] * scale), ys = points.map((p) => -p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const size = Math.max(maxX - minX, maxY - minY) || 1e-6;
    const map = (i: number): [number, number] => [20 + ((xs[i] - minX + (size - (maxX - minX)) / 2) / size) * 560, 20 + ((ys[i] - minY + (size - (maxY - minY)) / 2) / size) * 320];
    return { d: points.map((_, i) => `${i ? "L" : "M"}${map(i)[0].toFixed(1)},${map(i)[1].toFixed(1)}`).join(" "), start: map(0), end: map(points.length - 1) };
  }, [streams]);
  if (!path) return <p className="muted">No GPS track was recorded for this activity.</p>;
  return (
    <svg viewBox="0 0 600 360" className="route" role="img" aria-label="Route of the activity (no map service is contacted)">
      <path d={path.d} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={path.start[0]} cy={path.start[1]} r="5" fill="var(--good)" />
      <circle cx={path.end[0]} cy={path.end[1]} r="5" fill="var(--bad)" />
    </svg>
  );
}

interface Field {
  label: string;
  value: (a: Activity) => string | null;
  source?: Source;
}
const n = (value: number | null | undefined, format: (v: number) => string) => (isMeasured(value) ? format(value) : null);
const FIELDS: Field[] = [
  { label: "Distance", value: (a) => n(a.distanceKm, (v) => `${v.toFixed(2)} km`) },
  { label: "Time", value: (a) => n(a.durationSeconds, formatDuration) },
  { label: "Moving time", value: (a) => n(a.movingSeconds, formatDuration) },
  { label: "Elapsed time", value: (a) => n(a.elapsedSeconds, formatDuration) },
  { label: "Average pace", value: (a) => n(a.avgPaceSecondsPerKm, paceKm) },
  { label: "Best pace", value: (a) => n(a.bestPaceSecondsPerKm, paceKm) },
  { label: "Grade-adjusted pace", value: (a) => n(a.gradeAdjustedPaceSecondsPerKm, paceKm) },
  { label: "Average speed", value: (a) => (isMeasured(a.distanceKm) && isMeasured(a.durationSeconds) && a.durationSeconds > 0 && a.distanceKm > 0 ? `${((a.distanceKm / a.durationSeconds) * 3600).toFixed(1)} km/h` : null), source: "summit" },
  { label: "Average heart rate", value: (a) => n(a.avgHeartRate, (v) => `${v.toFixed(0)} bpm`) },
  { label: "Maximum heart rate", value: (a) => n(a.maxHeartRate, (v) => `${v.toFixed(0)} bpm`) },
  { label: "Average cadence", value: (a) => n(a.cadenceSpm, (v) => `${v.toFixed(0)} spm`) },
  { label: "Maximum cadence", value: (a) => n(a.maxCadenceSpm, (v) => `${v.toFixed(0)} spm`) },
  { label: "Stride length", value: (a) => n(a.strideLengthM, (v) => `${v.toFixed(2)} m`) },
  { label: "Ground contact time", value: (a) => n(a.groundContactTimeMs, (v) => `${v.toFixed(0)} ms`) },
  { label: "Ground contact balance", value: (a) => n(a.groundContactBalanceLeft, (v) => `${v.toFixed(1)}% L / ${(100 - v).toFixed(1)}% R`) },
  { label: "Vertical oscillation", value: (a) => n(a.verticalOscillationCm, (v) => `${v.toFixed(1)} cm`) },
  { label: "Vertical ratio", value: (a) => n(a.verticalRatio, (v) => `${v.toFixed(1)}%`) },
  { label: "Running power", value: (a) => n(a.powerW, (v) => `${v.toFixed(0)} W`) },
  { label: "Elevation gain", value: (a) => n(a.elevationGainMeters, (v) => `${v.toFixed(0)} m`) },
  { label: "Elevation loss", value: (a) => n(a.elevationLossMeters, (v) => `${v.toFixed(0)} m`) },
  { label: "Calories", value: (a) => n(a.calories, (v) => `${v.toFixed(0)} kcal`) },
  { label: "Aerobic Training Effect", value: (a) => n(a.aerobicEffect, (v) => v.toFixed(1)) },
  { label: "Anaerobic Training Effect", value: (a) => n(a.anaerobicEffect, (v) => v.toFixed(1)) },
  { label: "Primary benefit", value: (a) => a.effectLabel?.replaceAll("_", " ").toLowerCase() ?? null },
  { label: "Exercise load", value: (a) => n(a.trainingLoad, (v) => v.toFixed(0)) },
  { label: "VO2 max", value: (a) => n(a.vo2Max, (v) => v.toFixed(0)) },
  { label: "Temperature", value: (a) => n(a.avgTempC, (v) => `${v.toFixed(0)}°C`) ?? (isMeasured(a.minTempC) && isMeasured(a.maxTempC) ? `${a.minTempC.toFixed(0)}–${a.maxTempC.toFixed(0)}°C` : null) },
  { label: "Respiration rate", value: (a) => n(a.respirationRate, (v) => `${v.toFixed(0)} brpm`) },
  { label: "Perceived effort", value: (a) => n(a.rpe, (v) => `${v.toFixed(0)} / 10`) },
  { label: "Body Battery change", value: (a) => n(a.bodyBatteryChange, (v) => `${v > 0 ? "+" : ""}${v.toFixed(0)}`) },
];

function PercentileBar({ c }: { c: Comparison }) {
  if (c.percentile === null) return <span className="muted small">{c.peers < 3 ? "too few runs" : "—"}</span>;
  return (
    <span className="pbar" title={`${c.percentile}th percentile among ${c.peers} comparable runs${c.better ? ` (${c.better} is better; right is better)` : ""}`}>
      <span className="pbar-track">
        <span className="pbar-mid" />
        <span className={`pbar-dot ${c.verdict === "better" ? "good" : c.verdict === "worse" ? "bad" : ""}`} style={{ left: `${c.percentile}%` }} />
      </span>
      <span className="num small">{c.percentile}</span>
    </span>
  );
}

const DYNAMICS: [keyof RunDynamics, string, string][] = [
  ["hrDriftPct", "Heart-rate drift, 2nd half vs 1st", "Rise in heart rate for the same running"],
  ["decouplingPct", "Decoupling (speed per beat lost)", "Under 5%: aerobically comfortable"],
  ["paceFadePct", "Pace fade, last third vs first", "Positive: slowed down"],
  ["paceVariabilityPct", "Pace variability", "Over 10%: uneven (normal for intervals)"],
  ["cadenceChangePct", "Cadence, last third vs first", "Negative: shorter, slower steps when tired"],
  ["groundContactChangePct", "Ground contact, last third vs first", "Positive: longer on the ground when tired"],
  ["verticalOscillationChangePct", "Vertical oscillation, last third vs first", "Positive: more bounce"],
  ["strideChangePct", "Stride length, last third vs first", "Negative: shorter strides"],
];

/** Remounted per activity and data source, so one activity's state never shows under another. */
export function ActivityPage() {
  const { id = "" } = useParams();
  const data = useSummitData();
  return <ActivityView key={`${data.source}:${id}`} id={id} />;
}
function ActivityView({ id }: { id: string }) {
  const navigate = useNavigate();
  const data = useSummitData();
  const [detail, setDetail] = useState<ActivityDetail | null | "missing">(null);
  const [report, setReport] = useState<ActivityReport | null>(null);
  const [error, setError] = useState("");
  const [explain, setExplain] = useState<Explanation | null>(null);
  const [narrative, setNarrative] = useState<{ text?: string; model?: string; notice?: string | null; busy?: boolean } | null>(null);
  const [tone, setTone] = useState<"positive" | "negative" | null>(null);
  const [aiReady, setAiReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (data.loading) return;
    const active = provider();
    active.getActivityDetail(id).then((d) => !cancelled && setDetail(d ?? "missing")).catch((e) => !cancelled && setError(e instanceof Error ? e.message : "The activity could not be loaded."));
    active.getActivityReport(id).then((r) => !cancelled && setReport(r)).catch(() => {});
    getStatus().then((s) => !cancelled && setAiReady(s.coach.configured)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [id, data.loading, data.source]);

  const loaded = detail && detail !== "missing" ? detail : null;
  const activity = loaded?.activity;
  const plan = data.plans.find((p) => p.activityId === id) ?? null;
  const chart = useMemo(() => (loaded?.streams ? downsample(loaded.streams, 500) : null), [loaded]);
  const byDistance = !!chart?.d?.some((d) => d != null);
  const x = (i: number) => (byDistance ? (chart!.d![i] ?? 0) / 1000 : chart!.t[i] / 60);
  const series = (values: (number | null)[] | undefined, map: (v: number) => number | null = (v) => v) => (values ?? []).map((v, i) => ({ x: x(i), y: v == null ? null : map(v) }));
  const xFormat = (v: number) => (byDistance ? `${v.toFixed(1)} km` : `${v.toFixed(0)} min`);
  const fields = activity ? FIELDS.map((f) => ({ ...f, text: f.value(activity) })) : [];
  const missing = activity?.type === "running" ? fields.filter((f) => f.text === null).map((f) => f.label.toLowerCase()) : [];
  const analysis = report?.analysis ?? null;
  const zoneTotal = analysis?.zoneSeconds?.reduce((sum, s) => sum + s, 0) ?? 0;
  const zones = data.hrZones;
  const readiness = report?.context.readiness ?? null;
  const generate = async () => {
    if (!activity || !analysis || !report) return;
    setNarrative({ busy: true });
    try {
      const comparisons = report.comparisons.map((c) => ({ metric: c.label, thisRun: c.display, yourMedian: c.peerDisplay, percentile: c.percentile, comparableRuns: c.peers, betterWhen: c.better }));
      const reply = await requestNarrative({ activityId: activity.id, context: { ...activityEvidence(activity, analysis, plan), comparisons, expectedHeartRate: report.expectedHr, context: report.context, summitConclusions: report.conclusions.map((c) => c.text) }, persist: data.source === "personal" });
      setNarrative({ text: reply.analysis, model: reply.model, notice: reply.notice });
    } catch (e) {
      setNarrative({ notice: e instanceof Error ? e.message : "The AI write-up could not be generated." });
    }
  };
  const kpis: [string, string][] = activity
    ? [["Distance", activity.distanceKm ? `${activity.distanceKm.toFixed(2)} km` : "—"], ["Time", formatDuration(activity.durationSeconds)], ["Pace", activity.avgPaceSecondsPerKm ? paceKm(activity.avgPaceSecondsPerKm) : "—"], ["Avg HR", activity.avgHeartRate ? `${activity.avgHeartRate} bpm` : "—"], ["Cadence", activity.cadenceSpm ? `${activity.cadenceSpm.toFixed(0)} spm` : "—"], ["Load", activity.trainingLoad?.toFixed(0) ?? "—"], ["Aerobic TE", activity.aerobicEffect?.toFixed(1) ?? "—"], ["Climb", isMeasured(activity.elevationGainMeters) ? `${activity.elevationGainMeters.toFixed(0)} m` : "—"]]
    : [];
  return (
    <div className="page">
      <button className="link" onClick={() => navigate(-1)}>← Back</button>
      {(data.loading || data.error) && <DataState {...data} empty={false} />}
      {error && <div role="alert" className="data-state">{error}</div>}
      {detail === "missing" && <EmptyView text="This activity does not exist in the current data source."><Link to="/activities">All activities</Link></EmptyView>}
      {!data.loading && !error && detail === null && <p className="muted">Loading activity…</p>}
      {activity && (
        <>
          <h1>
            {activity.title}{" "}
            <small>
              {activity.date}
              {activity.startTimeLocal ? ` ${activity.startTimeLocal.slice(11, 16)}` : ""} · {report?.kind ?? activity.sport ?? activity.type}
              {report ? ` (classified by ${report.kindBasis})` : ""}
              {activity.origin === "demo" ? " · demo" : ""}
            </small>
          </h1>
          <div className="kpis">{kpis.map(([label, value]) => <div key={label}><span>{label}</span><b>{value}</b></div>)}</div>

          {activity.type !== "running" && <p className="muted">Post-processing compares running activities; this one is shown as recorded.</p>}
          {activity.type === "running" && !report && <p className="muted">Post-processing this run…</p>}
          {report && (
            <>
              <Section title="Verdict" note={`Compared with ${report.peerCount} comparable earlier runs (${report.peerDefinition.toLowerCase()}).`}
                action={aiReady && !narrative?.text ? <button className="btn" disabled={narrative?.busy} onClick={() => void generate()}>{narrative?.busy ? "Writing…" : "AI write-up"}</button> : undefined}>
                <p className="headline">{report.headline}</p>
                <div className="pills" style={{ marginBottom: 12 }}>
                  <button className="pill pill-good pill-button" aria-pressed={tone === "positive"} onClick={() => setTone(tone === "positive" ? null : "positive")}>{report.conclusions.filter((c) => c.tone === "positive").length} positive</button>
                  <button className="pill pill-bad pill-button" aria-pressed={tone === "negative"} onClick={() => setTone(tone === "negative" ? null : "negative")}>{report.conclusions.filter((c) => c.tone === "negative").length} to work on</button>
                  {tone && <button className="pill pill-button" onClick={() => setTone(null)}>Show all</button>}
                  <span className="pill">{report.peerCount} comparable runs</span>
                </div>
                {narrative?.text && (
                  <div className="narrative">
                    {narrative.text.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}
                    <p className="muted small">Claude ({narrative.model}), written from the findings below.</p>
                  </div>
                )}
                {narrative?.notice && <p className="warn small">{narrative.notice}</p>}
                <ul className="findings">
                  {report.conclusions.filter((c) => !tone || c.tone === tone).map((c, i) => (
                    <li key={i} className={`f-${c.tone}`}>
                      <span className="mark">{c.tone === "positive" ? "+" : c.tone === "negative" ? "−" : "·"}</span>
                      <div>
                        {c.text}
                        {c.evidence.length > 0 && <details><summary>data</summary><EvidenceList evidence={c.evidence} /></details>}
                      </div>
                    </li>
                  ))}
                </ul>
                {report.focusNext.length > 0 && (
                  <>
                    <h3 className="sub">Focus for the next similar run</h3>
                    <table className="t">
                      <tbody>{report.focusNext.map((f) => <tr key={f.title}><td><b>{f.title}</b></td><td className="right"><button className="btn" onClick={() => setExplain({ title: f.title, why: f.why, evidence: f.evidence })}>Why?</button></td></tr>)}</tbody>
                    </table>
                  </>
                )}
              </Section>

              <Section title="Every metric against your comparable runs" note="Percentile: where this run sits among comparable earlier runs; where a direction is better, right is better. Trend: this metric across those runs, this one last.">
                <div className="scroll">
                  <table className="t">
                    <thead><tr><th>Metric</th><th className="num">This run</th><th className="num">Your median</th><th>Percentile</th><th>Trend</th><th>Source</th></tr></thead>
                    <tbody>
                      {report.comparisons.map((c) => (
                        <tr key={c.key}>
                          <td>{c.label}</td>
                          <td className={`num ${c.verdict === "better" ? "good" : c.verdict === "worse" ? "bad" : ""}`}><b>{c.display}</b></td>
                          <td className="num muted">{c.peerDisplay}</td>
                          <td><PercentileBar c={c} /></td>
                          <td><Sparkline data={c.series.map((p) => p.value)} width={110} height={18} color="var(--series-1)" /></td>
                          <td><SourceTag source={c.source} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>

              <div className="cols-2">
                <Section title="Expected heart rate at this pace" note={report.expectedHr?.method === "model" ? `From your personal heart-rate model (speed, date${report.expectedHr.adjusted.length ? ", " + report.expectedHr.adjusted.join(", ") : ""}). Lower than expected means you ran this more economically than your history predicts.` : "From a fit of heart rate on speed over your easy-to-steady runs of the previous 120 days. Lower than expected means fitter, or easier conditions."}>
                  {report.expectedHr ? (
                    <>
                    <div className="row" style={{ alignItems: "flex-end", marginBottom: 8 }}>
                      <BigNumber value={`${report.expectedHr.residual > 0 ? "+" : ""}${report.expectedHr.residual}`} unit="bpm vs expected" className="mid" />
                      <span className={`pill ${report.expectedHr.residual < -1 ? "pill-good" : report.expectedHr.residual > 1 ? "pill-bad" : ""}`}>{report.expectedHr.residual < -1 ? "more economical" : report.expectedHr.residual > 1 ? "harder than usual" : "as expected"}</span>
                    </div>
                    <table className="t">
                      <tbody>
                        <tr><td>Expected</td><td className="num">{report.expectedHr.expected} bpm</td></tr>
                        <tr><td>Actual</td><td className="num"><b>{report.expectedHr.actual} bpm</b></td></tr>
                        <tr><td>Difference</td><td className={`num ${report.expectedHr.residual < -1 ? "good" : report.expectedHr.residual > 1 ? "bad" : ""}`}>{report.expectedHr.residual > 0 ? "+" : ""}{report.expectedHr.residual} bpm{report.expectedHr.z !== null ? ` (${report.expectedHr.z > 0 ? "+" : ""}${report.expectedHr.z} SD)` : ""}</td></tr>
                        <tr><td>Fit</td><td className="num muted">{report.expectedHr.runs} runs, r² {report.expectedHr.r2}</td></tr>
                      </tbody>
                    </table>
                    </>
                  ) : <p className="muted">Not computed for hard sessions, or with fewer than 8 easy runs in the previous 120 days.</p>}
                </Section>
                <Section title="Context" note="Your state going into this run.">
                  <table className="t">
                    <tbody>
                      <tr>
                        <td>Recovery that morning</td>
                        <td>
                          {readiness ? (
                            <>
                              <span className={`verdict v-${readiness.verdict}`}>{VERDICT[readiness.verdict]}</span>{" "}
                              <button className="link" onClick={() => setExplain({ title: `Recovery on ${readiness.date}`, now: readiness.signals.map((s) => ({ label: `${s.label} (baseline ${s.baseline ?? "—"})`, value: s.value === null ? "not recorded" : `${s.value} · ${s.status}` })), why: <ul>{readiness.reasons.map((r) => <li key={r}>{r}</li>)}</ul>, rule: READINESS_RULES })}>details</button>
                            </>
                          ) : "—"}
                        </td>
                      </tr>
                      <tr><td>Running in the 7 days before</td><td className="num">{report.context.weekKmBefore} km, {report.context.runsBefore7d} runs</td></tr>
                      <tr><td>7-day load vs 28-day</td><td className="num">{readiness?.load.ratio ?? "—"}x</td></tr>
                      <tr><td>Days since last hard session</td><td className="num">{readiness?.load.daysSinceHard ?? "—"}</td></tr>
                      <tr><td>Temperature</td><td className="num">{report.context.tempC === null ? "—" : `${report.context.tempC.toFixed(0)}°C`}</td></tr>
                      <tr><td>Climb</td><td className="num">{report.context.climbPerKm === null ? "—" : `${report.context.climbPerKm} m/km`}</td></tr>
                    </tbody>
                  </table>
                </Section>
              </div>
            </>
          )}

          {chart ? (
            <Section title="Inside the run" note={loaded!.detailSource === "demo" ? "Synthetic recording generated for the demo; not a real run." : "From the FIT recording. Drag across a chart to zoom."}>
              <div className="cols-2">
                {chart.v && chart.hr && <Chart label="Pace and heart rate" zoomable height={200} xFormat={xFormat} invertY yFormat={(v) => formatDuration(v)} y2Format={(v) => `${v.toFixed(0)} bpm`} series={[{ name: "Pace", color: "var(--accent)", points: series(chart.v, (v) => (v >= 1 ? 1000 / v : null)) }, { name: "Heart rate", color: "var(--s3)", axis: "right", points: series(chart.hr) }]} />}
                {chart.cad && <Chart label="Cadence and ground contact time" zoomable height={200} xFormat={xFormat} yFormat={(v) => `${v.toFixed(0)} spm`} y2Format={(v) => `${v.toFixed(0)} ms`} series={[{ name: "Cadence", color: "var(--accent)", points: series(chart.cad, (v) => (v > 100 ? v : null)) }, ...(chart.gct ? [{ name: "Ground contact", color: "var(--s3)", axis: "right" as const, points: series(chart.gct) }] : [])]} />}
                {chart.alt && <Chart label="Elevation" zoomable height={160} xFormat={xFormat} yFormat={(v) => `${v.toFixed(0)} m`} series={[{ name: "Elevation", type: "area", color: "var(--s2)", points: series(chart.alt) }]} />}
                {(chart.pw || chart.sl) && <Chart label="Power and stride length" zoomable height={160} xFormat={xFormat} yFormat={(v) => (chart.pw ? `${v.toFixed(0)} W` : `${v.toFixed(2)} m`)} y2Format={(v) => `${v.toFixed(2)} m`} series={[...(chart.pw ? [{ name: "Power", color: "var(--accent)", points: series(chart.pw) }] : []), ...(chart.sl ? [{ name: "Stride", color: "var(--s3)", axis: chart.pw ? ("right" as const) : ("left" as const), points: series(chart.sl, (v) => (v > 0.3 ? v : null)) }] : [])]} />}
              </div>
              {analysis?.dynamics && (
                <table className="t mt">
                  <thead><tr><th>Within-run change</th><th className="num">Value</th><th>Meaning</th></tr></thead>
                  <tbody>
                    {DYNAMICS.filter(([key]) => analysis.dynamics![key] !== null && typeof analysis.dynamics![key] === "number").map(([key, label, meaning]) => {
                      const value = analysis.dynamics![key] as number;
                      return <tr key={key}><td>{label}</td><td className="num">{value > 0 ? "+" : ""}{value.toFixed(1)}%</td><td className="muted small">{meaning}</td></tr>;
                    })}
                  </tbody>
                </table>
              )}
            </Section>
          ) : activity.type === "running" && <Section title="Inside the run"><p className="muted">No second-by-second recording is stored for this activity. Sync Garmin to download it.</p></Section>}

          {analysis && analysis.splits.length > 0 && (
            <div className="cols-2">
              <Section title="Kilometre splits">
                <Chart label="Pace and heart rate per kilometre" height={170} invertY xFormat={(v) => `km ${v.toFixed(0)}`} yFormat={(v) => formatDuration(v)} y2Format={(v) => `${v.toFixed(0)} bpm`} series={[{ name: "Pace", color: "var(--accent)", points: analysis.splits.map((s) => ({ x: s.km, y: s.paceSecondsPerKm })) }, { name: "Heart rate", color: "var(--s3)", axis: "right", points: analysis.splits.map((s) => ({ x: s.km, y: s.heartRate })) }]} />
                <div className="scroll">
                  <table className="t mt">
                    <thead><tr><th>Km</th><th className="num">Pace</th><th className="num">HR</th><th className="num">Cadence</th><th className="num">Elev.</th>{analysis.splits.some((s) => s.groundContactMs) && <th className="num">GCT</th>}</tr></thead>
                    <tbody>{analysis.splits.map((s) => <tr key={s.km}><td>{s.distanceM < 950 ? `${s.km} (${(s.distanceM / 1000).toFixed(2)})` : s.km}</td><td className="num">{paceKm(s.paceSecondsPerKm)}</td><td className="num">{s.heartRate?.toFixed(0) ?? "—"}</td><td className="num">{s.cadence?.toFixed(0) ?? "—"}</td><td className="num">{s.elevationChangeM === null ? "—" : `${s.elevationChangeM > 0 ? "+" : ""}${s.elevationChangeM.toFixed(0)}`}</td>{analysis.splits.some((x) => x.groundContactMs) && <td className="num">{s.groundContactMs?.toFixed(0) ?? "—"}</td>}</tr>)}</tbody>
                  </table>
                </div>
              </Section>
              <Section title="Heart-rate zones and route">
                {analysis.zoneSeconds && zoneTotal > 0 && (
                  <table className="t">
                    <tbody>
                      {analysis.zoneSeconds.map((seconds, i) => (
                        <tr key={i}>
                          <td>Z{i + 1}{zones ? ` ${zones.floors[i]}${zones.floors[i + 1] ? `–${zones.floors[i + 1] - 1}` : "+"}` : ""}</td>
                          <td className="barcell"><span style={{ width: `${(seconds / zoneTotal) * 100}%` }} className={`z z${i + 1}`} /></td>
                          <td className="num">{formatDuration(seconds)}</td>
                          <td className="num muted">{Math.round((seconds / zoneTotal) * 100)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {chart && <RouteMap streams={chart} />}
              </Section>
            </div>
          )}

          {analysis && analysis.similar.length > 0 && (
            <Section title="Similar runs" note={`Earlier ${analysis.kind.toLowerCase()} runs within 20% of this distance, last six months.`}>
              <div className="scroll">
                <table className="t">
                  <thead><tr><th>Date</th><th>Run</th><th className="num">Km</th><th className="num">Pace</th><th className="num">HR</th><th className="num">m/beat</th><th className="num">Cadence</th></tr></thead>
                  <tbody>{analysis.similar.map((s) => <tr key={s.id}><td>{s.date}</td><td><Link to={`/activities/${encodeURIComponent(s.id)}`}>{s.title}</Link></td><td className="num">{s.distanceKm.toFixed(1)}</td><td className="num">{s.pace ? paceKm(s.pace) : "—"}</td><td className="num">{s.heartRate ?? "—"}</td><td className="num">{s.efficiency?.toFixed(2) ?? "—"}</td><td className="num">{s.cadence?.toFixed(0) ?? "—"}</td></tr>)}</tbody>
                </table>
              </div>
            </Section>
          )}

          <Section title="All recorded values" note={<>From Garmin <SourceTag source="garmin" />{activity.fitFields?.length ? <>, {activity.fitFields.length} from the FIT file <SourceTag source="fit" /></> : null}.</>}>
            <div className="fieldgrid">{fields.filter((f) => f.text !== null).map((f) => <div key={f.label}><span>{f.label}</span><b>{f.text}</b></div>)}</div>
            {missing.length > 0 && <p className="note">Not recorded: {missing.join(", ")}.</p>}
          </Section>
          {report && report.limits.length > 0 && <Section title="Not analysed"><ul className="small muted">{report.limits.map((l) => <li key={l}>{l}</li>)}</ul></Section>}
        </>
      )}
      <ExplainPanel explanation={explain} onClose={() => setExplain(null)} />
    </div>
  );
}
