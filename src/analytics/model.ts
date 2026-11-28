/**
 * Personal physiology models fitted on your own runs. These are the core of
 * Summit's analysis: they separate the effect of fitness from the effect of
 * speed, heat, hills and recovery, so that runs done in different conditions
 * can be compared fairly. All Summit calculations; every coefficient is reported
 * with its uncertainty and only interpreted when it is statistically clear.
 */
import type { Activity, DailyMetric } from "../data/types.ts";
import { shiftDate } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import { signalsFor } from "./recovery.ts";
import { bestEfforts, timeForVdot, vdot, type ClassifiedRun } from "./running.ts";
import { avg, daysBetween, median, round, sum, type Num } from "./stats.ts";

// ── General least squares ───────────────────────────────────────────────

export interface Ols {
  /** Intercept first, then one coefficient per predictor. */
  beta: number[];
  /** Standard errors, same order. */
  se: number[];
  r2: number;
  n: number;
  /** Residual standard deviation. */
  sigma: number;
  predict: (x: number[]) => number;
}
/** Ordinary least squares with an intercept. Null when the design is singular or there are too few rows. */
export function ols(rows: { x: number[]; y: number }[]): Ols | null {
  const k = (rows[0]?.x.length ?? 0) + 1;
  const n = rows.length;
  if (n < k + 3) return null;
  // Normal equations on centred predictors, which keeps them well conditioned.
  const means = Array.from({ length: k - 1 }, (_, j) => sum(rows.map((r) => r.x[j])) / n);
  const my = sum(rows.map((r) => r.y)) / n;
  const p = k - 1;
  const xtx = Array.from({ length: p }, () => new Array(p).fill(0));
  const xty = new Array(p).fill(0);
  let syy = 0;
  for (const r of rows) {
    const c = r.x.map((v, j) => v - means[j]);
    const cy = r.y - my;
    syy += cy * cy;
    for (let i = 0; i < p; i++) {
      xty[i] += c[i] * cy;
      for (let j = 0; j < p; j++) xtx[i][j] += c[i] * c[j];
    }
  }
  const inverse = invert(xtx);
  if (!inverse) return null;
  const slopes = inverse.map((row) => sum(row.map((v, j) => v * xty[j])));
  const intercept = my - sum(slopes.map((b, j) => b * means[j]));
  const predict = (x: number[]) => intercept + sum(slopes.map((b, j) => b * x[j]));
  const sse = sum(rows.map((r) => (r.y - predict(r.x)) ** 2));
  const variance = sse / (n - k);
  const seSlopes = slopes.map((_, i) => Math.sqrt(Math.max(0, variance * inverse[i][i])));
  // Intercept uncertainty: variance of the mean plus the slopes' contribution at the predictor means.
  let quad = 0;
  for (let i = 0; i < p; i++) for (let j = 0; j < p; j++) quad += means[i] * means[j] * inverse[i][j];
  const seIntercept = Math.sqrt(Math.max(0, variance / n + variance * quad));
  return { beta: [intercept, ...slopes], se: [seIntercept, ...seSlopes], r2: syy ? 1 - sse / syy : 0, n, sigma: Math.sqrt(variance), predict };
}
/** Gauss–Jordan inverse with partial pivoting. Null if singular. */
function invert(matrix: number[][]): number[][] | null {
  const n = matrix.length;
  const a = matrix.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < 1e-10) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const div = a[col][col];
    for (let j = 0; j < 2 * n; j++) a[col][j] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col];
      if (f) for (let j = 0; j < 2 * n; j++) a[r][j] -= f * a[col][j];
    }
  }
  return a.map((row) => row.slice(n));
}

// ── Heart-rate model ────────────────────────────────────────────────────

