import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { Analysis } from "../analytics/performance";
import {
  bestEfforts, consistency, EFFORTS, heartRateByPace, intensityDistribution, KIND_LABEL, mechanicVsSpeed, monthlySummaries,
  paceByZone, raceEstimates, rampRatios, recordTimeline, terrainComparison, weeklySummaries, type ClassifiedRun, type RunKind,
} from "../analytics/running";
import { avg, percentileRank, round, sum, trendPer30Days } from "../analytics/stats";
import { groupingFor, groupSeries } from "../analytics/summaries";
import { Chart, type ChartSeries } from "../components/Chart";
import { CompareStat } from "../components/Compare";
import { DataState, DateLabel, EmptyView, PageHeading, Panel, RangeControl, SourceTag, Tabs } from "../components/PageUI";
import type { Activity, DailyMetric } from "../data/types";
import { formatDuration, formatPace, shiftDate, weekStart } from "../lib/dates";
import { monotonyStrain } from "../analytics/definitions";
import { isMeasured } from "../lib/measurements";
import { earliestDate, inRange, useRange, type DateRange } from "../lib/range";
import { useAnalysis } from "../lib/useAnalysis";
import type { State } from "../analytics/state";
import { BigNumber } from "../components/Viz";
import { Icon } from "../components/Icon";
import { ComparePeriods } from "../components/ComparePeriods";
import { ScorecardView } from "../components/ScorecardView";
import { DataQuality, Definitions } from "../components/Definitions";

type Tab = "model" | "compare" | "scorecard" | "definitions" | "pace" | "mechanics" | "heart" | "endurance" | "races";
interface TabProps {
  analysis: Analysis;
  metrics: DailyMetric[];
  range: DateRange;
  compare: boolean;
  /** Runs in the selected period and in the period before it. */
  runs: ClassifiedRun[];
  previous: ClassifiedRun[];
  open: (id: string) => void;
}
const pace = (seconds: number) => formatDuration(seconds);
const paceKm = (seconds: number) => formatPace(seconds).replace(" /km", "/km");
const weighted = (runs: ClassifiedRun[]) => {
  const km = sum(runs.map((r) => r.run.distanceKm ?? 0));
  return km ? sum(runs.map((r) => r.run.durationSeconds ?? 0)) / km : null;
};
const mean = (runs: ClassifiedRun[], value: (run: Activity) => number | null | undefined) => avg(runs.map((r) => value(r.run)));
const point = (r: ClassifiedRun, y: number | null | undefined) => ({ x: r.run.date, y: y ?? null, id: r.run.id, note: `${r.run.title} · ${(r.run.distanceKm ?? 0).toFixed(1)} km` });
const GROUPS: { name: string; kinds: RunKind[] }[] = [
  { name: "Easy & recovery", kinds: ["easy", "recovery", "steady"] },
  { name: "Long runs", kinds: ["long"] },
  { name: "Tempo", kinds: ["tempo"] },
  { name: "Intervals & races", kinds: ["interval", "race"] },
];
const trendNote = (points: { date: string; value: number | null }[], unit: (change: number) => string, betterWhen: "higher" | "lower") => {
  const trend = trendPer30Days(points);
  if (!trend || trend.n < 5) return "Not enough runs in this period for a trend.";
  if (trend.r2 < 0.08) return `No clear trend across ${trend.n} runs.`;
  const better = (trend.change > 0) === (betterWhen === "higher");
  return `${better ? "Improving" : "Moving the wrong way"}: ${unit(trend.change)} per 30 days across ${trend.n} runs.`;
};

