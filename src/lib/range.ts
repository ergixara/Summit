import { useMemo, useState } from "react";
import { shiftDate } from "./dates.ts";

export const RANGE_PRESETS = [
  { key: "7", label: "7D" },
  { key: "30", label: "30D" },
  { key: "90", label: "90D" },
  { key: "180", label: "6M" },
  { key: "365", label: "1Y" },
  { key: "all", label: "All" },
  { key: "custom", label: "Custom" },
] as const;
export type RangeKey = (typeof RANGE_PRESETS)[number]["key"];

export interface DateRange {
  key: RangeKey;
  /** Inclusive ISO dates. */
  start: string;
  end: string;
  days: number;
  /** The period of the same length immediately before, for comparisons. */
  previous: { start: string; end: string };
  label: string;
}
export interface RangeState {
  key: RangeKey;
  customStart: string;
  customEnd: string;
  compare: boolean;
}
const span = (start: string, end: string) => Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;

/** Presets end at the latest recorded day; "All" starts at the earliest record. */
export function resolveRange(state: RangeState, earliest: string, latest: string): DateRange {
  const end0 = latest || new Date().toISOString().slice(0, 10);
  let start: string, end = end0;
  if (state.key === "custom") {
    end = state.customEnd && state.customEnd <= end0 ? state.customEnd : end0;
    start = state.customStart && state.customStart <= end ? state.customStart : shiftDate(end, -89);
  } else if (state.key === "all") start = earliest && earliest <= end ? earliest : shiftDate(end, -364);
  else start = shiftDate(end, 1 - Number(state.key));
  const days = span(start, end);
  const preset = RANGE_PRESETS.find((p) => p.key === state.key)!;
  return {
    key: state.key, start, end, days,
    previous: { start: shiftDate(start, -days), end: shiftDate(start, -1) },
    label: state.key === "custom" ? `${start} to ${end}` : state.key === "all" ? "all time" : `last ${preset.label.replace("D", " days").replace("6M", "6 months").replace("1Y", "year")}`,
  };
}
export function useRange(earliest: string, latest: string, initial: RangeKey = "90") {
  const [state, setState] = useState<RangeState>({ key: initial, customStart: "", customEnd: "", compare: false });
  const range = useMemo(() => resolveRange(state, earliest, latest), [state, earliest, latest]);
  return { range, state, setState };
}
export const inRange = <T extends { date: string }>(items: T[], range: { start: string; end: string }): T[] =>
  items.filter((item) => item.date >= range.start && item.date <= range.end);
export const earliestDate = (...groups: { date: string }[][]) =>
  groups.flat().reduce((earliest, item) => (!earliest || item.date < earliest ? item.date : earliest), "");
