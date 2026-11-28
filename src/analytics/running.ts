/**
 * Running analytics. Everything here is a Summit calculation on Garmin
 * measurements; thresholds are relative to the athlete's own history wherever
 * a universal number would be arbitrary, and every assumption is stated.
 */
import type { Activity, DailyMetric, HeartRateZones } from "../data/types.ts";
import { shiftDate, weekStart } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import { avg, median, quantile, regression, round, stdev, sum, type Num } from "./stats.ts";

export type RunKind = "recovery" | "easy" | "steady" | "long" | "tempo" | "interval" | "race";
export const KIND_LABEL: Record<RunKind, string> = {
  recovery: "Recovery", easy: "Easy", steady: "Steady", long: "Long run", tempo: "Tempo / threshold", interval: "Intervals", race: "Race",
};
export interface ClassifiedRun {
  run: Activity;
  kind: RunKind;
  /** What the classification rests on. */
  basis: "garmin label" | "time in zones" | "average heart rate" | "title" | "distance";
  hard: boolean;
  speedMps: Num;
  /** Metres covered per heartbeat: speed (m/min) divided by average heart rate. */
  efficiency: Num;
}

/** Garmin's configured zones; otherwise zones estimated from the highest heart rate seen in the last year. */
export function effectiveZones(zones: HeartRateZones | null, activities: Activity[]): HeartRateZones | null {
  if (zones) return zones;
  const latest = activities.reduce((max, a) => (a.date > max ? a.date : max), "");
  const peaks = activities.filter((a) => a.date >= shiftDate(latest || "2000-01-01", -365)).map((a) => a.maxHeartRate).filter(isMeasured);
  if (peaks.length < 5) return null;
  const max = Math.max(...peaks);
  return {
    floors: [0.5, 0.6, 0.7, 0.8, 0.9].map((share) => Math.round(max * share)),
    maxHeartRate: max, restingHeartRate: null, lactateThresholdHeartRate: null,
    method: "Percent of highest recorded heart rate", source: "estimated",
  };
}

const LABELS: Record<string, RunKind> = {
  RECOVERY: "recovery", AEROBIC_BASE: "easy", TEMPO: "tempo", LACTATE_THRESHOLD: "tempo",
  VO2MAX: "interval", ANAEROBIC_CAPACITY: "interval", SPRINT: "interval", SPEED: "interval",
};
const HARD: RunKind[] = ["tempo", "interval", "race"];

function baseKind(run: Activity, zones: HeartRateZones | null): Pick<ClassifiedRun, "kind" | "basis"> {
  const title = run.title.toLowerCase();
  if (/\brace\b|parkrun/.test(title)) return { kind: "race", basis: "title" };
  const label = run.effectLabel ? LABELS[run.effectLabel.toUpperCase()] : undefined;
  if (label) return { kind: label, basis: "garmin label" };
  const zoneTime = run.hrZoneSeconds?.every(isMeasured) ? (run.hrZoneSeconds as number[]) : null;
  const total = zoneTime ? sum(zoneTime) : 0;
  if (zoneTime && total > 300) {
    const high = (zoneTime[3] + zoneTime[4]) / total, upper = zoneTime[4] / total, moderate = zoneTime[2] / total;
    if (upper >= 0.12) return { kind: "interval", basis: "time in zones" };
    if (high >= 0.3) return { kind: "tempo", basis: "time in zones" };
    if (moderate + high >= 0.5) return { kind: "steady", basis: "time in zones" };
    return { kind: zoneTime[0] / total >= 0.5 ? "recovery" : "easy", basis: "time in zones" };
  }
  if (zones && isMeasured(run.avgHeartRate)) {
    const hr = run.avgHeartRate, floors = zones.floors;
    return { kind: hr >= floors[3] ? "tempo" : hr >= floors[2] ? "steady" : hr >= floors[1] ? "easy" : "recovery", basis: "average heart rate" };
  }
  if (/interval|repeat|track|fartlek|x ?\d{3,4}/.test(title) || run.sport === "track running") return { kind: "interval", basis: "title" };
  if (/tempo|threshold/.test(title)) return { kind: "tempo", basis: "title" };
  if (/recovery/.test(title)) return { kind: "recovery", basis: "title" };
  return { kind: "easy", basis: "title" };
}

/**
 * Classifies every run, oldest first. A "long run" is relative to the athlete:
 * an easy or steady run at least 1.4x the median distance of the previous 90 days
 * and within their longest fifth of runs in that period (or titled as a long run).
 */
