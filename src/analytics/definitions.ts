/**
 * Metric definitions: the one authoritative description and calculation of each
 * metric Summit shows. Pages, the coaching engine, reports and the coach all use
 * these functions, so "weekly distance" means the same thing everywhere.
 */
import type { Activity } from "../data/types.ts";
import { shiftDate, weekStart } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import type { Source } from "./performance.ts";
import { avg, round, sum, type Num } from "./stats.ts";

export interface MetricDefinition {
  id: string;
  label: string;
  unit: string;
  group: "Volume" | "Pace & speed" | "Heart rate & aerobic" | "Mechanics" | "Load" | "Recovery" | "Fitness models" | "Strength";
  definition: string;
  formula: string;
  inputs: string[];
  method: string;
  /** What the data must look like before the metric is shown. */
  quality: string;
  limitations: string;
  source: Source;
  /** Which direction is an improvement; null when it depends on context. */
  better: "higher" | "lower" | null;
}

const d = (m: MetricDefinition) => m;
export const METRICS: Record<string, MetricDefinition> = Object.fromEntries([
  d({ id: "weeklyDistance", label: "Weekly running distance", unit: "km/week", group: "Volume", definition: "Average running distance per 7 days over a window.", formula: "sum(distance of runs in window) ÷ window days × 7", inputs: ["Garmin activity distance (running, treadmill, track)"], method: "Rolling window ending on the latest data date; complete calendar weeks (Mon–Sun) where a weekly series is shown.", quality: "Runs without distance are counted as runs but add 0 km and are flagged in the data-quality report.", limitations: "Treadmill distance depends on the watch's calibration.", source: "summit", better: "higher" }),
  d({ id: "monthlyDistance", label: "Monthly running distance", unit: "km", group: "Volume", definition: "Running distance per calendar month.", formula: "sum(distance of runs in the month)", inputs: ["Garmin activity distance"], method: "Calendar months; the current month is partial and marked as such.", quality: "As weekly distance.", limitations: "Partial months understate volume.", source: "summit", better: "higher" }),
  d({ id: "runsPerWeek", label: "Runs per week", unit: "runs/week", group: "Volume", definition: "Average number of runs per 7 days over a window.", formula: "count(runs in window) ÷ window days × 7", inputs: ["Garmin running activities"], method: "Rolling window; two runs on one day count as two.", quality: "None beyond a recorded running activity.", limitations: "Does not distinguish a 2 km jog from a long run.", source: "summit", better: "higher" }),
  d({ id: "longestRun", label: "Longest run", unit: "km", group: "Volume", definition: "Longest single run in a window.", formula: "max(distance of runs in window)", inputs: ["Garmin activity distance"], method: "Single activities; runs split by a pause into two activities count separately.", quality: "Needs a distance.", limitations: "A walk-run counts as a run.", source: "garmin", better: "higher" }),
  d({ id: "consistency", label: "Consistent weeks", unit: "% of weeks", group: "Volume", definition: "Share of complete weeks with three or more runs.", formula: "count(weeks with ≥ 3 runs) ÷ count(complete weeks)", inputs: ["Running activities"], method: "Complete calendar weeks only.", quality: "At least 4 complete weeks.", limitations: "Ignores how the runs are spread within the week.", source: "summit", better: "higher" }),
  d({ id: "easyPace", label: "Easy-run pace", unit: "min/km", group: "Pace & speed", definition: "Distance-weighted average pace of runs classified easy, steady, long or recovery.", formula: "sum(duration) ÷ sum(distance) over easy-type runs", inputs: ["Duration, distance", "Run classification (Garmin label, time in zones, heart rate)"], method: "Weighted by distance so short jogs do not dominate.", quality: "At least 2 easy runs in the window.", limitations: "Heat, hills and fatigue change easy pace without any change in fitness; use heart rate vs expected for fitness.", source: "garmin", better: "lower" }),
  d({ id: "efficiency", label: "Metres per heartbeat", unit: "m/beat", group: "Heart rate & aerobic", definition: "Distance covered per heartbeat on easy runs: a simple aerobic-efficiency index.", formula: "speed (m/min) ÷ average heart rate", inputs: ["Average speed", "Average heart rate"], method: "Per run, averaged over easy-type runs of 15 minutes or more.", quality: "Heart rate from the watch; runs without heart rate are excluded.", limitations: "Rises with speed for most runners, so compare runs of similar pace; heat and hills lower it.", source: "summit", better: "higher" }),
  d({ id: "hrVsModel", label: "Heart rate vs expected", unit: "bpm", group: "Heart rate & aerobic", definition: "Actual average heart rate minus what your personal heart-rate model predicts for that run's speed, temperature, climb and date.", formula: "HR_actual − (b0 + b1·speed + b2·days + b3·temperature + b4·climb/km [+ b5·HRV z])", inputs: ["Average speed", "Average heart rate", "Temperature", "Elevation gain", "Overnight HRV"], method: "Ordinary least squares over easy-to-steady runs of the previous 240 days; predictors are added only when enough runs have them and they vary.", quality: "At least 15 qualifying runs; a predictor is reported as clear only when |t| ≥ 2.", limitations: "Explains part of the variation (see r²); wind, surface, hydration and illness are not modelled.", source: "summit", better: "lower" }),
  d({ id: "decoupling", label: "Aerobic decoupling", unit: "%", group: "Heart rate & aerobic", definition: "How much speed per heartbeat fell from the first half to the second half of a run (Friel).", formula: "(speed/HR first half − speed/HR second half) ÷ (speed/HR first half) × 100", inputs: ["Second-by-second speed and heart rate (FIT file)"], method: "Moving samples only, split at half the moving time.", quality: "Needs the FIT recording and a steady effort; intervals are not judged.", limitations: "Pace changes on purpose (progression runs) or hills in one half inflate it.", source: "fit", better: "lower" }),
  d({ id: "hrDrift", label: "Heart-rate drift", unit: "%", group: "Heart rate & aerobic", definition: "Second-half average heart rate versus first half.", formula: "(HR second half − HR first half) ÷ HR first half × 100", inputs: ["FIT heart-rate stream"], method: "Moving samples only.", quality: "FIT recording with heart rate.", limitations: "Ignores pace; read with decoupling.", source: "fit", better: "lower" }),
  d({ id: "paceFade", label: "Pace fade", unit: "%", group: "Pace & speed", definition: "Last third of a run slower than the first third.", formula: "(pace last third − pace first third) ÷ pace first third × 100", inputs: ["FIT speed stream"], method: "Moving samples only.", quality: "FIT recording.", limitations: "Negative splits and hills distort it.", source: "fit", better: "lower" }),
  d({ id: "intensity", label: "Intensity distribution", unit: "% of time", group: "Load", definition: "Running time in zones 1–2, 3, and 4–5.", formula: "sum(time in zone group) ÷ sum(time in all zones)", inputs: ["Garmin time in heart-rate zones per run"], method: "Garmin's zones (your configured max heart rate method); falls back to run classification when time in zones is missing.", quality: "Time-in-zone data on most runs.", limitations: "Heart rate lags effort in short intervals.", source: "garmin", better: null }),
  d({ id: "cadence", label: "Cadence", unit: "steps/min", group: "Mechanics", definition: "Average steps per minute.", formula: "Garmin average running cadence", inputs: ["Watch accelerometer"], method: "Per run; compared at similar speeds because cadence rises with speed.", quality: "Running cadence recorded.", limitations: "Not better when higher in itself; meaningful only at comparable pace.", source: "garmin", better: null }),
  d({ id: "strideLength", label: "Stride length", unit: "m", group: "Mechanics", definition: "Average distance per step.", formula: "Garmin average stride length (speed ÷ cadence)", inputs: ["Speed", "Cadence"], method: "Per run; compared at similar speeds.", quality: "Running cadence and distance.", limitations: "Depends on GPS distance accuracy.", source: "garmin", better: null }),
  d({ id: "gct", label: "Ground contact time", unit: "ms", group: "Mechanics", definition: "Time each foot spends on the ground per step.", formula: "Garmin running dynamics average", inputs: ["HRM-Pro/Running Dynamics Pod or wrist estimate"], method: "Per run; shorter at faster paces, so compared at similar speed.", quality: "Running dynamics recorded.", limitations: "Wrist-based values are estimates.", source: "garmin", better: "lower" }),
  d({ id: "verticalRatio", label: "Vertical ratio", unit: "%", group: "Mechanics", definition: "Vertical oscillation as a share of stride length.", formula: "vertical oscillation ÷ stride length × 100", inputs: ["Running dynamics"], method: "Per run.", quality: "Running dynamics recorded.", limitations: "Estimate; individual optimum varies.", source: "garmin", better: "lower" }),
  d({ id: "powerEconomy", label: "Metres per kilojoule", unit: "m/kJ", group: "Mechanics", definition: "Distance covered per kilojoule of Garmin running power: a running-economy index.", formula: "speed (m/s) ÷ average power (W) × 1000", inputs: ["Average speed", "Garmin running power"], method: "Per run, compared at similar speed.", quality: "Running power recorded.", limitations: "Garmin power is a model, not a force measurement; wind and terrain affect it.", source: "summit", better: "higher" }),
  d({ id: "trainingLoad", label: "Acute and chronic load", unit: "load/day", group: "Load", definition: "Average daily Garmin activity load over 7 days (acute) and 28 days (chronic), and their ratio.", formula: "acute = mean(load, 7 d); chronic = mean(load, 28 d); ratio = acute ÷ chronic", inputs: ["Garmin per-activity training load (EPOC-based)"], method: "Rest days count as zero.", quality: "At least 28 days of history.", limitations: "The ratio is judged against your own history, not a universal danger zone.", source: "summit", better: null }),
  d({ id: "monotony", label: "Training monotony and strain", unit: "", group: "Load", definition: "Foster's monotony (mean ÷ standard deviation of daily load over 7 days) and strain (weekly load × monotony).", formula: "monotony = mean(daily load) ÷ sd(daily load); strain = sum(daily load) × monotony", inputs: ["Daily load"], method: "Rolling 7 days.", quality: "7 days of load.", limitations: "Low-volume weeks give unstable values.", source: "summit", better: "lower" }),
  d({ id: "readiness", label: "Readiness verdict", unit: "", group: "Recovery", definition: "Ready / easy only / rest, from overnight signals against your 60-day baseline plus recent load.", formula: "low signal = ≥ 1 SD worse than baseline; 2+ low → rest; 1 low, hard session yesterday or load ratio above your 90th percentile → easy", inputs: ["HRV", "Resting heart rate", "Sleep", "Body Battery", "Load"], method: "Rules, documented on the Recovery page.", quality: "HRV or sleep recorded that night, otherwise 'not enough data'.", limitations: "Not Garmin's Training Readiness and not a medical assessment.", source: "summit", better: null }),
  d({ id: "trimp", label: "Training impulse (TRIMP)", unit: "points", group: "Load", definition: "Banister's heart-rate training impulse for one activity: time weighted by how far heart rate sits between resting and maximum, rising exponentially with intensity.", formula: "Σ over samples: (seconds ÷ 60) × x × a·e^(b·x), x = (HR − HRrest) ÷ (HRmax − HRrest); a = 0.64, b = 1.92 (men), a = 0.86, b = 1.67 (women)", inputs: ["FIT heart-rate stream (else average heart rate)", "Garmin resting heart rate that morning", "Garmin maximum heart rate setting"], method: "Second by second over the FIT recording; gaps over 30 s are pauses and not counted. When under half the moving time has heart rate, the session average is used instead (Banister's original form), which reads lower for varied efforts.", quality: "Heart rate recorded; Garmin's resting heart rate that day (else the 30-day median).", limitations: "Depends on the maximum heart rate setting; wrist heart rate lags in short intervals. A different scale from Garmin's exercise load.", source: "summit", better: null }),
  d({ id: "dailyStrain", label: "Daily strain", unit: "TRIMP", group: "Load", definition: "The day's total TRIMP across all recorded activities, placed among your own training days of the previous 180 days.", formula: "strain = Σ TRIMP(activity); level from its percentile: < 25 light, 25–75 moderate, 75–90 high, ≥ 90 very high", inputs: ["TRIMP of each activity that day"], method: "Rest days are 0. Levels need at least 20 earlier training days.", quality: "Activities with heart rate. Activities without any heart rate add nothing and are flagged, so the day is a lower bound.", limitations: "Only recorded activities: the Personal API has no all-day heart rate, so daily life, work and stress are not counted.", source: "summit", better: null }),
  d({ id: "recoveryScore", label: "Recovery score", unit: "0–100", group: "Recovery", definition: "How last night's overnight signals compare with your own previous 60 days. 50 = your usual.", formula: "score = 50 + 20 × Σ(wᵢ·zᵢ) ÷ Σwᵢ, clamped 0–100; w: HRV 0.40, resting HR 0.25, sleep duration 0.25, sleep respiration 0.10; zᵢ = (value − 60-day mean) ÷ SD, positive = better, clamped −3…+2 (sleep, respiration −3…+1)", inputs: ["Garmin overnight HRV", "Garmin resting heart rate", "Garmin sleep duration", "Garmin sleep respiration rate"], method: "Each signal needs 14 values in the previous 60 days. Nights under 3 h are treated as incomplete recordings and left out. Confidence: high with HRV, resting HR and sleep; medium without one of them; none (no score) without HRV and fewer than two other signals.", quality: "Watch worn overnight.", limitations: "A summary of your own trends, not Garmin's Training Readiness and not a medical assessment. Weights are a Summit choice, set by how strongly each signal tracks recovery in published work (HRV strongest).", source: "summit", better: "higher" }),
  d({ id: "sleepNeed", label: "Sleep need (Summit)", unit: "h", group: "Recovery", definition: "Sleep to aim for: your usual need, plus extra after hard days and to pay back recent debt.", formula: "need = median(Garmin nightly need, 60 nights) + 0.25 h after a high-strain day / 0.5 h after a very high one + min(¼ × 7-night debt, 1 h)", inputs: ["Garmin sleep need", "Daily strain"], method: "Without 14 nights of Garmin's need, 8 h is used. Garmin's own nightly need is shown alongside.", quality: "Watch worn overnight.", limitations: "The extras are a stated rule of thumb, not a validated model.", source: "summit", better: null }),
  d({ id: "sleepDebt", label: "Sleep debt, 7 nights", unit: "h", group: "Recovery", definition: "Hours of sleep missed against need over the last 7 complete nights.", formula: "debt = Σ max(0, need − slept) over the 7 nights before", inputs: ["Garmin sleep duration", "Summit sleep need (without repayment)"], method: "Nights without a recording or under 3 h are left out, not counted as zero.", quality: "Several recorded nights in the week.", limitations: "Missing nights make the debt an underestimate.", source: "summit", better: "lower" }),
  d({ id: "hrv", label: "Overnight HRV", unit: "ms", group: "Recovery", definition: "Garmin's overnight average heart-rate variability (rMSSD).", formula: "Garmin measurement", inputs: ["Watch worn overnight"], method: "Compared with your own 60-day baseline.", quality: "Watch worn overnight.", limitations: "Single nights are noisy; trends matter.", source: "garmin", better: "higher" }),
  d({ id: "rhr", label: "Resting heart rate", unit: "bpm", group: "Recovery", definition: "Garmin's daily resting heart rate.", formula: "Garmin measurement", inputs: ["Watch worn"], method: "Compared with your own baseline.", quality: "Watch worn most of the day/night.", limitations: "Affected by illness, alcohol, heat.", source: "garmin", better: "lower" }),
  d({ id: "sleep", label: "Sleep duration and debt", unit: "h", group: "Recovery", definition: "Nightly sleep, and the sum of shortfalls against Garmin's sleep need.", formula: "debt = Σ max(0, need − actual)", inputs: ["Garmin sleep tracking"], method: "Per night; nights without data are excluded, not counted as zero.", quality: "Watch worn overnight.", limitations: "Wrist sleep staging is an estimate.", source: "garmin", better: "higher" }),
  d({ id: "vdot", label: "Performance index (VDOT)", unit: "", group: "Fitness models", definition: "Daniels' VDOT from your best effort of a mile or longer in the last 120 days.", formula: "VDOT = VO2(v) ÷ %VO2max(t) (Daniels & Gilbert)", inputs: ["Garmin best-effort splits"], method: "Highest VDOT among efforts ≥ 1 mile in the window.", quality: "A hard effort of a mile or more; training splits usually understate race ability.", limitations: "An equivalent-performance index, not a lab VO2max.", source: "summit", better: "higher" }),
  d({ id: "criticalSpeed", label: "Threshold pace (critical speed)", unit: "min/km", group: "Fitness models", definition: "Pace you can sustain for about 30–60 minutes, from the distance–time relationship of best efforts.", formula: "distance = CS × time + D′ (linear fit over efforts of 2–40 min)", inputs: ["Garmin best-effort splits"], method: "Fitted over the best efforts of the previous 90 days.", quality: "Best efforts at three or more distances; confidence rises with more and harder efforts.", limitations: "Training splits are not maximal, so it underestimates when efforts were not all-out.", source: "summit", better: "lower" }),
  d({ id: "raceEquivalent", label: "Race equivalents", unit: "time", group: "Fitness models", definition: "Times equivalent to your VDOT at 5K–marathon, and an endurance-adjusted realistic estimate.", formula: "time = Daniels' equivalent for VDOT; realistic = equivalent × (1 + k × (1 − endurance readiness))", inputs: ["VDOT", "Longest run and weekly distance (last 8 weeks)"], method: "k = 0.06 (half) or 0.15 (marathon): a Summit heuristic for missing distance-specific endurance.", quality: "VDOT available.", limitations: "Equivalents assume distance-specific training; the adjustment is a heuristic, not a validated model.", source: "summit", better: "lower" }),
  d({ id: "enduranceReadiness", label: "Endurance readiness", unit: "%", group: "Fitness models", definition: "How close your recent long run and weekly distance are to what a distance typically needs.", formula: "min(1, longest run 8 w ÷ needed long run) × 0.5 + min(1, weekly km 8 w ÷ needed weekly km) × 0.5", inputs: ["Longest run", "Weekly distance"], method: "Needs: half marathon 18 km long run / 35 km week; marathon 30 km / 55 km.", quality: "8 weeks of runs.", limitations: "Rule of thumb from common coaching practice, not an individual measurement.", source: "summit", better: "higher" }),
].map((m) => [m.id, m]));

