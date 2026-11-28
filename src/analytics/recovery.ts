/**
 * Recovery analysis. Every signal is judged against the athlete's own rolling
 * baseline (previous 60 days), in units of that baseline's spread (z-score).
 * Nothing here is Garmin's Training Readiness or Recovery Time, which the
 * Personal API does not provide; all outputs are Summit calculations.
 */
import type { DailyMetric } from "../data/types.ts";
import { shiftDate } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import type { LoadDay } from "./load.ts";
import type { ClassifiedRun } from "./running.ts";
import { avg, percentileRank, round, stdev, sum, type Num } from "./stats.ts";

export type SignalStatus = "good" | "normal" | "low" | "missing";
export interface Signal {
  key: "hrv" | "rhr" | "sleep" | "sleepScore" | "battery" | "stress";
  label: string;
  unit: string;
  value: Num;
  baseline: Num;
  /** Standard deviations from baseline, oriented so positive is better. */
  z: Num;
  status: SignalStatus;
}
export type Verdict = "ready" | "easy" | "rest" | "unknown";
export interface Readiness {
  date: string;
  signals: Signal[];
  garminHrvStatus: string | null;
  load: { acute: Num; chronic: Num; ratio: Num; ratioPercentile: Num; yesterday: number; daysSinceHard: Num; lastHard: string | null };
  verdict: Verdict;
  /** One line per rule that decided the verdict. */
  reasons: string[];
  /** Number of signals with a usable baseline. */
  available: number;
}

const SIGNALS: { key: Signal["key"]; label: string; unit: string; value: (m: DailyMetric) => Num; inverse?: boolean }[] = [
  { key: "hrv", label: "Overnight HRV", unit: "ms", value: (m) => m.hrv },
  { key: "rhr", label: "Resting heart rate", unit: "bpm", value: (m) => m.restingHeartRate, inverse: true },
  { key: "sleep", label: "Sleep duration", unit: "h", value: (m) => m.sleep.durationHours },
  { key: "sleepScore", label: "Sleep score", unit: "", value: (m) => m.sleep.score },
  { key: "battery", label: "Body Battery peak", unit: "", value: (m) => m.bodyBattery.max },
  { key: "stress", label: "Stress, previous day", unit: "", value: (m) => m.stressScore, inverse: true },
];
const RULES = "Rules: a signal is low when it is at least 1 standard deviation worse than your previous 60 days (or Garmin marks HRV low or poor). Two or more low signals: rest or very easy. One low signal, a hard session yesterday, or a 7-day load above your usual 90th percentile: easy only. Otherwise ready for quality.";
export const READINESS_RULES = RULES;

/** Signal values on `date` against the 60 days before it. */
export function signalsFor(date: string, byDate: Map<string, DailyMetric>): Signal[] {
  return SIGNALS.map((spec) => {
    // Stress is a daytime measure: use the previous day's value for a morning assessment.
    const day = spec.key === "stress" ? byDate.get(shiftDate(date, -1)) : byDate.get(date);
    const value = day ? spec.value(day) : null;
    const history: number[] = [];
    for (let d = shiftDate(date, -61); d <= shiftDate(date, -1); d = shiftDate(d, 1)) {
      const m = byDate.get(spec.key === "stress" ? shiftDate(d, -1) : d);
      const v = m ? spec.value(m) : null;
      if (isMeasured(v)) history.push(v);
    }
    const baseline = history.length >= 14 ? avg(history) : null;
    const spread = baseline === null ? null : Math.max(stdev(history) ?? 0, Math.abs(baseline) * 0.03, 0.5);
    const z = value === null || baseline === null || !spread ? null : ((value - baseline) / spread) * (spec.inverse ? -1 : 1);
    return {
      key: spec.key, label: spec.label, unit: spec.unit, value: round(value, spec.key === "sleep" ? 1 : 0), baseline: round(baseline, 1), z: round(z, 2),
      status: value === null ? "missing" : z === null ? "normal" : z <= -1 ? "low" : z >= 1 ? "good" : "normal",
    };
  });
}

