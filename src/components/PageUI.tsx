import { useEffect, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAppearance } from "../design/theme";
import { RANGE_PRESETS, type DateRange, type RangeState } from "../lib/range";
import type { Evidence, Source } from "../analytics/performance";
import { Chart } from "./Chart";

export function PageHeading({ title, subtitle, children }: { title: string; subtitle: string; children?: ReactNode }) {
  return (
    <div className="page-heading">
      <h1>
        {title} <small>{subtitle}</small>
      </h1>
      <div className="page-heading-actions">{children}</div>
    </div>
  );
}
/** A titled block of content. The basic unit of every page. */
export function Section({ title, note, action, children }: { title: string; note?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="sec">
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {note && <p className="note">{note}</p>}
      {children}
    </section>
  );
}
export function Panel({ title, description, children, action }: { title: string; description?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <Section title={title} note={description} action={action}>
      {children}
    </Section>
  );
}
export function DataState({ loading, error, empty, retry, emptyText }: { loading: boolean; error: string | null; empty: boolean; retry: () => void; emptyText?: string }) {
  if (!loading && !error && !empty) return null;
  return (
    <div role={error ? "alert" : "status"} className="data-state">
      {loading ? "Loading your data…" : error || emptyText || "No data available for this view."}
      {error && (
        <button className="btn ml-3" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}
export function DateLabel({ date }: { date: string }) {
  const { setDate } = useAppearance();
  useEffect(() => {
    setDate(date);
    return () => setDate("");
  }, [date, setDate]);
  return null;
}

/** Time filter: presets, a custom date range and, where a page supports it, comparison with the previous period. */
export function RangeControl({ state, onChange, range, comparable = false }: { state: RangeState; onChange: (state: RangeState) => void; range: DateRange; comparable?: boolean }) {
  return (
    <div className="range-control">
      <div className="range-select" role="group" aria-label="Time range">
        {RANGE_PRESETS.map((preset) => (
          <button key={preset.key} aria-pressed={state.key === preset.key} onClick={() => onChange({ ...state, key: preset.key, customStart: state.customStart || range.start, customEnd: state.customEnd || range.end })} className="btn">
            {preset.label}
          </button>
        ))}
      </div>
      {state.key === "custom" && (
        <div className="range-custom">
          <label>
            <span>From</span>
            <input type="date" value={range.start} max={range.end} onChange={(e) => e.target.value && onChange({ ...state, customStart: e.target.value })} />
          </label>
          <label>
            <span>To</span>
            <input type="date" value={range.end} min={range.start} onChange={(e) => e.target.value && onChange({ ...state, customEnd: e.target.value })} />
          </label>
        </div>
      )}
      {comparable && (
        <label className="range-compare">
          <input type="checkbox" checked={state.compare} onChange={(e) => onChange({ ...state, compare: e.target.checked })} />
          Compare with previous period
        </label>
      )}
    </div>
  );
}
export function EmptyView({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="empty-view">
      <p>{text}</p>
      {children}
    </div>
  );
}

/** Simple dated chart used across the health pages; a thin wrapper over Chart. */
export function TrendChart({ series, label, unit = "", bars = false, onSelect }: {
  series: { name: string; color?: string; points: { date: string; value: number | null; id?: string }[] }[];
  label: string;
  unit?: string;
  bars?: boolean;
  onSelect?: (id: string) => void;
}) {
  return (
    <Chart
      label={label}
      zoomable
      onSelect={onSelect}
      yFormat={(v) => `${Number(v.toFixed(Math.abs(v) < 20 ? 1 : 0)).toLocaleString()}${unit && unit.length <= 4 ? " " + unit : ""}`}
      series={series.map((s) => ({ name: s.name + (unit.length > 4 ? ` (${unit})` : ""), type: bars ? "bar" : "line", points: s.points.map((p) => ({ x: p.date, y: p.value, id: p.id })) }))}
    />
  );
}

const SOURCE_LABEL: Record<Source | "unavailable", string> = { garmin: "Garmin", fit: "FIT file", hevy: "Hevy", summit: "Summit calc", unavailable: "Unavailable" };
/** Where a number comes from: measured by Garmin, read from the FIT file, from Hevy, or calculated by Summit. */
export function SourceTag({ source }: { source: Source | "unavailable" }) {
  return <span className={`source-tag source-${source}`}>{SOURCE_LABEL[source]}</span>;
}
export function EvidenceList({ evidence }: { evidence: Evidence[] }) {
  if (!evidence.length) return null;
  return (
    <ul className="evidence-list">
      {evidence.map((item, index) => (
        <li key={index}>
          <span>
            {item.activityId ? <Link to={`/activities/${encodeURIComponent(item.activityId)}`}>{item.label}</Link> : item.label}
            <SourceTag source={item.source} />
          </span>
          <strong>{item.value}</strong>
        </li>
      ))}
    </ul>
  );
}
export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { key: T; label: string }[]; value: T; onChange: (key: T) => void; label: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((tab) => (
        <button key={tab.key} role="tab" aria-selected={value === tab.key} className="tab" onClick={() => onChange(tab.key)}>
          {tab.label}
        </button>
      ))}
    </div>
  );
}
/** A compact label/value pair for dense summaries. */
export function Stat({ label, value, hint, source }: { label: string; value: ReactNode; hint?: ReactNode; source?: Source }) {
  return (
    <div className="stat">
      <span className="stat-label">
        {label}
        {source && <SourceTag source={source} />}
      </span>
      <strong>{value}</strong>
      {hint && <small>{hint}</small>}
    </div>
  );
}
export function NotFoundPage() {
  return (
    <div className="space-y-6">
      <PageHeading title="Page not found" subtitle="This Summit route does not exist" />
      <Link className="btn inline-block" to="/">
        Back to dashboard
      </Link>
    </div>
  );
}
