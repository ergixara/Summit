/**
 * Strain, recovery and sleep need, built from published methods and the
 * athlete's own baselines. Every output here is a Summit calculation: none of
 * it is a Garmin measurement, and none of it reproduces a commercial product's
 * proprietary scores.
 *
 *   TRIMP        Banister's training impulse (Banister 1991; Morton, Fitz-Clarke
 *                & Banister 1990): minutes × heart-rate reserve fraction ×
 *                a·e^(b × fraction), summed second by second over the FIT
 *                heart-rate stream, or from the average heart rate when there is
 *                no stream (the original form, which reads lower for varied efforts).
 *   Daily strain the day's total TRIMP, placed within your own range of training days.
 *   Recovery     0–100 from overnight HRV, resting heart rate, sleep against need and
 *                sleep respiration, each against your previous 60 days. 50 is your usual.
 *   Sleep need   your usual need (Garmin's own nightly need, median of 60 nights) plus a
 *                Summit rule of thumb for hard days and for paying back recent debt.
 */
import type { Activity, DailyMetric, Streams } from "../data/types.ts";
import { shiftDate } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import { avg, clamp, median, percentileRank, round, stdev, sum, type Num } from "./stats.ts";

export const STRAIN_VERSION = 1;

export type Sex = "male" | "female";
/** Banister's weighting constants: TRIMP = minutes × x × a·e^(b·x). */
export const TRIMP_COEFFICIENTS: Record<Sex, { a: number; b: number }> = {
  male: { a: 0.64, b: 1.92 },
  female: { a: 0.86, b: 1.67 },
};

/** Fraction of heart-rate reserve, (HR − rest) ÷ (max − rest), clamped to 0–1. Null when the bounds make no sense. */
export function reserveFraction(hr: number, rest: number, max: number): Num {
  if (!(max > rest) || rest <= 0) return null;
  return clamp((hr - rest) / (max - rest), 0, 1);
}

/** TRIMP points per minute at a heart-rate reserve fraction x. */
export function trimpRate(x: number, sex: Sex = "male"): number {
  const { a, b } = TRIMP_COEFFICIENTS[sex];
  return x * a * Math.exp(b * x);
}

export type TrimpMethod = "stream" | "average" | "none";
export interface TrimpResult {
  trimp: Num;
  method: TrimpMethod;
  /** Minutes counted (moving time between samples, pauses excluded). */
  minutes: number;
  /** Share of those minutes that had a valid heart-rate sample, 0–1. */
  coverage: Num;
}

/** Samples further apart than this are treated as a pause and not counted. */
export const MAX_SAMPLE_GAP_S = 30;
const validHr = (hr: unknown): hr is number => isMeasured(hr) && hr >= 30 && hr <= 250;

/**
 * Banister TRIMP over a FIT recording: each interval between samples contributes
 * (seconds ÷ 60) × trimpRate(x) at the interval's starting heart rate. Intervals
 * longer than 30 s (pauses) are skipped; intervals without heart rate add time
 * but no TRIMP and lower the coverage.
 */
export function trimpFromStream(streams: Pick<Streams, "t" | "hr"> | null, rest: number, max: number, sex: Sex = "male"): TrimpResult {
  const t = streams?.t ?? [], hr = streams?.hr ?? [];
  let seconds = 0, hrSeconds = 0, points = 0;
  for (let i = 0; i < t.length - 1; i++) {
    const dt = t[i + 1] - t[i];
    if (!(dt > 0) || dt > MAX_SAMPLE_GAP_S) continue;
    seconds += dt;
    const h = hr[i];
    if (!validHr(h)) continue;
    const x = reserveFraction(h, rest, max);
    if (x === null) return { trimp: null, method: "none", minutes: seconds / 60, coverage: null };
    hrSeconds += dt;
    points += (dt / 60) * trimpRate(x, sex);
  }
  if (!seconds || !hrSeconds) return { trimp: null, method: "none", minutes: seconds / 60, coverage: seconds ? 0 : null };
  return { trimp: points, method: "stream", minutes: seconds / 60, coverage: hrSeconds / seconds };
}

