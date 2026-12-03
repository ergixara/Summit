/**
 * "Where you are and what to do next": a single post-processed view of your
 * whole history, recomputed after every sync. Builds on analyse() (scorecard,
 * insights, priorities) and adds the comparison of what you are doing with what
 * the evidence says you should do, the next-session decision, and long-term trends.
 */
import { longestRun, runsPerWeek as runsPerWeekOf, weeklyDistance } from "./definitions.ts";
import type { DailyMetric, PlannedWorkout, StrengthWorkout } from "../data/types.ts";
import { formatPace, shiftDate, weekStart } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import type { Analysis, Evidence, Recommendation, Source } from "./performance.ts";
import { readinessOn, recoveryCorrelations, recoveryResponse, sleepSummary, type Correlation, type Readiness, type SessionResponse, type SleepSummary } from "./recovery.ts";
import { intensityDistribution, KIND_LABEL, raceEstimates, vo2At, type ClassifiedRun } from "./running.ts";
import { expectedHeartRate } from "./report.ts";
import { buildStrainRecovery, type ActivityTrimp, type maxHeartRateFor, type Sex, type StrainRecovery } from "./strain.ts";
import { aerobicTimeline, criticalSpeed, currentVdot, heartRateModel, performanceDrivers, trainingPaces, type Driver, type Effect, type TrainingPace } from "./model.ts";
import { avg, daysBetween, median, regression, regression2, round, stdev, sum, type Num } from "./stats.ts";

export const STATE_VERSION = 4;

export interface KeyMetric {
  key: string;
  label: string;
  source: Source;
  better: "higher" | "lower" | null;
  /** Last 28 days. */
  current: Num;
  /** The 28 days before. */
  previous: Num;
  format: MetricFormat;
  /** One point every 14 days for the last year, each the 28-day value at that date. */
  trend: { date: string; value: Num }[];
}
export type MetricFormat = "km" | "count" | "pace" | "bpm" | "bpmDelta" | "ratio" | "pct" | "spm" | "ms" | "vo2" | "hours" | "load";
/** Formats a key metric. Kept as data (not a function) so the state can be stored and sent as JSON. */
export function formatMetric(format: MetricFormat, v: number): string {
  switch (format) {
    case "km": return `${v.toFixed(1)} km`;
    case "count": return v.toFixed(1);
    case "pace": return paceText(v);
    case "bpm": return `${v.toFixed(0)} bpm`;
    case "bpmDelta": return `${v > 0 ? "+" : ""}${v.toFixed(1)} bpm`;
    case "ratio": return v.toFixed(2);
    case "pct": return `${v.toFixed(0)}%`;
    case "spm": return `${v.toFixed(0)} spm`;
    case "ms": return `${v.toFixed(0)} ms`;
    case "vo2": return v.toFixed(1);
    case "hours": return `${v.toFixed(1)} h`;
    case "load": return v.toFixed(0);
  }
}
export interface Habit {
  key: string;
  label: string;
  /** What your data shows you do. */
  current: string;
  /** What the evidence supports. */
  target: string;
  ok: boolean | null;
  why: string;
  evidence: Evidence[];
}
export interface NextSession {
  date: string;
  type: "rest" | "easy" | "long" | "quality" | "planned";
  title: string;
  details: string[];
  /** Why this session, one reason per line. */
  why: string[];
  /** When it replaces something you planned. */
  instead: { planned: string; reason: string } | null;
}
export interface FocusItem {
  id: string;
  rank: number;
  area: string;
  title: string;
  now: { label: string; value: string; source: Source }[];
  instead: string;
  why: string;
  howOften: string;
  expected: string;
  measure: string;
  evidence: Evidence[];
}
export interface State {
  version: number;
  asOf: string;
  /** Plain-language summary of where you are, one point per line. */
  summary: string[];
  readiness: Readiness | null;
  readinessHistory: { date: string; verdict: Readiness["verdict"]; low: number }[];
  next: NextSession | null;
  focus: FocusItem[];
  habits: Habit[];
  keyMetrics: KeyMetric[];
  aerobicSpeed: { refHr: number; points: { date: string; paceAtRef: Num; runs: number }[]; method: string } | null;
  recovery: { response: SessionResponse[]; correlations: Correlation[]; sleep28: SleepSummary; sleepPrev28: SleepSummary };
  /** Your personal heart-rate model (see model.ts), without its prediction function. */
  model: { origin: string; runs: number; r2: number; sigma: number; effects: Effect[]; timeline: { speedKmh: number; points: { date: string; hr: number }[] } } | null;
  /** Critical speed (threshold pace) every 4 weeks over the past year, from best efforts of the 90 days before. */
  threshold: { date: string; pace: number; dPrime: number; efforts: number }[];
  paces: { vdot: number; basis: string; date: string; zones: TrainingPace[] } | null;
  /** Conditions that go with your better runs. */
  drivers: Driver[];
  /** Day-by-day record for the activity grid: running distance and readiness for the last 26 weeks. */
  days: { date: string; km: number; hard: boolean; verdict: Readiness["verdict"] | null }[];
  /** Strain, recovery score and sleep need (strain.ts); null when the server supplied no activity TRIMP. */
  strain: StrainRecovery | null;
}