export function classifyRuns(activities: Activity[], zones: HeartRateZones | null): ClassifiedRun[] {
  const runs = activities.filter((a) => a.type === "running" && isMeasured(a.distanceKm) && a.distanceKm >= 0.5 && isMeasured(a.durationSeconds)).sort((a, b) => a.date.localeCompare(b.date));
  return runs.map((run, index) => {
    let { kind, basis } = baseKind(run, zones);
    if (kind === "easy" || kind === "steady" || kind === "recovery") {
      const from = shiftDate(run.date, -90);
      const prior = runs.slice(0, index).filter((r) => r.date >= from).map((r) => r.distanceKm as number);
      const typical = median(prior), top = quantile(prior, 0.8);
      const relative = prior.length >= 5 && typical !== null && top !== null && run.distanceKm! >= typical * 1.4 && run.distanceKm! >= top;
      if (relative || /long run|\blong\b/.test(run.title.toLowerCase())) {
        kind = "long";
        basis = relative ? "distance" : "title";
      }
    }
    const speed = run.distanceKm! > 0 && run.durationSeconds! > 0 ? (run.distanceKm! * 1000) / (isMeasured(run.movingSeconds) && run.movingSeconds > 0 ? run.movingSeconds : run.durationSeconds!) : null;
    return { run, kind, basis, hard: HARD.includes(kind), speedMps: speed, efficiency: speed !== null && isMeasured(run.avgHeartRate) && run.avgHeartRate > 0 ? (speed * 60) / run.avgHeartRate : null };
  });
}

export interface PeriodSummary {
  start: string;
  km: number;
  runs: number;
  seconds: number;
  longestKm: number;
  /** Sum of Garmin activity loads for runs; null if no run that period had a load. */
  load: Num;
  hard: number;
  elevationM: number;
  /** Days without any recorded activity (weeks only). */
  restDays: Num;
  /** True when the period extends beyond the latest data. */
  partial: boolean;
}
function summarize(start: string, end: string, runs: ClassifiedRun[], activities: Activity[] | null, latest: string): PeriodSummary {
  const inside = runs.filter((r) => r.run.date >= start && r.run.date <= end);
  const loads = inside.map((r) => r.run.trainingLoad).filter(isMeasured);
  let restDays: Num = null;
  if (activities) {
    const active = new Set(activities.filter((a) => a.date >= start && a.date <= end).map((a) => a.date));
    restDays = 0;
    for (let d = start; d <= end && d <= latest; d = shiftDate(d, 1)) if (!active.has(d)) restDays++;
  }
  return {
    start,
    km: round(sum(inside.map((r) => r.run.distanceKm ?? 0)), 1)!,
    runs: inside.length,
    seconds: sum(inside.map((r) => r.run.durationSeconds ?? 0)),
    longestKm: Math.max(0, ...inside.map((r) => r.run.distanceKm ?? 0)),
    load: loads.length ? round(sum(loads), 0) : null,
    hard: inside.filter((r) => r.hard).length,
    elevationM: Math.round(sum(inside.map((r) => r.run.elevationGainMeters ?? 0))),
    restDays,
    partial: end > latest,
  };
}
/** Calendar weeks (Monday start) ending with the week that contains `end`. Empty weeks are included. */
export function weeklySummaries(runs: ClassifiedRun[], end: string, weeks: number, activities: Activity[] | null = null): PeriodSummary[] {
  if (!end) return [];
  const current = weekStart(end);
  return Array.from({ length: weeks }, (_, i) => {
    const start = shiftDate(current, (i - weeks + 1) * 7);
    return summarize(start, shiftDate(start, 6), runs, activities, end);
  });
}
export function monthlySummaries(runs: ClassifiedRun[], end: string, months: number): PeriodSummary[] {
  if (!end) return [];
  return Array.from({ length: months }, (_, i) => {
    const date = new Date(end.slice(0, 7) + "-01T00:00:00Z");
    date.setUTCMonth(date.getUTCMonth() - (months - 1 - i));
    const start = date.toISOString().slice(0, 10);
    date.setUTCMonth(date.getUTCMonth() + 1);
    return summarize(start, shiftDate(date.toISOString().slice(0, 10), -1), runs, null, end);
  });
}

