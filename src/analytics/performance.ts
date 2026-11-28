/**
 * Summit's performance engine: one pass over the stored history that produces
 * the scorecard, evidence-backed insights and the three priority recommendations.
 *
 * Scores are defined, not arbitrary. For every category except Training balance,
 * a score is the percentile of the current value within the athlete's OWN values
 * over the previous 12 months (sampled every 14 days): 50 means "typical for you",
 * higher means better than your usual. Training balance is scored against stated,
 * published rules of thumb. Every statement carries the numbers behind it, and
 * nothing is reported when there is too little data to support it.
 */
import type { Activity, DailyMetric, HeartRateZones, StrengthWorkout } from "../data/types.ts";
import { formatDuration, formatPace, shiftDate, weekStart } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import { loadSeries, loadState, type LoadDay, type LoadState } from "./load.ts";
import { calculateRecoveryTrend, calculateVO2MaxTrend, type RecoveryTrendResult } from "./metrics.ts";
import {
  bestEfforts, classifyRuns, compareWindows, consistency, effectiveZones, EFFORTS, intensityDistribution, mechanicVsSpeed,
  rampRatios, recordTimeline, vdot, vo2At, weeklySummaries, type ClassifiedRun, type PeriodSummary,
} from "./running.ts";
import { avg, clamp, confidenceFor, median, pctChange, percentileRank, round, sum, type Confidence, type Num } from "./stats.ts";
import { exerciseHistory, legSessionsBeforeKeyRuns, muscleLabel, muscleOf, RUNNING_GROUPS, weeklyStrength } from "./strength.ts";

export type Source = "garmin" | "fit" | "summit" | "hevy";
export interface Evidence {
  label: string;
  value: string;
  source: Source;
  activityId?: string;
}
export type CategoryKey = "aerobic" | "endurance" | "speed" | "efficiency" | "consistency" | "recovery" | "balance" | "strength";

export interface ScoreComponent {
  key: string;
  label: string;
  value: Num;
  display: string;
  /** Value six weeks earlier. */
  previousDisplay: string;
  better: "higher" | "lower";
  /** 0–100, already oriented so that higher is better. */
  score: Num;
  source: Source;
  history: { date: string; value: Num }[];
}
export interface ScoreCategory {
  key: CategoryKey;
  label: string;
  score: Num;
  status: string;
  tone: "good" | "neutral" | "bad" | "none";
  trend: "up" | "flat" | "down" | null;
  /** How the score is calculated. */
  definition: string;
  components: ScoreComponent[];
  history: { date: string; value: Num }[];
  confidence: Confidence | null;
  positives: string[];
  concerns: string[];
}
export interface Insight {
  id: string;
  kind: "strength" | "improved" | "declined" | "weakness" | "watch";
  area: CategoryKey;
  title: string;
  detail: string;
  evidence: Evidence[];
  confidence: Confidence;
}
export interface Recommendation {
  id: string;
  area: CategoryKey;
  priority: number;
  /** What to improve. */
  title: string;
  why: string;
  evidence: Evidence[];
  action: string;
  frequency: string;
  /** How progress will be measured. */
  measure: string;
  metric: { key: string; label: string; baseline: Num; direction: "up" | "down"; display: (value: number) => string };
}
export interface AnalysisInput {
  activities: Activity[];
  metrics: DailyMetric[];
  hrZones: HeartRateZones | null;
  strength: StrengthWorkout[];
}
export interface Analysis {
  end: string;
  zones: HeartRateZones | null;
  runs: ClassifiedRun[];
  weeks: PeriodSummary[];
  load: LoadDay[];
  loadState: LoadState;
  recovery: RecoveryTrendResult;
  scorecard: ScoreCategory[];
  insights: Insight[];
  recommendations: Recommendation[];
  limiter: { category: ScoreCategory; reason: string } | null;
  /** Current value of each recommendation metric, to judge earlier recommendations. */
  metricValues: Record<string, Num>;
}

const pace = (seconds: Num) => (seconds === null ? "—" : formatPace(seconds).replace(" /km", "/km"));
const fixed = (digits: number, unit = "") => (v: number) => `${v.toFixed(digits)}${unit}`;
const EASY = ["easy", "long", "steady", "recovery"];
const STEP = 14, POINTS = 52, LOOKBACK = 26;

interface ComponentSpec {
  key: string;
  label: string;
  better: "higher" | "lower";
  source: Source;
  format: (v: number) => string;
  at: (date: string) => Num;
}

