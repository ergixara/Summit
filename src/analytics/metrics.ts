/**
 * Health and recovery trends. All Summit calculations on Garmin measurements.
 * Missing input produces null ("unavailable"), never zero and never a status.
 */
import type { Activity, DailyMetric, HeartRateZones } from "../data/types.ts";
import { inPeriod, shiftDate } from "../lib/dates.ts";
import { isMeasured, mean, total, rounded, percentageChange, displayNumber, type Measurement } from "../lib/measurements.ts";
import { loadSeries, loadState, type LoadStatus } from "./load.ts";
import { classifyRuns } from "./running.ts";
import { clamp, recorded, stdev } from "./stats.ts";

export type Trend = "improving" | "stable" | "declining" | "unavailable";

export function calculateWeeklyMileage(activities: Activity[], start: string): Measurement {
  return rounded(total(inPeriod(activities, shiftDate(start, 6), 7).filter((a) => a.type === "running").map((a) => a.distanceKm)), 1);
}

export interface TrainingLoadResult {
  /** Mean daily load, last 7 days. */
  acuteLoad: Measurement;
  /** Mean daily load, last 28 days. */
  chronicLoad: Measurement;
  ratio: Measurement;
  /** Relative to the athlete's own ratios over the past year. */
  status: LoadStatus;
}
/** Current load from activities (rest days count as zero). `metrics` only extends the end date to the latest recorded day. */
export function calculateTrainingLoad(activities: Activity[], metrics: DailyMetric[]): TrainingLoadResult {
  const end = [...activities.map((a) => a.date), ...metrics.map((m) => m.date)].reduce((latest, d) => (d > latest ? d : latest), "");
  const state = loadState(loadSeries(activities, end));
  return { acuteLoad: state.day?.acute ?? null, chronicLoad: state.day?.chronic ?? null, ratio: state.day?.ratio ?? null, status: state.status };
}

function periods(metrics: DailyMetric[], days: number) {
  const end = metrics.reduce((latest, m) => (m.date > latest ? m.date : latest), "");
  return { current: inPeriod(metrics, end, days), previous: end ? inPeriod(metrics, shiftDate(end, -days), days) : [] };
}
export interface SleepTrendResult {
  averageDurationHours: Measurement;
  averageScore: Measurement;
  durationChangePercent: Measurement;
  scoreChangePercent: Measurement;
}
export function calculateSleepTrend(metrics: DailyMetric[], days: number): SleepTrendResult {
  const { current, previous } = periods(metrics, days);
  const duration = mean(current.map((m) => m.sleep.durationHours));
  const score = mean(current.map((m) => m.sleep.score));
  return {
    averageDurationHours: rounded(duration, 1),
    averageScore: rounded(score, 1),
    durationChangePercent: rounded(percentageChange(duration, mean(previous.map((m) => m.sleep.durationHours))), 1),
    scoreChangePercent: rounded(percentageChange(score, mean(previous.map((m) => m.sleep.score))), 1),
  };
}
export interface HRVTrendResult {
  averageHRV: Measurement;
  changePercent: Measurement;
  status: Trend;
}
export function calculateHRVTrend(metrics: DailyMetric[], days: number): HRVTrendResult {
  const { current, previous } = periods(metrics, days);
  const average = mean(current.map((m) => m.hrv));
  const change = percentageChange(average, mean(previous.map((m) => m.hrv)));
  return {
    averageHRV: rounded(average, 1),
    changePercent: rounded(change, 1),
    status: change === null ? "unavailable" : change > 5 ? "improving" : change < -5 ? "declining" : "stable",
  };
}

