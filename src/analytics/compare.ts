/**
 * Like-for-like period comparison. Runs are compared within the same type
 * (easy, long, threshold, intervals), and the conditions that move heart rate and
 * pace without any change in fitness (temperature, climb, distance) are shown
 * next to the result, so unrelated activities are never compared as equivalent.
 */
import type { Activity, DailyMetric } from "../data/types.ts";
import { isMeasured } from "../lib/measurements.ts";
import { powerEconomy } from "./definitions.ts";
import { intensityDistribution, type ClassifiedRun, type RunKind } from "./running.ts";
import { avg, round, sum, type Num } from "./stats.ts";

export interface Period {
  start: string;
  end: string;
  label: string;
}
export interface CompareRow {
  key: string;
  label: string;
  a: Num;
  b: Num;
  format: "km" | "count" | "pace" | "bpm" | "bpmDelta" | "spm" | "m" | "ms" | "w" | "mkj" | "pct" | "c" | "mpkm" | "ratio" | "h" | "kmw";
  better: "higher" | "lower" | null;
  /** Rows that need context to read (cadence, stride: depend on speed). */
  note?: string;
}
export interface CompareGroup {
  key: string;
  label: string;
  runsA: number;
  runsB: number;
  rows: CompareRow[];
  caveats: string[];
}
export const GROUPS: { key: string; label: string; kinds: RunKind[] }[] = [
  { key: "easy", label: "Easy & recovery runs", kinds: ["easy", "recovery", "steady"] },
  { key: "long", label: "Long runs", kinds: ["long"] },
  { key: "threshold", label: "Tempo / threshold", kinds: ["tempo"] },
  { key: "fast", label: "Intervals & races", kinds: ["interval", "race"] },
];

const kmOf = (runs: ClassifiedRun[]) => sum(runs.map((r) => r.run.distanceKm ?? 0));
const paceOf = (runs: ClassifiedRun[]) => { const k = kmOf(runs); return k ? sum(runs.map((r) => r.run.durationSeconds ?? 0)) / k : null; };
const mean = (runs: ClassifiedRun[], f: (a: Activity) => number | null | undefined) => round(avg(runs.map((r) => f(r.run))), 2);
const climb = (a: Activity) => (isMeasured(a.elevationGainMeters) && a.distanceKm ? a.elevationGainMeters / a.distanceKm : null);

