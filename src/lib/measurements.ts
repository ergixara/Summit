export type Measurement = number | null;
export const isMeasured = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
export function mean(values: (number | null | undefined)[]): Measurement {
  const recorded = values.filter(isMeasured);
  return recorded.length
    ? recorded.reduce((sum, n) => sum + n, 0) / recorded.length
    : null;
}
/** A total with unknown contributors is unknown, rather than a misleading partial sum. */
export function total(values: (number | null | undefined)[]): Measurement {
  return values.every(isMeasured)
    ? values.reduce<number>((sum, n) => sum + (n as number), 0)
    : null;
}
export const rounded = (value: Measurement, digits = 0): Measurement =>
  isMeasured(value) ? Number(value.toFixed(digits)) : null;
export const scaled = (value: Measurement, factor: number): Measurement =>
  isMeasured(value) ? value * factor : null;
export const displayNumber = (
  value: number | null | undefined,
  digits?: number,
): string =>
  isMeasured(value)
    ? digits === undefined
      ? value.toLocaleString()
      : value.toFixed(digits)
    : "—";
export const percentageChange = (
  current: Measurement,
  previous: Measurement,
): Measurement =>
  isMeasured(current) && isMeasured(previous) && previous > 0
    ? ((current - previous) / previous) * 100
    : null;