function PaceTab({ analysis, range, compare, runs, previous, open }: TabProps) {
  const of = (list: ClassifiedRun[], kinds: RunKind[]) => list.filter((r) => kinds.includes(r.kind));
  const easy = GROUPS[0].kinds, tempo: RunKind[] = ["tempo"];
  const bands = useMemo(() => {
    const counts = new Map<number, number>();
    for (const r of runs) if (isMeasured(r.run.avgPaceSecondsPerKm)) counts.set(Math.round(r.run.avgPaceSecondsPerKm / 15) * 15, (counts.get(Math.round(r.run.avgPaceSecondsPerKm / 15) * 15) ?? 0) + (r.run.distanceKm ?? 0));
    return [...counts].sort(([a], [b]) => a - b).map(([x, y]) => ({ x, y: round(y, 1) }));
  }, [runs]);
  const terrain = terrainComparison(runs);
  const best = bestEfforts(runs.map((r) => r.run)), earlier = bestEfforts(analysis.runs.map((r) => r.run), "", shiftDate(range.start, -1));
  const easyPoints = of(runs, easy).map((r) => ({ date: r.run.date, value: r.run.avgPaceSecondsPerKm ?? null }));
  return (
    <>
      <div className="stat-grid">
        <CompareStat label="Average pace" current={weighted(runs)} previous={weighted(previous)} format={paceKm} better="lower" compare={compare} hint="Distance-weighted, all runs" source="garmin" />
        <CompareStat label="Easy-run pace" current={mean(of(runs, easy), (r) => r.avgPaceSecondsPerKm)} previous={mean(of(previous, easy), (r) => r.avgPaceSecondsPerKm)} format={paceKm} better="lower" compare={compare} hint={`${of(runs, easy).length} runs`} source="garmin" />
        <CompareStat label="Tempo pace" current={mean(of(runs, tempo), (r) => r.avgPaceSecondsPerKm)} previous={mean(of(previous, tempo), (r) => r.avgPaceSecondsPerKm)} format={paceKm} better="lower" compare={compare} hint={`${of(runs, tempo).length} runs`} source="garmin" />
        <CompareStat label="Best pace reached" current={runs.length ? Math.min(...runs.map((r) => r.run.bestPaceSecondsPerKm ?? Infinity)) : null} previous={previous.length ? Math.min(...previous.map((r) => r.run.bestPaceSecondsPerKm ?? Infinity)) : null} format={(v) => (Number.isFinite(v) ? paceKm(v) : "—")} better="lower" compare={compare} hint="Fastest instantaneous pace" source="garmin" />
      </div>
      <Panel title="Pace by run type" description={`Each dot is a run; dashed lines are the trend for that type. ${trendNote(easyPoints, (c) => `${Math.abs(c).toFixed(0)} s/km ${c < 0 ? "faster" : "slower"} on easy runs`, "lower")} Click a run to open it; drag to zoom.`}>
        <Chart label="Average pace of each run by type" invertY zoomable onSelect={open} yFormat={pace} height={260}
          series={GROUPS.map((group) => ({ name: group.name, type: "scatter" as const, trend: true, points: of(runs, group.kinds).map((r) => point(r, r.run.avgPaceSecondsPerKm)) })).filter((s) => s.points.length)} />
      </Panel>
      <div className="grid gap-6 xl:grid-cols-2">
        <Panel title="Distance by pace" description="Kilometres run at each average pace (15-second bands): where your running actually happens.">
          <Chart label="Kilometres by pace band" series={[{ name: "Distance", type: "bar", points: bands }]} xFormat={pace} yFormat={(v) => `${v.toFixed(0)} km`} />
        </Panel>
        <Panel title="Flat versus hilly routes" description="Easy and long runs split into your own flattest, middle and hilliest thirds by climb per kilometre.">
          {terrain ? (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead><tr><th>Routes</th><th>Runs</th><th>Climb</th><th>Pace</th><th>Grade-adjusted</th><th>Avg HR</th></tr></thead>
                <tbody>{terrain.map((t) => (<tr key={t.label}><td>{t.label}</td><td>{t.runs}</td><td>{t.climbPerKm ?? "—"} m/km</td><td>{t.pace ? paceKm(t.pace) : "—"}</td><td>{t.gradeAdjustedPace ? paceKm(t.gradeAdjustedPace) : "—"}</td><td>{t.heartRate ?? "—"} bpm</td></tr>))}</tbody>
              </table>
            </div>
          ) : <EmptyView text="At least nine easy or long runs with elevation data are needed to compare terrain." />}
        </Panel>
      </div>
      <Panel title="Best efforts in this period" description={<>Garmin's fastest continuous split at each distance <SourceTag source="garmin" />, against your best before this period.</>}>
        {best.size ? (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead><tr><th>Distance</th><th>Best in period</th><th>Pace</th><th>Date</th><th>Best before</th><th>Change</th></tr></thead>
              <tbody>
                {EFFORTS.filter((e) => best.has(e.metres)).map((e) => {
                  const now = best.get(e.metres)!, before = earlier.get(e.metres);
                  const diff = before ? now.seconds - before.seconds : null;
                  return (
                    <tr key={e.metres}>
                      <td>{e.label}</td>
                      <td><Link to={`/activities/${encodeURIComponent(now.activityId)}`}>{formatDuration(now.seconds)}</Link></td>
                      <td>{paceKm(now.seconds / (e.metres / 1000))}</td>
                      <td>{now.date}</td>
                      <td>{before ? `${formatDuration(before.seconds)} (${before.date})` : "—"}</td>
                      <td className={diff === null ? "" : diff < 0 ? "text-[var(--good)]" : "text-muted"}>{diff === null ? "First recorded" : diff < 0 ? `${formatDuration(-diff)} faster` : diff === 0 ? "Equal" : `${formatDuration(diff)} slower`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <EmptyView text="No best-effort splits were recorded in this period." />}
      </Panel>
    </>
  );
}

const MECHANICS: { key: string; label: string; unit: string; digits: number; value: (run: Activity) => number | null | undefined; note: string }[] = [
  { key: "cadence", label: "Cadence", unit: "spm", digits: 0, value: (r) => r.cadenceSpm, note: "Steps per minute. It rises naturally with speed, so compare like with like." },
  { key: "stride", label: "Stride length", unit: "m", digits: 2, value: (r) => r.strideLengthM, note: "Distance per step. Speed is cadence times stride length." },
  { key: "contact", label: "Ground contact time", unit: "ms", digits: 0, value: (r) => r.groundContactTimeMs, note: "Time each foot spends on the ground. Shorter at faster paces." },
  { key: "oscillation", label: "Vertical oscillation", unit: "cm", digits: 1, value: (r) => r.verticalOscillationCm, note: "Bounce per step." },
  { key: "ratio", label: "Vertical ratio", unit: "%", digits: 1, value: (r) => r.verticalRatio, note: "Bounce as a share of stride length: how much of each step goes up rather than forward." },
  { key: "balance", label: "Ground contact balance (left)", unit: "%", digits: 1, value: (r) => r.groundContactBalanceLeft, note: "Share of ground contact time on the left foot." },
  { key: "power", label: "Running power", unit: "W", digits: 0, value: (r) => r.powerW, note: "Garmin's running power estimate." },
];
function MechanicsTab({ analysis, runs, previous, compare, open }: TabProps) {
  const available = MECHANICS.filter((m) => analysis.runs.some((r) => isMeasured(m.value(r.run))));
  const [key, setKey] = useState("cadence");
  const [adjusted, setAdjusted] = useState(true);
  const metric = available.find((m) => m.key === key) ?? available[0];
  const relation = metric ? mechanicVsSpeed(analysis.runs, metric.value) : null;
  if (!metric) return <EmptyView text="No running-dynamics measurements (cadence, stride length, ground contact time) are recorded for your runs." />;
  const format = (v: number) => `${v.toFixed(metric.digits)} ${metric.unit}`;
  const inPeriod = new Set(runs.map((r) => r.run.id));
  const points = relation?.points.filter((p) => inPeriod.has(p.id)) ?? [];
  const long = runs.filter((r) => r.kind === "long" && r.run.dynamics);
  const fatigue = (label: string, value: (r: ClassifiedRun) => number | null | undefined): ChartSeries => ({ name: label, points: long.map((r) => point(r, value(r))) });
  const cadenceFade = avg(long.map((r) => r.run.dynamics?.cadenceChangePct)), contactRise = avg(long.map((r) => r.run.dynamics?.groundContactChangePct));
  return (
    <>
      <div className="stat-grid">
        {available.slice(0, 6).map((m) => (
          <CompareStat key={m.key} label={m.label} current={mean(runs, m.value)} previous={mean(previous, m.value)} format={(v) => `${v.toFixed(m.digits)} ${m.unit}`} compare={compare} source="garmin" hint="Average of runs in period" />
        ))}
      </div>
      <Panel title="Mechanics over time" description={metric.note}
        action={
          <div className="panel-controls">
            <select aria-label="Metric" value={metric.key} onChange={(e) => setKey(e.target.value)}>{available.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</select>
            <label className="range-compare"><input type="checkbox" checked={adjusted} onChange={(e) => setAdjusted(e.target.checked)} />Adjust for speed</label>
          </div>
        }>
        <Chart label={`${metric.label} over time`} zoomable onSelect={open} yFormat={format} height={250}
          series={[{ name: adjusted ? `${metric.label} at your median speed` : metric.label, type: "scatter", trend: true, points: points.map((p) => ({ x: p.date, y: adjusted ? p.adjusted : p.value, id: p.id })) }]} />
        {relation && (
          <p className="chart-note">
            {adjusted ? `Each run is adjusted to your median speed (${paceKm(3600 / relation.referenceKmh)}), so a change here is a change in how you run, not in how fast you happened to go. ` : ""}
            Across all your runs, {metric.label.toLowerCase()} changes by {relation.perKmh > 0 ? "+" : ""}{relation.perKmh.toFixed(metric.digits + 1)} {metric.unit} for each 1 km/h faster (r² {relation.fit.r2.toFixed(2)}, {relation.fit.n} runs). <SourceTag source="summit" />
          </p>
        )}
      </Panel>
      <div className="grid gap-6 xl:grid-cols-2">
        <Panel title={`${metric.label} versus speed`} description="How this metric relates to pace in your own running. There is no universal target: the useful comparison is with yourself at the same speed.">
          <Chart label={`${metric.label} against running speed`} onSelect={open} yFormat={format} xFormat={(v) => paceKm(3600 / v)}
            series={[{ name: metric.label, type: "scatter", trend: true, points: points.map((p) => ({ x: p.speedKmh, y: p.value, id: p.id })) }]} />
        </Panel>
        <Panel title="Form under fatigue: long runs" description={<>Change from the first third to the last third of each long run, from the FIT recording <SourceTag source="fit" />.</>}>
          {long.length >= 2 ? (
            <>
              <Chart label="Change in mechanics within long runs" onSelect={open} yFormat={(v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`} bands={[{ from: -1, to: 1, label: "stable" }]}
                series={[fatigue("Cadence", (r) => r.run.dynamics?.cadenceChangePct), fatigue("Ground contact time", (r) => r.run.dynamics?.groundContactChangePct), fatigue("Stride length", (r) => r.run.dynamics?.strideChangePct)].filter((s) => s.points.some((p) => p.y !== null))} />
              <p className="chart-note">
                {cadenceFade === null ? "Cadence was not recorded within these runs." : Math.abs(cadenceFade) < 1 ? `Cadence holds steady late in long runs (${cadenceFade.toFixed(1)}% on average).` : `Cadence ${cadenceFade < 0 ? "drops" : "rises"} ${Math.abs(cadenceFade).toFixed(1)}% on average by the last third of long runs`}
                {cadenceFade !== null && Math.abs(cadenceFade) >= 1 && contactRise !== null ? `, with ground contact time ${contactRise > 0 ? "up" : "down"} ${Math.abs(contactRise).toFixed(1)}%.` : ""} These describe how your form changes with fatigue; they are not a diagnosis.
              </p>
            </>
          ) : <EmptyView text="Fewer than two long runs with a second-by-second recording in this period. Within-run changes need the activity's FIT file." />}
        </Panel>
      </div>
    </>
  );
}

function HeartTab({ analysis, metrics, range, compare, runs, previous, open }: TabProps) {
  const easy = (list: ClassifiedRun[]) => list.filter((r) => ["easy", "long", "steady", "recovery"].includes(r.kind));
  const efficiencyPoints = easy(runs).map((r) => ({ date: r.run.date, value: r.efficiency }));
  const now = heartRateByPace(runs, range.start, range.end), before = heartRateByPace(previous, range.previous.start, range.previous.end);
  const shared = now.filter((n) => before.some((b) => b.pace === n.pace));
  const shift = shared.length ? avg(shared.map((n) => n.heartRate - before.find((b) => b.pace === n.pace)!.heartRate)) : null;
  const steady = runs.filter((r) => r.run.dynamics?.decouplingPct != null && (r.kind === "long" || r.kind === "easy" || r.kind === "steady") && (r.run.durationSeconds ?? 0) >= 2700);
  const split = intensityDistribution(runs);
  const zonePace = paceByZone(runs, analysis.zones);
  const days = inRange(metrics, range), grouping = groupingFor(range.days);
  const latest = [...metrics].reverse().find((m) => isMeasured(m.hrvBaselineLow) && isMeasured(m.hrvBaselineHigh));
  return (
    <>
      <div className="stat-grid">
        <CompareStat label="Easy-run efficiency" current={avg(easy(runs).map((r) => r.efficiency))} previous={avg(easy(previous).map((r) => r.efficiency))} format={(v) => `${v.toFixed(2)} m/beat`} better="higher" compare={compare} hint="Metres per heartbeat" source="summit" />
        <CompareStat label="Easy-run heart rate" current={mean(easy(runs), (r) => r.avgHeartRate)} previous={mean(easy(previous), (r) => r.avgHeartRate)} format={(v) => `${v.toFixed(0)} bpm`} compare={compare} source="garmin" />
        <CompareStat label="Resting heart rate" current={avg(days.map((m) => m.restingHeartRate))} previous={avg(inRange(metrics, range.previous).map((m) => m.restingHeartRate))} format={(v) => `${v.toFixed(0)} bpm`} better="lower" compare={compare} source="garmin" />
        <CompareStat label="Overnight HRV" current={avg(days.map((m) => m.hrv))} previous={avg(inRange(metrics, range.previous).map((m) => m.hrv))} format={(v) => `${v.toFixed(0)} ms`} better="higher" compare={compare} source="garmin" />
      </div>
      <Panel title="Aerobic efficiency" description={`Metres covered per heartbeat on easy, steady and long runs. Rising means the same pace at a lower heart rate, or a faster pace at the same one. ${trendNote(efficiencyPoints, (c) => `${c > 0 ? "+" : ""}${c.toFixed(3)} m/beat`, "higher")}`}>
        <Chart label="Easy-run efficiency over time" zoomable onSelect={open} yFormat={(v) => v.toFixed(2)} height={240}
          series={[{ name: "Metres per heartbeat", type: "scatter", trend: true, points: easy(runs).map((r) => point(r, r.efficiency)) }]} />
      </Panel>
      <div className="grid gap-6 xl:grid-cols-2">
        <Panel title="Heart rate at the same pace" description={shift === null ? "Average heart rate of runs at each pace (15-second bands), this period and the one before. Two or more runs are needed per band." : `At the paces you ran in both periods, average heart rate is ${Math.abs(shift).toFixed(1)} bpm ${shift < 0 ? "lower" : "higher"} than in the previous period${shift <= -1.5 ? ": a sign of improving aerobic fitness" : shift >= 1.5 ? "; heat, fatigue and terrain can also cause this" : ", essentially unchanged"}.`}>
          <Chart label="Heart rate by pace band" xFormat={pace} yFormat={(v) => `${v.toFixed(0)} bpm`}
            series={[{ name: "This period", points: now.map((b) => ({ x: b.pace, y: b.heartRate })) }, { name: "Previous period", dashed: true, points: before.map((b) => ({ x: b.pace, y: b.heartRate })) }]} emptyText="Not enough runs at repeated paces in this period." />
        </Panel>
        <Panel title="Heart-rate drift on longer runs" description={<>Loss of speed per heartbeat from the first to the second half of easy and long runs of 45 minutes or more <SourceTag source="fit" />. Under about 5% is the usual sign of sound aerobic endurance (Friel).</>}>
          <Chart label="Aerobic decoupling over time" onSelect={open} yFormat={(v) => `${v.toFixed(1)}%`} bands={[{ from: 0, to: 5, label: "under 5%" }]} series={[{ name: "Decoupling", type: "scatter", trend: true, points: steady.map((r) => point(r, r.run.dynamics!.decouplingPct)) }]} emptyText="No longer runs with a second-by-second recording in this period." />
        </Panel>
        <Panel title="Resting heart rate and HRV" description={`${grouping === "daily" ? "Daily" : grouping === "weekly" ? "Weekly average" : "Monthly average"} values.${latest ? ` Garmin's current HRV baseline is ${latest.hrvBaselineLow}–${latest.hrvBaselineHigh} ms.` : ""}`}>
          <Chart label="Resting heart rate and HRV" zoomable yFormat={(v) => `${v.toFixed(0)} bpm`} y2Format={(v) => `${v.toFixed(0)} ms`}
            series={[{ name: "Resting heart rate", points: groupSeries(days.map((m) => ({ date: m.date, value: m.restingHeartRate })), grouping).map((p) => ({ x: p.date, y: p.value })) }, { name: "HRV", axis: "right", points: groupSeries(days.map((m) => ({ date: m.date, value: m.hrv })), grouping).map((p) => ({ x: p.date, y: p.value })) }]} />
        </Panel>
        <Panel title="Intensity and pace by zone" description={split ? (split.method === "zones" ? <>Share of running time in Garmin heart-rate zones <SourceTag source="garmin" />.</> : <>Zone time is not recorded for most runs, so whole runs are assigned by type <SourceTag source="summit" />.</>) : undefined}>
          {split ? (
            <>
              <div className="split-bar" role="img" aria-label={`${split.lowPct}% low, ${split.moderatePct}% moderate, ${split.highPct}% high intensity`}>
                <span style={{ width: `${split.lowPct}%` }} className="split-low">{split.lowPct >= 8 && `${split.lowPct}% easy`}</span>
                <span style={{ width: `${split.moderatePct}%` }} className="split-moderate">{split.moderatePct >= 10 && `${split.moderatePct}%`}</span>
                <span style={{ width: `${split.highPct}%` }} className="split-high">{split.highPct >= 10 && `${split.highPct}% hard`}</span>
              </div>
              <table className="data-table mt-4">
                <thead><tr><th>Zone</th><th>Heart rate</th><th>Time</th><th>Avg pace of runs in zone</th></tr></thead>
                <tbody>
                  {zonePace.map((z, i) => (
                    <tr key={z.zone}><td>Zone {z.zone}</td><td>{analysis.zones ? `${analysis.zones.floors[i]}${analysis.zones.floors[i + 1] ? `–${analysis.zones.floors[i + 1] - 1}` : "+"} bpm` : "—"}</td><td>{split.zoneSeconds ? formatDuration(split.zoneSeconds[i]) : "—"}</td><td>{z.pace ? `${paceKm(z.pace)} (${z.runs} runs)` : "—"}</td></tr>
                  ))}
                </tbody>
              </table>
              {analysis.zones?.source === "estimated" && <p className="chart-note">Zone boundaries are estimated from your highest recorded heart rate because Garmin returned no configured zones.</p>}
            </>
          ) : <EmptyView text="No runs with a duration in this period." />}
        </Panel>
      </div>
    </>
  );
}

function EnduranceTab({ analysis, range, compare, runs, previous, open }: TabProps) {
  const monthly = range.days > 400;
  const periods = (monthly ? monthlySummaries(analysis.runs, range.end, Math.ceil(range.days / 30.4)) : weeklySummaries(analysis.runs, range.end, Math.ceil(range.days / 7), analysis.runs.map((r) => r.run))).filter((p) => p.start >= shiftDate(range.start, monthly ? -31 : -6));
  const unit = monthly ? "month" : "week";
  const load = analysis.load.filter((d) => d.date >= range.start && d.date <= range.end);
  const weeks = weeklySummaries(analysis.runs, range.end, Math.max(8, Math.ceil(range.days / 7)), analysis.runs.map((r) => r.run));
  const steadiness = consistency(weeks.filter((w) => w.start >= shiftDate(range.start, -6)), runs);
  const ramps = rampRatios(analysis.weeks).filter((r) => r.ratio !== null);
  const ramp = ramps[ramps.length - 1];
  const rampRank = ramp ? percentileRank(ramp.ratio, ramps.slice(0, -1).map((r) => r.ratio), 12) : null;
  const count = (list: ClassifiedRun[], kind: RunKind) => list.filter((r) => r.kind === kind).length;
  const state = analysis.loadState;
  const km = (list: ClassifiedRun[]) => sum(list.map((r) => r.run.distanceKm ?? 0));
  const perWeek = (value: number) => (value / range.days) * 7;
  return (
    <>
      <div className="stat-grid">
        <CompareStat label="Distance per week" current={perWeek(km(runs))} previous={perWeek(km(previous))} format={(v) => `${v.toFixed(1)} km`} better="higher" compare={compare} source="summit" />
        <CompareStat label="Runs per week" current={perWeek(runs.length)} previous={perWeek(previous.length)} format={(v) => v.toFixed(1)} compare={compare} source="summit" />
        <CompareStat label="Average run" current={runs.length ? km(runs) / runs.length : null} previous={previous.length ? km(previous) / previous.length : null} format={(v) => `${v.toFixed(1)} km`} compare={compare} source="summit" />
        <CompareStat label="Longest run" current={runs.length ? Math.max(...runs.map((r) => r.run.distanceKm ?? 0)) : null} previous={previous.length ? Math.max(...previous.map((r) => r.run.distanceKm ?? 0)) : null} format={(v) => `${v.toFixed(1)} km`} better="higher" compare={compare} source="garmin" />
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <Panel title={`${monthly ? "Monthly" : "Weekly"} distance`} description={`Running distance per calendar ${unit}; empty ${unit}s are shown. The current ${unit} may be partial.`}>
          <Chart label={`Running distance per ${unit}`} zoomable series={[{ name: "Distance", type: "bar", points: periods.map((p) => ({ x: p.start, y: p.km })) }]} yFormat={(v) => `${v.toFixed(0)} km`} />
        </Panel>
        <Panel title="Long-run progression" description={`Longest run in each ${unit}.`}>
          <Chart label={`Longest run per ${unit}`} zoomable series={[{ name: "Longest run", type: "area", points: periods.map((p) => ({ x: p.start, y: p.longestKm || null })) }]} yFormat={(v) => `${v.toFixed(0)} km`} zero />
        </Panel>
        <Panel title="Frequency and hard sessions" description={`Runs per ${unit}, and how many were tempo, interval or race efforts.`}>
          <Chart label={`Runs and hard sessions per ${unit}`} zoomable series={[{ name: "Runs", type: "bar", points: periods.map((p) => ({ x: p.start, y: p.runs })) }, { name: "Hard sessions", type: "bar", points: periods.map((p) => ({ x: p.start, y: p.hard })) }]} yFormat={(v) => v.toFixed(0)} />
        </Panel>
        <Panel title="Session mix and consistency">
          <table className="data-table">
            <thead><tr><th>Type</th><th>This period</th>{compare && <th>Previous</th>}</tr></thead>
            <tbody>
              {(Object.keys(KIND_LABEL) as RunKind[]).map((kind) => (<tr key={kind}><td>{KIND_LABEL[kind]}</td><td>{count(runs, kind)}</td>{compare && <td>{count(previous, kind)}</td>}</tr>))}
              <tr><td>Rest days per week</td><td>{round(avg(weeks.filter((w) => !w.partial && w.start >= range.start).map((w) => w.restDays)), 1) ?? "—"}</td>{compare && <td />}</tr>
              <tr><td>Week-to-week variation in distance</td><td>{steadiness.weeklyKmVariation ?? "—"}%</td>{compare && <td />}</tr>
              <tr><td>Weeks without a run</td><td>{steadiness.weeksWithoutRuns}</td>{compare && <td />}</tr>
              <tr><td>Longest gap between runs</td><td>{steadiness.longestGapDays ?? "—"} days</td>{compare && <td />}</tr>
            </tbody>
          </table>
          <p className="chart-note">Run types come from Garmin's primary-benefit label where present, otherwise from time in heart-rate zones. A long run is at least 1.4 times your median distance of the previous 90 days. <SourceTag source="summit" /></p>
        </Panel>
      </div>
      <Panel title="Training load: fitness, fatigue and form" description={<>Built from Garmin's exercise load for each activity <SourceTag source="garmin" />, smoothed over 42 days (fitness) and 7 days (fatigue); form is yesterday's fitness minus fatigue <SourceTag source="summit" />. This is not Garmin's Training Status or Acute Load, which the Personal API does not provide.</>}>
        <Chart label="Fitness, fatigue and form" zoomable height={250} onSelect={open}
          series={[{ name: "Fitness (42-day)", points: load.map((d) => ({ x: d.date, y: d.fitness })) }, { name: "Fatigue (7-day)", points: load.map((d) => ({ x: d.date, y: d.fatigue })) }, { name: "Form", type: "area", points: load.map((d) => ({ x: d.date, y: d.form })) }]} yFormat={(v) => v.toFixed(0)} />
        <div className="stat-grid mt-4">
          <CompareStat label="7-day load vs 28-day" current={state.day?.ratio ?? null} format={(v) => `${v.toFixed(2)}x`} hint={state.status === "unavailable" ? "Needs 8 weeks of history" : `${state.status}: higher than ${state.percentile}% of your past year`} source="summit" />
          <CompareStat label="28-day load change" current={state.chronicChangePct} format={(v) => `${v > 0 ? "+" : ""}${v.toFixed(0)}%`} hint="Against 28 days earlier" source="summit" />
          <CompareStat label="Last week vs prior 4 weeks" current={ramp?.ratio ?? null} format={(v) => `${v.toFixed(2)}x distance`} hint={rampRank === null ? "Needs 12 weeks of history" : `A bigger step than ${Math.round(rampRank)}% of your weeks`} source="summit" />
          <CompareStat label="Load monotony, 7 days" current={state.monotony} format={(v) => v.toFixed(2)} hint="Mean daily load / its spread (Foster). Lower means more variety" source="summit" />
        </div>
        <p className="chart-note">There is no universal safe ratio or ramp rate, so these are placed against your own history rather than a fixed threshold. Read a high value as "more than you usually do", then check it against how you are recovering.</p>
      </Panel>
      <Panel title="Monotony and strain, week by week" description={<>Foster's monotony (mean daily load ÷ its standard deviation) and strain (weekly load × monotony) for each complete week <SourceTag source="summit" />. High strain with high monotony (the same load every day, no easy days) is the pattern most linked to staleness. Weeks with very little load give unstable values.</>}>
        <Chart label="Weekly monotony and strain" zoomable height={220} y2Format={(v) => v.toFixed(1)} yFormat={(v) => v.toFixed(0)}
          series={[
            { name: "Strain", type: "bar", points: weeklyStrain(load, range).map((w) => ({ x: w.start, y: w.strain })) },
            { name: "Monotony", axis: "right", points: weeklyStrain(load, range).map((w) => ({ x: w.start, y: w.monotony })) },
          ]} />
      </Panel>
    </>
  );
}

/** Monotony and strain per complete Monday-start week inside the range. */
function weeklyStrain(load: { date: string; load: number }[], range: DateRange) {
  const out: { start: string; monotony: number | null; strain: number | null }[] = [];
  const byDate = new Map(load.map((d) => [d.date, d.load]));
  const first = weekStart(range.start);
  for (let start = first; shiftDate(start, 6) <= range.end; start = shiftDate(start, 7)) {
    const days = Array.from({ length: 7 }, (_, i) => byDate.get(shiftDate(start, i)) ?? 0);
    const { monotony, strain } = monotonyStrain(days);
    out.push({ start, monotony, strain });
  }
  return out;
}

function RacesTab({ analysis, metrics, range, open }: TabProps) {
  const activities = useMemo(() => analysis.runs.map((r) => r.run), [analysis.runs]);
  const [distance, setDistance] = useState(10000);
  const now = raceEstimates(activities, metrics, range.end), then = raceEstimates(activities, metrics, range.start);
  const history = useMemo(() => {
    const dates: string[] = [];
    for (let d = range.end; d >= range.start && dates.length < 40; d = shiftDate(d, -Math.max(7, Math.round(range.days / 30)))) dates.unshift(d);
    return dates.map((date) => ({ date, estimate: raceEstimates(activities, metrics, date).estimates.find((e) => e.metres === distance)! }));
  }, [activities, metrics, range, distance]);
  const vo2 = inRange(metrics, range).filter((m) => isMeasured(m.vo2Max));
  const records = recordTimeline(activities).filter((r) => r.date >= range.start && r.date <= range.end).reverse();
  const tempo = analysis.runs.filter((r) => r.kind === "tempo" && r.run.date >= range.start && r.run.date <= range.end);
  return (
    <>
      <div className="grid gap-6 xl:grid-cols-2">
        <Panel title="VO2 max" description={<>Garmin's estimate <SourceTag source="garmin" />. It moves in small steps, so look at the direction over months rather than single readings.</>}>
          <Chart label="VO2 max over time" zoomable series={[{ name: "VO2 max", trend: true, points: vo2.map((m) => ({ x: m.date, y: m.vo2Max })) }]} yFormat={(v) => v.toFixed(1)} emptyText="No VO2 max readings in this period." />
        </Panel>
        <Panel title="Threshold development" description="Pace and heart rate of your tempo and threshold runs. Faster at the same heart rate means your threshold is rising.">
          <Chart label="Tempo pace and heart rate" onSelect={open} invertY yFormat={pace} y2Format={(v) => `${v.toFixed(0)} bpm`} series={[{ name: "Tempo pace", type: "scatter", trend: true, points: tempo.map((r) => point(r, r.run.avgPaceSecondsPerKm)) }, { name: "Heart rate", type: "scatter", axis: "right", points: tempo.map((r) => point(r, r.run.avgHeartRate)) }]} emptyText="No tempo or threshold runs in this period." />
        </Panel>
      </div>
      <Panel title="Race-time estimates" description={<>Estimates, not guarantees <SourceTag source="summit" />. Two methods using the Daniels and Gilbert formulas: from Garmin's VO2 max, and from your strongest effort of the last 120 days. Garmin's own race predictor is not available through the Personal API.</>}>
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead><tr><th>Distance</th><th>From VO2 max</th><th>At start of period</th><th>From best effort</th><th>At start of period</th></tr></thead>
            <tbody>
              {now.estimates.map((e, i) => {
                const before = then.estimates[i];
                const cell = (a: number | null, b: number | null) => (a === null ? "—" : <>{formatDuration(a)} <small className="text-muted">{paceKm(a / (e.metres / 1000))}{b !== null && a !== b ? ` · ${a < b ? "−" : "+"}${formatDuration(Math.abs(a - b))}` : ""}</small></>);
                return (<tr key={e.metres}><td>{e.label}</td><td>{cell(e.fromVo2Seconds, before.fromVo2Seconds)}</td><td>{before.fromVo2Seconds ? formatDuration(before.fromVo2Seconds) : "—"}</td><td>{cell(e.fromEffortSeconds, before.fromEffortSeconds)}</td><td>{before.fromEffortSeconds ? formatDuration(before.fromEffortSeconds) : "—"}</td></tr>);
              })}
            </tbody>
          </table>
        </div>
        <p className="chart-note">
          {now.vo2Max === null ? "No VO2 max reading in the last 60 days. " : `VO2 max used: ${now.vo2Max.toFixed(1)}. `}
          {now.effort ? <>Effort used: <Link to={`/activities/${encodeURIComponent(now.effort.activityId)}`}>{now.effort.label} in {formatDuration(now.effort.seconds)} on {now.effort.date}</Link>. Splits from training runs usually understate what you could race, so treat that column as a floor. </> : "No effort of a mile or longer in the last 120 days. "}
          The longer the race, the more the estimate assumes endurance you may not have trained yet.
        </p>
      </Panel>
      <div className="grid gap-6 xl:grid-cols-2">
        <Panel title="Estimate over time" action={<div className="panel-controls"><select aria-label="Race distance" value={distance} onChange={(e) => setDistance(Number(e.target.value))}>{now.estimates.map((e) => <option key={e.metres} value={e.metres}>{e.label}</option>)}</select></div>} description="Lower is faster.">
          <Chart label="Estimated race time over the period" invertY zoomable yFormat={pace} series={[{ name: "From VO2 max", points: history.map((h) => ({ x: h.date, y: h.estimate.fromVo2Seconds })) }, { name: "From best effort", dashed: true, points: history.map((h) => ({ x: h.date, y: h.estimate.fromEffortSeconds })) }]} />
        </Panel>
        <Panel title="Personal records in this period" description={<>Each time one of Garmin's best-effort splits beat your previous best <SourceTag source="garmin" />.</>}>
          {records.length ? (
            <ul className="record-list">
              {records.slice(0, 10).map((r) => (
                <li key={r.activityId + r.metres}>
                  <Link to={`/activities/${encodeURIComponent(r.activityId)}`}>{EFFORTS.find((e) => e.metres === r.metres)!.label} in {formatDuration(r.seconds)}</Link>
                  <span>{r.date} · {formatDuration(r.previousSeconds - r.seconds)} faster</span>
                </li>
              ))}
            </ul>
          ) : <EmptyView text="No new best efforts in this period." />}
        </Panel>
      </div>
    </>
  );
}

/** Summit's personal models: what your heart rate depends on, fitness over time, threshold and training paces. */
function ModelTab({ state, open }: { state: State | null; open: (id: string) => void }) {
  void open;
  if (!state) return <EmptyView text="The analysis is not loaded yet." />;
  const { model, threshold, paces, drivers } = state;
  const th = threshold.filter((t) => t.pace);
  const last = th[th.length - 1];
  return (
    <>
      <div className="cols-hero">
        <section className="sec card-glow">
          <div className="eyebrow"><Icon name="bolt" />Performance index (VDOT)</div>
          <BigNumber value={paces?.vdot ?? null} />
          <p className="small" style={{ color: "var(--soft)" }}>{paces ? <>From your strongest effort of the last 120 days: {paces.basis} on {paces.date}. Training paces below are Daniels' bands for this index. <SourceTag source="summit" /></> : "Needs a hard effort of a mile or longer in the last 120 days."}</p>
        </section>
        <section className="sec">
          <div className="eyebrow"><Icon name="target" />Threshold pace (critical speed)</div>
          <BigNumber value={last ? paceKm(last.pace).replace("/km", "") : null} unit="/km" />
          <p className="small muted">{last ? <>Fitted from {last.efforts} best efforts (2–40 min) in the 90 days to {last.date}. D′ {last.dPrime} m: distance you can run above it before tiring. <SourceTag source="summit" /></> : "Needs best efforts at three or more distances between 2 and 40 minutes in 90 days."}</p>
        </section>
        <section className="sec">
          <div className="eyebrow"><Icon name="heart" />Your heart-rate model</div>
          {model ? (
            <>
              <BigNumber value={model.r2 * 100} digits={0} unit="% explained" className="mid" />
              <p className="small muted">{model.runs} easy-to-steady runs, {model.origin}. Typical error ±{model.sigma.toFixed(1)} bpm. Every run's report compares your actual heart rate with this model's prediction.</p>
            </>
          ) : <p className="muted">Needs 15 or more easy runs of 15 minutes with heart rate in the last 8 months.</p>}
        </section>
      </div>
      {model && (
        <div className="cols-wide">
          <Panel title="What your heart rate depends on" description="Effects estimated together, so each is the change with the others held equal. 'Clear' means the estimate is at least twice its standard error.">
            <div className="effects">
              {model.effects.map((e) => (
                <div className="effect" key={e.key}>
                  <header><b>{e.label}</b><span className={`pill ${!e.clear ? "" : e.key === "time" ? (e.bpm < 0 ? "pill-good" : "pill-bad") : "pill-accent"}`}>{e.bpm > 0 ? "+" : ""}{e.bpm.toFixed(1)} bpm {e.unit} · {e.clear ? "clear" : "not clear"}</span></header>
                  <p>{e.meaning}</p>
                </div>
              ))}
            </div>
          </Panel>
          <Panel title="What goes with your better runs" description="Run quality = how far below the model's prediction your heart rate was. Shown only for |r| ≥ 0.25 with 15+ runs. Correlation, not proof of cause.">
            {drivers.length ? (
              <div className="rows">
                {drivers.map((d) => (
                  <div className="rowcard" key={d.label} style={{ gridTemplateColumns: "1fr auto" }}>
                    <div><div className="title">{d.label}</div><div className="desc">{d.meaning}</div></div>
                    <span className={`pill ${d.r > 0 ? "pill-good" : "pill-bad"}`}>r {d.r > 0 ? "+" : ""}{d.r.toFixed(2)} · n {d.n}</span>
                  </div>
                ))}
              </div>
            ) : <EmptyView text="Nothing in sleep, HRV, load, heat or time of day relates clearly to your run quality yet." />}
          </Panel>
        </div>
      )}
      <div className="grid gap-6 xl:grid-cols-2">
        {model && (
          <Panel title={`Heart rate at ${model.timeline.speedKmh.toFixed(1)} km/h over time`} description="The model's heart rate for the same speed, at average temperature and climb, refitted every two weeks. Falling = fitter.">
            <Chart label="Modelled heart rate at a fixed speed" height={220} zoomable yFormat={(v) => `${v.toFixed(0)} bpm`} series={[{ name: "Heart rate at fixed speed", color: "var(--series-1)", trend: true, points: model.timeline.points.map((p) => ({ x: p.date, y: p.hr })) }]} />
          </Panel>
        )}
        <Panel title="Threshold pace over time" description="Critical speed every 4 weeks from the 90 days before. Lower is faster. Few efforts per window make it noisy.">
          {th.length ? <Chart label="Threshold pace over time" height={220} invertY yFormat={pace} series={[{ name: "Threshold pace", color: "var(--series-3)", points: th.map((t) => ({ x: t.date, y: t.pace, note: `${t.efforts} efforts` })) }]} /> : <EmptyView text="Not enough best efforts yet." />}
        </Panel>
      </div>
      {paces && (
        <Panel title="Your training paces" description={`Daniels' intensity bands for VDOT ${paces.vdot}. Run easy days in the easy band: most runners run them too fast.`}>
          <div className="overflow-x-auto">
            <table className="t">
              <thead><tr><th>Zone</th><th>Purpose</th><th className="num">Pace</th></tr></thead>
              <tbody>{paces.zones.map((z) => <tr key={z.zone}><td><b>{z.zone}</b></td><td className="muted">{z.purpose}</td><td className="num"><b>{paceKm(z.fast).replace("/km", "")}–{paceKm(z.slow)}</b></td></tr>)}</tbody>
            </table>
          </div>
        </Panel>
      )}
    </>
  );
}

const TABS: { key: Tab; label: string }[] = [
  { key: "model", label: "Fitness model" },
  { key: "compare", label: "Compare periods" },
  { key: "scorecard", label: "Scorecard & habits" },
  { key: "pace", label: "Pace" },
  { key: "mechanics", label: "Cadence & mechanics" },
  { key: "heart", label: "Heart rate & aerobic" },
  { key: "endurance", label: "Endurance & load" },
  { key: "races", label: "VO2 max & races" },
  { key: "definitions", label: "Definitions & data quality" },
];
export function PerformanceLabPage() {
  const { data, analysis } = useAnalysis();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>("model");
  const end = analysis?.end ?? "";
  const { range, state, setState } = useRange(earliestDate(data.activities, data.metrics), end, "90");
  const runs = useMemo(() => analysis?.runs.filter((r) => r.run.date >= range.start && r.run.date <= range.end) ?? [], [analysis, range]);
  const previous = useMemo(() => analysis?.runs.filter((r) => r.run.date >= range.previous.start && r.run.date <= range.previous.end) ?? [], [analysis, range]);
  const props = analysis && { analysis, metrics: data.metrics, range, compare: state.compare, runs, previous, open: (id: string) => navigate(`/activities/${encodeURIComponent(id)}`) };
  return (
    <div className="space-y-6">
      <PageHeading title="Performance Analytics" subtitle="Fitness model, period comparisons, pace, mechanics, aerobic fitness, endurance, races and every metric's definition">
        <DateLabel date={end} />
      </PageHeading>
      <DataState {...data} empty={!analysis?.runs.length} emptyText="No runs to analyse yet. Sync Garmin in Settings, or switch to demo data to explore." />
      {props && analysis.runs.length > 0 && (
        <>
          <div className="lab-controls">
            <Tabs tabs={TABS} value={tab} onChange={setTab} label="Performance Lab sections" />
            {!["model", "compare", "scorecard", "definitions"].includes(tab) && <RangeControl state={state} onChange={setState} range={range} comparable />}
          </div>
          {!["model", "compare", "scorecard", "definitions"].includes(tab) && <p className="lab-summary">
            {runs.length} runs, {sum(runs.map((r) => r.run.distanceKm ?? 0)).toFixed(0)} km, {range.start} to {range.end}
            {state.compare && ` · compared with ${range.previous.start} to ${range.previous.end} (${previous.length} runs)`}
          </p>}
          {tab === "model" ? <ModelTab state={data.analysis} open={props.open} /> : tab === "compare" ? <ComparePeriods analysis={analysis} metrics={data.metrics} coaching={data.coaching} residualOf={(id) => data.reportSummaries.get(id)?.hrResidual ?? null} /> : tab === "scorecard" ? (data.analysis ? <ScorecardView analysis={analysis} state={data.analysis} /> : <EmptyView text="The analysis is not loaded yet." />) : tab === "definitions" ? <><Definitions />{data.coaching && <DataQuality quality={data.coaching.quality} />}</> : !runs.length ? <EmptyView text="No runs in this period. Choose a longer range." /> : tab === "pace" ? <PaceTab {...props} /> : tab === "mechanics" ? <MechanicsTab {...props} /> : tab === "heart" ? <HeartTab {...props} /> : tab === "endurance" ? <EnduranceTab {...props} /> : <RacesTab {...props} />}
        </>
      )}
    </div>
  );
}
