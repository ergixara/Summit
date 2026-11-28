import { ArrowDownRight, ArrowRight, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import type { Source } from "../analytics/performance";
import { SourceTag } from "./PageUI";

/** Change between two periods, coloured by whether the direction is the better one for this metric. */
export function Delta({ current, previous, format, better }: { current: number | null; previous: number | null; format: (value: number) => string; better?: "higher" | "lower" }) {
  if (current === null || previous === null) return null;
  const change = current - previous;
  const flat = Math.abs(change) < Math.abs(previous) * 0.005;
  const good = better ? (change > 0) === (better === "higher") : null;
  const Icon = flat ? ArrowRight : change > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`delta ${flat || good === null ? "" : good ? "delta-good" : "delta-bad"}`} title={`Previous period: ${format(previous)}`}>
      <Icon />
      {flat ? "no change" : `${change > 0 ? "+" : "−"}${format(Math.abs(change))}`}
    </span>
  );
}

/** A headline number for the selected period, optionally against the period before it. */
export function CompareStat({ label, current, previous, format, better, source, hint, compare }: {
  label: string;
  current: number | null;
  previous?: number | null;
  format: (value: number) => string;
  better?: "higher" | "lower";
  source?: Source;
  hint?: ReactNode;
  compare?: boolean;
}) {
  return (
    <div className="stat">
      <span className="stat-label">
        {label}
        {source && <SourceTag source={source} />}
      </span>
      <strong>{current === null ? "—" : format(current)}</strong>
      {compare && previous !== undefined && (
        <small>
          {previous === null ? "No data in previous period" : <>was {format(previous)} <Delta current={current} previous={previous} format={format} better={better} /></>}
        </small>
      )}
      {current === null ? <small>Not recorded in this period</small> : hint && <small>{hint}</small>}
    </div>
  );
}
