/**
 * Post-processing of one activity. Runs once per activity after each sync
 * (server/analysis/pipeline.ts) and on demand for demo data. Every number is
 * either a Garmin measurement or a calculation defined here; every conclusion
 * lists the numbers it rests on.
 */
import type { Activity, ActivityDetail, DailyMetric, HeartRateZones, PlannedWorkout } from "../data/types.ts";
import { formatDuration, formatPace, shiftDate } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import { analyseActivity, type ActivityAnalysis } from "./activity.ts";
import type { LoadDay } from "./load.ts";
import type { HeartRateModel } from "./model.ts";
import type { Evidence, Source } from "./performance.ts";
import { readinessOn, type Readiness } from "./recovery.ts";
import { KIND_LABEL, type ClassifiedRun } from "./running.ts";
import { median, percentileRank, regression, round, stdev, type Num } from "./stats.ts";

export const REPORT_VERSION = 4;

export interface Comparison {
  key: string;
  label: string;
  unit: string;
  source: Source;
  value: Num;
  display: string;
  /** Median of the same metric in comparable earlier runs. */
  peerMedian: Num;
  peerDisplay: string;
  peers: number;
  /** Where this run sits among comparable runs, 0–100, oriented so higher is better (raw rank if no direction). */
  percentile: Num;
  better: "higher" | "lower" | null;
  verdict: "better" | "worse" | "typical" | "n/a";
  /** Values of this metric across comparable runs and this one, oldest first, for a sparkline. */
  series: { date: string; value: number; id: string }[];
}
export interface Conclusion {
  tone: "positive" | "negative" | "neutral";
  text: string;
  evidence: Evidence[];
}
export interface ActivityReport {
  version: number;
  activityId: string;
  date: string;
  kind: string;
  kindBasis: string;
  /** One-sentence verdict. */
  headline: string;
  /** Comparable runs: same type, distance within ±25%, previous 180 days. */
  peerDefinition: string;
  peerCount: number;
  comparisons: Comparison[];
  /**
   * Heart rate expected at this run's speed from your own recent runs (linear fit of
   * average heart rate on speed, easy to steady runs of the previous 120 days).
   * A negative residual means a lower heart rate than usual for this speed.
   */
  expectedHr: { expected: number; actual: number; residual: number; z: Num; runs: number; r2: number; method: "model" | "speed"; adjusted: string[] } | null;
  context: { readiness: Readiness | null; weekKmBefore: number; runsBefore7d: number; tempC: Num; climbPerKm: Num };
  analysis: ActivityAnalysis | null;
  conclusions: Conclusion[];
  focusNext: { title: string; why: string; evidence: Evidence[] }[];
  limits: string[];
}