export interface Effect {
  key: "speed" | "temperature" | "climb" | "time" | "hrv";
  label: string;
  /** Change in average heart rate per `unit`. */
  bpm: number;
  unit: string;
  /** Coefficient divided by its standard error; |t| ≥ 2 is treated as clear. */
  t: number;
  clear: boolean;
  meaning: string;
}
export interface HeartRateModel {
  runs: number;
  r2: number;
  /** Typical error of a prediction, bpm. */
  sigma: number;
  from: string;
  to: string;
  effects: Effect[];
  /** Predictors used, for prediction. */
  uses: Effect["key"][];
  origin: string;
  means: { tempC: number; climb: number };
  /** Average heart rate predicted for a run's speed, temperature and climb, on a given date. */
  predict: (run: Activity, date?: string, hrvZ?: number | null) => number | null;
}

const EASY = ["easy", "steady", "long", "recovery"];
const tempOf = (a: Activity): Num => a.avgTempC ?? (isMeasured(a.minTempC) && isMeasured(a.maxTempC) ? (a.minTempC + a.maxTempC) / 2 : null);
const climbOf = (a: Activity): Num => (isMeasured(a.elevationGainMeters) && a.distanceKm ? a.elevationGainMeters / a.distanceKm : null);
const speedOf = (a: Activity): Num => (a.distanceKm && a.durationSeconds ? (a.distanceKm * 3600) / (isMeasured(a.movingSeconds) && a.movingSeconds > 0 ? a.movingSeconds : a.durationSeconds) : null);

/**
 * Average heart rate of easy-to-steady runs (15 min or more) explained by speed,
 * temperature, climb per km, date and, when recorded, that morning's HRV against
 * baseline. Fitted on the previous `days` days. A predictor is included only when
 * enough runs have it and it varies. The date coefficient is the change in heart
 * rate for the same speed, heat and hills: the cleanest available fitness trend.
 */