/** Banister's original form from the session average: minutes × trimpRate(x of the average heart rate). */
export function trimpFromAverage(minutes: Num, avgHr: Num, rest: number, max: number, sex: Sex = "male"): TrimpResult {
  if (!isMeasured(minutes) || minutes <= 0 || !validHr(avgHr)) return { trimp: null, method: "none", minutes: minutes ?? 0, coverage: null };
  const x = reserveFraction(avgHr, rest, max);
  if (x === null) return { trimp: null, method: "none", minutes, coverage: null };
  return { trimp: minutes * trimpRate(x, sex), method: "average", minutes, coverage: null };
}

export interface HrBounds {
  rest: number;
  restSource: "garmin-day" | "garmin-30-day-median" | "garmin-zones" | "default";
  max: number;
  maxSource: "garmin-zones" | "highest-recorded" | "default";
}

/** Resting heart rate for a day: that day's Garmin value, else the median of the 30 days before, else the zone setting. */
export function restingFor(date: string, byDate: Map<string, DailyMetric>, zonesRest: Num): Pick<HrBounds, "rest" | "restSource"> {
  const today = byDate.get(date)?.restingHeartRate;
  if (isMeasured(today) && today >= 25 && today <= 120) return { rest: today, restSource: "garmin-day" };
  const window: number[] = [];
  for (let d = shiftDate(date, -30); d < date; d = shiftDate(d, 1)) {
    const v = byDate.get(d)?.restingHeartRate;
    if (isMeasured(v) && v >= 25 && v <= 120) window.push(v);
  }
  if (window.length >= 5) return { rest: median(window)!, restSource: "garmin-30-day-median" };
  if (isMeasured(zonesRest) && zonesRest >= 25) return { rest: zonesRest, restSource: "garmin-zones" };
  return { rest: 60, restSource: "default" };
}

/** Maximum heart rate: Garmin's zone setting when it is at least the highest recorded value, else the highest recorded. */
export function maxHeartRateFor(zonesMax: Num, activities: Activity[]): Pick<HrBounds, "max" | "maxSource"> & { highestRecorded: Num } {
  const recorded = activities.map((a) => a.maxHeartRate).filter((v): v is number => validHr(v));
  const highest = recorded.length ? Math.max(...recorded) : null;
  if (isMeasured(zonesMax) && zonesMax >= 120 && (highest === null || zonesMax >= highest)) return { max: zonesMax, maxSource: "garmin-zones", highestRecorded: highest };
  if (highest !== null && highest >= 120) return { max: highest, maxSource: "highest-recorded", highestRecorded: highest };
  return { max: 190, maxSource: "default", highestRecorded: highest };
}

export interface ActivityTrimp extends TrimpResult {
  id: string;
  date: string;
  type: Activity["type"];
  title: string;
  rest: number;
  restSource: HrBounds["restSource"];
  max: number;
}

/** TRIMP of one activity: from the heart-rate stream when at least half its time has heart rate, else from the average. */
export function activityTrimp(activity: Activity, streams: Pick<Streams, "t" | "hr"> | null, bounds: HrBounds, sex: Sex = "male"): ActivityTrimp {
  const base = { id: activity.id, date: activity.date, type: activity.type, title: activity.title, rest: bounds.rest, restSource: bounds.restSource, max: bounds.max };
  const fromStream = trimpFromStream(streams, bounds.rest, bounds.max, sex);
  if (fromStream.method === "stream" && (fromStream.coverage ?? 0) >= 0.5) return { ...base, ...fromStream };
  const minutes = isMeasured(activity.movingSeconds) && activity.movingSeconds > 0 ? activity.movingSeconds / 60 : isMeasured(activity.durationSeconds) ? activity.durationSeconds / 60 : null;
  return { ...base, ...trimpFromAverage(minutes, activity.avgHeartRate, bounds.rest, bounds.max, sex) };
}

// ── Daily strain ───────────────────────────────────────────────────────────

export type StrainLevel = "rest" | "light" | "moderate" | "high" | "very high";
export interface DayStrain {
  date: string;
  /** Sum of the day's activity TRIMP. 0 on days with no recorded activity. */
  trimp: number;
  activities: number;
  /** Activities that day with no heart rate at all: the day's strain is then a lower bound. */
  withoutHr: number;
  /** Activities whose TRIMP came from the average heart rate rather than the stream. */
  fromAverage: number;
  /** Where the day sits among your training days of the previous 180 days, 0–100. */
  percentile: Num;
  level: StrainLevel | null;
}

export function strainLevel(trimp: number, percentile: Num): StrainLevel | null {
  if (trimp <= 0) return "rest";
  if (percentile === null) return null;
  return percentile < 25 ? "light" : percentile < 75 ? "moderate" : percentile < 90 ? "high" : "very high";
}