interface MetricSpec {
  key: string;
  label: string;
  unit: string;
  source: Source;
  better: "higher" | "lower" | null;
  value: (r: ClassifiedRun) => Num | undefined;
  format: (v: number) => string;
}
const pace = (s: number) => formatPace(s).replace(" /km", "/km");
const METRICS: MetricSpec[] = [
  { key: "pace", label: "Average pace", unit: "/km", source: "garmin", better: "lower", value: (r) => r.run.avgPaceSecondsPerKm, format: pace },
  { key: "gap", label: "Grade-adjusted pace", unit: "/km", source: "garmin", better: "lower", value: (r) => r.run.gradeAdjustedPaceSecondsPerKm, format: pace },
  { key: "hr", label: "Average heart rate", unit: "bpm", source: "garmin", better: null, value: (r) => r.run.avgHeartRate, format: (v) => `${v.toFixed(0)} bpm` },
  { key: "maxHr", label: "Maximum heart rate", unit: "bpm", source: "garmin", better: null, value: (r) => r.run.maxHeartRate, format: (v) => `${v.toFixed(0)} bpm` },
  { key: "efficiency", label: "Metres per heartbeat", unit: "m", source: "summit", better: "higher", value: (r) => r.efficiency, format: (v) => v.toFixed(2) },
  { key: "cadence", label: "Cadence", unit: "spm", source: "garmin", better: null, value: (r) => r.run.cadenceSpm, format: (v) => `${v.toFixed(0)} spm` },
  { key: "stride", label: "Stride length", unit: "m", source: "garmin", better: null, value: (r) => r.run.strideLengthM, format: (v) => `${v.toFixed(2)} m` },
  { key: "gct", label: "Ground contact time", unit: "ms", source: "garmin", better: "lower", value: (r) => r.run.groundContactTimeMs, format: (v) => `${v.toFixed(0)} ms` },
  { key: "gctBalance", label: "Ground contact balance (L)", unit: "%", source: "garmin", better: null, value: (r) => r.run.groundContactBalanceLeft, format: (v) => `${v.toFixed(1)}%` },
  { key: "vo", label: "Vertical oscillation", unit: "cm", source: "garmin", better: "lower", value: (r) => r.run.verticalOscillationCm, format: (v) => `${v.toFixed(1)} cm` },
  { key: "vr", label: "Vertical ratio", unit: "%", source: "garmin", better: "lower", value: (r) => r.run.verticalRatio, format: (v) => `${v.toFixed(1)}%` },
  { key: "power", label: "Running power", unit: "W", source: "garmin", better: null, value: (r) => r.run.powerW, format: (v) => `${v.toFixed(0)} W` },
  { key: "decoupling", label: "Heart-rate decoupling", unit: "%", source: "fit", better: "lower", value: (r) => r.run.dynamics?.decouplingPct, format: (v) => `${v.toFixed(1)}%` },
  { key: "fade", label: "Pace fade, last third", unit: "%", source: "fit", better: "lower", value: (r) => r.run.dynamics?.paceFadePct, format: (v) => `${v.toFixed(1)}%` },
  { key: "cadenceDrop", label: "Cadence change, last third", unit: "%", source: "fit", better: "higher", value: (r) => r.run.dynamics?.cadenceChangePct, format: (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%` },
  { key: "aerobicTe", label: "Aerobic Training Effect", unit: "", source: "garmin", better: null, value: (r) => r.run.aerobicEffect, format: (v) => v.toFixed(1) },
  { key: "anaerobicTe", label: "Anaerobic Training Effect", unit: "", source: "garmin", better: null, value: (r) => r.run.anaerobicEffect, format: (v) => v.toFixed(1) },
  { key: "load", label: "Exercise load", unit: "", source: "garmin", better: null, value: (r) => r.run.trainingLoad, format: (v) => v.toFixed(0) },
];

/** Earlier runs of the same type with a distance within ±25%, previous 180 days. */
export function comparableRuns(target: ClassifiedRun, runs: ClassifiedRun[]): ClassifiedRun[] {
  const km = target.run.distanceKm ?? 0;
  const from = shiftDate(target.run.date, -180);
  const sameType = (r: ClassifiedRun) => r.kind === target.kind || (["easy", "steady", "recovery"].includes(r.kind) && ["easy", "steady", "recovery"].includes(target.kind));
  return runs.filter((r) => r.run.id !== target.run.id && r.run.date >= from && (r.run.date < target.run.date || (r.run.date === target.run.date && (r.run.startTimeLocal ?? "") < (target.run.startTimeLocal ?? ""))) && sameType(r) && Math.abs((r.run.distanceKm ?? 0) - km) <= km * 0.25);
}

/** Linear fit of average heart rate on speed over easy-to-steady runs before this one. */
export function expectedHeartRate(target: ClassifiedRun, runs: ClassifiedRun[]): ActivityReport["expectedHr"] {
  if (target.speedMps === null || !isMeasured(target.run.avgHeartRate) || target.hard) return null;
  const from = shiftDate(target.run.date, -120);
  const sample = runs.filter((r) => r.run.date >= from && r.run.date < target.run.date && ["easy", "steady", "long", "recovery"].includes(r.kind) && r.speedMps !== null && isMeasured(r.run.avgHeartRate) && (r.run.durationSeconds ?? 0) >= 900);
  if (sample.length < 8) return null;
  const fit = regression(sample.map((r) => ({ x: r.speedMps! * 3.6, y: r.run.avgHeartRate! })));
  if (!fit || fit.slope <= 0) return null;
  const residuals = sample.map((r) => r.run.avgHeartRate! - (fit.intercept + fit.slope * r.speedMps! * 3.6));
  const expected = fit.intercept + fit.slope * target.speedMps * 3.6;
  const residual = target.run.avgHeartRate - expected;
  const sd = stdev(residuals);
  return { expected: round(expected, 0)!, actual: target.run.avgHeartRate, residual: round(residual, 1)!, z: sd ? round(residual / sd, 2) : null, runs: sample.length, r2: round(fit.r2, 2)!, method: "speed", adjusted: [] };
}

export interface ReportInput {
  detail: ActivityDetail;
  runs: ClassifiedRun[];
  metrics: DailyMetric[];
  load: LoadDay[];
  zones: HeartRateZones | null;
  plan: PlannedWorkout | null;
  byDate?: Map<string, DailyMetric>;
  /** Personal heart-rate model; when given, expected heart rate also accounts for heat, hills and date. */
  model?: HeartRateModel | null;
}

export function buildActivityReport(input: ReportInput): ActivityReport | null {
  const { detail, runs, metrics, load, zones, plan } = input;
  const activity: Activity = detail.activity;
  const target = runs.find((r) => r.run.id === activity.id);
  if (!target) return null;
  const peers = comparableRuns(target, runs);
  const analysis = analyseActivity(detail, runs, zones, plan);
  const comparisons: Comparison[] = [];
  for (const spec of METRICS) {
    const value = spec.value(target);
    if (!isMeasured(value)) continue;
    const peerValues = peers.map((p) => ({ r: p, v: spec.value(p) })).filter((x): x is { r: ClassifiedRun; v: number } => isMeasured(x.v));
    const peerMedian = median(peerValues.map((x) => x.v));
    const rank = percentileRank(value, peerValues.map((x) => x.v), 3);
    const percentile = rank === null ? null : spec.better === "lower" ? 100 - rank : rank;
    const verdict: Comparison["verdict"] = percentile === null || !spec.better ? "n/a" : percentile >= 75 ? "better" : percentile <= 25 ? "worse" : "typical";
    comparisons.push({
      key: spec.key, label: spec.label, unit: spec.unit, source: spec.source, value, display: spec.format(value),
      peerMedian, peerDisplay: peerMedian === null ? "—" : spec.format(peerMedian), peers: peerValues.length, percentile: round(percentile, 0), better: spec.better, verdict,
      series: [...peerValues.map((x) => ({ date: x.r.run.date, value: x.v, id: x.r.run.id })), { date: activity.date, value, id: activity.id }].sort((a, b) => a.date.localeCompare(b.date)),
    });
  }
  // Prefer the personal model (speed, heat, hills, date); fall back to speed alone.
  let expectedHr = expectedHeartRate(target, runs);
  const model = input.model;
  if (model && !target.hard && isMeasured(activity.avgHeartRate) && activity.date >= model.from && activity.date <= shiftDate(model.to, 60)) {
    const predicted = model.predict(activity);
    if (predicted !== null) {
      const residual = activity.avgHeartRate - predicted;
      const adjusted = model.effects.filter((e) => e.key !== "speed" && e.key !== "hrv").map((e) => (e.key === "time" ? "date" : e.key === "temperature" ? "heat" : "hills"));
      expectedHr = { expected: round(predicted, 0)!, actual: activity.avgHeartRate, residual: round(residual, 1)!, z: model.sigma ? round(residual / model.sigma, 2) : null, runs: model.runs, r2: model.r2, method: "model", adjusted };
    }
  }
  const byDate = input.byDate ?? new Map(metrics.map((m) => [m.date, m]));
  const readiness = metrics.length ? readinessOn(activity.date, metrics, runs, load, byDate) : null;
  const before = runs.filter((r) => r.run.date < activity.date && r.run.date >= shiftDate(activity.date, -7));
  const context = {
    readiness,
    weekKmBefore: round(before.reduce((s, r) => s + (r.run.distanceKm ?? 0), 0), 1)!,
    runsBefore7d: before.length,
    tempC: activity.avgTempC ?? (isMeasured(activity.minTempC) && isMeasured(activity.maxTempC) ? (activity.minTempC + activity.maxTempC) / 2 : null),
    climbPerKm: isMeasured(activity.elevationGainMeters) && activity.distanceKm ? round(activity.elevationGainMeters / activity.distanceKm, 1) : null,
  };

  // ── Conclusions ────────────────────────────────────────────────────────
  const conclusions: Conclusion[] = [];
  const cmp = (key: string) => comparisons.find((c) => c.key === key);
  const ev = (c: Comparison | undefined): Evidence[] => (c ? [{ label: `${c.label} vs median of ${c.peers} comparable runs`, value: `${c.display} vs ${c.peerDisplay}`, source: c.source }] : []);
  if (expectedHr && Math.abs(expectedHr.residual) >= 2 && expectedHr.r2 >= 0.15) {
    const lower = expectedHr.residual < 0;
    conclusions.push({
      tone: lower ? "positive" : "negative",
      text: lower
        ? `Heart rate was ${Math.abs(expectedHr.residual).toFixed(0)} bpm lower than your runs predict for this speed${expectedHr.adjusted.length ? ` (already allowing for ${expectedHr.adjusted.join(", ")})` : ""}: a good aerobic day${Math.abs(expectedHr.z ?? 0) >= 1 ? ", clearly better than usual" : ""}.`
        : `Heart rate was ${expectedHr.residual.toFixed(0)} bpm higher than your runs predict for this speed${expectedHr.adjusted.length ? ` (allowing for ${expectedHr.adjusted.join(", ")})` : ""}${!expectedHr.adjusted.includes("heat") && context.tempC !== null && context.tempC >= 22 ? `; at ${context.tempC.toFixed(0)}°C heat is a likely cause` : readiness?.verdict === "rest" || readiness?.verdict === "easy" ? "; your recovery signals that morning were below normal" : ""}.`,
      evidence: [{ label: `Expected vs actual heart rate (${expectedHr.method === "model" ? "personal model" : "speed fit"} over ${expectedHr.runs} runs, R² ${expectedHr.r2})`, value: `${expectedHr.expected} vs ${expectedHr.actual} bpm`, source: "summit" }],
    });
  }
  const eff = cmp("efficiency");
  if (eff?.verdict === "better" || eff?.verdict === "worse") conclusions.push({ tone: eff.verdict === "better" ? "positive" : "negative", text: `Distance per heartbeat was ${eff.verdict === "better" ? "among your best" : "among your weakest"} for this kind of run (${eff.percentile}th percentile).`, evidence: ev(eff) });
  const p = cmp("pace");
  if (p && p.verdict !== "n/a" && p.verdict !== "typical") conclusions.push({ tone: p.verdict === "better" ? "positive" : "neutral", text: `Pace was ${p.verdict === "better" ? "faster" : "slower"} than most comparable runs (${p.percentile}th percentile).`, evidence: ev(p) });
  for (const point of analysis?.improve ?? []) conclusions.push({ tone: "negative", text: point.text, evidence: point.evidence });
  for (const point of analysis?.wentWell ?? []) conclusions.push({ tone: "positive", text: point.text, evidence: point.evidence });
  if (analysis?.intensity) conclusions.push({ tone: /harder than|relatively little/.test(analysis.intensity.text) ? "negative" : "neutral", text: analysis.intensity.text, evidence: analysis.intensity.evidence });
  for (const point of analysis?.mechanics ?? []) conclusions.push({ tone: /changed/.test(point.text) ? "negative" : "neutral", text: point.text, evidence: point.evidence });
  const worseMechanics = comparisons.filter((c) => ["gct", "vo", "vr"].includes(c.key) && c.verdict === "worse");
  if (worseMechanics.length >= 2) conclusions.push({ tone: "negative", text: `Running mechanics were below your usual for this kind of run: ${worseMechanics.map((c) => c.label.toLowerCase()).join(", ")}.`, evidence: worseMechanics.flatMap(ev) });
  if (readiness && readiness.verdict !== "unknown" && readiness.verdict !== "ready" && target.hard)
    conclusions.push({ tone: "negative", text: `This hard session came on a day your recovery signals said ${readiness.verdict === "rest" ? "rest" : "easy only"}.`, evidence: readiness.signals.filter((s) => s.status === "low").map((s) => ({ label: `${s.label} vs 60-day baseline`, value: `${s.value} vs ${s.baseline}`, source: "garmin" as const })) });
  // Deduplicate near-identical statements.
  const seen = new Set<string>();
  const unique = conclusions.filter((c) => (seen.has(c.text) ? false : (seen.add(c.text), true)));

  // ── What to focus on next, from this run ────────────────────────────────
  const focusNext: ActivityReport["focusNext"] = [];
  const dyn = analysis?.dynamics ?? activity.dynamics ?? null;
  if (dyn?.decouplingPct != null && dyn.decouplingPct > 5 && !target.hard)
    focusNext.push({ title: "Repeat this distance at an easier effort before extending it", why: "Heart rate drifted more than 5% relative to pace in the second half, so this distance is at the edge of your current aerobic endurance. Running it a little slower until the drift falls under 5% builds the endurance to go further.", evidence: [{ label: "Decoupling, second half vs first", value: `${dyn.decouplingPct.toFixed(1)}%`, source: "fit" }] });
  if (dyn?.paceFadePct != null && dyn.paceFadePct >= 3 && target.kind !== "interval")
    focusNext.push({ title: "Start the next one slower", why: "You lost more than 3% of your speed in the last third. An even or slightly faster finish usually means the same average pace costs less.", evidence: [{ label: "Speed change, last third vs first", value: `${(-dyn.paceFadePct).toFixed(1)}%`, source: "fit" }] });
  if (analysis?.intensity && /harder than/.test(analysis.intensity.text))
    focusNext.push({ title: "Keep easy runs in zone 2", why: "This run was meant to be easy but spent much of its time above zone 2. Easy days that are too hard add fatigue without adding much aerobic benefit, and leave less for the hard days.", evidence: analysis.intensity.evidence });
  if (dyn?.cadenceChangePct != null && dyn.cadenceChangePct <= -2)
    focusNext.push({ title: "Hold your cadence late in the run", why: "Cadence dropped as you tired. A few short strides after easy runs and a cadence check in the last third help keep form when fatigue builds.", evidence: [{ label: "Cadence, last third vs first", value: `${dyn.cadenceChangePct.toFixed(1)}%`, source: "fit" }] });
  if (target.hard && readiness?.verdict === "rest") focusNext.push({ title: "Take the next two days easy", why: "You trained hard on a day your body was already under-recovered; the next sessions should let you absorb it.", evidence: readiness.signals.filter((s) => s.status === "low").map((s) => ({ label: s.label, value: `${s.value} vs ${s.baseline}`, source: "garmin" as const })) });

  const positives = unique.filter((c) => c.tone === "positive").length, negatives = unique.filter((c) => c.tone === "negative").length;
  const lead = `${KIND_LABEL[target.kind]}, ${(activity.distanceKm ?? 0).toFixed(1)} km in ${formatDuration(activity.durationSeconds)}`;
  const headline = !peers.length && !expectedHr
    ? `${lead}. Not enough comparable earlier runs to judge it yet.`
    : positives > negatives
      ? `${lead}: better than your usual for this kind of run.`
      : negatives > positives
        ? `${lead}: below your usual for this kind of run.`
        : `${lead}: in line with your usual for this kind of run.`;
  const limits = [...(analysis?.limits ?? [])];
  if (peers.length < 3) limits.push(`Only ${peers.length} comparable earlier run${peers.length === 1 ? "" : "s"} (same type, distance within 25%, last 180 days); percentiles need at least 3.`);
  if (!expectedHr && !target.hard) limits.push("Expected heart rate needs at least 8 easy-to-steady runs of 15 minutes or more in the previous 120 days.");
  return {
    version: REPORT_VERSION, activityId: activity.id, date: activity.date, kind: KIND_LABEL[target.kind], kindBasis: target.basis, headline,
    peerDefinition: "Same run type, distance within ±25%, previous 180 days", peerCount: peers.length,
    comparisons, expectedHr, context, analysis, conclusions: unique, focusNext: focusNext.slice(0, 3), limits,
  };
}
