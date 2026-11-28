import { useEffect, useMemo, useRef, useState } from "react";
import { regression } from "../analytics/stats";
import { isMeasured } from "../lib/measurements";

export interface ChartPoint {
  /** ISO date (YYYY-MM-DD) or a number. */
  x: string | number;
  y: number | null;
  /** When set, the point is clickable and `onSelect` receives this id. */
  id?: string;
  /** Extra tooltip line, e.g. an activity title. */
  note?: string;
}
export interface ChartSeries {
  name: string;
  points: ChartPoint[];
  type?: "line" | "bar" | "scatter" | "area";
  color?: string;
  /** Plot against a second, right-hand scale. */
  axis?: "left" | "right";
  /** Draw a least-squares trend line. */
  trend?: boolean;
  dashed?: boolean;
}
interface Props {
  series: ChartSeries[];
  /** Accessible description. */
  label: string;
  height?: number;
  yFormat?: (value: number) => string;
  y2Format?: (value: number) => string;
  xFormat?: (value: number) => string;
  /** Lower values at the top (pace). */
  invertY?: boolean;
  /** Start the left scale at zero (always on for bars). */
  zero?: boolean;
  /** Shaded horizontal ranges on the left scale, e.g. a baseline. */
  bands?: { from: number; to: number; label?: string }[];
  onSelect?: (id: string) => void;
  /** Drag across the chart to zoom into a range. */
  zoomable?: boolean;
  emptyText?: string;
}

const PALETTE = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "var(--series-5)"];
const toX = (x: string | number) => (typeof x === "number" ? x : Date.parse(x.length === 10 ? x + "T00:00:00Z" : x));
const dateLabel = (ms: number, withYear: boolean) =>
  new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(withYear ? { year: "2-digit" } : {}), timeZone: "UTC" });
const compact = (value: number) => (Math.abs(value) >= 1000 ? value.toLocaleString(undefined, { maximumFractionDigits: 0 }) : Number(value.toFixed(Math.abs(value) < 10 ? 2 : 1)).toString());

/** Round tick values covering [min, max]. */
function ticks(min: number, max: number, count = 4): number[] {
  if (min === max) return [min];
  const raw = (max - min) / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
  const result: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) result.push(Number(v.toPrecision(12)));
  return result;
}
function domain(values: number[], zero: boolean): [number, number] {
  let min = Math.min(...values), max = Math.max(...values);
  if (zero) min = Math.min(0, min);
  if (zero && min === 0 && max === 0) return [0, 1];
  if (min === max) {
    min -= Math.abs(min) * 0.05 || 1;
    max += Math.abs(max) * 0.05 || 1;
  }
  const pad = (max - min) * 0.08;
  return [zero && min >= 0 ? 0 : min - pad, max + pad];
}