export interface RecoveryFactor {
  name: string;
  /** Display text, e.g. "62 ms". */
  value: string;
  /** Mean of the last 7 days. */
  recent: Measurement;
  /** Mean of the 60 days before that. */
  baseline: Measurement;
  /** Standard deviations from baseline, signed so that positive is better. */
  deviation: Measurement;
  status: Trend;
  /** 50 = at baseline; each standard deviation is 20 points. */
  score: Measurement;
}
export interface RecoveryTrendResult {
  status: Trend;
  /** Mean of the HRV, resting-heart-rate and sleep factor scores. 50 = the athlete's own normal. */
  score: Measurement;
  factors: { hrv: RecoveryFactor; restingHR: RecoveryFactor; sleep: RecoveryFactor; bodyBattery: RecoveryFactor };
  /** Days of baseline history behind the score. */
  baselineDays: number;
}
/**
 * Recovery relative to the athlete's own baseline. For each signal the last 7
 * days are compared with the preceding 60 days, in units of that baseline's
 * day-to-day spread. A signal needs 3 recent and 14 baseline readings.
 * Body Battery is shown as a factor but is not part of the score: it is already
 * Garmin's own blend of HRV, stress and sleep, so adding it would count them twice.
 * This is not Garmin's Training Readiness or Recovery Time (not in the Personal API).
 */
export function calculateRecoveryTrend(metrics: DailyMetric[]): RecoveryTrendResult {
  const end = metrics.reduce((latest, m) => (m.date > latest ? m.date : latest), "");
  const recent = end ? inPeriod(metrics, end, 7) : [];
  const base = end ? inPeriod(metrics, shiftDate(end, -7), 60) : [];
  const factor = (name: string, select: (m: DailyMetric) => Measurement, unit: string, inverse = false): RecoveryFactor => {
    const now = recorded(recent.map(select)), before = recorded(base.map(select));
    const current = now.length >= 3 ? mean(now) : null;
    const baseline = before.length >= 14 ? mean(before) : null;
    let deviation: Measurement = null;
    if (current !== null && baseline !== null) {
      // A near-constant baseline must not turn a tiny change into a huge deviation.
      const spread = Math.max(stdev(before) ?? 0, Math.abs(baseline) * 0.02, 1e-9);
      deviation = ((current - baseline) / spread) * (inverse ? -1 : 1);
    }
    return {
      name,
      value: current === null ? "Not recorded" : `${Math.round(current * 10) / 10}${unit}`,
      recent: rounded(current, 1),
      baseline: rounded(baseline, 1),
      deviation: rounded(deviation, 2),
      status: deviation === null ? "unavailable" : deviation > 0.5 ? "improving" : deviation < -0.5 ? "declining" : "stable",
      score: deviation === null ? null : Math.round(clamp(50 + 20 * deviation, 0, 100)),
    };
  };
  const factors = {
    hrv: factor("HRV", (m) => m.hrv, " ms"),
    restingHR: factor("Resting HR", (m) => m.restingHeartRate, " bpm", true),
    sleep: factor("Sleep", (m) => m.sleep.durationHours, " h"),
    bodyBattery: factor("Body Battery max", (m) => m.bodyBattery.max, ""),
  };
  const scored = [factors.hrv, factors.restingHR, factors.sleep].map((f) => f.score).filter(isMeasured);
  // A score needs a cardiac signal (HRV or resting HR) and at least two signals overall.
  const usable = scored.length >= 2 && (factors.hrv.score !== null || factors.restingHR.score !== null);
  const score = usable ? Math.round(scored.reduce((sum, s) => sum + s, 0) / scored.length) : null;
  return {
    factors,
    score,
    status: score === null ? "unavailable" : score >= 60 ? "improving" : score <= 40 ? "declining" : "stable",
    baselineDays: base.length,
  };
}

