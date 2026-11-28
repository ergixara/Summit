/**
 * Data validation. Runs on every import before any analysis: checks structure,
 * required fields, units, timestamps, impossible and suspicious values, and
 * duplicates. It never changes stored data: it returns cleaned copies for
 * analysis (impossible values become "missing", duplicates are left out) and a
 * report of every issue, so the original Garmin records stay intact.
 */
import type { Activity, DailyMetric } from "../data/types.ts";
import { isMeasured } from "../lib/measurements.ts";

export type IssueKind = "missing" | "impossible" | "suspicious" | "duplicate" | "units" | "timezone" | "structure";
export interface QualityIssue {
  recordType: "activity" | "day";
  recordId: string;
  date: string;
  field: string;
  kind: IssueKind;
  severity: "error" | "warning" | "info";
  message: string;
  /** What analysis does with it. */
  action: "excluded" | "value ignored" | "kept" | "kept, flagged";
}
export interface FieldCoverage {
  field: string;
  label: string;
  present: number;
  total: number;
}
export interface QualityReport {
  checkedAt: string;
  activities: number;
  runs: number;
  days: number;
  excluded: number;
  issues: QualityIssue[];
  counts: Record<IssueKind, number>;
  runCoverage: FieldCoverage[];
  dayCoverage: FieldCoverage[];
}

type Bound = { field: keyof Activity; label: string; min: number; max: number; unitHint?: string };
const RUN_BOUNDS: Bound[] = [
  { field: "avgHeartRate", label: "Average heart rate", min: 50, max: 225 },
  { field: "maxHeartRate", label: "Maximum heart rate", min: 60, max: 235 },
  { field: "cadenceSpm", label: "Cadence", min: 110, max: 240, unitHint: "values around 60–100 are usually single-leg cadence" },
  { field: "strideLengthM", label: "Stride length", min: 0.3, max: 2.8, unitHint: "values in tens are usually centimetres" },
  { field: "groundContactTimeMs", label: "Ground contact time", min: 120, max: 450 },
  { field: "verticalOscillationCm", label: "Vertical oscillation", min: 2, max: 20 },
  { field: "verticalRatio", label: "Vertical ratio", min: 2, max: 20 },
  { field: "powerW", label: "Running power", min: 40, max: 900 },
  { field: "avgTempC", label: "Temperature", min: -30, max: 50 },
];
const DAY_BOUNDS: { get: (m: DailyMetric) => number | null | undefined; set: (m: DailyMetric) => void; field: string; label: string; min: number; max: number }[] = [
  { get: (m) => m.restingHeartRate, set: (m) => (m.restingHeartRate = null), field: "restingHeartRate", label: "Resting heart rate", min: 28, max: 120 },
  { get: (m) => m.hrv, set: (m) => (m.hrv = null), field: "hrv", label: "HRV", min: 5, max: 250 },
  { get: (m) => m.sleep.durationHours, set: (m) => (m.sleep.durationHours = null), field: "sleep.durationHours", label: "Sleep duration", min: 0.5, max: 16 },
  { get: (m) => m.stressScore, set: (m) => (m.stressScore = null), field: "stressScore", label: "Stress", min: 0, max: 100 },
  { get: (m) => m.bodyBattery.max, set: (m) => (m.bodyBattery.max = null), field: "bodyBattery.max", label: "Body Battery", min: 0, max: 100 },
  { get: (m) => m.vo2Max, set: (m) => (m.vo2Max = null), field: "vo2Max", label: "VO2 max", min: 15, max: 95 },
];

const RUN_FIELDS: [keyof Activity, string][] = [
  ["distanceKm", "Distance"], ["avgHeartRate", "Heart rate"], ["cadenceSpm", "Cadence"], ["strideLengthM", "Stride length"], ["groundContactTimeMs", "Ground contact time"],
  ["verticalOscillationCm", "Vertical oscillation"], ["groundContactBalanceLeft", "Ground contact balance"], ["powerW", "Running power"], ["trainingLoad", "Training load"],
  ["aerobicEffect", "Aerobic training effect"], ["avgTempC", "Temperature"], ["elevationGainMeters", "Elevation gain"], ["hrZoneSeconds", "Time in HR zones"],
  ["bestEfforts", "Best-effort splits"], ["dynamics", "Within-run analysis (FIT)"], ["vo2Max", "VO2 max on the activity"], ["respirationRate", "Respiration rate"], ["lactateThresholdHr", "Lactate threshold HR"],
];
const DAY_FIELDS: [string, string, (m: DailyMetric) => unknown][] = [
  ["restingHeartRate", "Resting heart rate", (m) => m.restingHeartRate], ["hrv", "Overnight HRV", (m) => m.hrv], ["sleep", "Sleep duration", (m) => m.sleep.durationHours],
  ["sleepStages", "Sleep stages", (m) => m.sleep.deepMinutes], ["sleepScore", "Sleep score", (m) => m.sleep.score], ["stress", "Stress", (m) => m.stressScore],
  ["bodyBattery", "Body Battery", (m) => m.bodyBattery.max], ["respiration", "Respiration rate", (m) => m.respirationRate], ["spo2", "Pulse ox", (m) => m.spo2],
  ["vo2Max", "VO2 max (daily)", (m) => m.vo2Max], ["weight", "Weight", (m) => m.weightKg],
];
const present = (v: unknown) => v !== null && v !== undefined && !(typeof v === "number" && (!Number.isFinite(v) || v === 0)) && !(Array.isArray(v) && !v.length);

