import type { Activity, DailyMetric } from "../data/types.ts";
import { calculateWeeklyMileage } from "./metrics.ts";
import { loadSeries } from "./load.ts";
import { inPeriod, shiftDate, weekStart } from "../lib/dates.ts";
import { isMeasured, mean, total, rounded, type Measurement } from "../lib/measurements.ts";

export function average(values: (number | null | undefined)[]): Measurement {
  return mean(values);
}
export function summarizeActivities(activities: Activity[]) {
  const count = activities.length;
  const duration = total(activities.map((a) => a.durationSeconds));
  const distances = activities.map((a) => a.distanceKm).filter(isMeasured);
  // Distance totals count activities that have a distance; strength sessions have none.
  const distance = distances.length ? distances.reduce((sum, d) => sum + d, 0) : count ? null : 0;
  const heartRecords = activities.filter((a) => isMeasured(a.avgHeartRate) && isMeasured(a.durationSeconds));
  const hrDuration = total(heartRecords.map((a) => a.durationSeconds)) ?? 0;
  const loads = activities.map((a) => a.trainingLoad).filter(isMeasured);
  const calories = activities.map((a) => a.calories).filter(isMeasured);
  return {
    count,
    duration,
    distance,
    averageDuration: duration === null ? null : count ? duration / count : 0,
    calories: calories.length ? calories.reduce((sum, c) => sum + c, 0) : count ? null : 0,
    load: loads.length ? loads.reduce((sum, l) => sum + l, 0) : count ? null : 0,
    averageHeartRate: hrDuration ? Math.round(heartRecords.reduce((sum, a) => sum + a.avgHeartRate! * a.durationSeconds!, 0) / hrDuration) : null,
    pace: distance && duration !== null ? duration / distance : null,
    longest: distances.length ? Math.max(...distances) : null,
    cadence: average(activities.map((a) => a.cadenceSpm)),
    elevation: total(activities.map((a) => a.elevationGainMeters ?? null).filter((v) => v !== null)),
  };
}
export function weeklyActivitySeries(activities: Activity[], end: string, count = 12, runningOnly = false) {
  if (!end) return [];
  const current = weekStart(end);
  return Array.from({ length: count }, (_, i) => {
    const date = shiftDate(current, (i - count + 1) * 7);
    const entries = activities.filter((a) => a.date >= date && a.date <= shiftDate(date, 6) && a.date <= end);
    const summary = summarizeActivities(entries);
    return {
      date,
      distance: runningOnly ? calculateWeeklyMileage(entries, date) : summary.distance,
      sessions: entries.length,
      load: summary.load,
    };
  });
}
/** Acute (7-day) and chronic (28-day) mean daily load for the last `days` days. */
export function trainingLoadSeries(activities: Activity[], end: string, days = 90) {
  return loadSeries(activities, end)
    .slice(-days)
    .map((day) => ({ date: day.date, acuteLoad: day.acute, chronicLoad: day.chronic, ratio: day.ratio, fitness: day.fitness, fatigue: day.fatigue, form: day.form }));
}
export type HealthKey =
  | "restingHeartRate"
  | "hrv"
  | "stressScore"
  | "respirationRate"
  | "spo2"
  | "steps"
  | "totalCalories"
  | "activeCalories"
  | "weightKg"
  | "vo2Max";
export type Grouping = "daily" | "weekly" | "monthly";
export const groupDate = (date: string, grouping: Grouping) =>
  grouping === "weekly" ? weekStart(date) : grouping === "monthly" ? date.slice(0, 7) + "-01" : date;