const paceText = (s: number) => formatPace(s).replace(" /km", "/km");
const EASY = ["easy", "steady", "long", "recovery"];

/**
 * Pace you can hold at a fixed heart rate, per 6-week window: a linear fit of
 * speed on heart rate over easy-to-steady runs in the window, evaluated at your
 * zone-2 ceiling. Falling pace = rising aerobic fitness. Needs 5 runs per window.
 */
export function aerobicSpeedSeries(runs: ClassifiedRun[], end: string, refHr: number, points = 26, step = 14) {
  const out: { date: string; paceAtRef: Num; runs: number }[] = [];
  for (let i = points - 1; i >= 0; i--) {
    const date = shiftDate(end, -i * step);
    const sample = runs.filter((r) => r.run.date > shiftDate(date, -42) && r.run.date <= date && EASY.includes(r.kind) && r.speedMps !== null && isMeasured(r.run.avgHeartRate) && (r.run.durationSeconds ?? 0) >= 900);
    let speed: Num = null;
    if (sample.length >= 5) {
      const spread = (stdev(sample.map((r) => r.run.avgHeartRate!)) ?? 0) >= 3;
      const fit = spread ? regression(sample.map((r) => ({ x: r.run.avgHeartRate!, y: r.speedMps! }))) : null;
      // Fall back to the window's median metres-per-beat when the fit is flat or inverted.
      speed = fit && fit.slope > 0 && fit.r2 >= 0.1 ? fit.intercept + fit.slope * refHr : ((median(sample.map((r) => r.efficiency)) ?? 0) * refHr) / 60;
    }
    out.push({ date, paceAtRef: speed && speed > 0.5 ? round(1000 / speed, 0) : null, runs: sample.length });
  }
  return out;
}

/**
 * Change in heart rate at constant speed over time: a fit of average heart rate on
 * speed and date across easy-to-steady runs of at least 15 minutes. The date
 * coefficient is the change in bpm for the same pace; negative means fitter.
 */
export function aerobicTrend(runs: ClassifiedRun[], end: string, days = 180) {
  const from = shiftDate(end, -days);
  const sample = runs.filter((r) => r.run.date > from && EASY.includes(r.kind) && r.speedMps !== null && isMeasured(r.run.avgHeartRate) && (r.run.durationSeconds ?? 0) >= 900);
  if (sample.length < 8) return null;
  const fit = regression2(sample.map((r) => ({ x1: r.speedMps! * 3.6, x2: daysBetween(from, r.run.date), y: r.run.avgHeartRate! })));
  if (!fit || !fit.se2) return null;
  const span = daysBetween(sample[0].run.date, sample[sample.length - 1].run.date);
  return { bpmPer30Days: round(fit.b2 * 30, 2)!, t: round(fit.b2 / fit.se2, 2)!, days: span, runs: sample.length, r2: round(fit.r2, 2)! };
}

export interface StateInput {
  analysis: Analysis;
  metrics: DailyMetric[];
  plans: PlannedWorkout[];
  strength: StrengthWorkout[];
  /** Today's date in your timezone; the next session is for today if nothing was recorded today, else tomorrow. */
  today: string;
  /** Per-activity TRIMP computed on the server from the FIT heart-rate streams, with the settings used. */
  strain?: { trimps: ActivityTrimp[]; sex: Sex; sexSource: "setting" | "default"; maxHr: ReturnType<typeof maxHeartRateFor> };
}