/** Summit's chart: lines, bars, areas and scatter on shared axes, with a hover tooltip, optional drag-to-zoom and click-through. */
export function Chart({ series, label, height = 220, yFormat = compact, y2Format = compact, xFormat, invertY, zero, bands, onSelect, zoomable, emptyText }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const [zoom, setZoom] = useState<[number, number] | null>(null);
  const dated = series.some((s) => s.points.some((p) => typeof p.x === "string"));

  const prepared = useMemo(
    () => series.map((s, index) => ({ ...s, color: s.color ?? PALETTE[index % PALETTE.length], type: s.type ?? "line", data: s.points.map((p) => ({ ...p, px: toX(p.x) })).filter((p) => Number.isFinite(p.px)).sort((a, b) => a.px - b.px) })),
    [series],
  );
  const hasData = prepared.some((s) => s.data.some((p) => isMeasured(p.y)));
  useEffect(() => {
    if (!container.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(260, entry.contentRect.width)));
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [hasData]);
  if (!hasData) return <p className="empty-view">{emptyText ?? "No measurements in this period."}</p>;

  const allX = prepared.flatMap((s) => s.data.filter((p) => isMeasured(p.y)).map((p) => p.px));
  const fullX: [number, number] = [Math.min(...allX), Math.max(...allX)];
  const [x0, x1] = zoom ?? fullX;
  const visible = prepared.map((s) => ({ ...s, data: s.data.filter((p) => p.px >= x0 && p.px <= x1) }));
  const hasBars = visible.some((s) => s.type === "bar");
  const right = visible.some((s) => s.axis === "right");
  const valuesOf = (axis: "left" | "right") => visible.filter((s) => (s.axis ?? "left") === axis).flatMap((s) => s.data.map((p) => p.y).filter(isMeasured));
  const leftValues = [...valuesOf("left"), ...(bands ?? []).flatMap((b) => [b.from, b.to])];
  const [yMin, yMax] = leftValues.length ? domain(leftValues, !!zero || hasBars) : [0, 1];
  const rightValues = valuesOf("right");
  const [rMin, rMax] = rightValues.length ? domain(rightValues, false) : [0, 1];

  const margin = { top: 12, right: right ? 48 : 12, bottom: 26, left: 50 };
  const plotW = width - margin.left - margin.right, plotH = height - margin.top - margin.bottom;
  const distinct = [...new Set(visible.flatMap((s) => s.data.map((p) => p.px)))].sort((a, b) => a - b);
  let gap = Infinity;
  for (let i = 1; i < distinct.length; i++) gap = Math.min(gap, distinct[i] - distinct[i - 1]);
  // Bars need half a slot of room at each edge.
  const edge = hasBars && Number.isFinite(gap) ? gap / 2 : 0;
  const span = x1 - x0 + 2 * edge || 1;
  const sx = (px: number) => margin.left + ((px - x0 + edge) / span) * plotW;
  const scale = (min: number, max: number) => (v: number) => margin.top + (invertY ? (v - min) / (max - min) : 1 - (v - min) / (max - min)) * plotH;
  const sy = scale(yMin, yMax), sy2 = (v: number) => margin.top + (1 - (v - rMin) / (rMax - rMin)) * plotH;
  const barSeries = visible.filter((s) => s.type === "bar");
  const slot = Number.isFinite(gap) ? (gap / span) * plotW : plotW * 0.4;
  const barWidth = Math.max(1.5, Math.min(38, (slot * 0.72) / Math.max(1, barSeries.length)));
  const fx = xFormat ?? ((v: number) => (dated ? dateLabel(v, x1 - x0 > 300 * 86400000) : compact(v)));
  const tickCount = Math.min(6, Math.max(2, Math.floor(plotW / 110)));
  const xTicks = dated ? Array.from({ length: tickCount }, (_, i) => x0 + ((x1 - x0) * i) / (tickCount - 1)) : ticks(x0, x1, tickCount);

  const nearest = (clientX: number): number | null => {
    const box = container.current?.querySelector("svg")?.getBoundingClientRect();
    if (!box || !distinct.length) return null;
    const px = x0 - edge + ((clientX - box.left - margin.left) / plotW) * span;
    return distinct.reduce((best, x) => (Math.abs(x - px) < Math.abs(best - px) ? x : best));
  };
  const pixel = (clientX: number) => clientX - (container.current?.querySelector("svg")?.getBoundingClientRect().left ?? 0);
  const hovered = hover === null ? [] : visible.flatMap((s) => s.data.filter((p) => p.px === hover && isMeasured(p.y)).map((p) => ({ series: s, point: p })));
  const clickable = hovered.find((h) => h.point.id);

  return (
    <div ref={container} className="chart">
      {(prepared.length > 1 || zoom) && (
        <div className="chart-legend">
          {prepared.length > 1 && prepared.map((s) => (
            <span key={s.name}>
              <span className="legend-dot" style={{ backgroundColor: s.color }} />
              {s.name}
              {s.axis === "right" && " (right scale)"}
            </span>
          ))}
          {zoom && (
            <button className="chart-reset" onClick={() => setZoom(null)}>
              Reset zoom
            </button>
          )}
        </div>
      )}
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${width} ${height}`}
        className={`trend-chart ${zoomable ? "chart-zoomable" : ""} ${clickable && onSelect ? "chart-clickable" : ""}`}
        onPointerMove={(e) => {
          setHover(nearest(e.clientX));
          if (drag) setDrag({ ...drag, to: pixel(e.clientX) });
        }}
        onPointerLeave={() => {
          setHover(null);
          setDrag(null);
        }}
        onPointerDown={(e) => zoomable && setDrag({ from: pixel(e.clientX), to: pixel(e.clientX) })}
        onPointerUp={() => {
          if (drag && Math.abs(drag.to - drag.from) > 10) {
            const value = (p: number) => x0 - edge + ((Math.min(Math.max(p, margin.left), margin.left + plotW) - margin.left) / plotW) * span;
            const range = [value(Math.min(drag.from, drag.to)), value(Math.max(drag.from, drag.to))] as [number, number];
            if (distinct.filter((x) => x >= range[0] && x <= range[1]).length >= 2) setZoom(range);
          } else if (clickable?.point.id && onSelect) onSelect(clickable.point.id);
          setDrag(null);
        }}
      >
        {bands?.map((band, i) => (
          <g key={i}>
            <rect x={margin.left} width={plotW} y={Math.min(sy(band.from), sy(band.to))} height={Math.abs(sy(band.to) - sy(band.from))} fill="var(--chart-track)" opacity="0.6" />
            {band.label && (
              <text x={margin.left + plotW - 4} y={Math.min(sy(band.from), sy(band.to)) + 11} textAnchor="end" className="chart-text">
                {band.label}
              </text>
            )}
          </g>
        ))}
        {ticks(yMin, yMax).map((tick) => (
          <g key={tick}>
            <line x1={margin.left} x2={margin.left + plotW} y1={sy(tick)} y2={sy(tick)} stroke="var(--chart-grid)" strokeDasharray="2 5" />
            <text x={margin.left - 8} y={sy(tick) + 4} textAnchor="end" className="chart-text">
              {yFormat(tick)}
            </text>
          </g>
        ))}
        {right && ticks(rMin, rMax).map((tick) => (
          <text key={tick} x={margin.left + plotW + 8} y={sy2(tick) + 4} className="chart-text">
            {y2Format(tick)}
          </text>
        ))}
        {xTicks.map((tick, i) => (
          <text key={i} x={sx(tick)} y={height - 6} textAnchor={i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"} className="chart-text">
            {fx(tick)}
          </text>
        ))}
        {visible.map((s) => {
          const y = s.axis === "right" ? sy2 : sy;
          const points = s.data.filter((p) => isMeasured(p.y)) as ((typeof s.data)[number] & { y: number })[];
          if (s.type === "bar") {
            const index = barSeries.indexOf(s);
            const base = y(Math.max(0, s.axis === "right" ? rMin : yMin));
            return (
              <g key={s.name}>
                {points.map((p) => (
                  <rect key={p.px} x={sx(p.px) - (barWidth * barSeries.length) / 2 + index * barWidth} width={Math.max(1, barWidth - 1)} y={Math.min(y(p.y), base)} height={Math.abs(base - y(p.y))} rx={Math.min(4, barWidth / 3)} fill={s.color} opacity={hover === null || hover === p.px ? 1 : 0.55} />
                ))}
              </g>
            );
          }
          // Lines break at missing values instead of bridging them.
          const path = s.data.map((p, i) => (isMeasured(p.y) ? `${i === 0 || !isMeasured(s.data[i - 1].y) ? "M" : "L"}${sx(p.px).toFixed(1)},${y(p.y).toFixed(1)}` : "")).join(" ");
          const fit = s.trend ? regression(points.map((p) => ({ x: p.px, y: p.y }))) : null;
          const first = points[0], last = points[points.length - 1];
          return (
            <g key={s.name}>
              {s.type === "area" && first && <path d={`${path} L${sx(last.px)},${margin.top + plotH} L${sx(first.px)},${margin.top + plotH} Z`} fill={s.color} opacity="0.1" />}
              {s.type !== "scatter" && <path d={path} fill="none" stroke={s.color} strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.dashed ? "5 4" : undefined} />}
              {(s.type === "scatter" || points.length <= 45) && points.map((p) => <circle key={`${p.px}-${p.id ?? ""}`} cx={sx(p.px)} cy={y(p.y)} r={s.type === "scatter" ? 3.2 : 2.2} fill={s.color} opacity={s.type === "scatter" ? 0.75 : 1} />)}
              {fit && first && <line x1={sx(first.px)} x2={sx(last.px)} y1={y(fit.slope * first.px + fit.intercept)} y2={y(fit.slope * last.px + fit.intercept)} stroke={s.color} strokeWidth="1.2" strokeDasharray="6 5" opacity="0.7" />}
            </g>
          );
        })}
        {hover !== null && !drag && <line x1={sx(hover)} x2={sx(hover)} y1={margin.top} y2={margin.top + plotH} stroke="var(--chart-line)" strokeWidth="1" opacity="0.5" />}
        {hovered.filter((h) => h.series.type !== "bar").map((h) => <circle key={h.series.name + (h.point.id ?? "")} cx={sx(h.point.px)} cy={(h.series.axis === "right" ? sy2 : sy)(h.point.y!)} r="4" fill="var(--surface)" stroke={h.series.color} strokeWidth="2" />)}
        {drag && Math.abs(drag.to - drag.from) > 3 && <rect x={Math.min(drag.from, drag.to)} width={Math.abs(drag.to - drag.from)} y={margin.top} height={plotH} fill="var(--chart-line)" opacity="0.15" />}
      </svg>
      {hover !== null && hovered.length > 0 && !drag && (
        <div className="chart-tooltip" style={sx(hover) > width / 2 ? { right: width - sx(hover) + 12 } : { left: sx(hover) + 12 }}>
          <strong>{dated ? new Date(hover).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : fx(hover)}</strong>
          {hovered.map((h) => (
            <span key={h.series.name + (h.point.id ?? "")}>
              <span className="legend-dot" style={{ backgroundColor: h.series.color }} />
              {h.series.name}: <b>{(h.series.axis === "right" ? y2Format : yFormat)(h.point.y!)}</b>
              {h.point.note && <em>{h.point.note}</em>}
            </span>
          ))}
          {clickable && onSelect && <small>Click to open</small>}
        </div>
      )}
    </div>
  );
}