/** Mean of a dated series per day, week or month. Periods without a measurement are omitted. */
export function groupSeries(points: { date: string; value: Measurement }[], grouping: Grouping) {
  const groups = new Map<string, Measurement[]>();
  for (const point of points) {
    const date = groupDate(point.date, grouping);
    groups.set(date, [...(groups.get(date) ?? []), point.value]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([date, values]) => ({ date, value: average(values) }));
}
export const healthSeries = (metrics: DailyMetric[], key: HealthKey, grouping: Grouping) =>
  groupSeries(metrics.map((m) => ({ date: m.date, value: m[key] })), grouping);
/** A sensible grouping for a span of days, so long ranges stay readable. */
export const groupingFor = (days: number): Grouping => (days <= 95 ? "daily" : days <= 400 ? "weekly" : "monthly");

export function sleepStages(metrics: DailyMetric[]) {
  return [
    { label: "Deep", value: average(metrics.map((m) => m.sleep.deepMinutes)), color: "#818cf8" },
    { label: "REM", value: average(metrics.map((m) => m.sleep.remMinutes)), color: "#22d3ee" },
    { label: "Light", value: average(metrics.map((m) => m.sleep.lightMinutes)), color: "#a78bfa" },
    { label: "Awake", value: average(metrics.map((m) => m.sleep.awakeMinutes)), color: "#fbbf24" },
  ];
}
/** Sleep-timing consistency: standard deviation of bedtime and wake time, in minutes. Needs 5 nights. */
export function sleepConsistency(metrics: DailyMetric[]) {
  const minutes = (stamp: string | null | undefined) => {
    if (!stamp) return null;
    const [h, m] = stamp.slice(11, 16).split(":").map(Number);
    // Bedtimes straddle midnight: count hours after noon as the same evening.
    return Number.isFinite(h) && Number.isFinite(m) ? (h < 12 ? h + 24 : h) * 60 + m : null;
  };
  const spread = (values: (number | null)[]) => {
    const v = values.filter(isMeasured);
    if (v.length < 5) return null;
    const centre = v.reduce((sum, x) => sum + x, 0) / v.length;
    return Math.round(Math.sqrt(v.reduce((sum, x) => sum + (x - centre) ** 2, 0) / v.length));
  };
  return {
    bedtimeSpreadMin: spread(metrics.map((m) => minutes(m.sleep.startLocal))),
    wakeSpreadMin: spread(metrics.map((m) => { const w = minutes(m.sleep.endLocal); return w === null ? null : w >= 24 * 60 ? w - 24 * 60 : w; })),
    nights: metrics.filter((m) => m.sleep.startLocal && m.sleep.endLocal).length,
  };
}
export interface HabitGoals {
  steps: number;
  sleepHours: number;
  activeMinutes: number;
}
export const defaultGoals: HabitGoals = { steps: 8000, sleepHours: 8, activeMinutes: 30 };
export function habitProgress(metrics: DailyMetric[], activities: Activity[], goals: HabitGoals, end: string) {
  const days = inPeriod(metrics, end, 30);
  return [
    {
      name: "Daily steps",
      target: `${goals.steps.toLocaleString()} steps`,
      results: days.filter((m) => isMeasured(m.steps)).map((m) => ({ date: m.date, value: m.steps, met: m.steps! >= goals.steps })),
    },
    {
      name: "Sleep duration",
      target: `${goals.sleepHours} hours`,
      results: days.filter((m) => isMeasured(m.sleep.durationHours)).map((m) => ({ date: m.date, value: m.sleep.durationHours, met: m.sleep.durationHours! >= goals.sleepHours })),
    },
    {
      name: "Recorded activity",
      target: `${goals.activeMinutes} minutes`,
      results: days
        .map((m) => {
          const duration = summarizeActivities(activities.filter((a) => a.date === m.date)).duration;
          const minutes = duration === null ? null : duration / 60;
          return { date: m.date, value: rounded(minutes), met: minutes !== null && minutes >= goals.activeMinutes };
        })
        .filter((result) => result.value !== null),
    },
  ].map((habit) => {
    let streak = 0;
    let cursor = end;
    for (const result of [...habit.results].reverse()) {
      if (result.date !== cursor || !result.met) break;
      streak++;
      cursor = shiftDate(cursor, -1);
    }
    const completed = habit.results.filter((result) => result.met).length;
    return { ...habit, streak, completed, rate: habit.results.length ? Math.round((completed / habit.results.length) * 100) : null };
  });
}