export function heartRateModel(runs: ClassifiedRun[], metrics: DailyMetric[], end: string, days = 240, byDate = new Map(metrics.map((m) => [m.date, m]))): HeartRateModel | null {
  const from = shiftDate(end, -days);
  const sample = runs.filter((r) => r.run.date > from && r.run.date <= end && EASY.includes(r.kind) && isMeasured(r.run.avgHeartRate) && (r.run.durationSeconds ?? 0) >= 900 && speedOf(r.run) !== null);
  if (sample.length < 10) return null;
  const hrvZ = new Map<string, number | null>();
  for (const r of sample) hrvZ.set(r.run.date, signalsFor(r.run.date, byDate).find((s) => s.key === "hrv")?.z ?? null);
  const coverage = (f: (r: ClassifiedRun) => Num) => sample.filter((r) => f(r) !== null).length / sample.length;
  const spread = (f: (r: ClassifiedRun) => Num) => { const v = sample.map(f).filter(isMeasured); return v.length ? Math.max(...v) - Math.min(...v) : 0; };
  const uses: Effect["key"][] = ["speed", "time"];
  if (coverage((r) => tempOf(r.run)) >= 0.8 && spread((r) => tempOf(r.run)) >= 6) uses.push("temperature");
  if (coverage((r) => climbOf(r.run)) >= 0.8 && spread((r) => climbOf(r.run)) >= 4) uses.push("climb");
  if (coverage((r) => hrvZ.get(r.run.date) ?? null) >= 0.7 && sample.length >= 20) uses.push("hrv");
  const temps = sample.map((r) => tempOf(r.run)).filter(isMeasured), climbs = sample.map((r) => climbOf(r.run)).filter(isMeasured);
  const means = { tempC: avg(temps) ?? 15, climb: avg(climbs) ?? 0 };
  const features = (a: Activity, date: string, z: number | null | undefined): number[] | null => {
    const v: number[] = [];
    for (const key of uses) {
      const value = key === "speed" ? speedOf(a) : key === "time" ? daysBetween(from, date) / 30 : key === "temperature" ? tempOf(a) ?? means.tempC : key === "climb" ? climbOf(a) ?? means.climb : z ?? 0;
      if (value === null) return null;
      v.push(value);
    }
    return v;
  };
  // Rows with a missing optional predictor use that predictor's average (it then explains nothing for them).
  const rows = sample.map((r) => ({ x: features(r.run, r.run.date, hrvZ.get(r.run.date)), y: r.run.avgHeartRate! })).filter((r): r is { x: number[]; y: number } => r.x !== null);
  const fit = ols(rows);
  if (!fit || fit.beta[1] <= 0) return null;
  const describe: Record<Effect["key"], { label: string; unit: string; scale: number; meaning: (b: number) => string }> = {
    speed: { label: "Speed", unit: "per +1 km/h", scale: 1, meaning: (b) => `Each extra km/h costs about ${b.toFixed(1)} bpm.` },
    time: { label: "Fitness over time", unit: "per month", scale: 1, meaning: (b) => (b < 0 ? `For the same speed, heat and hills your heart rate falls about ${Math.abs(b).toFixed(1)} bpm a month: aerobic fitness is improving.` : `For the same speed, heat and hills your heart rate rises about ${b.toFixed(1)} bpm a month: aerobic fitness is slipping.`) },
    temperature: { label: "Heat", unit: "per +5 °C", scale: 5, meaning: (b) => (b > 0 ? `Every 5 °C warmer adds about ${b.toFixed(1)} bpm at the same pace. On hot days, run easy runs by heart rate, not pace.` : "Heat does not measurably raise your heart rate.") },
    climb: { label: "Hills", unit: "per +10 m climb/km", scale: 10, meaning: (b) => `Each extra 10 m of climb per km adds about ${b.toFixed(1)} bpm.` },
    hrv: { label: "Morning HRV", unit: "per +1 SD above baseline", scale: 1, meaning: (b) => (b < 0 ? `On mornings when HRV is 1 SD above your baseline, your heart rate runs ${Math.abs(b).toFixed(1)} bpm lower: recovery shows up directly in your runs.` : "Morning HRV does not measurably change your running heart rate.") },
  };
  const effects: Effect[] = uses.map((key, i) => {
    const d = describe[key];
    const b = fit.beta[i + 1] * d.scale, t = fit.se[i + 1] ? fit.beta[i + 1] / fit.se[i + 1] : 0;
    const clear = Math.abs(t) >= 2;
    // An estimate that is within its own noise is reported as such, never as a finding.
    return { key, label: d.label, bpm: round(b, 2)!, unit: d.unit, t: round(t, 1)!, clear, meaning: clear ? d.meaning(b) : `No clear effect yet: the estimate (${b > 0 ? "+" : ""}${b.toFixed(1)} bpm ${d.unit}) is within the noise of ${fit.n} runs.` };
  });
  return {
    runs: fit.n, r2: round(fit.r2, 2)!, sigma: round(fit.sigma, 1)!, from: sample[0].run.date, to: sample[sample.length - 1].run.date, effects, uses, means,
    origin: `Fitted on ${fit.n} easy-to-steady runs of 15 minutes or more between ${sample[0].run.date} and ${sample[sample.length - 1].run.date}: average heart rate explained by ${uses.map((u) => describe[u].label.toLowerCase()).join(", ")} (R² ${fit.r2.toFixed(2)}, typical error ±${fit.sigma.toFixed(1)} bpm).`,
    predict: (run, date = run.date, z) => { const x = features(run, date, z ?? 0); return x ? fit.predict(x) : null; },
  };
}

/**
 * Fitness timeline: the heart rate the model expects for a fixed reference run
 * (your median easy speed, at average heat and hills) on each date. Lower is fitter.
 * Values are only shown inside the fitted period.
 */
export function aerobicTimeline(model: HeartRateModel, runs: ClassifiedRun[], step = 14) {
  const easy = runs.filter((r) => EASY.includes(r.kind) && r.run.date >= model.from && r.run.date <= model.to);
  const speed = median(easy.map((r) => speedOf(r.run))) ?? 9;
  const reference = { distanceKm: speed, durationSeconds: 3600, avgTempC: model.means.tempC, elevationGainMeters: model.means.climb * speed } as Activity;
  const points: { date: string; hr: number }[] = [];
  for (let d = model.from; d <= model.to; d = shiftDate(d, step)) points.push({ date: d, hr: round(model.predict(reference, d, 0) ?? 0, 1)! });
  return { speedKmh: round(speed, 1)!, points };
}

// ── Critical speed and training paces ───────────────────────────────────