// ── Authoritative calculations ───────────────────────────────────────────

export const isRun = (a: Activity) => a.type === "running";
const inWindow = (runs: Activity[], from: string, to: string) => runs.filter((a) => isRun(a) && a.date > from && a.date <= to);

/** Average km per 7 days over the `days` ending on `end` (inclusive). */
export function weeklyDistance(activities: Activity[], end: string, days = 28): number {
  return round((sum(inWindow(activities, shiftDate(end, -days), end).map((a) => a.distanceKm ?? 0)) / days) * 7, 1)!;
}
export function runsPerWeek(activities: Activity[], end: string, days = 28): number {
  return round((inWindow(activities, shiftDate(end, -days), end).length / days) * 7, 1)!;
}
export function longestRun(activities: Activity[], end: string, days = 28): Num {
  const runs = inWindow(activities, shiftDate(end, -days), end);
  return runs.length ? round(Math.max(...runs.map((a) => a.distanceKm ?? 0)), 1) : null;
}
export interface WeekTotal {
  start: string;
  km: number;
  runs: number;
  longest: number;
  seconds: number;
  /** True for the week that contains `end`. */
  partial: boolean;
}
/** Monday-start calendar weeks ending with the week containing `end`; empty weeks included. */
export function weeklyTotals(activities: Activity[], end: string, weeks: number): WeekTotal[] {
  const last = weekStart(end);
  return Array.from({ length: weeks }, (_, i) => {
    const start = shiftDate(last, -(weeks - 1 - i) * 7);
    const runs = activities.filter((a) => isRun(a) && a.date >= start && a.date <= shiftDate(start, 6));
    return { start, km: round(sum(runs.map((a) => a.distanceKm ?? 0)), 1)!, runs: runs.length, longest: round(Math.max(0, ...runs.map((a) => a.distanceKm ?? 0)), 1)!, seconds: sum(runs.map((a) => a.durationSeconds ?? 0)), partial: start === last };
  });
}
export function monthlyDistance(activities: Activity[], end: string, months: number): { month: string; km: number; runs: number; partial: boolean }[] {
  const out: { month: string; km: number; runs: number; partial: boolean }[] = [];
  const [y, m] = end.slice(0, 7).split("-").map(Number);
  for (let i = months - 1; i >= 0; i--) {
    const date = new Date(Date.UTC(y, m - 1 - i, 1));
    const month = date.toISOString().slice(0, 7);
    const runs = activities.filter((a) => isRun(a) && a.date.startsWith(month));
    out.push({ month, km: round(sum(runs.map((a) => a.distanceKm ?? 0)), 1)!, runs: runs.length, partial: month === end.slice(0, 7) });
  }
  return out;
}
/** Share of complete weeks with ≥ 3 runs among the last `weeks` complete weeks. */
export function consistentWeeks(activities: Activity[], end: string, weeks = 8): Num {
  const complete = weeklyTotals(activities, end, weeks + 1).filter((w) => !w.partial).slice(-weeks);
  return complete.length ? round((complete.filter((w) => w.runs >= 3).length / complete.length) * 100, 0) : null;
}
/** Metres per kilojoule of running power (speed ÷ power × 1000). */
export const powerEconomy = (a: Activity): Num => (isMeasured(a.powerW) && a.powerW > 0 && a.distanceKm && a.durationSeconds ? round(((a.distanceKm * 1000) / (a.movingSeconds || a.durationSeconds) / a.powerW) * 1000, 1) : null);
/** Foster's monotony and strain from daily loads (rest days as 0). */
export function monotonyStrain(dailyLoads: number[]): { monotony: Num; strain: Num } {
  if (dailyLoads.length < 7) return { monotony: null, strain: null };
  const week = dailyLoads.slice(-7);
  const mean = avg(week)!;
  const sd = Math.sqrt(sum(week.map((v) => (v - mean) ** 2)) / week.length);
  const monotony = sd > 0 ? mean / sd : null;
  return { monotony: round(monotony, 2), strain: monotony === null ? null : round(sum(week) * monotony, 0) };
}
/** Endurance readiness for a distance, 0–1 (see METRICS.enduranceReadiness). */
export function enduranceReadiness(longest8w: number, weekly8w: number, distance: "half" | "marathon"): number {
  const need = distance === "half" ? { long: 18, week: 35 } : { long: 30, week: 55 };
  return round(Math.min(1, longest8w / need.long) * 0.5 + Math.min(1, weekly8w / need.week) * 0.5, 2)!;
}