/** One entry per calendar day from `from` to `to`, rest days included. Levels need 20 training days in the 180 before. */
export function dailyStrain(items: ActivityTrimp[], from: string, to: string): DayStrain[] {
  const byDate = new Map<string, ActivityTrimp[]>();
  for (const item of items) byDate.set(item.date, [...(byDate.get(item.date) ?? []), item]);
  const firstWithData = items.reduce((min, i) => (i.date < min ? i.date : min), to);
  const totals = new Map<string, number>();
  for (const [date, list] of byDate) totals.set(date, sum(list.map((i) => i.trimp ?? 0)));
  const out: DayStrain[] = [];
  for (let date = from; date <= to; date = shiftDate(date, 1)) {
    const list = byDate.get(date) ?? [];
    const trimp = totals.get(date) ?? 0;
    const history: number[] = [];
    for (const [d, v] of totals) if (d < date && d >= shiftDate(date, -180) && v > 0) history.push(v);
    const percentile = trimp > 0 && date >= firstWithData ? percentileRank(trimp, history, 20) : null;
    out.push({
      date, trimp: round(trimp, 1)!, activities: list.length,
      withoutHr: list.filter((i) => i.method === "none").length,
      fromAverage: list.filter((i) => i.method === "average").length,
      percentile: round(percentile, 0), level: strainLevel(trimp, percentile),
    });
  }
  return out;
}

// ── Sleep need and debt ────────────────────────────────────────────────────

/** Nights shorter than this are treated as an incomplete recording, not as short sleep. */
export const PARTIAL_NIGHT_HOURS = 3;
export const DEFAULT_NEED_HOURS = 8;
const LEVEL_EXTRA_HOURS: Partial<Record<StrainLevel, number>> = { high: 0.25, "very high": 0.5 };

export interface SleepNeed {
  date: string;
  /** Your usual need: median of Garmin's nightly need over the 60 nights before, else 8 h. */
  baseHours: number;
  baseSource: "garmin-60-night-median" | "default";
  /** Extra for a high (+15 min) or very high (+30 min) strain day before this night. */
  strainHours: number;
  /** A quarter of the 7-night debt, at most 1 h. */
  repayHours: number;
  needHours: number;
  /** Sum of shortfalls (need − sleep) over the 7 nights before, recorded complete nights only. */
  debtHours: number;
  /** How many of those 7 nights had a complete recording. */
  debtNights: number;
  /** Sleep actually recorded that night, when complete. */
  actualHours: Num;
  /** Garmin's own need for the night, shown beside Summit's. */
  garminNeedHours: Num;
  partial: boolean;
}

const sleepHours = (m: DailyMetric | undefined): { hours: Num; partial: boolean } => {
  const h = m?.sleep.durationHours;
  if (!isMeasured(h)) return { hours: null, partial: false };
  return h < PARTIAL_NIGHT_HOURS ? { hours: null, partial: true } : { hours: h, partial: false };
};

/**
 * Summit's sleep need for the night ending on `date` (Garmin dates a night by its wake-up day).
 * need = usual need + strain extra (from the day before) + min(¼ × 7-night debt, 1 h).
 * The extras are a stated rule of thumb, not a validated model.
 */
