/**
 * Training load. The input is Garmin's per-activity exercise load; everything
 * derived from it here (rolling averages, fitness/fatigue, ratios) is a Summit
 * calculation and is NOT Garmin's Training Status, Acute Load or Load Focus,
 * which the Personal API does not provide.
 */
import type { Activity } from "../data/types.ts";
import { shiftDate } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import { avg, percentileRank, round, stdev, type Num } from "./stats.ts";

export interface LoadDay {
  date: string;
  /** Sum of that day's activity loads; 0 on days without activity. */
  load: number;
  /** Mean daily load over the trailing 7 days. Null until 7 days of history exist. */
  acute: Num;
  /** Mean daily load over the trailing 28 days. Null until 28 days exist. */
  chronic: Num;
  /** acute / chronic. */
  ratio: Num;
  /** Exponentially weighted load, 7-day time constant ("fatigue"). */
  fatigue: number;
  /** Exponentially weighted load, 42-day time constant ("fitness"). */
  fitness: number;
  /** Yesterday's fitness minus yesterday's fatigue ("form"). */
  form: Num;
}

/**
 * Daily load from the first recorded activity to `end`, with rest days as zero.
 * Fitness and fatigue follow the impulse-response model popularised by Banister
 * and Coggan: today = yesterday + (load - yesterday) / time constant.
 */
export function loadSeries(activities: Activity[], end: string): LoadDay[] {
  const byDate = new Map<string, number>();
  let first = "";
  for (const a of activities) {
    if (!first || a.date < first) first = a.date;
    if (isMeasured(a.trainingLoad)) byDate.set(a.date, (byDate.get(a.date) ?? 0) + a.trainingLoad);
  }
  if (!first || !end || first > end) return [];
  const days: LoadDay[] = [];
  let sum7 = 0, sum28 = 0, fatigue = 0, fitness = 0;
  for (let date = first, i = 0; date <= end; date = shiftDate(date, 1), i++) {
    const load = byDate.get(date) ?? 0;
    sum7 += load - (i >= 7 ? days[i - 7].load : 0);
    sum28 += load - (i >= 28 ? days[i - 28].load : 0);
    const form = i > 0 ? fitness - fatigue : null;
    fatigue += (load - fatigue) / 7;
    fitness += (load - fitness) / 42;
    const acute = i >= 6 ? sum7 / 7 : null, chronic = i >= 27 ? sum28 / 28 : null;
    days.push({
      date, load, acute: round(acute, 1), chronic: round(chronic, 1),
      ratio: acute !== null && chronic ? round(acute / chronic, 2) : null,
      fatigue: round(fatigue, 1)!, fitness: round(fitness, 1)!, form: round(form, 1),
    });
  }
  return days;
}

export type LoadStatus = "below usual" | "typical" | "above usual" | "well above usual" | "unavailable";
export interface LoadState {
  day: LoadDay | null;
  status: LoadStatus;
  /** Where today's acute:chronic ratio sits among the athlete's own ratios of the past year, 0–100. */
  percentile: Num;
  /** Foster's monotony for the last 7 days: mean daily load / standard deviation. Higher = less variety. */
  monotony: Num;
  /** Change in 28-day average load versus 28 days earlier, percent. */
  chronicChangePct: Num;
}
/**
 * The current load state, judged against the athlete's own history instead of a
 * fixed ratio threshold: the same ratio means different things for different people.
 * At least 8 weeks of ratios are needed before a status is given.
 */
export function loadState(series: LoadDay[]): LoadState {
  const day = series[series.length - 1] ?? null;
  if (!day) return { day: null, status: "unavailable", percentile: null, monotony: null, chronicChangePct: null };
  const history = series.slice(-366, -1).map((d) => d.ratio);
  const percentile = percentileRank(day.ratio, history, 56);
  const week = series.slice(-7).map((d) => d.load);
  const sd = stdev(week), mean = avg(week);
  const earlier = series[series.length - 29]?.chronic ?? null;
  return {
    day,
    percentile: round(percentile, 0),
    status: percentile === null ? "unavailable" : percentile >= 95 ? "well above usual" : percentile >= 75 ? "above usual" : percentile <= 25 ? "below usual" : "typical",
    monotony: week.length === 7 && sd && mean !== null ? round(mean / sd, 2) : null,
    chronicChangePct: day.chronic !== null && earlier ? round(((day.chronic - earlier) / earlier) * 100, 0) : null,
  };
}
