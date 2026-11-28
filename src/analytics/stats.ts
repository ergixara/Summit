/** Small, dependency-free statistics used across Summit's analytics. */
import { isMeasured } from "../lib/measurements.ts";

export type Num = number | null;
export const recorded = (values: (number | null | undefined)[]): number[] => values.filter(isMeasured);
export const sum = (values: number[]) => values.reduce((total, v) => total + v, 0);
export const avg = (values: (number | null | undefined)[]): Num => {
  const v = recorded(values);
  return v.length ? sum(v) / v.length : null;
};
export function quantile(values: (number | null | undefined)[], q: number): Num {
  const v = recorded(values).sort((a, b) => a - b);
  if (!v.length) return null;
  const position = (v.length - 1) * q;
  const low = Math.floor(position);
  return v[low] + (v[Math.min(v.length - 1, low + 1)] - v[low]) * (position - low);
}
export const median = (values: (number | null | undefined)[]) => quantile(values, 0.5);
export function stdev(values: (number | null | undefined)[]): Num {
  const v = recorded(values);
  if (v.length < 2) return null;
  const mean = sum(v) / v.length;
  return Math.sqrt(sum(v.map((x) => (x - mean) ** 2)) / (v.length - 1));
}
/** Share of `history` at or below `value`, 0–100. Null with fewer than `minimum` history points. */
export function percentileRank(value: Num, history: (number | null | undefined)[], minimum = 4): Num {
  const v = recorded(history);
  if (value === null || v.length < minimum) return null;
  const below = v.filter((x) => x < value).length, equal = v.filter((x) => x === value).length;
  return ((below + equal / 2) / v.length) * 100;
}
export const pctChange = (current: Num, previous: Num): Num =>
  current !== null && previous !== null && previous !== 0 ? ((current - previous) / Math.abs(previous)) * 100 : null;
export const round = (value: Num, digits = 0): Num => (value === null ? null : Number(value.toFixed(digits)));
export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export interface Fit {
  slope: number;
  intercept: number;
  /** Coefficient of determination, 0–1. */
  r2: number;
  n: number;
}
/** Ordinary least squares. Null with fewer than three points or no spread in x. */
export function regression(points: { x: number; y: number }[]): Fit | null {
  const n = points.length;
  if (n < 3) return null;
  const meanX = sum(points.map((p) => p.x)) / n, meanY = sum(points.map((p) => p.y)) / n;
  const sxx = sum(points.map((p) => (p.x - meanX) ** 2));
  if (sxx === 0) return null;
  const slope = sum(points.map((p) => (p.x - meanX) * (p.y - meanY))) / sxx;
  const intercept = meanY - slope * meanX;
  const total = sum(points.map((p) => (p.y - meanY) ** 2));
  const residual = sum(points.map((p) => (p.y - (slope * p.x + intercept)) ** 2));
  return { slope, intercept, r2: total === 0 ? 0 : 1 - residual / total, n };
}
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000);

/** Least-squares change per 30 days of a dated series. */
export function trendPer30Days(points: { date: string; value: Num }[]): { change: number; r2: number; n: number } | null {
  const measured = points.filter((p): p is { date: string; value: number } => p.value !== null);
  if (measured.length < 3) return null;
  const origin = measured[0].date;
  const fit = regression(measured.map((p) => ({ x: daysBetween(origin, p.date), y: p.value })));
  return fit ? { change: fit.slope * 30, r2: fit.r2, n: fit.n } : null;
}

export type Confidence = "high" | "medium" | "low";
/** Confidence from how many observations back a statement. */
export const confidenceFor = (n: number, medium = 4, high = 10): Confidence => (n >= high ? "high" : n >= medium ? "medium" : "low");

export interface Fit2 {
  intercept: number;
  b1: number;
  b2: number;
  /** Standard error of b2, for judging whether its effect is distinguishable from zero. */
  se2: number;
  r2: number;
  n: number;
}
/** Ordinary least squares with two predictors: y = intercept + b1·x1 + b2·x2. Null if under-determined. */
export function regression2(points: { x1: number; x2: number; y: number }[]): Fit2 | null {
  const n = points.length;
  if (n < 5) return null;
  const m1 = sum(points.map((p) => p.x1)) / n, m2 = sum(points.map((p) => p.x2)) / n, my = sum(points.map((p) => p.y)) / n;
  let s11 = 0, s22 = 0, s12 = 0, s1y = 0, s2y = 0, syy = 0;
  for (const p of points) {
    const a = p.x1 - m1, b = p.x2 - m2, c = p.y - my;
    s11 += a * a; s22 += b * b; s12 += a * b; s1y += a * c; s2y += b * c; syy += c * c;
  }
  const det = s11 * s22 - s12 * s12;
  if (Math.abs(det) < 1e-12) return null;
  const b1 = (s22 * s1y - s12 * s2y) / det, b2 = (s11 * s2y - s12 * s1y) / det;
  const intercept = my - b1 * m1 - b2 * m2;
  const sse = sum(points.map((p) => (p.y - (intercept + b1 * p.x1 + b2 * p.x2)) ** 2));
  const variance = sse / (n - 3);
  return { intercept, b1, b2, se2: Math.sqrt((variance * s11) / det), r2: syy ? 1 - sse / syy : 0, n };
}
