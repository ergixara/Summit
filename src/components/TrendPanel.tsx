import type { ReactNode } from "react";
import type { TrendVerdict } from "../lib/trend";
import { Chart, type ChartSeries } from "./Chart";

/**
 * A chart with its explanation: what is measured, why it matters, what the trend
 * shows (judged, not eyeballed) and what to do about it.
 */
export function TrendPanel({ title, what, why, series, verdict, action, yFormat, invertY, height = 180, zoomable = true, onSelect }: {
  title: string;
  what: string;
  why: string;
  series: ChartSeries[];
  verdict: TrendVerdict;
  action: ReactNode;
  yFormat?: (v: number) => string;
  invertY?: boolean;
  height?: number;
  zoomable?: boolean;
  onSelect?: (id: string) => void;
}) {
  return (
    <section className="sec trend-panel">
      <header>
        <h2>{title}</h2>
        <span className={`pill ${verdict.tone === "good" ? "pill-good" : verdict.tone === "bad" ? "pill-bad" : ""}`}>{verdict.label}</span>
      </header>
      <p className="note">{what}</p>
      <Chart label={title} series={series} height={height} yFormat={yFormat} invertY={invertY} zoomable={zoomable} onSelect={onSelect} />
      <dl className="explain-list">
        <div><dt>Why it matters</dt><dd>{why}</dd></div>
        <div><dt>Your trend</dt><dd>{verdict.text}</dd></div>
        <div><dt>What to do</dt><dd>{action}</dd></div>
      </dl>
    </section>
  );
}