export function comparePeriods(runs: ClassifiedRun[], metrics: DailyMetric[], A: Period, B: Period, residualOf: (id: string) => Num): { overall: CompareRow[]; recovery: CompareRow[]; groups: CompareGroup[] } {
  const inA = runs.filter((r) => r.run.date >= A.start && r.run.date <= A.end), inB = runs.filter((r) => r.run.date >= B.start && r.run.date <= B.end);
  const days = (p: Period) => Math.max(1, Math.round((Date.parse(p.end) - Date.parse(p.start)) / 86400000) + 1);
  const sA = intensityDistribution(inA), sB = intensityDistribution(inB);
  const overall: CompareRow[] = [
    { key: "km", label: "Distance", a: round(kmOf(inA), 1), b: round(kmOf(inB), 1), format: "km", better: "higher" },
    { key: "kmw", label: "Distance per week", a: round((kmOf(inA) / days(A)) * 7, 1), b: round((kmOf(inB) / days(B)) * 7, 1), format: "kmw", better: "higher" },
    { key: "runs", label: "Runs", a: inA.length, b: inB.length, format: "count", better: "higher" },
    { key: "longest", label: "Longest run", a: inA.length ? Math.max(...inA.map((r) => r.run.distanceKm ?? 0)) : null, b: inB.length ? Math.max(...inB.map((r) => r.run.distanceKm ?? 0)) : null, format: "km", better: "higher" },
    { key: "easyShare", label: "Easy share of time (zones 1–2)", a: sA?.lowPct ?? null, b: sB?.lowPct ?? null, format: "pct", better: "higher" },
    { key: "hard", label: "Hard sessions", a: inA.filter((r) => r.hard).length, b: inB.filter((r) => r.hard).length, format: "count", better: null },
    { key: "load", label: "Garmin load per week", a: round((sum(inA.map((r) => r.run.trainingLoad ?? 0)) / days(A)) * 7, 0), b: round((sum(inB.map((r) => r.run.trainingLoad ?? 0)) / days(B)) * 7, 0), format: "ratio", better: null },
  ];
  const dm = (p: Period) => metrics.filter((m) => m.date >= p.start && m.date <= p.end);
  const recovery: CompareRow[] = [
    { key: "hrv", label: "Overnight HRV", a: round(avg(dm(A).map((m) => m.hrv)), 1), b: round(avg(dm(B).map((m) => m.hrv)), 1), format: "ms", better: "higher" },
    { key: "rhr", label: "Resting heart rate", a: round(avg(dm(A).map((m) => m.restingHeartRate)), 1), b: round(avg(dm(B).map((m) => m.restingHeartRate)), 1), format: "bpm", better: "lower" },
    { key: "sleep", label: "Sleep per night", a: round(avg(dm(A).map((m) => m.sleep.durationHours)), 2), b: round(avg(dm(B).map((m) => m.sleep.durationHours)), 2), format: "h", better: "higher" },
    { key: "stress", label: "Average stress", a: round(avg(dm(A).map((m) => m.stressScore)), 0), b: round(avg(dm(B).map((m) => m.stressScore)), 0), format: "count", better: "lower" },
    { key: "vo2", label: "VO2 max (Garmin)", a: round(avg(dm(A).map((m) => m.vo2Max)), 1), b: round(avg(dm(B).map((m) => m.vo2Max)), 1), format: "count", better: "higher" },
  ];
  const groups: CompareGroup[] = GROUPS.map((g) => {
    const a = inA.filter((r) => g.kinds.includes(r.kind)), b = inB.filter((r) => g.kinds.includes(r.kind));
    const residual = (list: ClassifiedRun[]) => round(avg(list.map((r) => residualOf(r.run.id))), 1);
    const rows: CompareRow[] = [
      { key: "avgKm", label: "Average distance", a: round(a.length ? kmOf(a) / a.length : null, 1), b: round(b.length ? kmOf(b) / b.length : null, 1), format: "km", better: null },
      { key: "pace", label: "Pace", a: round(paceOf(a), 0), b: round(paceOf(b), 0), format: "pace", better: "lower" },
      { key: "hr", label: "Average heart rate", a: mean(a, (x) => x.avgHeartRate), b: mean(b, (x) => x.avgHeartRate), format: "bpm", better: null },
      { key: "residual", label: "Heart rate vs your model", a: residual(a), b: residual(b), format: "bpmDelta", better: "lower", note: "Controls for speed, heat, hills and date: the fairest fitness comparison." },
      { key: "eff", label: "Metres per heartbeat", a: round(avg(a.map((r) => r.efficiency)), 2), b: round(avg(b.map((r) => r.efficiency)), 2), format: "ratio", better: "higher" },
      { key: "decoupling", label: "Aerobic decoupling", a: mean(a, (x) => x.dynamics?.decouplingPct), b: mean(b, (x) => x.dynamics?.decouplingPct), format: "pct", better: "lower" },
      { key: "fade", label: "Pace fade, last third", a: mean(a, (x) => x.dynamics?.paceFadePct), b: mean(b, (x) => x.dynamics?.paceFadePct), format: "pct", better: "lower" },
      { key: "cadence", label: "Cadence", a: mean(a, (x) => x.cadenceSpm), b: mean(b, (x) => x.cadenceSpm), format: "spm", better: null, note: "Rises with speed; compare with pace." },
      { key: "stride", label: "Stride length", a: mean(a, (x) => x.strideLengthM), b: mean(b, (x) => x.strideLengthM), format: "m", better: null, note: "Rises with speed; compare with pace." },
      { key: "gct", label: "Ground contact time", a: mean(a, (x) => x.groundContactTimeMs), b: mean(b, (x) => x.groundContactTimeMs), format: "ms", better: "lower" },
      { key: "power", label: "Running power", a: mean(a, (x) => x.powerW), b: mean(b, (x) => x.powerW), format: "w", better: null },
      { key: "econ", label: "Metres per kilojoule", a: mean(a, powerEconomy), b: mean(b, powerEconomy), format: "mkj", better: "higher" },
      { key: "temp", label: "Temperature", a: mean(a, (x) => x.avgTempC), b: mean(b, (x) => x.avgTempC), format: "c", better: null },
      { key: "climb", label: "Climb per km", a: round(avg(a.map((r) => climb(r.run))), 1), b: round(avg(b.map((r) => climb(r.run))), 1), format: "mpkm", better: null },
    ];
    const caveats: string[] = [];
    const t = rows.find((x) => x.key === "temp")!, c = rows.find((x) => x.key === "climb")!, d = rows.find((x) => x.key === "avgKm")!;
    if (t.a !== null && t.b !== null && Math.abs(t.a - t.b) >= 5) caveats.push(`${t.a > t.b ? A.label : B.label} was ${Math.abs(t.a - t.b).toFixed(0)} °C warmer: raw heart rate and pace favour the cooler period. Use "heart rate vs your model".`);
    if (c.a !== null && c.b !== null && Math.abs(c.a - c.b) >= 4) caveats.push(`${c.a > c.b ? A.label : B.label} was hillier (${Math.max(c.a, c.b).toFixed(0)} vs ${Math.min(c.a, c.b).toFixed(0)} m/km).`);
    if (d.a !== null && d.b !== null && Math.abs(d.a - d.b) / Math.max(d.a, d.b) >= 0.3) caveats.push(`Average distance differs by more than 30%: pace and heart rate drift are not directly comparable.`);
    if (a.length < 3 || b.length < 3) caveats.push(`Few runs (${a.length} vs ${b.length}): treat differences as indicative.`);
    return { key: g.key, label: g.label, runsA: a.length, runsB: b.length, rows: rows.filter((r) => r.a !== null || r.b !== null), caveats };
  }).filter((g) => g.runsA + g.runsB > 0);
  return { overall, recovery, groups };
}