export function sleepNeedSeries(metrics: DailyMetric[], strain: DayStrain[], from: string, to: string): SleepNeed[] {
  const byDate = new Map(metrics.map((m) => [m.date, m]));
  const levelBy = new Map(strain.map((s) => [s.date, s.level]));
  const baseFor = (date: string) => {
    const needs: number[] = [];
    for (let d = shiftDate(date, -60); d < date; d = shiftDate(d, 1)) {
      const n = byDate.get(d)?.sleep.needMinutes;
      if (isMeasured(n) && n >= 240 && n <= 720) needs.push(n / 60);
    }
    return needs.length >= 14 ? { baseHours: median(needs)!, baseSource: "garmin-60-night-median" as const } : { baseHours: DEFAULT_NEED_HOURS, baseSource: "default" as const };
  };
  // Need without repayment, per night, so debt does not feed back into itself.
  const plainNeed = (date: string) => baseFor(date).baseHours + (LEVEL_EXTRA_HOURS[levelBy.get(shiftDate(date, -1)) ?? "rest"] ?? 0);
  const out: SleepNeed[] = [];
  for (let date = from; date <= to; date = shiftDate(date, 1)) {
    const base = baseFor(date);
    const strainHours = LEVEL_EXTRA_HOURS[levelBy.get(shiftDate(date, -1)) ?? "rest"] ?? 0;
    let debt = 0, nights = 0;
    for (let k = 1; k <= 7; k++) {
      const d = shiftDate(date, -k);
      const { hours } = sleepHours(byDate.get(d));
      if (hours === null) continue;
      nights++;
      debt += Math.max(0, plainNeed(d) - hours);
    }
    const repayHours = Math.min(debt / 4, 1);
    const night = sleepHours(byDate.get(date));
    const g = byDate.get(date)?.sleep.needMinutes;
    out.push({
      date, ...base, baseHours: round(base.baseHours, 2)!, strainHours, repayHours: round(repayHours, 2)!,
      needHours: round(base.baseHours + strainHours + repayHours, 2)!, debtHours: round(debt, 2)!, debtNights: nights,
      actualHours: round(night.hours, 2), garminNeedHours: isMeasured(g) ? round(g / 60, 2) : null, partial: night.partial,
    });
  }
  return out;
}

// ── Recovery score ─────────────────────────────────────────────────────────

export type ComponentKey = "hrv" | "rhr" | "sleep" | "respiration";
export interface RecoveryComponent {
  key: ComponentKey;
  label: string;
  unit: string;
  weight: number;
  value: Num;
  /** Mean of the 60 days before. */
  baseline: Num;
  /** Standard deviation used to scale the difference. */
  spread: Num;
  /** Oriented so positive is better, clamped. */
  z: Num;
  source: "garmin" | "summit";
  note: string | null;
}
export type RecoveryConfidence = "high" | "medium" | "low" | "none";
export interface RecoveryScore {
  date: string;
  score: Num;
  confidence: RecoveryConfidence;
  /** Sum of the weights of the components that were available, 0–1. */
  coverage: number;
  components: RecoveryComponent[];
  notes: string[];
}

export const RECOVERY_WEIGHTS: Record<ComponentKey, number> = { hrv: 0.4, rhr: 0.25, sleep: 0.25, respiration: 0.1 };
const Z_LIMITS: Record<ComponentKey, [number, number]> = { hrv: [-3, 2], rhr: [-3, 2], sleep: [-3, 1], respiration: [-3, 1] };
export const RECOVERY_FORMULA =
  "score = 50 + 20 × Z, clamped to 0–100, where Z is the weighted mean of the available components' z-scores " +
  "(HRV 40%, resting heart rate 25%, sleep duration 25%, sleep respiration 10%). Each z compares last night with your previous 60 days " +
  "(at least 14 values): (value − mean) ÷ standard deviation, oriented so positive is better and clamped to −3…+2 (sleep and respiration −3…+1). " +
  "50 means last night matched your usual; each standard deviation better or worse moves the score by 20. " +
  "A score needs overnight HRV, or at least two of the other three signals. Sleep against need is shown separately as sleep debt.";

function baselineZ(date: string, byDate: Map<string, DailyMetric>, value: (m: DailyMetric) => Num, minimumSpread: number) {
  const history: number[] = [];
  for (let d = shiftDate(date, -60); d < date; d = shiftDate(d, 1)) {
    const m = byDate.get(d);
    const v = m ? value(m) : null;
    if (isMeasured(v)) history.push(v);
  }
  const today = byDate.get(date);
  const v = today ? value(today) : null;
  if (history.length < 14) return { value: isMeasured(v) ? v : null, baseline: null, spread: null, z: null };
  const baseline = avg(history)!;
  const spread = Math.max(stdev(history) ?? 0, Math.abs(baseline) * 0.03, minimumSpread);
  return { value: isMeasured(v) ? v : null, baseline, spread, z: isMeasured(v) ? (v - baseline) / spread : null };
}