export interface CriticalSpeed {
  /** Pace you can sustain for roughly 30–60 minutes, seconds per km. */
  thresholdPace: number;
  /** Distance you can run faster than critical speed before tiring, metres. */
  dPrime: number;
  efforts: { metres: number; seconds: number; date: string }[];
  r2: number;
}
/**
 * Critical speed from your best efforts of 2–40 minutes in a window: a linear
 * fit of distance on time (distance = CS·t + D′, Monod & Scherrer; Jones & Vanhatalo).
 * Needs at least three different distances.
 */
export function criticalSpeed(activities: Activity[], from: string, to: string): CriticalSpeed | null {
  const efforts = [...bestEfforts(activities, from, to).values()].filter((e) => e.seconds >= 120 && e.seconds <= 2400);
  if (efforts.length < 3) return null;
  const n = efforts.length;
  const mt = sum(efforts.map((e) => e.seconds)) / n, md = sum(efforts.map((e) => e.metres)) / n;
  const sxx = sum(efforts.map((e) => (e.seconds - mt) ** 2));
  if (!sxx) return null;
  const cs = sum(efforts.map((e) => (e.seconds - mt) * (e.metres - md))) / sxx;
  const dPrime = md - cs * mt;
  const syy = sum(efforts.map((e) => (e.metres - md) ** 2));
  const sse = sum(efforts.map((e) => (e.metres - (cs * e.seconds + dPrime)) ** 2));
  if (cs <= 1.5 || dPrime < 0) return null;
  return { thresholdPace: round(1000 / cs, 0)!, dPrime: Math.round(dPrime), efforts: efforts.map((e) => ({ metres: e.metres, seconds: Math.round(e.seconds), date: e.date })), r2: round(syy ? 1 - sse / syy : 0, 3)! };
}

export interface TrainingPace {
  zone: string;
  purpose: string;
  /** Seconds per km: slower and faster ends. */
  slow: number;
  fast: number;
}
/** Velocity (m/min) at which running costs `vo2` ml/kg/min (Daniels & Gilbert oxygen-cost equation). */
const velocityAt = (vo2: number) => (-0.182258 + Math.sqrt(0.182258 ** 2 + 4 * 0.000104 * (vo2 + 4.6))) / (2 * 0.000104);
/**
 * Training paces from your current performance index (VDOT) using Daniels'
 * intensity bands as fractions of VO2max: easy 59–74%, marathon 75–84%,
 * threshold 83–88%, interval 95–100%, repetition 105–110%.
 */
export function trainingPaces(index: number): TrainingPace[] {
  const pace = (fraction: number) => Math.round(60000 / velocityAt(index * fraction));
  return [
    { zone: "Easy", purpose: "Aerobic base, most of your running", slow: pace(0.59), fast: pace(0.74) },
    { zone: "Marathon", purpose: "Long steady efforts", slow: pace(0.75), fast: pace(0.84) },
    { zone: "Threshold", purpose: "Tempo runs, 20–40 min", slow: pace(0.83), fast: pace(0.88) },
    { zone: "Interval", purpose: "3–5 min repeats", slow: pace(0.95), fast: pace(1.0) },
    { zone: "Repetition", purpose: "200–400 m, speed and form", slow: pace(1.05), fast: pace(1.1) },
  ];
}
/** Your strongest performance index (VDOT) from best efforts of a mile or longer in a window. */
export function currentVdot(activities: Activity[], from: string, to: string): { value: number; effort: string; date: string } | null {
  let best: { value: number; effort: string; date: string } | null = null;
  for (const e of bestEfforts(activities, from, to).values()) {
    if (e.metres < 1609) continue;
    const v = vdot(e.metres, e.seconds);
    if (!best || v > best.value) best = { value: round(v, 1)!, effort: `${e.metres >= 1609 && e.metres < 2000 ? "1 mile" : `${e.metres / 1000} km`} in ${Math.floor(e.seconds / 60)}:${String(Math.round(e.seconds % 60)).padStart(2, "0")}`, date: e.date };
  }
  return best;
}
export { timeForVdot };

// ── What predicts your good and bad runs ────────────────────────────────