export function readinessOn(date: string, metrics: DailyMetric[], runs: ClassifiedRun[], load: LoadDay[], byDate = new Map(metrics.map((m) => [m.date, m]))): Readiness {
  const signals = signalsFor(date, byDate);
  const day = byDate.get(date);
  const garmin = day?.hrvStatus ?? null;
  if (garmin && ["LOW", "POOR"].includes(garmin)) {
    const hrv = signals.find((s) => s.key === "hrv")!;
    if (hrv.status !== "missing") hrv.status = "low";
  }
  const index = load.findIndex((d) => d.date === date);
  const today = index >= 0 ? load[index] : load.filter((d) => d.date <= date).pop();
  const ratioHistory = load.filter((d) => d.date < date && d.date >= shiftDate(date, -365)).map((d) => d.ratio);
  const ratioPercentile = today ? percentileRank(today.ratio, ratioHistory, 56) : null;
  const yesterday = load.find((d) => d.date === shiftDate(date, -1))?.load ?? 0;
  const lastHard = [...runs].reverse().find((r) => r.hard && r.run.date < date) ?? null;
  const daysSinceHard = lastHard ? Math.round((Date.parse(date) - Date.parse(lastHard.run.date)) / 86400000) : null;
  // Only overnight signals decide the verdict; stress and sleep score inform but overlap with them.
  const core = signals.filter((s) => ["hrv", "rhr", "sleep", "battery"].includes(s.key));
  const available = core.filter((s) => s.z !== null).length;
  const overnight = core.filter((s) => (s.key === "hrv" || s.key === "sleep") && s.z !== null).length;
  const missing = core.filter((s) => s.status === "missing").map((s) => s.label.toLowerCase());
  const low = core.filter((s) => s.status === "low");
  const reasons: string[] = [];
  let verdict: Verdict;
  if (available < 2 || overnight === 0) {
    verdict = "unknown";
    reasons.push(overnight === 0 ? `Neither HRV nor sleep was recorded for this night${missing.length ? ` (missing: ${missing.join(", ")})` : ""}, so readiness cannot be judged reliably.` : "Fewer than two overnight signals have a 60-day baseline, so readiness cannot be judged.");
  } else if (low.length >= 2) {
    verdict = "rest";
    reasons.push(`${low.map((s) => s.label.toLowerCase()).join(" and ")} are both clearly worse than your baseline.`);
  } else {
    verdict = "ready";
    if (low.length === 1) {
      verdict = "easy";
      reasons.push(`${low[0].label} is clearly worse than your baseline (${low[0].value} vs ${low[0].baseline}).`);
    }
    if (daysSinceHard === 1) {
      verdict = "easy";
      reasons.push(`You ran a hard session yesterday (${lastHard!.run.title}).`);
    }
    if (ratioPercentile !== null && ratioPercentile >= 90) {
      verdict = "easy";
      reasons.push(`Your 7-day load is ${today!.ratio}x your 28-day average, higher than ${Math.round(ratioPercentile)}% of your past year.`);
    }
    if (verdict === "ready") reasons.push("Overnight signals are within or above your normal range and there was no hard session yesterday.");
    if (missing.length) reasons.push(`Not recorded this night: ${missing.join(", ")}.`);
  }
  return {
    date, signals, garminHrvStatus: garmin, available, verdict, reasons,
    load: { acute: today?.acute ?? null, chronic: today?.chronic ?? null, ratio: today?.ratio ?? null, ratioPercentile: round(ratioPercentile, 0), yesterday: Math.round(yesterday), daysSinceHard, lastHard: lastHard?.run.date ?? null },
  };
}