export interface Consistency {
  weeks: number;
  runsPerWeek: Num;
  /** Standard deviation of weekly distance divided by its mean, percent. */
  weeklyKmVariation: Num;
  weeksWithoutRuns: number;
  longestGapDays: Num;
}
/** Consistency over complete weeks only (the current partial week is excluded). */
export function consistency(weeks: PeriodSummary[], runs: ClassifiedRun[]): Consistency {
  const complete = weeks.filter((w) => !w.partial);
  const km = complete.map((w) => w.km);
  const mean = avg(km), sd = stdev(km);
  const from = complete[0]?.start ?? "";
  const dates = [...new Set(runs.filter((r) => r.run.date >= from).map((r) => r.run.date))].sort();
  let gap: Num = null;
  for (let i = 1; i < dates.length; i++) gap = Math.max(gap ?? 0, (Date.parse(dates[i]) - Date.parse(dates[i - 1])) / 86400000);
  return {
    weeks: complete.length,
    runsPerWeek: round(avg(complete.map((w) => w.runs)), 1),
    weeklyKmVariation: mean && sd !== null ? round((sd / mean) * 100, 0) : null,
    weeksWithoutRuns: complete.filter((w) => w.runs === 0).length,
    longestGapDays: gap,
  };
}

/** This week's distance relative to the average of the four weeks before it, for every complete week. */
export function rampRatios(weeks: PeriodSummary[]): { start: string; ratio: Num }[] {
  const complete = weeks.filter((w) => !w.partial);
  return complete.map((week, i) => {
    const prior = complete.slice(Math.max(0, i - 4), i);
    const base = prior.length === 4 ? avg(prior.map((w) => w.km)) : null;
    return { start: week.start, ratio: base ? round(week.km / base, 2) : null };
  });
}

export interface IntensitySplit {
  /** "zones": measured time in heart-rate zones. "sessions": whole runs assigned by type, used when zone time is missing. */
  method: "zones" | "sessions";
  lowPct: number;
  moderatePct: number;
  highPct: number;
  seconds: number;
  zoneSeconds: number[] | null;
}
/** Three-band intensity distribution by time: low = zones 1–2, moderate = zone 3, high = zones 4–5. */
export function intensityDistribution(runs: ClassifiedRun[]): IntensitySplit | null {
  const total = sum(runs.map((r) => r.run.durationSeconds ?? 0));
  if (!total) return null;
  const withZones = runs.filter((r) => r.run.hrZoneSeconds?.every(isMeasured));
  const share = (parts: number[]) => parts.map((p) => Math.round((p / sum(parts)) * 100));
  if (sum(withZones.map((r) => r.run.durationSeconds ?? 0)) >= total * 0.6) {
    const zones = [0, 1, 2, 3, 4].map((z) => sum(withZones.map((r) => r.run.hrZoneSeconds![z] as number)));
    const [low, moderate, high] = share([zones[0] + zones[1], zones[2], zones[3] + zones[4]]);
    return { method: "zones", lowPct: low, moderatePct: moderate, highPct: high, seconds: sum(zones), zoneSeconds: zones };
  }
  const time = (kinds: RunKind[]) => sum(runs.filter((r) => kinds.includes(r.kind)).map((r) => r.run.durationSeconds ?? 0));
  const [low, moderate, high] = share([time(["recovery", "easy", "long"]), time(["steady"]), time(HARD)]);
  return { method: "sessions", lowPct: low, moderatePct: moderate, highPct: high, seconds: total, zoneSeconds: null };
}

// ── Best efforts and race estimates ───────────────────────────────────────

export const EFFORTS = [
  { metres: 1000, label: "1 km" },
  { metres: 1609, label: "1 mile" },
  { metres: 5000, label: "5K" },
  { metres: 10000, label: "10K" },
  { metres: 21098, label: "Half marathon" },
  { metres: 42195, label: "Marathon" },
];
export interface Effort {
  metres: number;
  seconds: number;
  date: string;
  activityId: string;
  /** "split": Garmin's fastest continuous split inside a run. "whole run": the run itself was that distance. */
  source: "split" | "whole run";
}
function effortsOf(run: Activity): Effort[] {
  const list: Effort[] = [];
  for (const { metres } of EFFORTS) {
    const split = run.bestEfforts?.[String(metres)];
    if (isMeasured(split) && split > 0) list.push({ metres, seconds: split, date: run.date, activityId: run.id, source: "split" });
    else if (isMeasured(run.distanceKm) && isMeasured(run.durationSeconds) && run.distanceKm * 1000 >= metres && run.distanceKm * 1000 <= metres * 1.03)
      list.push({ metres, seconds: (run.durationSeconds * metres) / (run.distanceKm * 1000), date: run.date, activityId: run.id, source: "whole run" });
  }
  return list;
}
/** Fastest effort per distance within an inclusive date window. */
export function bestEfforts(activities: Activity[], from = "", to = "9999"): Map<number, Effort> {
  const best = new Map<number, Effort>();
  for (const run of activities)
    if (run.type === "running" && run.date >= from && run.date <= to)
      for (const effort of effortsOf(run)) if (!best.has(effort.metres) || effort.seconds < best.get(effort.metres)!.seconds) best.set(effort.metres, effort);
  return best;
}
/** Every time a distance record was beaten, oldest first. The first effort at a distance is a baseline, not a record. */
export function recordTimeline(activities: Activity[]): (Effort & { previousSeconds: number })[] {
  const best = new Map<number, number>();
  const records: (Effort & { previousSeconds: number })[] = [];
  for (const run of activities.filter((a) => a.type === "running").sort((a, b) => a.date.localeCompare(b.date)))
    for (const effort of effortsOf(run)) {
      const previous = best.get(effort.metres);
      if (previous !== undefined && effort.seconds < previous) records.push({ ...effort, previousSeconds: previous });
      if (previous === undefined || effort.seconds < previous) best.set(effort.metres, effort.seconds);
    }
  return records;
}