/** Recovery for the morning of `date`, from the night that ended that morning. */
export function recoveryScore(date: string, byDate: Map<string, DailyMetric>, need: SleepNeed | null): RecoveryScore {
  const notes: string[] = [];
  const hrv = baselineZ(date, byDate, (m) => m.hrv, 1);
  const rhr = baselineZ(date, byDate, (m) => m.restingHeartRate, 0.5);
  const resp = baselineZ(date, byDate, (m) => m.sleep.respirationRate ?? null, 0.3);
  // Incomplete nights are left out of the score and out of the baseline.
  const sleep = baselineZ(date, byDate, (m) => sleepHours(m).hours, 0.25);
  const night = sleepHours(byDate.get(date));
  if (night.partial) notes.push(`Under ${PARTIAL_NIGHT_HOURS} h of sleep was recorded, which usually means the watch was off for part of the night; sleep is left out.`);
  if (need && night.hours !== null && night.hours < need.needHours - 1) notes.push(`You slept ${night.hours.toFixed(1)} h against a sleep need of ${need.needHours.toFixed(1)} h (7-night debt ${need.debtHours.toFixed(1)} h).`);
  const oriented = (key: ComponentKey, z: Num, inverse = false): Num => (z === null ? null : clamp(inverse ? -z : z, ...Z_LIMITS[key]));
  const raw: RecoveryComponent[] = [
    { key: "hrv", label: "Overnight HRV", unit: "ms", weight: RECOVERY_WEIGHTS.hrv, ...hrv, z: oriented("hrv", hrv.z), source: "garmin", note: hrv.value === null ? "Not recorded this night." : hrv.baseline === null ? "Fewer than 14 nights in the previous 60 to compare with." : null },
    { key: "rhr", label: "Resting heart rate", unit: "bpm", weight: RECOVERY_WEIGHTS.rhr, ...rhr, z: oriented("rhr", rhr.z, true), source: "garmin", note: rhr.value === null ? "Not recorded." : rhr.baseline === null ? "Fewer than 14 days in the previous 60 to compare with." : null },
    { key: "sleep", label: "Sleep duration", unit: "h", weight: RECOVERY_WEIGHTS.sleep, ...sleep, z: oriented("sleep", sleep.z), source: "garmin", note: night.partial ? "Incomplete recording." : sleep.value === null ? "Not recorded this night." : sleep.baseline === null ? "Fewer than 14 complete nights in the previous 60 to compare with." : null },
    { key: "respiration", label: "Sleep respiration", unit: "br/min", weight: RECOVERY_WEIGHTS.respiration, ...resp, z: oriented("respiration", resp.z, true), source: "garmin", note: resp.value === null ? "Not recorded this night." : resp.baseline === null ? "Fewer than 14 nights in the previous 60 to compare with." : null },
  ];
  const components: RecoveryComponent[] = raw.map((c) => ({ ...c, value: round(c.value, c.key === "sleep" ? 2 : 1), baseline: round(c.baseline, c.key === "sleep" ? 2 : 1), spread: round(c.spread, 2), z: round(c.z, 2) }));
  const usable = components.filter((c) => c.z !== null);
  const coverage = round(sum(usable.map((c) => c.weight)), 2)!;
  const has = (k: ComponentKey) => usable.some((c) => c.key === k);
  let confidence: RecoveryConfidence;
  const others = (["rhr", "sleep", "respiration"] as const).filter(has).length;
  if (!has("hrv") && others < 2) confidence = "none";
  else if (has("hrv") && has("rhr") && has("sleep")) confidence = "high";
  else if ((has("hrv") || (has("rhr") && has("sleep"))) && coverage >= 0.5) confidence = "medium";
  else confidence = "low";
  if (!has("hrv") && confidence !== "none") notes.push("No overnight HRV for this night, the strongest single input: the score rests on the other signals and is less certain.");
  const z = usable.length ? sum(usable.map((c) => c.weight * c.z!)) / sum(usable.map((c) => c.weight)) : null;
  const score = confidence === "none" || z === null ? null : Math.round(clamp(50 + 20 * z, 0, 100));
  if (confidence === "none") notes.push("Not enough overnight data to score this morning: a score needs HRV, or at least two of resting heart rate, sleep and respiration.");
  return { date, score, confidence, coverage, components, notes };
}

// ── Trends ─────────────────────────────────────────────────────────────────

export function pearson(pairs: [number, number][]): Num {
  if (pairs.length < 3) return null;
  const mx = avg(pairs.map((p) => p[0]))!, my = avg(pairs.map((p) => p[1]))!;
  const cov = sum(pairs.map(([x, y]) => (x - mx) * (y - my)));
  const vx = Math.sqrt(sum(pairs.map(([x]) => (x - mx) ** 2))), vy = Math.sqrt(sum(pairs.map(([, y]) => (y - my) ** 2)));
  return vx && vy ? cov / (vx * vy) : null;
}

