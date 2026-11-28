/** Date-only arithmetic uses UTC so DST and browser timezone cannot shift a day. */
export function shiftDate(date: string, days: number): string {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
export function weekStart(date: string): string {
  const day = new Date(date + "T00:00:00Z").getUTCDay();
  return shiftDate(date, -(day === 0 ? 6 : day - 1));
}
export function inPeriod<T extends { date: string }>(
  items: T[],
  end: string,
  days: number,
): T[] {
  if (!end) return [];
  const start = shiftDate(end, 1 - days);
  return items.filter((item) => item.date >= start && item.date <= end);
}
export function latestDate(...groups: { date: string }[][]): string {
  return groups
    .flat()
    .reduce((latest, item) => (item.date > latest ? item.date : latest), "");
}
export function formatDate(date: string): string {
  return new Date(date + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const value = Math.round(seconds);
  const hours = Math.floor(value / 3600);
  return `${hours ? hours + ":" : ""}${String(Math.floor(value / 60) % (hours ? 60 : Infinity)).padStart(hours ? 2 : 1, "0")}:${String(value % 60).padStart(2, "0")}`;
}
export function formatPace(seconds?: number | null): string {
  return seconds && Number.isFinite(seconds)
    ? formatDuration(seconds) + " /km"
    : "—";
}
