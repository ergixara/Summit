import { trendPer30Days } from "../analytics/stats.ts";

export interface TrendVerdict {
  tone: "good" | "bad" | "neutral";
  label: "Improving" | "Worsening" | "Inconclusive" | "Not enough data" | "Stable";
  text: string;
}
/** Judges a series: a trend counts only with 5+ points and r² ≥ 0.1, and only beyond a minimum change per month. */
export function judgeTrend(points: { date: string; value: number | null }[], better: "higher" | "lower" | null, format: (change: number) => string, minChange = 0): TrendVerdict {
  const t = trendPer30Days(points);
  if (!t || t.n < 5) return { tone: "neutral", label: "Not enough data", text: `Only ${t?.n ?? points.filter((p) => p.value !== null).length} points in this window.` };
  if (t.r2 < 0.1 || Math.abs(t.change) < minChange) return { tone: "neutral", label: t.r2 < 0.1 ? "Inconclusive" : "Stable", text: `${t.r2 < 0.1 ? "No clear direction" : "Essentially flat"} across ${t.n} points (${format(t.change)} per month, r² ${t.r2.toFixed(2)}).` };
  const up = t.change > 0;
  if (better === null) return { tone: "neutral", label: "Stable", text: `${up ? "Rising" : "Falling"} ${format(Math.abs(t.change))} per month across ${t.n} points; neither direction is better in itself.` };
  const good = up === (better === "higher");
  return { tone: good ? "good" : "bad", label: good ? "Improving" : "Worsening", text: `${up ? "+" : "−"}${format(Math.abs(t.change))} per month across ${t.n} points (r² ${t.r2.toFixed(2)}).` };
}