export const MIN_TREND_PAIRS = 20;
export interface StrainRecoveryTrend {
  /** Pairs of (a day's strain, the next morning's recovery), scored mornings only. */
  n: number;
  /** Pearson r; reported only with at least 20 pairs. */
  r: Num;
  byLevel: { level: StrainLevel; days: number; meanNextRecovery: Num }[];
  verdict: string;
}

export function strainVsRecovery(strain: DayStrain[], recovery: RecoveryScore[]): StrainRecoveryTrend {
  const rec = new Map(recovery.filter((r) => r.score !== null).map((r) => [r.date, r.score!]));
  const pairs: [number, number, StrainLevel | null][] = [];
  for (const s of strain) {
    const next = rec.get(shiftDate(s.date, 1));
    if (next !== undefined) pairs.push([s.trimp, next, s.level]);
  }
  const levels: StrainLevel[] = ["rest", "light", "moderate", "high", "very high"];
  const byLevel = levels.map((level) => {
    const list = pairs.filter((p) => p[2] === level).map((p) => p[1]);
    return { level, days: list.length, meanNextRecovery: list.length >= 3 ? round(avg(list), 0) : null };
  }).filter((l) => l.days > 0);
  const r = pairs.length >= MIN_TREND_PAIRS ? round(pearson(pairs.map(([x, y]) => [x, y])), 2) : null;
  const verdict = r === null
    ? `Only ${pairs.length} days have both a strain and a scored next morning; at least ${MIN_TREND_PAIRS} are needed before a relationship is reported.`
    : Math.abs(r) < 0.15 ? `No clear relationship between a day's strain and your next-morning recovery (r = ${r}, n = ${pairs.length}).`
      : r < 0 ? `Harder days are followed by lower recovery the next morning (r = ${r}, n = ${pairs.length}).`
        : `Harder days are not followed by lower recovery (r = ${r}, n = ${pairs.length}); hard days may tend to fall on well-recovered days.`;
  return { n: pairs.length, r, byLevel, verdict };
}

export interface SleepPerformanceTrend {
  /** Runs with both a complete night before and a heart-rate-vs-expected value. */
  n: number;
  r: Num;
  /** Mean heart rate vs expected (bpm, negative = better) after nights of 7 h or more, and after shorter nights; each needs 5 runs. */
  afterLong: { runs: number; meanResidual: Num };
  afterShort: { runs: number; meanResidual: Num };
  verdict: string;
}

/**
 * Sleep the night before a run against how hard the run was for its pace:
 * heart rate minus what your recent runs predict for that speed (negative = easier than usual).
 */
export function sleepVsPerformance(runs: { date: string; residual: Num }[], metrics: DailyMetric[]): SleepPerformanceTrend {
  const byDate = new Map(metrics.map((m) => [m.date, m]));
  const pairs: [number, number][] = [];
  for (const run of runs) {
    const night = sleepHours(byDate.get(run.date));
    if (night.hours !== null && isMeasured(run.residual)) pairs.push([night.hours, run.residual]);
  }
  const long = pairs.filter((p) => p[0] >= 7).map((p) => p[1]), short = pairs.filter((p) => p[0] < 7).map((p) => p[1]);
  const group = (list: number[]) => ({ runs: list.length, meanResidual: list.length >= 5 ? round(avg(list), 1) : null });
  const r = pairs.length >= MIN_TREND_PAIRS ? round(pearson(pairs), 2) : null;
  const afterLong = group(long), afterShort = group(short);
  let verdict: string;
  if (r === null) verdict = `Only ${pairs.length} runs have both a complete night of sleep before them and an expected heart rate; at least ${MIN_TREND_PAIRS} are needed before a relationship is reported.`;
  else if (Math.abs(r) < 0.15) verdict = `Sleep the night before does not clearly change how hard your runs are for their pace (r = ${r}, n = ${pairs.length}).`;
  else if (r < 0) verdict = `After longer nights your heart rate runs lower for the same pace (r = ${r}, n = ${pairs.length}).`;
  else verdict = `After longer nights your heart rate runs higher for the same pace (r = ${r}, n = ${pairs.length}); unusual, so read it with care.`;
  return { n: pairs.length, r, afterLong, afterShort, verdict };
}

// ── Everything together ────────────────────────────────────────────────────