export interface SessionResponse {
  kind: string;
  sessions: number;
  /** Mean change in HRV the next morning, in standard deviations of your baseline. */
  hrvNextDayZ: Num;
  rhrNextDayZ: Num;
  /** Mean days until HRV and resting HR were both back within half a standard deviation of baseline. */
  daysToBaseline: Num;
  /** Share of sessions that were back to baseline within 2 days. */
  within2DaysPct: Num;
}
/**
 * How your body actually responds to each kind of session: the next-morning
 * change in HRV and resting heart rate, and how many days they took to return
 * to baseline. Measured from your own history; sessions followed by another
 * hard or long session within 3 days are excluded because the effects overlap.
 */
export function recoveryResponse(runs: ClassifiedRun[], metrics: DailyMetric[]): SessionResponse[] {
  const byDate = new Map(metrics.map((m) => [m.date, m]));
  const groups = new Map<string, { hrv: number[]; rhr: number[]; days: number[]; sessions: number }>();
  const keyDates = new Set(runs.filter((r) => r.hard || r.kind === "long").map((r) => r.run.date));
  for (const r of runs) {
    const label = r.kind === "long" ? "Long run" : r.kind === "tempo" ? "Tempo / threshold" : r.kind === "interval" || r.kind === "race" ? "Intervals & races" : r.kind === "recovery" ? null : "Easy / steady";
    if (!label) continue;
    if ([1, 2, 3].some((d) => keyDates.has(shiftDate(r.run.date, d)))) continue;
    const next = signalsFor(shiftDate(r.run.date, 1), byDate);
    const hrv = next.find((s) => s.key === "hrv")!.z, rhr = next.find((s) => s.key === "rhr")!.z;
    if (hrv === null && rhr === null) continue;
    const entry = groups.get(label) ?? { hrv: [], rhr: [], days: [], sessions: 0 };
    entry.sessions++;
    if (hrv !== null) entry.hrv.push(hrv);
    if (rhr !== null) entry.rhr.push(rhr);
    for (let d = 1; d <= 4; d++) {
      const s = signalsFor(shiftDate(r.run.date, d), byDate);
      const h = s.find((x) => x.key === "hrv")!.z, rh = s.find((x) => x.key === "rhr")!.z;
      if ((h === null || h > -0.5) && (rh === null || rh > -0.5) && (h !== null || rh !== null)) {
        entry.days.push(d);
        break;
      }
      if (d === 4) entry.days.push(5);
    }
    groups.set(label, entry);
  }
  return [...groups].filter(([, g]) => g.sessions >= 3).map(([kind, g]) => ({
    kind, sessions: g.sessions, hrvNextDayZ: round(avg(g.hrv), 2), rhrNextDayZ: round(avg(g.rhr), 2), daysToBaseline: round(avg(g.days), 1),
    within2DaysPct: g.days.length ? Math.round((g.days.filter((d) => d <= 2).length / g.days.length) * 100) : null,
  }));
}

export interface Correlation {
  label: string;
  /** Pearson correlation coefficient. */
  r: number;
  n: number;
  meaning: string;
}
function pearson(pairs: [number, number][]): number | null {
  if (pairs.length < 3) return null;
  const mx = avg(pairs.map((p) => p[0]))!, my = avg(pairs.map((p) => p[1]))!;
  const cov = sum(pairs.map(([x, y]) => (x - mx) * (y - my)));
  const vx = Math.sqrt(sum(pairs.map(([x]) => (x - mx) ** 2))), vy = Math.sqrt(sum(pairs.map(([, y]) => (y - my) ** 2)));
  return vx && vy ? cov / (vx * vy) : null;
}
/**
 * Relationships in your own data between sleep, load and next-morning recovery.
 * Reported only with at least 20 pairs and |r| ≥ 0.25; correlation is not causation.
 */