export function analyse(input: AnalysisInput, asOf?: string): Analysis {
  const { metrics, strength } = input;
  const latest = asOf ?? [...input.activities.map((a) => a.date), ...metrics.map((m) => m.date)].reduce((newest, d) => (d > newest ? d : newest), "");
  // With no data at all, date arithmetic still needs an anchor; every result is then empty.
  const end = latest || "2000-01-01";
  const activities = input.activities.filter((a) => a.date <= end);
  const zones = effectiveZones(input.hrZones, activities);
  const runs = classifyRuns(activities, zones);
  const weeks = weeklySummaries(runs, end, 52, activities);
  const load = loadSeries(activities, end);
  const state = loadState(load);
  const recovery = calculateRecoveryTrend(metrics.filter((m) => m.date <= end));
  const strengthDates = strength.length ? strength.map((w) => w.date) : activities.filter((a) => a.type === "strength").map((a) => a.date);

  // ── helpers over date windows ───────────────────────────────────────────
  const runsIn = (date: string, days: number, filter: (r: ClassifiedRun) => boolean = () => true) => {
    const from = shiftDate(date, -days);
    return runs.filter((r) => r.run.date > from && r.run.date <= date && filter(r));
  };
  const runMean = (date: string, days: number, min: number, value: (r: ClassifiedRun) => Num | undefined, filter?: (r: ClassifiedRun) => boolean) => {
    const values = runsIn(date, days, filter).map(value).filter(isMeasured);
    return values.length >= min ? avg(values) : null;
  };
  const dayMean = (date: string, days: number, min: number, value: (m: DailyMetric) => Num) => {
    const from = shiftDate(date, -days);
    const values = metrics.filter((m) => m.date > from && m.date <= date).map(value).filter(isMeasured);
    return values.length >= min ? avg(values) : null;
  };
  const contact = mechanicVsSpeed(runs, (r) => r.groundContactTimeMs);
  const adjustedContact = new Map(contact?.points.map((p) => [p.id, p.adjusted]) ?? []);
  const kmIn = (date: string, days: number) => sum(runsIn(date, days).map((r) => r.run.distanceKm ?? 0));
  const completeWeeks = (date: string, count: number) => weeklySummaries(runs, shiftDate(weekStart(date), -1), count, activities);
  const strengthPerWeek = (date: string, days: number) => {
    if (!strengthDates.length) return null;
    const from = shiftDate(date, -days);
    return strengthDates.some((d) => d <= date) ? (strengthDates.filter((d) => d > from && d <= date).length / days) * 7 : null;
  };
  const balanceParts = (date: string) => {
    const split = intensityDistribution(runsIn(date, 28));
    const low = split ? (split.lowPct >= 70 && split.lowPct <= 90 ? 100 : split.lowPct < 70 ? clamp(((split.lowPct - 40) / 30) * 100, 0, 100) : clamp(((100 - split.lowPct) / 10) * 100, 0, 100)) : null;
    const hard = runsIn(date, 42, (r) => r.hard);
    const hardDates = new Set(hard.map((r) => r.run.date));
    const spaced = hard.length >= 2 ? (hard.filter((r) => !hardDates.has(shiftDate(r.run.date, -1))).length / hard.length) * 100 : null;
    const index = load.findIndex((d) => d.date === date);
    const variety = index >= 6 ? loadState(load.slice(0, index + 1)).monotony : null;
    const monotony = variety === null ? null : clamp(((2.5 - variety) / 1) * 100, 0, 100);
    // Rest days only mean something in weeks that contain training.
    const rest = split ? avg(completeWeeks(date, 4).map((w) => w.restDays)) : null;
    return { split, low, spaced, monotony: split ? monotony : null, variety: split ? variety : null, rest, restScore: rest === null ? null : clamp(rest * 100, 0, 100) };
  };

  // ── scorecard ───────────────────────────────────────────────────────────
  const specs: Record<Exclude<CategoryKey, "balance">, { label: string; definition: string; components: ComponentSpec[] }> = {
    aerobic: {
      label: "Aerobic fitness",
      definition: "Average percentile, against your own last 12 months, of: Garmin VO2 max, easy-run efficiency (metres per heartbeat on easy, steady and long runs over 6 weeks) and 4-week resting heart rate.",
      components: [
        { key: "vo2", label: "VO2 max (Garmin estimate)", better: "higher", source: "garmin", format: fixed(1), at: (d) => vo2At(metrics, d) },
        { key: "easyEfficiency", label: "Easy-run efficiency", better: "higher", source: "summit", format: fixed(2, " m/beat"), at: (d) => runMean(d, 42, 3, (r) => r.efficiency, (r) => EASY.includes(r.kind)) },
        { key: "restingHr", label: "Resting heart rate, 4 weeks", better: "lower", source: "garmin", format: fixed(0, " bpm"), at: (d) => dayMean(d, 28, 7, (m) => m.restingHeartRate) },
      ],
    },
    endurance: {
      label: "Endurance",
      definition: "Average percentile, against your own last 12 months, of: longest run in 6 weeks, average weekly distance over 6 weeks, and heart-rate decoupling on long runs over 10 weeks (lower is better; needs FIT recordings).",
      components: [
        { key: "longRunKm", label: "Longest run, 6 weeks", better: "higher", source: "garmin", format: fixed(1, " km"), at: (d) => { const r = runsIn(d, 42); return r.length ? Math.max(...r.map((x) => x.run.distanceKm ?? 0)) : null; } },
        { key: "weeklyKm", label: "Weekly distance, 6-week average", better: "higher", source: "summit", format: fixed(1, " km"), at: (d) => (runs.some((r) => r.run.date <= shiftDate(d, -42)) ? kmIn(d, 42) / 6 : null) },
        { key: "decoupling", label: "Decoupling on long runs", better: "lower", source: "fit", format: fixed(1, "%"), at: (d) => runMean(d, 70, 2, (r) => r.run.dynamics?.decouplingPct, (r) => r.kind === "long") },
      ],
    },
    speed: {
      label: "Speed",
      definition: "Average percentile, against your own last 12 months, of: your best effort of 1 mile or longer in 90 days (as a Daniels equivalent-performance index), your fastest kilometre in 90 days, and average tempo-run pace over 8 weeks.",
      components: [
        { key: "effortIndex", label: "Best recent effort (performance index)", better: "higher", source: "summit", format: fixed(1), at: (d) => { const v = [...bestEfforts(activities, shiftDate(d, -90), d).values()].filter((e) => e.metres >= 1609).map((e) => vdot(e.metres, e.seconds)); return v.length ? Math.max(...v) : null; } },
        { key: "bestKm", label: "Fastest kilometre, 90 days", better: "lower", source: "garmin", format: (v) => formatDuration(v), at: (d) => bestEfforts(activities, shiftDate(d, -90), d).get(1000)?.seconds ?? null },
        { key: "tempoPace", label: "Tempo pace, 8 weeks", better: "lower", source: "garmin", format: (v) => pace(v), at: (d) => runMean(d, 56, 2, (r) => r.run.avgPaceSecondsPerKm, (r) => r.kind === "tempo") },
      ],
    },
    efficiency: {
      label: "Running efficiency",
      definition: "Average percentile, against your own last 12 months, of 6-week averages of vertical ratio and ground contact time adjusted to your median speed (both: lower is better). Cadence and stride length are shown for context but not scored, because neither is better simply for being higher.",
      components: [
        { key: "verticalRatio", label: "Vertical ratio", better: "lower", source: "garmin", format: fixed(1, "%"), at: (d) => runMean(d, 42, 3, (r) => r.run.verticalRatio) },
        { key: "contact", label: "Ground contact, speed-adjusted", better: "lower", source: "summit", format: fixed(0, " ms"), at: (d) => runMean(d, 42, 3, (r) => adjustedContact.get(r.run.id)) },
      ],
    },
    consistency: {
      label: "Running consistency",
      definition: "Average percentile, against your own last 12 months, of: runs per week over 6 weeks, week-to-week variation in distance over 8 weeks, and the longest gap between runs in 8 weeks (both: lower is better).",
      components: [
        { key: "runsPerWeek", label: "Runs per week, 6 weeks", better: "higher", source: "summit", format: fixed(1), at: (d) => (runs.some((r) => r.run.date <= shiftDate(d, -42)) ? runsIn(d, 42).length / 6 : null) },
        { key: "kmVariation", label: "Weekly distance variation", better: "lower", source: "summit", format: fixed(0, "%"), at: (d) => consistency(completeWeeks(d, 8), runs).weeklyKmVariation },
        { key: "longestGap", label: "Longest gap between runs, 8 weeks", better: "lower", source: "summit", format: fixed(0, " days"), at: (d) => { const dates = [...new Set(runsIn(d, 56).map((r) => r.run.date))].sort(); if (dates.length < 2) return null; let gap = 0; for (let i = 1; i < dates.length; i++) gap = Math.max(gap, (Date.parse(dates[i]) - Date.parse(dates[i - 1])) / 86400000); return gap; } },
      ],
    },
    recovery: {
      label: "Recovery",
      definition: "Average percentile, against your own last 12 months, of 7-day averages of overnight HRV, resting heart rate (lower is better) and sleep duration.",
      components: [
        { key: "hrv7", label: "HRV, 7 days", better: "higher", source: "garmin", format: fixed(0, " ms"), at: (d) => dayMean(d, 7, 3, (m) => m.hrv) },
        { key: "rhr7", label: "Resting heart rate, 7 days", better: "lower", source: "garmin", format: fixed(0, " bpm"), at: (d) => dayMean(d, 7, 3, (m) => m.restingHeartRate) },
        { key: "sleep7", label: "Sleep, 7 days", better: "higher", source: "garmin", format: fixed(1, " h"), at: (d) => dayMean(d, 7, 3, (m) => m.sleep.durationHours) },
      ],
    },
    strength: {
      label: "Strength",
      definition: "Average percentile, against your own last 12 months, of strength sessions per week over 6 weeks and, when Hevy workouts are imported, weekly lifted volume and lower-body sets per week.",
      components: [
        { key: "strengthPerWeek", label: "Strength sessions per week", better: "higher", source: strength.length ? "hevy" : "garmin", format: fixed(1), at: (d) => strengthPerWeek(d, 42) },
        { key: "strengthVolume", label: "Weekly volume, 6 weeks", better: "higher", source: "hevy", format: (v) => `${Math.round(v).toLocaleString()} kg`, at: (d) => (strength.length ? avg(weeklyStrength(strength, d, 6).map((w) => w.volumeKg)) : null) },
        { key: "lowerSets", label: "Lower-body sets per week", better: "higher", source: "hevy", format: fixed(0), at: (d) => (strength.length ? avg(weeklyStrength(strength, d, 6).map((w) => w.lowerBodySets)) : null) },
      ],
    },
  };
  const checkpoints = Array.from({ length: POINTS }, (_, i) => shiftDate(end, -(POINTS - 1 - i) * STEP));
  const metricValues: Record<string, Num> = {};
  const describe = (score: Num): Pick<ScoreCategory, "status" | "tone"> =>
    score === null ? { status: "Not enough data", tone: "none" } : score >= 70 ? { status: "Above your norm", tone: "good" } : score >= 30 ? { status: "Typical for you", tone: "neutral" } : { status: "Below your norm", tone: "bad" };
  const trendOf = (history: { value: Num }[]): ScoreCategory["trend"] => {
    const now = history[history.length - 1]?.value, before = history[history.length - 4]?.value;
    return now == null || before == null ? null : now - before >= 10 ? "up" : now - before <= -10 ? "down" : "flat";
  };

  const scorecard: ScoreCategory[] = (Object.keys(specs) as Exclude<CategoryKey, "balance">[]).map((key) => {
    const spec = specs[key];
    const series = spec.components.map((component) => checkpoints.map((date) => component.at(date)));
    const scoreAt = (c: number, index: number): Num => {
      const rank = percentileRank(series[c][index], series[c].slice(Math.max(0, index - LOOKBACK), index), 6);
      return rank === null ? null : spec.components[c].better === "lower" ? 100 - rank : rank;
    };
    const categoryAt = (index: number) => round(avg(spec.components.map((_, c) => scoreAt(c, index))), 0);
    const last = POINTS - 1;
    const components: ScoreComponent[] = spec.components.map((component, c) => {
      const value = series[c][last], previous = series[c][last - 3];
      metricValues[component.key] = value;
      return {
        key: component.key, label: component.label, value, display: value === null ? "—" : component.format(value),
        previousDisplay: previous === null ? "—" : component.format(previous), better: component.better, score: round(scoreAt(c, last), 0), source: component.source,
        history: checkpoints.map((date, i) => ({ date, value: series[c][i] })).slice(-LOOKBACK),
      };
    });
    const history = checkpoints.map((date, i) => ({ date, value: categoryAt(i) })).slice(-LOOKBACK);
    const score = categoryAt(last);
    const scored = components.filter((c) => c.score !== null);
    const depth = Math.min(...scored.map((c) => c.history.filter((h) => h.value !== null).length), LOOKBACK);
    return {
      key, label: spec.label, score, ...describe(score), trend: trendOf(history), definition: spec.definition, components, history,
      confidence: score === null ? null : scored.length >= 2 && depth >= 18 ? "high" : depth >= 10 ? "medium" : "low",
      positives: scored.filter((c) => c.score! >= 70).map((c) => `${c.label} is ${c.display}, better than ${Math.round(c.score!)}% of your last 12 months.`),
      concerns: scored.filter((c) => c.score! <= 30).map((c) => `${c.label} is ${c.display}, in the lowest ${Math.max(1, Math.round(c.score!))}% of your last 12 months.`),
    };
  });

  // Training balance: scored against stated rules of thumb, not a percentile.
  const balanceHistory = checkpoints.slice(-LOOKBACK).map((date) => {
    const parts = balanceParts(date);
    return { date, value: round(avg([parts.low, parts.spaced, parts.monotony, parts.restScore]), 0) };
  });
  const balance = balanceParts(end);
  const balanceScore = balanceHistory[balanceHistory.length - 1].value;
  const balanceComponent = (key: string, label: string, value: Num, display: string, score: Num, better: "higher" | "lower", source: Source): ScoreComponent => {
    metricValues[key] = value;
    return { key, label, value, display, previousDisplay: "—", better, score: round(score, 0), source, history: [] };
  };
  const balanceComponents = [
    balanceComponent("lowShare", "Low-intensity share of running time, 4 weeks", balance.split?.lowPct ?? null, balance.split ? `${balance.split.lowPct}%` : "—", balance.low, "higher", balance.split?.method === "zones" ? "garmin" : "summit"),
    balanceComponent("hardSpacing", "Hard sessions not on consecutive days, 6 weeks", balance.spaced, balance.spaced === null ? "—" : `${Math.round(balance.spaced)}%`, balance.spaced, "higher", "summit"),
    balanceComponent("monotony", "Load monotony, 7 days", balance.variety, balance.variety === null ? "—" : balance.variety.toFixed(2), balance.monotony, "lower", "summit"),
    balanceComponent("restDays", "Rest days per week, 4 weeks", balance.rest, balance.rest === null ? "—" : balance.rest.toFixed(1), balance.restScore, "higher", "summit"),
  ];
  scorecard.splice(6, 0, {
    key: "balance", label: "Training balance", score: balanceScore,
    status: balanceScore === null ? "Not enough data" : balanceScore >= 75 ? "Well balanced" : balanceScore >= 50 ? "Mostly balanced" : "Out of balance",
    tone: balanceScore === null ? "none" : balanceScore >= 75 ? "good" : balanceScore >= 50 ? "neutral" : "bad",
    trend: trendOf(balanceHistory),
    definition: "Average of four sub-scores built on common endurance-training guidance, stated here as assumptions: 100 when 70–90% of running time is low intensity (zones 1–2), falling to 0 at 40% or 100%; the share of hard sessions not run on consecutive days; 100 when Foster's load monotony is 1.5 or lower, falling to 0 at 2.5; and 100 with at least one rest day per week.",
    components: balanceComponents, history: balanceHistory,
    confidence: balanceScore === null ? null : balance.split?.method === "zones" ? "medium" : "low",
    positives: balanceComponents.filter((c) => c.score !== null && c.score >= 90).map((c) => `${c.label}: ${c.display}.`),
    concerns: balanceComponents.filter((c) => c.score !== null && c.score < 50).map((c) => `${c.label}: ${c.display}.`),
  });

  // ── insights ────────────────────────────────────────────────────────────
  const insights: Insight[] = [];
  const add = (insight: Insight | null | false | undefined) => insight && insights.push(insight);
  const isEasy = (r: ClassifiedRun) => EASY.includes(r.kind);
  const W = 42;

  const efficiency = compareWindows(runs, end, W, "efficiency", (r) => r.efficiency, isEasy);
  const easyPace = compareWindows(runs, end, W, "pace", (r) => r.run.avgPaceSecondsPerKm ?? null, isEasy);
  const easyHr = compareWindows(runs, end, W, "hr", (r) => r.run.avgHeartRate, isEasy);
  const efficiencyChange = pctChange(efficiency.current, efficiency.previous);
  const easyEvidence: Evidence[] = [
    { label: `Easy-run pace, last ${W} days vs previous ${W}`, value: `${pace(easyPace.current)} vs ${pace(easyPace.previous)}`, source: "garmin" },
    { label: "Easy-run heart rate", value: `${round(easyHr.current, 0) ?? "—"} vs ${round(easyHr.previous, 0) ?? "—"} bpm`, source: "garmin" },
    { label: "Metres per heartbeat", value: `${efficiency.current?.toFixed(2) ?? "—"} vs ${efficiency.previous?.toFixed(2) ?? "—"} (${efficiency.currentRuns} and ${efficiency.previousRuns} runs)`, source: "summit" },
  ];
  if (efficiencyChange !== null && efficiency.currentRuns >= 4 && efficiency.previousRuns >= 4) {
    const confidence = confidenceFor(Math.min(efficiency.currentRuns, efficiency.previousRuns), 4, 8);
    if (efficiencyChange >= 2.5) add({ id: "easy-efficiency-up", kind: "improved", area: "aerobic", title: "Easy running is getting more efficient", detail: `You cover ${efficiencyChange.toFixed(1)}% more distance per heartbeat on easy runs than six weeks ago. Faster at the same heart rate, or the same pace at a lower heart rate, is the clearest sign of aerobic progress.`, evidence: easyEvidence, confidence });
    if (efficiencyChange <= -2.5) add({ id: "easy-efficiency-down", kind: "declined", area: "aerobic", title: "Easy running costs more heart rate than before", detail: `Distance per heartbeat on easy runs is down ${Math.abs(efficiencyChange).toFixed(1)}%. Heat, fatigue, illness or hillier routes can all do this, so check it against recovery before reading it as lost fitness.`, evidence: easyEvidence, confidence });
  }

  const complete = weeks.filter((w) => !w.partial);
  const recentKm = avg(complete.slice(-4).map((w) => w.km)), priorKm = avg(complete.slice(-8, -4).map((w) => w.km));
  const kmChange = complete.length >= 8 ? pctChange(recentKm, priorKm) : null;
  if (kmChange !== null && Math.abs(kmChange) >= 15)
    add({ id: kmChange > 0 ? "volume-up" : "volume-down", kind: kmChange > 0 ? "improved" : "declined", area: "endurance", title: kmChange > 0 ? "Weekly distance has grown" : "Weekly distance has dropped", detail: `Your last four complete weeks average ${recentKm!.toFixed(1)} km, ${Math.abs(kmChange).toFixed(0)}% ${kmChange > 0 ? "more" : "less"} than the four weeks before.`, evidence: [{ label: "Average weekly distance, last 4 weeks vs previous 4", value: `${recentKm!.toFixed(1)} vs ${priorKm!.toFixed(1)} km`, source: "summit" }], confidence: "high" });

  const longNow = runsIn(end, 28), longBefore = runsIn(shiftDate(end, -28), 56);
  const longest = (list: ClassifiedRun[]) => list.reduce<ClassifiedRun | null>((best, r) => (!best || (r.run.distanceKm ?? 0) > (best.run.distanceKm ?? 0) ? r : best), null);
  const nowLong = longest(longNow), beforeLong = longest(longBefore);
  if (nowLong && beforeLong && runs.some((r) => r.kind === "long")) {
    const a = nowLong.run.distanceKm!, b = beforeLong.run.distanceKm!;
    const evidence: Evidence[] = [
      { label: "Longest run, last 4 weeks", value: `${a.toFixed(1)} km on ${nowLong.run.date}`, source: "garmin", activityId: nowLong.run.id },
      { label: "Longest run, the 8 weeks before", value: `${b.toFixed(1)} km on ${beforeLong.run.date}`, source: "garmin", activityId: beforeLong.run.id },
    ];
    if (a <= b) add({ id: "long-run-stalled", kind: "weakness", area: "endurance", title: "Your long run has not progressed", detail: `Your longest run in the last four weeks (${a.toFixed(1)} km) is no longer than in the eight weeks before (${b.toFixed(1)} km).`, evidence, confidence: "high" });
    else if (a >= b * 1.05) add({ id: "long-run-up", kind: "improved", area: "endurance", title: "Your long run is getting longer", detail: `Your longest run grew from ${b.toFixed(1)} km to ${a.toFixed(1)} km.`, evidence, confidence: "high" });
  }

  const steadiness = consistency(completeWeeks(end, 8), runs);
  // Only for an athlete with at least eight weeks of running history behind them.
  if (steadiness.weeks === 8 && steadiness.runsPerWeek !== null && runs.length >= 8 && runs[0].run.date <= shiftDate(end, -56)) {
    const evidence: Evidence[] = [
      { label: "Runs per week, last 8 complete weeks", value: steadiness.runsPerWeek.toFixed(1), source: "summit" },
      { label: "Week-to-week variation in distance", value: `${steadiness.weeklyKmVariation ?? "—"}%`, source: "summit" },
      { label: "Weeks without a run", value: String(steadiness.weeksWithoutRuns), source: "summit" },
      { label: "Longest gap between runs", value: `${steadiness.longestGapDays ?? "—"} days`, source: "summit" },
    ];
    if (steadiness.weeksWithoutRuns >= 1 || (steadiness.weeklyKmVariation ?? 0) >= 35) add({ id: "inconsistent", kind: "weakness", area: "consistency", title: "Running frequency is uneven", detail: `Over the last eight weeks your weekly distance varied by ${steadiness.weeklyKmVariation}% and ${steadiness.weeksWithoutRuns} week${steadiness.weeksWithoutRuns === 1 ? "" : "s"} had no run. Fitness builds on repeated weeks more than on big ones.`, evidence, confidence: "high" });
    else if (steadiness.runsPerWeek >= 3 && (steadiness.weeklyKmVariation ?? 100) <= 22) add({ id: "consistent", kind: "strength", area: "consistency", title: "You are training consistently", detail: `${steadiness.runsPerWeek.toFixed(1)} runs a week for eight weeks, with only ${steadiness.weeklyKmVariation}% variation in weekly distance.`, evidence, confidence: "high" });
  }

  const ramps = rampRatios(weeks).filter((r) => r.ratio !== null);
  const ramp = ramps[ramps.length - 1];
  const rampRank = ramp ? percentileRank(ramp.ratio, ramps.slice(0, -1).map((r) => r.ratio), 12) : null;
  if (ramp && rampRank !== null && ramp.ratio! >= 1.25 && rampRank >= 90)
    add({ id: "ramp", kind: "watch", area: "balance", title: "Last week was a big jump in distance", detail: `Last week's distance was ${ramp.ratio!.toFixed(2)}x the average of the four weeks before it, a bigger step than ${Math.round(rampRank)}% of the weeks in your own history. One such week is not a problem; several in a row leave little room to absorb the work.`, evidence: [{ label: "Last complete week vs prior 4-week average", value: `${ramp.ratio!.toFixed(2)}x`, source: "summit" }, { label: "Load vs your usual (acute:chronic)", value: `${state.day?.ratio ?? "—"} (${state.status})`, source: "summit" }], confidence: "medium" });

  const factorEvidence: Evidence[] = [recovery.factors.hrv, recovery.factors.restingHR, recovery.factors.sleep].filter((f) => f.recent !== null && f.baseline !== null).map((f) => ({ label: `${f.name}, last 7 days vs 60-day baseline`, value: `${f.recent} vs ${f.baseline}`, source: "garmin" as const }));
  const flagged = metrics.filter((m) => m.date > shiftDate(end, -3) && m.date <= end && ["LOW", "POOR", "UNBALANCED"].includes(m.hrvStatus ?? ""));
  if (recovery.score !== null && recovery.score <= 40) add({ id: "recovery-low", kind: "watch", area: "recovery", title: "Recovery signals are below your baseline", detail: "HRV, resting heart rate and sleep over the last week are, taken together, worse than your own 60-day normal. That often follows a hard block, poor sleep, stress or the start of an illness; the data cannot tell which.", evidence: [...factorEvidence, ...(flagged.length ? [{ label: "Garmin HRV status, last 3 days", value: flagged.map((m) => m.hrvStatus!.toLowerCase()).join(", "), source: "garmin" as const }] : [])], confidence: confidenceFor(recovery.baselineDays, 21, 45) });
  else if (recovery.score !== null && recovery.score >= 60) add({ id: "recovery-good", kind: "strength", area: "recovery", title: "You are recovering well", detail: "HRV, resting heart rate and sleep over the last week are better than your own 60-day normal.", evidence: factorEvidence, confidence: confidenceFor(recovery.baselineDays, 21, 45) });
  if (recovery.factors.sleep.deviation !== null && recovery.factors.sleep.deviation <= -0.75) add({ id: "sleep-low", kind: "watch", area: "recovery", title: "You are sleeping less than usual", detail: `You averaged ${recovery.factors.sleep.recent} h a night this week against a 60-day baseline of ${recovery.factors.sleep.baseline} h.`, evidence: [{ label: "Sleep, last 7 days vs baseline", value: `${recovery.factors.sleep.recent} vs ${recovery.factors.sleep.baseline} h`, source: "garmin" }], confidence: "medium" });

  const tempo = compareWindows(runs, end, 60, "tempo pace", (r) => r.run.avgPaceSecondsPerKm ?? null, (r) => r.kind === "tempo");
  const tempoHr = compareWindows(runs, end, 60, "tempo hr", (r) => r.run.avgHeartRate, (r) => r.kind === "tempo");
  const tempoChange = pctChange(tempo.current, tempo.previous);
  if (tempoChange !== null && tempo.currentRuns >= 2 && tempo.previousRuns >= 2 && Math.abs(tempoChange) >= 1.5) {
    const evidence: Evidence[] = [{ label: "Tempo pace, last 60 days vs previous 60", value: `${pace(tempo.current)} vs ${pace(tempo.previous)} (${tempo.currentRuns} and ${tempo.previousRuns} runs)`, source: "garmin" }, { label: "Tempo heart rate", value: `${round(tempoHr.current, 0) ?? "—"} vs ${round(tempoHr.previous, 0) ?? "—"} bpm`, source: "garmin" }];
    add({ id: tempoChange < 0 ? "tempo-faster" : "tempo-slower", kind: tempoChange < 0 ? "improved" : "declined", area: "speed", title: tempoChange < 0 ? "Threshold pace is improving" : "Threshold sessions have slowed", detail: `Your tempo runs average ${pace(tempo.current)}, ${Math.abs(tempoChange).toFixed(1)}% ${tempoChange < 0 ? "faster" : "slower"} than in the previous two months.`, evidence, confidence: confidenceFor(Math.min(tempo.currentRuns, tempo.previousRuns), 3, 6) });
  }

  const records = recordTimeline(activities).filter((r) => r.date > shiftDate(end, -W));
  if (records.length) add({ id: "records", kind: "improved", area: "speed", title: `${records.length} new best effort${records.length === 1 ? "" : "s"} in six weeks`, detail: "Garmin recorded faster times than your previous bests at these distances.", evidence: records.slice(-4).map((r) => ({ label: `${EFFORTS.find((e) => e.metres === r.metres)!.label} on ${r.date}`, value: `${formatDuration(r.seconds)} (was ${formatDuration(r.previousSeconds)})`, source: "garmin" as const, activityId: r.activityId })), confidence: "high" });

  const vo2 = calculateVO2MaxTrend(metrics.filter((m) => m.date <= end));
  if (vo2.current !== null && vo2.change90Days !== null && Math.abs(vo2.change90Days) >= 1) add({ id: vo2.change90Days > 0 ? "vo2-up" : "vo2-down", kind: vo2.change90Days > 0 ? "improved" : "declined", area: "aerobic", title: `VO2 max is ${vo2.change90Days > 0 ? "up" : "down"} ${Math.abs(vo2.change90Days).toFixed(1)} in 90 days`, detail: `Garmin's estimate is now ${vo2.current.toFixed(1)}. It is an estimate from pace and heart rate, so changes of less than about one point are within its noise.`, evidence: [{ label: "VO2 max now and 90 days ago", value: `${vo2.current.toFixed(1)} vs ${(vo2.current - vo2.change90Days).toFixed(1)}`, source: "garmin" }], confidence: "medium" });

  const longDynamics = runsIn(end, 90, (r) => r.kind === "long" && !!r.run.dynamics);
  const dyn = (value: (r: ClassifiedRun) => Num | undefined) => avg(longDynamics.map(value));
  const cadenceFade = dyn((r) => r.run.dynamics?.cadenceChangePct), contactRise = dyn((r) => r.run.dynamics?.groundContactChangePct), decoupling = dyn((r) => r.run.dynamics?.decouplingPct);
  if (longDynamics.length >= 3) {
    const runsNote = `${longDynamics.length} long runs with recordings, last 90 days`;
    if (cadenceFade !== null && cadenceFade <= -1.5) add({ id: "cadence-fade", kind: "weakness", area: "efficiency", title: "Your cadence drops late in long runs", detail: `Across ${longDynamics.length} long runs, cadence in the final third averaged ${Math.abs(cadenceFade).toFixed(1)}% lower than in the first third${contactRise !== null && contactRise >= 1.5 ? `, and ground contact time ${contactRise.toFixed(1)}% longer` : ""}. That pattern usually reflects fatigue changing how you run; it is a description of your form, not a diagnosis.`, evidence: [{ label: `Cadence, last third vs first third (${runsNote})`, value: `${cadenceFade.toFixed(1)}%`, source: "fit" }, ...(contactRise !== null ? [{ label: "Ground contact time, last third vs first third", value: `${contactRise > 0 ? "+" : ""}${contactRise.toFixed(1)}%`, source: "fit" as const }] : [])], confidence: confidenceFor(longDynamics.length, 3, 6) });
    if (decoupling !== null) {
      const evidence: Evidence[] = [{ label: `Heart-rate decoupling (${runsNote})`, value: `${decoupling.toFixed(1)}%`, source: "fit" }];
      if (decoupling > 5) add({ id: "decoupling-high", kind: "weakness", area: "endurance", title: "Heart rate drifts up on your long runs", detail: `In the second half of long runs you get ${decoupling.toFixed(1)}% less speed per heartbeat than in the first half. Coaches following Friel's guideline treat more than about 5% as a sign that the distance is beyond current aerobic endurance; heat and dehydration raise it too.`, evidence, confidence: confidenceFor(longDynamics.length, 3, 6) });
      else if (decoupling < 3.5) add({ id: "decoupling-low", kind: "strength", area: "endurance", title: "You hold pace and heart rate together on long runs", detail: `Speed per heartbeat falls only ${decoupling.toFixed(1)}% from the first to the second half of your long runs.`, evidence, confidence: confidenceFor(longDynamics.length, 3, 6) });
    }
  }

  if (balance.split && balance.split.seconds > 3 * 3600) {
    const evidence: Evidence[] = [{ label: `Running time by intensity, last 4 weeks (${balance.split.method === "zones" ? "time in heart-rate zones" : "by session type"})`, value: `${balance.split.lowPct}% low · ${balance.split.moderatePct}% moderate · ${balance.split.highPct}% high`, source: balance.split.method === "zones" ? "garmin" : "summit" }];
    if (balance.split.lowPct < 70) add({ id: "too-much-moderate", kind: "weakness", area: "balance", title: "Too little of your running is truly easy", detail: `Only ${balance.split.lowPct}% of your running time in the last four weeks was in zones 1–2. Endurance athletes who improve steadily typically keep most of their time easy (research by Seiler and others puts it around 80%), which is what makes the hard days productive.`, evidence, confidence: balance.split.method === "zones" ? "high" : "low" });
    else if (balance.split.lowPct <= 90 && balance.split.highPct >= 5) add({ id: "balanced-intensity", kind: "strength", area: "balance", title: "Your easy and hard running are well separated", detail: `${balance.split.lowPct}% of your running time was easy and ${balance.split.highPct}% hard, with little in between.`, evidence, confidence: balance.split.method === "zones" ? "high" : "low" });
  }
  const hardRuns = runsIn(end, W, (r) => r.hard);
  const hardSet = new Set(hardRuns.map((r) => r.run.date));
  const stacked = hardRuns.filter((r) => hardSet.has(shiftDate(r.run.date, -1)));
  if (stacked.length >= 2) add({ id: "hard-back-to-back", kind: "watch", area: "balance", title: "Hard sessions on consecutive days", detail: `${stacked.length} hard runs in the last six weeks came the day after another hard run.`, evidence: stacked.slice(-3).map((r) => ({ label: `${r.run.title}, ${r.run.date}`, value: "day after a hard run", source: "summit" as const, activityId: r.run.id })), confidence: "medium" });
  if (runs.length >= 12 && !runsIn(end, 21, (r) => r.hard).length) add({ id: "no-quality", kind: "weakness", area: "speed", title: "No faster running in three weeks", detail: "None of your runs in the last 21 days was a tempo, interval or race effort.", evidence: [{ label: "Hard sessions, last 21 days", value: "0", source: "summit" }], confidence: "high" });

  if (strengthDates.length) {
    const recent = strengthDates.filter((d) => d > shiftDate(end, -21) && d <= end).length;
    if (!recent) add({ id: "no-strength", kind: "weakness", area: "strength", title: "No strength training in three weeks", detail: `Your last strength session was on ${strengthDates.filter((d) => d <= end).sort().pop() ?? "—"}.`, evidence: [{ label: "Strength sessions, last 21 days", value: "0", source: strength.length ? "hevy" : "garmin" }], confidence: "high" });
  }
  if (strength.length) {
    const conflicts = legSessionsBeforeKeyRuns(strength, runs, shiftDate(end, -W));
    if (conflicts.length >= 2) add({ id: "legs-before-key-runs", kind: "watch", area: "strength", title: "Leg sessions often fall right before key runs", detail: `${conflicts.length} of your long or hard runs in the last six weeks came within a day of a lower-body strength session. Tired legs can blunt exactly the runs meant to move your fitness.`, evidence: conflicts.slice(-3).map((c) => ({ label: `${c.workoutTitle} (${c.lowerBodySets} lower-body sets) on ${c.workoutDate}`, value: `then ${c.runTitle} on ${c.runDate}`, source: "hevy" as const, activityId: c.runId })), confidence: "medium" });
    const worked = new Set(strength.filter((w) => w.date > shiftDate(end, -28) && w.date <= end).flatMap((w) => w.sets).map((s) => muscleOf(s).muscle));
    const missing = RUNNING_GROUPS.filter((g) => !worked.has(g));
    if (worked.size && missing.length) add({ id: "neglected-groups", kind: "weakness", area: "strength", title: `No ${missing.map((m) => muscleLabel(m).toLowerCase()).join(" or ")} work in four weeks`, detail: "These muscle groups do much of the work in running and had no sets in your logged sessions over the last 28 days.", evidence: [{ label: "Muscle groups trained, last 28 days", value: [...worked].map(muscleLabel).join(", "), source: "hevy" }], confidence: "medium" });
    const gains = [...exerciseHistory(strength)].map(([exercise, sessions]) => {
      const now = sessions.filter((s) => s.date > shiftDate(end, -28) && s.estimatedMaxKg).map((s) => s.estimatedMaxKg!);
      const before = sessions.filter((s) => s.date > shiftDate(end, -84) && s.date <= shiftDate(end, -56) && s.estimatedMaxKg).map((s) => s.estimatedMaxKg!);
      return now.length && before.length ? { exercise, now: Math.max(...now), before: Math.max(...before) } : null;
    }).filter((g): g is { exercise: string; now: number; before: number } => g !== null && g.now >= g.before * 1.05);
    if (gains.length) add({ id: "strength-up", kind: "improved", area: "strength", title: "Your lifts are getting stronger", detail: `Estimated one-rep max is up 5% or more on ${gains.length} exercise${gains.length === 1 ? "" : "s"} compared with two months ago.`, evidence: gains.slice(0, 4).map((g) => ({ label: g.exercise, value: `${g.before.toFixed(0)} → ${g.now.toFixed(0)} kg (estimated 1RM)`, source: "summit" as const })), confidence: "medium" });
  }

  // ── limiter and recommendations ─────────────────────────────────────────
  const candidates = scorecard.filter((c) => c.key !== "strength" && c.score !== null && c.confidence !== "low");
  const lowest = candidates.sort((a, b) => a.score! - b.score!)[0];
  const limiter = lowest && lowest.score! < 45 ? { category: lowest, reason: `${lowest.label} is your lowest area relative to your own last 12 months (score ${lowest.score}). ${lowest.concerns[0] ?? ""}`.trim() } : null;
  const has = (id: string) => insights.find((i) => i.id === id);
  const category = (key: CategoryKey) => scorecard.find((c) => c.key === key)!;
  const recommendations: Recommendation[] = [];
  const recommend = (rec: Omit<Recommendation, "metric"> & { metricKey: string; metricLabel: string; direction: "up" | "down"; display: (v: number) => string }) => {
    const { metricKey, metricLabel, direction, display, ...rest } = rec;
    recommendations.push({ ...rest, metric: { key: metricKey, label: metricLabel, baseline: metricValues[metricKey] ?? null, direction, display } });
  };
  const typicalRuns = Math.min(5, Math.max(3, Math.round(median(complete.slice(-12).map((w) => w.runs)) ?? 3)));
  const longKm = nowLong?.run.distanceKm ?? null;

  const lowRecovery = has("recovery-low");
  if (lowRecovery) recommend({ id: "absorb", area: "recovery", priority: 100, title: "Let your body absorb the recent training", why: "Training only makes you fitter once you recover from it. Your recovery signals are below your own normal, so more hard work now is likely to cost more than it gives.", evidence: lowRecovery.evidence, action: "Keep the next three to four days to easy running in zones 1–2 or rest, and move any hard session until your 7-day HRV is back near its baseline. Protect sleep.", frequency: "Until HRV and resting heart rate return to baseline", measure: "7-day HRV back to within your 60-day baseline range.", metricKey: "hrv7", metricLabel: "HRV, 7-day average", direction: "up", display: fixed(0, " ms") });
  const sleepLow = has("sleep-low");
  if (sleepLow && !lowRecovery) recommend({ id: "sleep", area: "recovery", priority: 62, title: "Get your sleep back to your normal", why: "Sleep is when most adaptation happens, and yours has dipped below your own baseline.", evidence: sleepLow.evidence, action: `Aim for your usual ${recovery.factors.sleep.baseline} h a night for the next two weeks, starting with a fixed bedtime.`, frequency: "Every night", measure: "7-day average sleep duration back to baseline.", metricKey: "sleep7", metricLabel: "Sleep, 7-day average", direction: "up", display: fixed(1, " h") });
  const uneven = has("inconsistent");
  if (uneven) recommend({ id: "regularity", area: "consistency", priority: 90, title: "Make your running weeks more regular", why: "Aerobic fitness responds to repeated, similar weeks. Gaps and swings in volume mean each good week partly rebuilds what the last gap lost.", evidence: uneven.evidence, action: `Fix ${typicalRuns} run days a week and keep them even when a run has to be short: twenty easy minutes still counts.`, frequency: `${typicalRuns} runs every week for the next six weeks`, measure: "Runs per week and weekly-distance variation over the next six weeks.", metricKey: "kmVariation", metricLabel: "Weekly distance variation", direction: "down", display: fixed(0, "%") });
  const jump = has("ramp");
  if (jump) recommend({ id: "hold-volume", area: "balance", priority: 85, title: "Hold your distance steady this week", why: "A jump this large relative to your own history needs a week to be absorbed before you build again.", evidence: jump.evidence, action: `Repeat roughly last week's distance (${complete[complete.length - 1]?.km.toFixed(0)} km) or slightly less, without adding intensity.`, frequency: "This week", measure: "Acute:chronic load ratio back toward your usual range.", metricKey: "monotony", metricLabel: "Load monotony", direction: "down", display: fixed(2) });
  const stalled = has("long-run-stalled"), drift = has("decoupling-high");
  if (stalled || drift || (limiter?.category.key === "endurance")) recommend({ id: "long-run", area: "endurance", priority: 70, title: drift && !stalled ? "Build endurance at your current long-run distance" : "Progress your long run", why: "The long run is the main driver of endurance: it is where you train your body to keep pace and heart rate together for longer.", evidence: [...(stalled?.evidence ?? []), ...(drift?.evidence ?? []), ...(!stalled && !drift ? category("endurance").components.filter((c) => c.value !== null).map((c) => ({ label: c.label, value: c.display, source: c.source })) : [])], action: drift && !stalled ? `Keep the long run at about ${longKm?.toFixed(0) ?? "its current"} km and run it easier (zone 2 throughout) until heart rate no longer drifts in the second half, then extend it.` : `Add 1–2 km to your long run every second week${longKm ? `, from ${longKm.toFixed(0)} km` : ""}, at an easy zone 2 effort. Keep the other weeks at the current distance.`, frequency: "One long run a week", measure: "Longest run in six weeks, and decoupling on long runs staying under about 5%.", metricKey: drift && !stalled ? "decoupling" : "longRunKm", metricLabel: drift && !stalled ? "Decoupling on long runs" : "Longest run, 6 weeks", direction: drift && !stalled ? "down" : "up", display: drift && !stalled ? fixed(1, "%") : fixed(1, " km") });
  const moderate = has("too-much-moderate");
  if (moderate) recommend({ id: "easy-easier", area: "balance", priority: 66, title: "Run your easy days easier", why: "Running that is neither easy nor hard is tiring enough to blunt your quality sessions but not hard enough to replace them.", evidence: moderate.evidence, action: `On easy and long runs, keep heart rate below the top of zone 2${zones ? ` (${zones.floors[2]} bpm)` : ""}, even if that means slowing down or walking hills.`, frequency: "Every easy and long run", measure: "Low-intensity share of running time over four weeks, toward 75–85%.", metricKey: "lowShare", metricLabel: "Low-intensity share", direction: "up", display: fixed(0, "%") });
  const slower = has("easy-efficiency-down");
  if (slower && !lowRecovery) recommend({ id: "aerobic-base", area: "aerobic", priority: 60, title: "Rebuild easy aerobic volume", why: "Your easy running now costs more heart rate for the same speed, the reverse of aerobic progress.", evidence: slower.evidence, action: "For the next four weeks keep at least four in five runs easy, and add ten minutes to two of them.", frequency: "Every week for four weeks", measure: "Metres per heartbeat on easy runs.", metricKey: "easyEfficiency", metricLabel: "Easy-run efficiency", direction: "up", display: fixed(2, " m/beat") });
  const noQuality = has("no-quality"), tempoSlower = has("tempo-slower");
  if (!lowRecovery && (noQuality || tempoSlower || limiter?.category.key === "speed")) recommend({ id: "quality", area: "speed", priority: 50, title: "Add one faster session a week", why: "Easy running builds the base; running at threshold and faster is what raises the pace you can hold.", evidence: [...(noQuality?.evidence ?? []), ...(tempoSlower?.evidence ?? []), ...(!noQuality && !tempoSlower ? category("speed").components.filter((c) => c.value !== null).map((c) => ({ label: c.label, value: c.display, source: c.source })) : [])], action: "Alternate weekly between a tempo run (20–25 minutes continuous in zone 4) and intervals (for example 5 x 3 minutes hard with 2 minutes easy), each with a warm-up and cool-down, and never the day after another hard run.", frequency: "Once a week", measure: "Tempo pace at the same heart rate, and your best recent effort.", metricKey: tempo.current !== null ? "tempoPace" : "effortIndex", metricLabel: tempo.current !== null ? "Tempo pace" : "Best recent effort index", direction: tempo.current !== null ? "down" : "up", display: tempo.current !== null ? (v) => pace(v) : fixed(1) });
  const fade = has("cadence-fade");
  if (fade) recommend({ id: "late-form", area: "efficiency", priority: 40, title: "Hold your form late in long runs", why: "When cadence falls and ground contact lengthens with fatigue, each step costs more, and pace fades.", evidence: fade.evidence, action: "Finish two easy runs a week with 4–6 relaxed 20-second strides, and in the last third of the long run check in on quick, light steps every kilometre.", frequency: "Strides twice a week; form checks on every long run", measure: "Cadence change from first to last third of long runs, toward 0%.", metricKey: "longRunKm", metricLabel: "Longest run, 6 weeks", direction: "up", display: fixed(1, " km") });
  const noStrength = has("no-strength"), conflict = has("legs-before-key-runs"), neglected = has("neglected-groups");
  if (noStrength || conflict || neglected) recommend({ id: "strength", area: "strength", priority: conflict ? 45 : 35, title: conflict ? "Move leg sessions away from your key runs" : noStrength ? "Bring strength training back" : "Round out your strength work", why: "Strength work supports running economy and resilience, but only if it does not leave your legs tired for the runs that matter most.", evidence: [...(conflict?.evidence ?? []), ...(noStrength?.evidence ?? []), ...(neglected?.evidence ?? [])], action: conflict ? "Schedule lower-body lifting at least 48 hours before your long run and hard sessions, for example after an easy run early in the week." : noStrength ? "Restart with one or two short sessions a week covering legs, hips, calves and core, kept away from the day before a long or hard run." : "Add a few sets for the muscle groups that had none in the last four weeks; the Strength page lists exercises runners commonly use.", frequency: "One to two sessions a week", measure: "Strength sessions per week, and fewer leg sessions within a day of key runs.", metricKey: "strengthPerWeek", metricLabel: "Strength sessions per week", direction: "up", display: fixed(1) });
  recommendations.sort((a, b) => b.priority - a.priority);

  return { end: latest, zones, runs, weeks, load, loadState: state, recovery, scorecard, insights, recommendations: recommendations.slice(0, 3), limiter, metricValues };
}