export interface StrainDay {
  date: string;
  strain: DayStrain;
  recovery: RecoveryScore;
  sleep: SleepNeed;
}
export interface StrainRecovery {
  version: number;
  asOf: string;
  sex: Sex;
  sexSource: "setting" | "default";
  maxHr: number;
  maxHrSource: HrBounds["maxSource"];
  highestRecordedHr: Num;
  /** Most recent day with daily data or an activity. */
  today: StrainDay | null;
  /** Last 120 days, oldest first. */
  days: StrainDay[];
  activities: ActivityTrimp[];
  strainVsRecovery: StrainRecoveryTrend;
  sleepVsPerformance: SleepPerformanceTrend;
  coverage: { days: number; scored: number; high: number; medium: number; low: number; hrvNights: number; partialNights: number };
}

export interface StrainInput {
  activities: ActivityTrimp[];
  metrics: DailyMetric[];
  runResiduals: { date: string; residual: Num }[];
  asOf: string;
  sex: Sex;
  sexSource: "setting" | "default";
  maxHr: Pick<HrBounds, "max" | "maxSource"> & { highestRecorded: Num };
  windowDays?: number;
}

export function buildStrainRecovery(input: StrainInput): StrainRecovery {
  const { activities, metrics, asOf } = input;
  const window = input.windowDays ?? 120;
  const byDate = new Map(metrics.map((m) => [m.date, m]));
  const first = [...activities.map((a) => a.date), ...metrics.map((m) => m.date)].reduce((min, d) => (d < min ? d : min), asOf);
  // Strain and sleep need are computed over everything, so levels and debt have their history; the view keeps the window.
  const strain = dailyStrain(activities, first, asOf);
  const sleep = sleepNeedSeries(metrics, strain, first, asOf);
  const sleepBy = new Map(sleep.map((s) => [s.date, s]));
  const recovery = strain.map((s) => recoveryScore(s.date, byDate, sleepBy.get(s.date) ?? null));
  const recoveryBy = new Map(recovery.map((r) => [r.date, r]));
  const from = shiftDate(asOf, -(window - 1));
  const days: StrainDay[] = strain.filter((s) => s.date >= from).map((s) => ({ date: s.date, strain: s, recovery: recoveryBy.get(s.date)!, sleep: sleepBy.get(s.date)! }));
  const inView = recovery.filter((r) => r.date >= from);
  return {
    version: STRAIN_VERSION, asOf, sex: input.sex, sexSource: input.sexSource,
    maxHr: input.maxHr.max, maxHrSource: input.maxHr.maxSource, highestRecordedHr: input.maxHr.highestRecorded,
    today: days.length ? days[days.length - 1] : null,
    days,
    activities: activities.filter((a) => a.date >= from),
    strainVsRecovery: strainVsRecovery(strain, recovery),
    sleepVsPerformance: sleepVsPerformance(input.runResiduals, metrics),
    coverage: {
      days: inView.length, scored: inView.filter((r) => r.score !== null).length,
      high: inView.filter((r) => r.confidence === "high").length, medium: inView.filter((r) => r.confidence === "medium").length, low: inView.filter((r) => r.confidence === "low").length,
      hrvNights: inView.filter((r) => r.components[0].value !== null).length,
      partialNights: days.filter((d) => d.sleep.partial).length,
    },
  };
}

/** Heart-rate bounds for one activity: that morning's resting heart rate and the athlete's maximum. */
export function boundsFor(activity: Activity, byDate: Map<string, DailyMetric>, zonesRest: Num, max: ReturnType<typeof maxHeartRateFor>): HrBounds {
  return { ...restingFor(activity.date, byDate, zonesRest), max: max.max, maxSource: max.maxSource };
}

/** TRIMP for every activity, from streams when a lookup is given (server), else from average heart rate (demo, tests). */
export function trimpsFor(activities: Activity[], metrics: DailyMetric[], zones: { restingHeartRate: Num; maxHeartRate: Num } | null, sex: Sex, streamsOf: (a: Activity) => Pick<Streams, "t" | "hr"> | null = () => null): { trimps: ActivityTrimp[]; maxHr: ReturnType<typeof maxHeartRateFor> } {
  const byDate = new Map(metrics.map((m) => [m.date, m]));
  const maxHr = maxHeartRateFor(zones?.maxHeartRate ?? null, activities);
  return { maxHr, trimps: activities.map((a) => activityTrimp(a, streamsOf(a), boundsFor(a, byDate, zones?.restingHeartRate ?? null, maxHr), sex)) };
}