/**
 * Daniels & Gilbert (1979) running formulas: oxygen cost of running at velocity v
 * (m/min), and the fraction of VO2 max sustainable for t minutes. Together they
 * give an equivalent-performance index (VDOT) and equivalent times at other distances.
 */
const oxygenCost = (metresPerMinute: number) => -4.6 + 0.182258 * metresPerMinute + 0.000104 * metresPerMinute ** 2;
const sustainable = (minutes: number) => 0.8 + 0.1894393 * Math.exp(-0.012778 * minutes) + 0.2989558 * Math.exp(-0.1932605 * minutes);
export function vdot(metres: number, seconds: number): number {
  const minutes = seconds / 60;
  return oxygenCost(metres / minutes) / sustainable(minutes);
}
export function timeForVdot(index: number, metres: number): number {
  let low = metres / 10, high = metres / 1; // seconds, between 10 m/s and 1 m/s
  for (let i = 0; i < 60; i++) {
    const middle = (low + high) / 2;
    if (vdot(metres, middle) > index) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

export interface RaceEstimate {
  label: string;
  metres: number;
  /** Equivalent time if Garmin's VO2 max estimate is treated as a Daniels index. */
  fromVo2Seconds: Num;
  /** Equivalent time from the athlete's best recent effort. */
  fromEffortSeconds: Num;
}
export interface RaceEstimates {
  asOf: string;
  vo2Max: Num;
  effort: (Effort & { vdot: number; label: string }) | null;
  estimates: RaceEstimate[];
}
const RACES = EFFORTS.filter((e) => e.metres >= 5000);
/** Latest VO2 max at or before a date, within 60 days. */
export function vo2At(metrics: DailyMetric[], date: string): Num {
  const from = shiftDate(date, -60);
  for (let i = metrics.length - 1; i >= 0; i--) {
    const m = metrics[i];
    if (m.date <= date && m.date >= from && isMeasured(m.vo2Max) && m.vo2Max > 0) return m.vo2Max;
    if (m.date < from) break;
  }
  return null;
}
/**
 * Race-time estimates as of a date, two ways. Neither is Garmin's own race
 * predictor (not available through the Personal API). The effort-based estimate
 * uses the strongest effort of 1 mile or longer in the previous `windowDays`;
 * training splits usually understate race ability, so treat it as a floor.
 */
export function raceEstimates(activities: Activity[], metrics: DailyMetric[], asOf: string, windowDays = 120): RaceEstimates {
  const vo2 = vo2At(metrics, asOf);
  let effort: RaceEstimates["effort"] = null;
  for (const candidate of bestEfforts(activities, shiftDate(asOf, -windowDays), asOf).values()) {
    if (candidate.metres < 1609) continue;
    const index = vdot(candidate.metres, candidate.seconds);
    if (!effort || index > effort.vdot) effort = { ...candidate, vdot: index, label: EFFORTS.find((e) => e.metres === candidate.metres)!.label };
  }
  return {
    asOf,
    vo2Max: vo2,
    effort,
    estimates: RACES.map(({ label, metres }) => ({
      label,
      metres,
      fromVo2Seconds: vo2 === null ? null : Math.round(timeForVdot(vo2, metres)),
      fromEffortSeconds: effort ? Math.round(timeForVdot(effort.vdot, metres)) : null,
    })),
  };
}

// ── Pace, heart rate and terrain ──────────────────────────────────────────

/** Average heart rate at each pace band (15 s/km wide), for runs in a window. Bands need two or more runs. */
export function heartRateByPace(runs: ClassifiedRun[], from: string, to: string): { pace: number; heartRate: number; runs: number }[] {
  const bands = new Map<number, number[]>();
  for (const { run } of runs) {
    if (run.date < from || run.date > to || !isMeasured(run.avgPaceSecondsPerKm) || !isMeasured(run.avgHeartRate)) continue;
    const band = Math.round(run.avgPaceSecondsPerKm / 15) * 15;
    bands.set(band, [...(bands.get(band) ?? []), run.avgHeartRate]);
  }
  return [...bands].filter(([, values]) => values.length >= 2).sort(([a], [b]) => a - b).map(([pace, values]) => ({ pace, heartRate: round(avg(values), 1)!, runs: values.length }));
}

/** Average pace in each heart-rate zone, from runs whose average heart rate falls in that zone. */
export function paceByZone(runs: ClassifiedRun[], zones: HeartRateZones | null): { zone: number; pace: Num; runs: number }[] {
  if (!zones) return [];
  return [1, 2, 3, 4, 5].map((zone) => {
    const low = zones.floors[zone - 1], high = zones.floors[zone] ?? Infinity;
    const inZone = runs.filter((r) => isMeasured(r.run.avgHeartRate) && r.run.avgHeartRate >= low && r.run.avgHeartRate < high && isMeasured(r.run.avgPaceSecondsPerKm));
    const distance = sum(inZone.map((r) => r.run.distanceKm ?? 0));
    return { zone, pace: distance ? round(sum(inZone.map((r) => r.run.avgPaceSecondsPerKm! * (r.run.distanceKm ?? 0))) / distance, 0) : null, runs: inZone.length };
  });
}

/** Runs split into the athlete's own flattest, middle and hilliest thirds by climb per kilometre. */
export function terrainComparison(runs: ClassifiedRun[]) {
  const usable = runs.filter((r) => isMeasured(r.run.elevationGainMeters) && isMeasured(r.run.avgPaceSecondsPerKm) && (r.kind === "easy" || r.kind === "steady" || r.kind === "long" || r.kind === "recovery"));
  if (usable.length < 9) return null;
  const climb = (r: ClassifiedRun) => r.run.elevationGainMeters! / r.run.distanceKm!;
  const low = quantile(usable.map(climb), 1 / 3)!, high = quantile(usable.map(climb), 2 / 3)!;
  const group = (label: string, members: ClassifiedRun[]) => ({
    label,
    runs: members.length,
    climbPerKm: round(avg(members.map(climb)), 1),
    pace: round(avg(members.map((r) => r.run.avgPaceSecondsPerKm)), 0),
    gradeAdjustedPace: round(avg(members.map((r) => r.run.gradeAdjustedPaceSecondsPerKm)), 0),
    heartRate: round(avg(members.map((r) => r.run.avgHeartRate)), 0),
  });
  return [
    group("Flattest third", usable.filter((r) => climb(r) <= low)),
    group("Middle third", usable.filter((r) => climb(r) > low && climb(r) < high)),
    group("Hilliest third", usable.filter((r) => climb(r) >= high)),
  ];
}

export interface WindowComparison {
  metric: string;
  current: Num;
  previous: Num;
  currentRuns: number;
  previousRuns: number;
}
/** Mean of a per-run value in the last `days` versus the `days` before, for runs matching a filter. */
export function compareWindows(runs: ClassifiedRun[], end: string, days: number, metric: string, value: (r: ClassifiedRun) => Num, filter: (r: ClassifiedRun) => boolean = () => true): WindowComparison {
  const split = shiftDate(end, -days), start = shiftDate(end, -2 * days);
  const pick = (from: string, to: string) => runs.filter((r) => r.run.date > from && r.run.date <= to && filter(r)).map(value).filter(isMeasured);
  const current = pick(split, end), previous = pick(start, split);
  return { metric, current: avg(current), previous: avg(previous), currentRuns: current.length, previousRuns: previous.length };
}

/**
 * How a mechanic (cadence, stride, contact time…) relates to running speed in
 * the athlete's own runs, and its value adjusted to their median speed, so a
 * change over time is not just a change in how fast they happened to run.
 */
export function mechanicVsSpeed(runs: ClassifiedRun[], value: (run: Activity) => Num | undefined) {
  const points = runs.filter((r) => r.speedMps !== null && isMeasured(value(r.run))).map((r) => ({ run: r.run, x: r.speedMps! * 3.6, y: value(r.run) as number }));
  const fit = regression(points);
  const reference = median(points.map((p) => p.x));
  if (!fit || reference === null) return null;
  return {
    fit,
    referenceKmh: reference,
    /** Change in the metric per 1 km/h of speed. */
    perKmh: fit.slope,
    points: points.map((p) => ({ id: p.run.id, date: p.run.date, speedKmh: p.x, value: p.y, adjusted: p.y - fit.slope * (p.x - reference) })),
  };
}