/** Validates activities and days. Returns analysis-ready copies and the issue report. */
export function validateData(activities: Activity[], days: DailyMetric[], checkedAt = new Date().toISOString()): { activities: Activity[]; days: DailyMetric[]; report: QualityReport } {
  const issues: QualityIssue[] = [];
  const add = (issue: QualityIssue) => issues.push(issue);
  const excluded = new Set<string>();

  // ── Duplicates: same sport, starting within 2 minutes, distance within 3% ──
  const byStart = [...activities].sort((a, b) => (a.startTimeUtc ?? a.date).localeCompare(b.startTimeUtc ?? b.date));
  for (let i = 1; i < byStart.length; i++) {
    const a = byStart[i - 1], b = byStart[i];
    if (a.type !== b.type || !a.startTimeUtc || !b.startTimeUtc) continue;
    const gap = Math.abs(Date.parse(b.startTimeUtc) - Date.parse(a.startTimeUtc)) / 1000;
    const da = a.distanceKm ?? 0, db = b.distanceKm ?? 0;
    if (gap <= 120 && Math.abs(da - db) <= Math.max(da, db) * 0.03 + 0.05) {
      // Keep the record with more data (a FIT recording), else the first one.
      const drop = (b.hasDetail && !a.hasDetail) ? a : b;
      excluded.add(drop.id);
      add({ recordType: "activity", recordId: drop.id, date: drop.date, field: "startTimeUtc", kind: "duplicate", severity: "warning", message: `Same ${drop.type} as ${drop === a ? b.id : a.id}: starts ${Math.round(gap)} s apart with the same distance.`, action: "excluded" });
    }
  }

  const clean: Activity[] = [];
  for (const original of activities) {
    if (excluded.has(original.id)) continue;
    const a: Activity = { ...original };
    const flag = (field: string, kind: IssueKind, severity: QualityIssue["severity"], message: string, action: QualityIssue["action"]) => add({ recordType: "activity", recordId: a.id, date: a.date, field, kind, severity, message, action });
    if (!a.id || !/^\d{4}-\d{2}-\d{2}$/.test(a.date ?? "")) {
      flag("date", "structure", "error", "Missing id or date.", "excluded");
      continue;
    }
    if (!isMeasured(a.durationSeconds) || a.durationSeconds <= 0) {
      flag("durationSeconds", "missing", "error", "No duration recorded.", "excluded");
      continue;
    }
    // Timestamps: the activity date should be the local start date.
    if (a.startTimeLocal && a.startTimeLocal.slice(0, 10) !== a.date) flag("date", "timezone", "warning", `Date ${a.date} differs from the local start time ${a.startTimeLocal}.`, "kept, flagged");
    if (a.startTimeLocal && a.startTimeUtc) {
      const offset = (Date.parse(a.startTimeLocal + "Z") - Date.parse(a.startTimeUtc.endsWith("Z") ? a.startTimeUtc : a.startTimeUtc + "Z")) / 3600000;
      if (Number.isFinite(offset) && Math.abs(offset) > 14) flag("startTimeUtc", "timezone", "warning", `Local and UTC start times are ${offset.toFixed(1)} h apart.`, "kept, flagged");
    }
    if (a.type === "running") {
      // Zero distance on a run means "not measured" (treadmill without calibration, GPS off), not zero kilometres.
      if (!isMeasured(a.distanceKm) || a.distanceKm <= 0) {
        a.distanceKm = null;
        a.avgPaceSecondsPerKm = null;
        flag("distanceKm", "missing", "warning", "Run without distance: counted as a run, excluded from pace and distance analysis.", "value ignored");
      } else {
        const pace = a.durationSeconds / a.distanceKm;
        const moving = (isMeasured(a.movingSeconds) && a.movingSeconds > 0 ? a.movingSeconds : a.durationSeconds) / a.distanceKm;
        if (moving < 150 && a.distanceKm > 1) {
          flag("distanceKm", "impossible", "error", `Average pace ${Math.floor(moving / 60)}:${String(Math.round(moving % 60)).padStart(2, "0")}/km is faster than humanly possible: GPS or sport error.`, "excluded");
          continue;
        }
        if (pace > 1200) flag("avgPaceSecondsPerKm", "suspicious", "info", "Average pace slower than 20:00/km: mostly walking or a long pause.", "kept, flagged");
        if (isMeasured(a.avgPaceSecondsPerKm) && Math.abs(a.avgPaceSecondsPerKm - moving) / moving > 0.15 && Math.abs(a.avgPaceSecondsPerKm - pace) / pace > 0.15)
          flag("avgPaceSecondsPerKm", "units", "warning", "Stored average pace does not match distance and time.", "kept, flagged");
      }
      for (const b of RUN_BOUNDS) {
        const v = a[b.field] as number | null | undefined;
        if (v === 0 && b.field !== "avgTempC") {
          (a as unknown as Record<string, unknown>)[b.field] = null;
          continue; // Zero from Garmin means "not recorded" for these fields.
        }
        if (!isMeasured(v)) continue;
        if (v < b.min || v > b.max) {
          (a as unknown as Record<string, unknown>)[b.field] = null;
          flag(b.field, b.unitHint && (v < b.min / 1.5 || v > b.max * 5) ? "units" : "impossible", "warning", `${b.label} ${v} is outside the plausible ${b.min}–${b.max}${b.unitHint ? ` (${b.unitHint})` : ""}.`, "value ignored");
        }
      }
      if (isMeasured(a.maxHeartRate) && isMeasured(a.avgHeartRate) && a.maxHeartRate < a.avgHeartRate) flag("maxHeartRate", "suspicious", "warning", "Maximum heart rate below the average.", "kept, flagged");
    }
    clean.push(a);
  }

  const cleanDays: DailyMetric[] = [];
  const seen = new Set<string>();
  for (const original of days) {
    if (seen.has(original.date)) {
      add({ recordType: "day", recordId: original.date, date: original.date, field: "date", kind: "duplicate", severity: "warning", message: "Two daily records for the same date.", action: "excluded" });
      continue;
    }
    seen.add(original.date);
    const m: DailyMetric = { ...original, sleep: { ...original.sleep }, bodyBattery: { ...original.bodyBattery } };
    for (const b of DAY_BOUNDS) {
      const v = b.get(m);
      if (!isMeasured(v)) continue;
      if (v < b.min || v > b.max) {
        b.set(m);
        add({ recordType: "day", recordId: m.date, date: m.date, field: b.field, kind: "impossible", severity: "warning", message: `${b.label} ${v} is outside the plausible ${b.min}–${b.max}.`, action: "value ignored" });
      }
    }
    const stages = [m.sleep.deepMinutes, m.sleep.lightMinutes, m.sleep.remMinutes].filter(isMeasured);
    if (stages.length === 3 && isMeasured(m.sleep.durationHours)) {
      const total = stages.reduce((s, v) => s + v, 0) / 60;
      if (Math.abs(total - m.sleep.durationHours) > 1.5) add({ recordType: "day", recordId: m.date, date: m.date, field: "sleep", kind: "suspicious", severity: "info", message: `Sleep stages add up to ${total.toFixed(1)} h but duration is ${m.sleep.durationHours.toFixed(1)} h.`, action: "kept, flagged" });
    }
    cleanDays.push(m);
  }

  const runs = clean.filter((a) => a.type === "running");
  const counts = { missing: 0, impossible: 0, suspicious: 0, duplicate: 0, units: 0, timezone: 0, structure: 0 } as Record<IssueKind, number>;
  for (const i of issues) counts[i.kind]++;
  return {
    activities: clean,
    days: cleanDays,
    report: {
      checkedAt, activities: activities.length, runs: runs.length, days: days.length,
      excluded: activities.length - clean.length, issues, counts,
      runCoverage: RUN_FIELDS.map(([field, label]) => ({ field: String(field), label, present: runs.filter((r) => present(r[field])).length, total: runs.length })),
      dayCoverage: DAY_FIELDS.map(([field, label, get]) => ({ field, label, present: cleanDays.filter((m) => present(get(m))).length, total: cleanDays.length })),
    },
  };
}