export function buildState({ analysis, metrics, plans, strength, today, strain }: StateInput): State {
  const { runs, end, zones, load } = analysis;
  const byDate = new Map(metrics.map((m) => [m.date, m]));
  const lastMetric = metrics.filter((m) => m.date <= today).pop()?.date ?? end;
  const readiness = metrics.length ? readinessOn(lastMetric, metrics, runs, load, byDate) : null;
  const readinessHistory = metrics.slice(-42).map((m) => { const r = readinessOn(m.date, metrics, runs, load, byDate); return { date: m.date, verdict: r.verdict, low: r.signals.filter((s) => s.status === "low" && ["hrv", "rhr", "sleep", "battery"].includes(s.key)).length }; });

  // ── Key metrics: last 28 days vs the 28 before, with a one-year trend ──
  const window = (date: string, days = 28) => ({ from: shiftDate(date, -days), to: date });
  const runsIn = (date: string, filter: (r: ClassifiedRun) => boolean = () => true) => { const w = window(date); return runs.filter((r) => r.run.date > w.from && r.run.date <= w.to && filter(r)); };
  const daysIn = (date: string) => { const w = window(date); return metrics.filter((m) => m.date > w.from && m.date <= w.to); };
  const km = (list: ClassifiedRun[]) => sum(list.map((r) => r.run.distanceKm ?? 0));
  const specs: Omit<KeyMetric, "current" | "previous" | "trend">[] = [
    { key: "weeklyKm", label: "Running distance per week", source: "summit", better: "higher", format: "km" },
    { key: "runsPerWeek", label: "Runs per week", source: "summit", better: "higher", format: "count" },
    { key: "longest", label: "Longest run", source: "garmin", better: "higher", format: "km" },
    { key: "easyPace", label: "Easy-run pace", source: "garmin", better: "lower", format: "pace" },
    { key: "easyHr", label: "Easy-run heart rate", source: "garmin", better: null, format: "bpm" },
    { key: "efficiency", label: "Metres per heartbeat (easy)", source: "summit", better: "higher", format: "ratio" },
    { key: "hrVsExpected", label: "Heart rate vs expected at pace (easy)", source: "summit", better: "lower", format: "bpmDelta" },
    { key: "lowShare", label: "Running time in zones 1–2", source: "garmin", better: "higher", format: "pct" },
    { key: "cadence", label: "Cadence", source: "garmin", better: null, format: "spm" },
    { key: "gct", label: "Ground contact time", source: "garmin", better: "lower", format: "ms" },
    { key: "vo2", label: "VO2 max", source: "garmin", better: "higher", format: "vo2" },
    { key: "hrv", label: "Overnight HRV", source: "garmin", better: "higher", format: "ms" },
    { key: "rhr", label: "Resting heart rate", source: "garmin", better: "lower", format: "bpm" },
    { key: "sleep", label: "Sleep per night", source: "garmin", better: "higher", format: "hours" },
    { key: "load", label: "Training load per week", source: "summit", better: null, format: "load" },
  ];
  // Heart rate relative to what your recent runs predict for the same speed (easy runs only).
  const residuals = runs.filter((r) => EASY.includes(r.kind) && r.run.date > shiftDate(end, -400)).map((r) => ({ date: r.run.date, value: expectedHeartRate(r, runs)?.residual ?? null })).filter((p) => p.value !== null) as { date: string; value: number }[];
  const allRuns = runs.map((r) => r.run);
  const valueAt = (key: string, date: string): Num => {
    const easy = runsIn(date, (r) => EASY.includes(r.kind));
    switch (key) {
      // Volume metrics come from the shared definitions, so every page agrees.
      case "weeklyKm": return runs.some((r) => r.run.date <= shiftDate(date, -28)) || runsIn(date).length ? weeklyDistance(allRuns, date) : null;
      case "runsPerWeek": return runsPerWeekOf(allRuns, date);
      case "longest": return longestRun(allRuns, date);
      case "easyPace": { const d = km(easy); return d ? sum(easy.map((r) => r.run.durationSeconds ?? 0)) / d : null; }
      case "easyHr": return avg(easy.map((r) => r.run.avgHeartRate));
      case "efficiency": return easy.length >= 2 ? avg(easy.map((r) => r.efficiency)) : null;
      case "hrVsExpected": { const w = residuals.filter((p) => p.date > shiftDate(date, -28) && p.date <= date); return w.length >= 2 ? avg(w.map((p) => p.value)) : null; }
      case "lowShare": { const s = intensityDistribution(runsIn(date)); return s && s.method === "zones" ? s.lowPct : null; }
      case "cadence": return avg(runsIn(date).map((r) => r.run.cadenceSpm));
      case "gct": return avg(easy.map((r) => r.run.groundContactTimeMs));
      case "vo2": return vo2At(metrics, date);
      case "hrv": return avg(daysIn(date).map((m) => m.hrv));
      case "rhr": return avg(daysIn(date).map((m) => m.restingHeartRate));
      case "sleep": return avg(daysIn(date).map((m) => m.sleep.durationHours));
      case "load": { const l = load.filter((d) => d.date > shiftDate(date, -28) && d.date <= date); return l.length ? (sum(l.map((d) => d.load)) / 28) * 7 : null; }
    }
    return null;
  };
  const keyMetrics: KeyMetric[] = specs.map((spec) => ({
    ...spec,
    current: valueAt(spec.key, end),
    previous: valueAt(spec.key, shiftDate(end, -28)),
    trend: Array.from({ length: 26 }, (_, i) => { const date = shiftDate(end, -(25 - i) * 14); return { date, value: valueAt(spec.key, date) }; }),
  })).filter((m) => m.current !== null || m.previous !== null);

  // ── What you do vs what the evidence supports ──────────────────────────
  const weeks = analysis.weeks.filter((w) => !w.partial).slice(-4);
  const prevWeeks = analysis.weeks.filter((w) => !w.partial).slice(-8, -4);
  const perWeek = avg(weeks.map((w) => w.runs)) ?? 0;
  const kmNow = avg(weeks.map((w) => w.km)) ?? 0, kmBefore = avg(prevWeeks.map((w) => w.km));
  const split = intensityDistribution(runsIn(end));
  const hardNow = avg(weeks.map((w) => w.hard)) ?? 0;
  const recent = runsIn(end);
  const hardDates = new Set(recent.filter((r) => r.hard).map((r) => r.run.date));
  const backToBack = recent.filter((r) => r.hard && hardDates.has(shiftDate(r.run.date, -1))).length;
  const longest = recent.length ? Math.max(...recent.map((r) => r.run.distanceKm ?? 0)) : 0;
  const longShare = kmNow ? (longest / kmNow) * 100 : null;
  const longDrift = avg(runs.filter((r) => r.kind === "long" && r.run.date > shiftDate(end, -84)).map((r) => r.run.dynamics?.decouplingPct));
  const strengthDates = strength.map((w) => w.date);
  const strengthPerWeek = strength.length ? strengthDates.filter((d) => d > shiftDate(end, -28) && d <= end).length / 4 : null;
  const sleep28 = sleepSummary(daysIn(end)), sleepPrev28 = sleepSummary(daysIn(shiftDate(end, -28)));
  const restDays = avg(weeks.map((w) => w.restDays));
  const nightsTracked = daysIn(end).filter((m) => isMeasured(m.sleep.durationHours) || isMeasured(m.hrv)).length;
  const habits: Habit[] = [
    { key: "frequency", label: "Runs per week", current: `${perWeek.toFixed(1)} (last 4 weeks)`, target: "3 or more, on regular days", ok: perWeek >= 3, why: "Aerobic adaptations fade within days to a couple of weeks. Three or more evenly spread runs keep each stimulus building on the last; fewer, bigger runs mostly rebuild what was lost.", evidence: weeks.map((w) => ({ label: `Week of ${w.start}`, value: `${w.runs} runs, ${w.km.toFixed(1)} km`, source: "summit" as const })) },
    { key: "volume", label: "Weekly distance change", current: kmBefore ? `${kmNow.toFixed(1)} km/week, ${kmNow >= kmBefore ? "+" : ""}${(((kmNow - kmBefore) / kmBefore) * 100).toFixed(0)}% vs the 4 weeks before` : `${kmNow.toFixed(1)} km/week`, target: "Grow by about 5–10% per week, with an easier week every 3–4", ok: kmBefore ? kmNow >= kmBefore * 0.9 && kmNow <= kmBefore * 1.3 : null, why: "Volume is the main driver of endurance, but tissues adapt more slowly than the heart and lungs. Gradual increases with regular easier weeks let both keep up; sharp drops lose fitness, sharp jumps raise the strain.", evidence: [{ label: "Average weekly distance, last 4 vs previous 4 complete weeks", value: `${kmNow.toFixed(1)} vs ${kmBefore?.toFixed(1) ?? "—"} km`, source: "summit" }] },
    { key: "intensity", label: "Easy running (zones 1–2)", current: split ? `${split.lowPct}% of running time${split.method === "sessions" ? " (estimated from run types)" : ""}` : "—", target: "75–90% of running time", ok: split ? split.lowPct >= 75 && split.lowPct <= 92 : null, why: "Most of the aerobic gains (more capillaries and mitochondria, a stronger heart) come from long periods at low intensity, and easy running costs little recovery. Studies of endurance athletes (Seiler and others) find that those who improve steadily keep about 80% of their training easy, which also keeps the hard sessions high quality.", evidence: split ? [{ label: "Running time by intensity, last 28 days", value: `${split.lowPct}% easy · ${split.moderatePct}% moderate · ${split.highPct}% hard`, source: split.method === "zones" ? "garmin" : "summit" }] : [] },
    { key: "quality", label: "Hard sessions per week", current: `${hardNow.toFixed(1)}${backToBack ? `, ${backToBack} on back-to-back days` : ""}`, target: "1–2, never on consecutive days", ok: hardNow >= 0.75 && hardNow <= 2.25 && backToBack === 0, why: "One or two sessions at threshold or faster raise the pace you can sustain; more than that, or hard days in a row, leaves too little recovery for them to work.", evidence: recent.filter((r) => r.hard).slice(-4).map((r) => ({ label: `${KIND_LABEL[r.kind]}: ${r.run.title}`, value: r.run.date, source: "summit" as const, activityId: r.run.id })) },
    { key: "long", label: "Long run", current: longest ? `${longest.toFixed(1)} km${longShare !== null ? `, ${longShare.toFixed(0)}% of a week's distance` : ""}${longDrift !== null ? `, ${longDrift.toFixed(1)}% heart-rate drift` : ""}` : "none in the last 4 weeks", target: "One a week, extended gradually while heart-rate drift stays under 5%", ok: longest > 0 ? (longDrift === null || longDrift <= 5) && (longShare === null || longShare <= 45) : false, why: "The long run trains your body to keep pace and heart rate together for longer. Heart-rate drift (decoupling) over 5% shows the distance is beyond current endurance; under 5% is the signal to extend it.", evidence: longDrift !== null ? [{ label: "Average decoupling on long runs, last 12 weeks", value: `${longDrift.toFixed(1)}%`, source: "fit" }] : [] },
    { key: "rest", label: "Rest days per week", current: restDays === null ? "—" : restDays.toFixed(1), target: "At least 1", ok: restDays === null ? null : restDays >= 1, why: "Adaptation happens during recovery, not during the session itself.", evidence: [] },
    ...(strengthPerWeek !== null ? [{ key: "strength", label: "Strength sessions per week", current: strengthPerWeek.toFixed(1), target: "1–2, at least 48 h before long or hard runs", ok: strengthPerWeek >= 1, why: "Strength training improves running economy and resilience; kept away from key runs it does not compromise them.", evidence: [] }] : []),
    { key: "wear", label: "Watch worn overnight", current: `${nightsTracked} of 28 nights`, target: "25 or more of 28", ok: nightsTracked >= 25, why: "HRV, resting heart rate and sleep are measured overnight. Every missing night is a gap in the recovery analysis and in the readiness verdict; with fewer than half the nights covered, recovery conclusions are unreliable.", evidence: [{ label: "Nights with sleep or HRV recorded, last 28", value: String(nightsTracked), source: "garmin" }] },
    { key: "sleep", label: "Sleep per night", current: sleep28.avgHours === null ? "—" : `${sleep28.avgHours.toFixed(1)} h${sleep28.needHours ? ` (Garmin's need: ${sleep28.needHours.toFixed(1)} h)` : ""}, ${sleep28.nightsUnder7} nights under 7 h`, target: sleep28.needHours ? `Your sleep need (${sleep28.needHours.toFixed(1)} h)` : "7–9 h", ok: sleep28.avgHours === null ? null : sleep28.avgHours >= (sleep28.needHours ?? 7) - 0.25, why: "Most tissue repair and hormonal recovery happens in deep sleep; short nights show up as lower HRV and higher resting heart rate the next morning.", evidence: sleep28.avgHours !== null ? [{ label: "Average sleep, last 28 nights", value: `${sleep28.avgHours.toFixed(2)} h`, source: "garmin" }] : [] },
  ];

  // ── Focus items with "now" vs "instead" ─────────────────────────────────
  const habitNow = (key: string) => habits.find((h) => h.key === key);
  const focus: FocusItem[] = analysis.recommendations.map((rec: Recommendation, i) => {
    const related = { regularity: "frequency", "hold-volume": "volume", "long-run": "long", "easy-easier": "intensity", quality: "quality", strength: "strength", sleep: "sleep", absorb: "sleep", "aerobic-base": "intensity", "late-form": "long" }[rec.id];
    const habit = related ? habitNow(related) : undefined;
    const current = rec.metric.baseline;
    return {
      id: rec.id, rank: i + 1, area: rec.area, title: rec.title,
      // The recommendation's own metric is added only when it says something the habit row does not.
      now: [...(habit ? [{ label: habit.label, value: habit.current, source: "summit" as const }] : []), ...(current !== null && !(habit && habit.current.startsWith(rec.metric.display(current))) ? [{ label: rec.metric.label, value: rec.metric.display(current), source: "summit" as const }] : [])],
      instead: rec.action, why: rec.why, howOften: rec.frequency,
      expected: { regularity: "Within 3–4 weeks: steadier weekly distance and a rising easy-run efficiency.", "long-run": "Over 6–8 weeks: a longer long run with heart-rate drift under 5%.", "easy-easier": "Within 2–4 weeks: lower heart rate at the same easy pace, and better quality in hard sessions.", quality: "Over 4–6 weeks: faster tempo pace at the same heart rate.", absorb: "Within a few days: HRV and resting heart rate back at baseline.", sleep: "Within 1–2 weeks: higher overnight HRV and lower resting heart rate.", "hold-volume": "Next week: your 7-day load back in your usual range.", "aerobic-base": "Within 4 weeks: more distance per heartbeat on easy runs.", "late-form": "Over 4–6 weeks: smaller cadence drop in the last third of long runs.", strength: "Over 4–8 weeks: more consistent long runs, fewer leg sessions before key runs." }[rec.id] ?? "",
      measure: rec.measure, evidence: rec.evidence,
    };
  });

  // ── Next session ────────────────────────────────────────────────────────
  const ranToday = runs.some((r) => r.run.date === today);
  const nextDate = ranToday || today < end ? shiftDate(today > end ? today : end, 1) : today;
  const planned = plans.find((p) => p.date === nextDate && p.status === "planned") ?? null;
  const easyRuns = runs.filter((r) => EASY.includes(r.kind) && r.kind !== "long" && r.run.date > shiftDate(end, -42));
  const easyKm = median(easyRuns.map((r) => r.run.distanceKm)) ?? 6;
  const easyPace = median(easyRuns.map((r) => r.run.avgPaceSecondsPerKm));
  const z2 = zones ? zones.floors[2] - 1 : null;
  const lastHard = [...runs].reverse().find((r) => r.hard);
  const daysSinceHard = lastHard ? Math.round((Date.parse(nextDate) - Date.parse(lastHard.run.date)) / 86400000) : null;
  const weekRuns = runs.filter((r) => r.run.date >= weekStart(nextDate) && r.run.date < nextDate);
  const longThisWeek = weekRuns.some((r) => r.kind === "long");
  const vdotForNext = currentVdot(runs.map((r) => r.run), shiftDate(end, -120), end);
  const usualLongDay = (() => { const counts = [0, 0, 0, 0, 0, 0, 0]; for (const r of runs.filter((x) => x.kind === "long" && x.run.date > shiftDate(end, -84))) counts[new Date(r.run.date + "T00:00:00Z").getUTCDay()]++; const max = Math.max(...counts); return max >= 2 ? counts.indexOf(max) : 6; })();
  const nextDow = new Date(nextDate + "T00:00:00Z").getUTCDay();
  const easySinceHard = lastHard ? runs.filter((r) => r.run.date > lastHard.run.date && EASY.includes(r.kind) && r.kind !== "long").length : 1;
  const why: string[] = [];
  let next: NextSession | null = null;
  if (runs.length >= 6) {
    const verdict = readiness?.verdict ?? "unknown";
    if (readiness) why.push(...readiness.reasons);
    const capText = z2 ? `heart rate under ${z2} bpm (top of zone 2)` : "conversational effort";
    const band = vdotForNext ? trainingPaces(vdotForNext.value)[0] : null;
    const easyDetails = [`${Math.max(4, Math.round(easyKm))} km`, band ? `easy pace ${paceText(band.fast)}–${paceText(band.slow)}` : easyPace ? `around ${paceText(easyPace)}, slower if heart rate rises` : "", capText].filter(Boolean);
    if (verdict === "rest") next = { date: nextDate, type: "rest", title: "Rest, or 20–30 minutes very easy", details: ["Walk or very easy jog only", capText], why, instead: null };
    else if (verdict === "easy" || (daysSinceHard !== null && daysSinceHard <= 1)) next = { date: nextDate, type: "easy", title: "Easy run", details: easyDetails, why, instead: null };
    else if (!longThisWeek && (nextDow === usualLongDay || nextDow === 0) && analysis.recommendations.some((r) => r.id === "long-run")) {
      const longest4w = Math.max(0, ...runs.filter((r) => r.run.date > shiftDate(end, -28)).map((r) => r.run.distanceKm ?? 0));
      next = { date: nextDate, type: "long", title: "Long run", details: [`${(longest4w + 1).toFixed(0)} km`, capText, "Even pace; finish feeling you could go on"], why: [...why, `Your usual long-run day, no long run yet this week, and progressing the long run is one of your priorities (longest in 4 weeks: ${longest4w.toFixed(1)} km).`], instead: null };
    } else if (verdict === "ready" && (daysSinceHard === null || daysSinceHard >= 2) && weekRuns.filter((r) => r.hard).length < 2 && (split === null || split.lowPct >= 60) && easySinceHard >= 1) {
      const tempo = median(runs.filter((r) => r.kind === "tempo" && r.run.date > shiftDate(end, -90)).map((r) => r.run.avgPaceSecondsPerKm));
      next = { date: nextDate, type: "quality", title: "Quality session: tempo", details: ["15 min easy", `20–25 min at threshold${vdotForNext ? ` (${paceText(trainingPaces(vdotForNext.value)[2].fast)}–${paceText(trainingPaces(vdotForNext.value)[2].slow)})` : tempo ? ` (around ${paceText(tempo)})` : ""}, zone 4`, "10 min easy"], why: [...why, `Last hard session ${daysSinceHard === null ? "none recorded" : `${daysSinceHard} days ago`}, and fewer than 2 hard sessions so far this week.`], instead: null };
    } else next = { date: nextDate, type: "easy", title: "Easy run", details: easyDetails, why: [...why, split !== null && split.lowPct < 60 ? `Only ${split.lowPct}% of your running in the last 4 weeks was easy (target 75–90%), so the next run should be easy.` : easySinceHard === 0 ? "No easy run since your last hard session; one easy run between quality days lets the hard work pay off." : "Easy volume between quality days."], instead: null };
    if (planned && next) {
      const hardPlan = ["tempo", "interval", "hill", "race"].includes(planned.type);
      if (hardPlan && (next.type === "rest" || next.type === "easy")) next.instead = { planned: planned.name, reason: `You planned ${planned.name.toLowerCase()}, but ${next.type === "rest" ? "your recovery signals say rest" : "your recovery signals or recent hard work say easy only"}. Moving it 1–2 days keeps its benefit; doing it now mostly adds fatigue.` };
      else { next = { ...next, type: "planned", title: planned.name, details: [planned.targetDistanceKm ? `${planned.targetDistanceKm} km` : "", planned.targetPaceSecondsPerKm ? `around ${paceText(planned.targetPaceSecondsPerKm)}` : "", planned.targetHrZone ? `zone ${planned.targetHrZone}` : "", planned.description].filter(Boolean), why: [...why, "This is what you planned, and nothing in your data argues against it."] }; }
    }
  }

  // ── Where you are, in a few lines ───────────────────────────────────────
  const summary: string[] = [];
  const lastRun = runs[runs.length - 1];
  const gap = lastRun ? Math.round((Date.parse(today) - Date.parse(lastRun.run.date)) / 86400000) : null;
  if (gap !== null && gap >= 5) summary.push(`Your last run was ${gap} days ago (${lastRun.run.date}, ${lastRun.run.title}).`);
  const metric = (key: string) => keyMetrics.find((m) => m.key === key);
  const wk = metric("weeklyKm");
  if (wk?.current != null) summary.push(`You run ${wk.current.toFixed(1)} km a week over ${metric("runsPerWeek")?.current?.toFixed(1)} runs (last 28 days)${wk.previous ? `, ${wk.current >= wk.previous ? "up" : "down"} from ${wk.previous.toFixed(1)} km` : ""}.`);
  const effMetric = metric("efficiency");
  if (effMetric?.current != null && effMetric.previous != null) { const c = ((effMetric.current - effMetric.previous) / effMetric.previous) * 100; summary.push(Math.abs(c) < 2 ? "Easy-run efficiency is unchanged from the previous 4 weeks." : `Easy runs are ${Math.abs(c).toFixed(0)}% ${c > 0 ? "more" : "less"} efficient than in the previous 4 weeks (distance per heartbeat).`); }
  const model = heartRateModel(runs, metrics, end, 240, byDate);
  const time = model?.effects.find((e) => e.key === "time");
  if (model && time) {
    const months = Math.max(1, Math.round(daysBetween(model.from, model.to) / 30));
    const total = time.bpm * months;
    const controls = model.effects.filter((e) => e.key !== "time" && e.key !== "speed").map((e) => e.label.toLowerCase());
    if (time.clear) summary.push(total < 0
      ? `Aerobic fitness is improving: for the same pace${controls.length ? ` and the same ${controls.join(" and ")}` : ""}, your heart rate is about ${Math.abs(total).toFixed(0)} bpm lower than ${months} months ago (${model.runs} easy runs).`
      : `Aerobic fitness is slipping: for the same pace${controls.length ? ` and the same ${controls.join(" and ")}` : ""}, your heart rate is about ${total.toFixed(0)} bpm higher than ${months} months ago (${model.runs} easy runs).`);
    else summary.push(`No clear change in aerobic fitness over ${months} months: heart rate for the same pace${controls.length ? `, ${controls.join(" and ")}` : ""} is steady within the noise (${model.runs} easy runs).`);
    const heat = model.effects.find((e) => e.key === "temperature");
    if (heat?.clear && heat.bpm > 1) summary.push(`Heat costs you about ${heat.bpm.toFixed(1)} bpm per 5 °C at the same pace; judge warm-day runs by heart rate.`);
  }
  const vo2Now = vo2At(metrics, end), vo2Then = vo2At(metrics, shiftDate(end, -90));
  if (vo2Now !== null) summary.push(`VO2 max ${vo2Now.toFixed(1)}${vo2Then !== null ? ` (${vo2Now - vo2Then >= 0 ? "+" : ""}${(vo2Now - vo2Then).toFixed(1)} in 90 days)` : ""}.`);
  const races = raceEstimates(runs.map((r) => r.run), metrics, end);
  const tenK = races.estimates.find((e) => e.metres === 10000);
  if (tenK?.fromEffortSeconds || tenK?.fromVo2Seconds) summary.push(`Estimated 10K: ${[tenK.fromEffortSeconds ? `${Math.floor(tenK.fromEffortSeconds / 60)}:${String(Math.round(tenK.fromEffortSeconds % 60)).padStart(2, "0")} from your best recent effort` : "", tenK.fromVo2Seconds ? `${Math.floor(tenK.fromVo2Seconds / 60)}:${String(Math.round(tenK.fromVo2Seconds % 60)).padStart(2, "0")} from VO2 max` : ""].filter(Boolean).join(", ")} (Summit estimate).`);
  if (analysis.limiter) summary.push(`Weakest area against your own history: ${analysis.limiter.category.label.toLowerCase()}.`);
  if (readiness && readiness.verdict !== "unknown") summary.push(`Recovery on ${readiness.date}: ${readiness.verdict === "ready" ? "ready for a quality session" : readiness.verdict === "easy" ? "easy training only" : "rest or very easy"}.`);
  const offHabits = habits.filter((h) => h.ok === false);
  if (offHabits.length) summary.push(`Off target: ${offHabits.map((h) => h.label.toLowerCase()).join(", ")}.`);

  const activities = runs.map((r) => r.run);
  const threshold: State["threshold"] = [];
  for (let i = 12; i >= 0; i--) {
    const date = shiftDate(end, -i * 28);
    const cs = criticalSpeed(activities, shiftDate(date, -90), date);
    if (cs) threshold.push({ date, pace: cs.thresholdPace, dPrime: cs.dPrime, efforts: cs.efforts.length });
  }
  const vdotNow = currentVdot(activities, shiftDate(end, -120), end);
  const refHr = zones ? zones.floors[2] - 1 : Math.round(median(runs.filter((r) => EASY.includes(r.kind)).map((r) => r.run.avgHeartRate)) ?? 140);
  const speed = runs.length >= 8 ? aerobicSpeedSeries(runs, end, refHr) : [];
  return {
    version: STATE_VERSION, asOf: end, summary, readiness, readinessHistory, next, focus, habits, keyMetrics,
    aerobicSpeed: speed.some((p) => p.paceAtRef !== null) ? { refHr, points: speed, method: `Pace you hold at ${refHr} bpm, fitted over easy-to-steady runs in each 6-week window (at least 5 runs).` } : null,
    recovery: { response: recoveryResponse(runs, metrics), correlations: recoveryCorrelations(metrics, load), sleep28, sleepPrev28 },
    model: model ? { origin: model.origin, runs: model.runs, r2: model.r2, sigma: model.sigma, effects: model.effects, timeline: aerobicTimeline(model, runs) } : null,
    threshold,
    paces: vdotNow ? { vdot: vdotNow.value, basis: vdotNow.effort, date: vdotNow.date, zones: trainingPaces(vdotNow.value) } : null,
    drivers: model ? performanceDrivers(model, runs, metrics, new Map(load.map((d) => [d.date, d.load])), byDate) : [],
    days: Array.from({ length: 182 }, (_, i) => {
      const date = shiftDate(end, i - 181);
      const today = runs.filter((r) => r.run.date === date);
      return { date, km: round(sum(today.map((r) => r.run.distanceKm ?? 0)), 1)!, hard: today.some((r) => r.hard), verdict: byDate.has(date) ? readinessOn(date, metrics, runs, load, byDate).verdict : null };
    }),
    strain: strain
      ? buildStrainRecovery({
        activities: strain.trimps, metrics, runResiduals: residuals.map((p) => ({ date: p.date, residual: p.value })), sex: strain.sex, sexSource: strain.sexSource, maxHr: strain.maxHr,
        // The latest day with any data, never a day after today.
        asOf: [lastMetric, ...strain.trimps.map((t) => t.date)].filter((d) => d <= today).reduce((a, b) => (b > a ? b : a), lastMetric),
      })
      : null,
  };
}