export function recoveryCorrelations(metrics: DailyMetric[], load: LoadDay[]): Correlation[] {
  const byDate = new Map(metrics.map((m) => [m.date, m]));
  const loadBy = new Map(load.map((d) => [d.date, d.load]));
  const pairs = (x: (m: DailyMetric) => Num, y: (m: DailyMetric) => Num, lag = 0) => {
    const out: [number, number][] = [];
    for (const m of metrics) {
      const a = x(m), b = byDate.get(shiftDate(m.date, lag));
      const v = b ? y(b) : null;
      if (isMeasured(a) && isMeasured(v)) out.push([a, v]);
    }
    return out;
  };
  const candidates: { label: string; data: [number, number][]; meaning: (r: number) => string }[] = [
    { label: "Sleep duration → same night's HRV", data: pairs((m) => m.sleep.durationHours, (m) => m.hrv), meaning: (r) => (r > 0 ? "Longer nights go with higher HRV for you." : "Longer nights go with lower HRV for you; unusual, often a sign that long sleep follows hard days.") },
    { label: "Sleep score → resting heart rate", data: pairs((m) => m.sleep.score, (m) => m.restingHeartRate), meaning: (r) => (r < 0 ? "Better-rated sleep goes with a lower resting heart rate." : "Better-rated sleep goes with a higher resting heart rate.") },
    { label: "Training load → next morning's HRV", data: metrics.filter((m) => loadBy.has(m.date)).map((m) => [loadBy.get(m.date)!, byDate.get(shiftDate(m.date, 1))?.hrv ?? null] as [number, Num]).filter((p): p is [number, number] => isMeasured(p[1])), meaning: (r) => (r < 0 ? "Bigger training days lower your HRV the next morning." : "Training load does not lower your next-morning HRV.") },
    { label: "Previous day's stress → HRV", data: pairs((m) => m.stressScore, (m) => m.hrv, 1), meaning: (r) => (r < 0 ? "Stressful days are followed by lower HRV." : "Daytime stress does not lower your HRV.") },
    { label: "Training load → next night's sleep score", data: metrics.filter((m) => loadBy.has(m.date)).map((m) => [loadBy.get(m.date)!, byDate.get(shiftDate(m.date, 1))?.sleep.score ?? null] as [number, Num]).filter((p): p is [number, number] => isMeasured(p[1])), meaning: (r) => (r < 0 ? "Hard days cost you sleep quality." : "Hard days go with better sleep scores.") },
  ];
  return candidates
    .map((c) => ({ label: c.label, n: c.data.length, r: pearson(c.data), meaning: c.meaning }))
    .filter((c): c is { label: string; n: number; r: number; meaning: (r: number) => string } => c.r !== null && c.n >= 20 && Math.abs(c.r) >= 0.25)
    .map((c) => ({ label: c.label, r: round(c.r, 2)!, n: c.n, meaning: c.meaning(c.r) }));
}

export interface SleepSummary {
  nights: number;
  avgHours: Num;
  avgScore: Num;
  /** Average of Garmin's nightly sleep need, when the watch reports it. */
  needHours: Num;
  /** Sum over the period of (need − actual) on nights below need. */
  debtHours: Num;
  nightsUnder7: number;
  bedtimeSpreadMin: Num;
}
export function sleepSummary(metrics: DailyMetric[]): SleepSummary {
  const nights = metrics.filter((m) => isMeasured(m.sleep.durationHours));
  const needs = nights.filter((m) => isMeasured(m.sleep.needMinutes));
  const bed = nights.map((m) => m.sleep.startLocal).filter((s): s is string => !!s).map((s) => { const h = Number(s.slice(11, 13)), mi = Number(s.slice(14, 16)); return (h < 12 ? h + 24 : h) * 60 + mi; });
  return {
    nights: nights.length,
    avgHours: round(avg(nights.map((m) => m.sleep.durationHours)), 2),
    avgScore: round(avg(nights.map((m) => m.sleep.score)), 0),
    needHours: needs.length ? round(avg(needs.map((m) => m.sleep.needMinutes! / 60)), 2) : null,
    debtHours: needs.length ? round(sum(needs.map((m) => Math.max(0, m.sleep.needMinutes! / 60 - m.sleep.durationHours!))), 1) : null,
    nightsUnder7: nights.filter((m) => m.sleep.durationHours! < 7).length,
    bedtimeSpreadMin: bed.length >= 5 ? Math.round(stdev(bed)!) : null,
  };
}