export interface Driver {
  label: string;
  /** Correlation with how much lower than predicted your heart rate was (positive = better runs). */
  r: number;
  n: number;
  meaning: string;
}
function pearson(pairs: [number, number][]): number | null {
  if (pairs.length < 3) return null;
  const mx = sum(pairs.map((p) => p[0])) / pairs.length, my = sum(pairs.map((p) => p[1])) / pairs.length;
  const sxy = sum(pairs.map(([x, y]) => (x - mx) * (y - my))), sx = Math.sqrt(sum(pairs.map(([x]) => (x - mx) ** 2))), sy = Math.sqrt(sum(pairs.map(([, y]) => (y - my) ** 2)));
  return sx && sy ? sxy / (sx * sy) : null;
}
/**
 * Which conditions go with your better runs. "Run quality" is how much lower your
 * heart rate was than the model predicts for that run (speed, heat, hills, date).
 * Reported only with 15 or more runs and |r| ≥ 0.25.
 */
export function performanceDrivers(model: HeartRateModel, runs: ClassifiedRun[], metrics: DailyMetric[], loadByDate: Map<string, number>, byDate = new Map(metrics.map((m) => [m.date, m]))): Driver[] {
  const quality = runs.filter((r) => EASY.includes(r.kind) && r.run.date >= model.from && r.run.date <= model.to && isMeasured(r.run.avgHeartRate)).map((r) => {
    const p = model.predict(r.run);
    return p === null ? null : { r, q: p - r.run.avgHeartRate! };
  }).filter((x): x is { r: ClassifiedRun; q: number } => x !== null);
  const candidates: { label: string; value: (r: ClassifiedRun) => Num; meaning: (r: number) => string }[] = [
    { label: "Sleep the night before", value: (r) => byDate.get(r.run.date)?.sleep.durationHours ?? null, meaning: (r) => (r > 0 ? "Longer sleep the night before goes with better runs." : "Longer sleep goes with worse runs, an unusual pattern.") },
    { label: "Sleep score", value: (r) => byDate.get(r.run.date)?.sleep.score ?? null, meaning: (r) => (r > 0 ? "Better-rated sleep goes with better runs." : "Higher sleep scores go with worse runs.") },
    { label: "Morning HRV vs baseline", value: (r) => signalsFor(r.run.date, byDate).find((s) => s.key === "hrv")?.z ?? null, meaning: (r) => (r > 0 ? "Higher-than-usual morning HRV goes with better runs." : "Higher morning HRV goes with worse runs.") },
    { label: "Body Battery peak", value: (r) => byDate.get(r.run.date)?.bodyBattery.max ?? null, meaning: (r) => (r > 0 ? "Starting the day with more Body Battery goes with better runs." : "More Body Battery goes with worse runs.") },
    { label: "Training load, previous 3 days", value: (r) => sum([1, 2, 3].map((d) => loadByDate.get(shiftDate(r.run.date, -d)) ?? 0)), meaning: (r) => (r < 0 ? "Heavier previous days go with worse runs: residual fatigue." : "Heavier previous days go with better runs.") },
    { label: "Days since the previous run", value: (r) => { const prior = runs.filter((x) => x.run.date < r.run.date).pop(); return prior ? daysBetween(prior.run.date, r.run.date) : null; }, meaning: (r) => (r > 0 ? "More rest between runs goes with better runs." : "Longer gaps between runs go with worse runs: fitness fades between runs.") },
    { label: "Hour of the day", value: (r) => (r.run.startTimeLocal ? Number(r.run.startTimeLocal.slice(11, 13)) : null), meaning: (r) => (r > 0 ? "Later runs tend to be better than early ones." : "Earlier runs tend to be better than later ones.") },
  ];
  return candidates.map((c) => {
    const pairs = quality.map(({ r, q }) => [c.value(r), q] as [Num, number]).filter((p): p is [number, number] => isMeasured(p[0]));
    const r = pearson(pairs);
    return r === null ? null : { label: c.label, r: round(r, 2)!, n: pairs.length, meaning: c.meaning(r) };
  }).filter((d): d is Driver => d !== null && d.n >= 15 && Math.abs(d.r) >= 0.25).sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
}