export interface VO2MaxTrendResult {
  current: Measurement;
  change30Days: Measurement;
  change90Days: Measurement;
  change180Days: Measurement;
}
/** Latest VO2 max and its change against the reading nearest each look-back date (within two weeks of it). */
export function calculateVO2MaxTrend(metrics: DailyMetric[]): VO2MaxTrendResult {
  const sorted = metrics.filter((m) => isMeasured(m.vo2Max) && m.vo2Max > 0).sort((a, b) => b.date.localeCompare(a.date));
  if (!sorted.length) return { current: null, change30Days: null, change90Days: null, change180Days: null };
  const current = sorted[0].vo2Max!;
  const change = (days: number) => {
    const target = Date.parse(shiftDate(sorted[0].date, -days));
    const closest = sorted.reduce((best, m) => (Math.abs(Date.parse(m.date) - target) < Math.abs(Date.parse(best.date) - target) ? m : best));
    return Math.abs(Date.parse(closest.date) - target) <= 14 * 86400000 ? rounded(current - closest.vo2Max!, 1) : null;
  };
  return { current, change30Days: change(30), change90Days: change(90), change180Days: change(180) };
}

export interface WeeklyReview {
  totalDistanceKm: Measurement;
  totalDurationSeconds: Measurement;
  runsCount: number;
  hardSessionsCount: number;
  easySessionsCount: number;
  avgPaceSecondsPerKm: Measurement;
  avgHeartRate: Measurement;
  trainingLoad: Measurement;
  recoveryTrend: Trend;
  summary: string;
}
/** Plain-language review of one calendar week. Recovery uses only data up to the end of that week. */
export function generateWeeklyReview(activities: Activity[], metrics: DailyMetric[], start: string, zones: HeartRateZones | null = null): WeeklyReview {
  const end = shiftDate(start, 6);
  const weekly = inPeriod(activities, end, 7);
  const runs = weekly.filter((a) => a.type === "running");
  const classified = classifyRuns(activities.filter((a) => a.date <= end), zones).filter((r) => r.run.date >= start);
  const distance = total(runs.map((a) => a.distanceKm));
  const duration = total(runs.map((a) => a.durationSeconds));
  const pace = distance && duration !== null ? duration / distance : null;
  const hrRuns = runs.filter((a) => isMeasured(a.avgHeartRate) && isMeasured(a.durationSeconds));
  const hrDuration = total(hrRuns.map((a) => a.durationSeconds)) ?? 0;
  const hr = hrDuration ? hrRuns.reduce((sum, a) => sum + a.avgHeartRate! * a.durationSeconds!, 0) / hrDuration : null;
  const loads = weekly.map((a) => a.trainingLoad).filter(isMeasured);
  const load = loads.length ? loads.reduce((sum, l) => sum + l, 0) : null;
  const recovery = calculateRecoveryTrend(metrics.filter((m) => m.date <= end));
  const hard = classified.filter((r) => r.hard).length;
  let summary = `You completed ${runs.length} run${runs.length === 1 ? "" : "s"} this week, covering ${displayNumber(rounded(distance, 1))} km.`;
  if (pace) {
    const seconds = Math.round(pace);
    summary += ` Average pace: ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}/km.`;
  }
  if (hr !== null) summary += ` Average recorded heart rate: ${Math.round(hr)} bpm.`;
  if (classified.length) summary += ` ${hard} hard session${hard === 1 ? "" : "s"}, ${classified.length - hard} easy or steady.`;
  summary += load === null ? " No training load was recorded." : ` Total training load: ${Math.round(load)}.`;
  if (!inPeriod(metrics, end, 7).length) summary += " No daily recovery metrics were recorded this week.";
  else if (recovery.score === null) summary += " There is not enough recovery history yet to compare this week with your baseline.";
  else if (recovery.status === "improving") summary += " HRV, resting heart rate and sleep were better than your 60-day baseline.";
  else if (recovery.status === "declining") summary += " HRV, resting heart rate and sleep were below your 60-day baseline; an easier few days may help.";
  else summary += " Recovery signals were in line with your 60-day baseline.";
  return {
    totalDistanceKm: rounded(distance, 1),
    totalDurationSeconds: duration,
    runsCount: runs.length,
    hardSessionsCount: hard,
    easySessionsCount: classified.length - hard,
    avgPaceSecondsPerKm: rounded(pace),
    avgHeartRate: rounded(hr),
    trainingLoad: rounded(load),
    recoveryTrend: recovery.status,
    summary,
  };
}
