// Strain, recovery and sleep need (src/analytics/strain.ts). Every expected value
// below is worked out by hand in the comment next to it; data are synthetic.
import assert from "node:assert/strict";
import test from "node:test";
import type { Activity, DailyMetric } from "../src/data/types";
import { shiftDate } from "../src/lib/dates";
import {
  activityTrimp, buildStrainRecovery, dailyStrain, maxHeartRateFor, recoveryScore, reserveFraction, restingFor, sleepNeedSeries,
  sleepVsPerformance, strainVsRecovery, trimpFromAverage, trimpFromStream, trimpRate, trimpsFor, type ActivityTrimp, type HrBounds, type RecoveryScore,
} from "../src/analytics/strain";
import { normalizeActivity } from "../server/garmin/normalize";

const close = (actual: number | null, expected: number, digits = 3, message?: string) => {
  assert.ok(actual !== null, message ?? `expected ${expected}, got null`);
  assert.equal(Number(actual.toFixed(digits)), Number(expected.toFixed(digits)), message);
};
const day = (date: string, extra: Partial<DailyMetric> = {}, sleep: Partial<DailyMetric["sleep"]> = {}): DailyMetric => ({
  date, restingHeartRate: 50, hrv: 55, stressScore: 25, respirationRate: 14, spo2: 97, bodyBattery: { max: 90, min: 20, endOfDay: null },
  sleep: { durationHours: 7.5, score: 80, deepMinutes: 80, remMinutes: 100, lightMinutes: 250, awakeMinutes: 20, needMinutes: 480, respirationRate: 15, ...sleep },
  steps: 9000, totalCalories: 2500, activeCalories: 600, weightKg: null, vo2Max: null, trainingLoad: 0, ...extra,
});
const activity = (date: string, extra: Partial<Activity> = {}): Activity => ({
  id: `a-${date}-${extra.title ?? ""}`, date, type: "running", title: extra.title ?? "Run", distanceKm: 10, durationSeconds: 3600, avgHeartRate: 120, maxHeartRate: 160,
  calories: 600, trainingLoad: 100, ...extra,
});
const bounds: HrBounds = { rest: 50, restSource: "garmin-day", max: 190, maxSource: "garmin-zones" };
/** 60 identical days before `date`, so every baseline is exact: mean = the value, spread = its floor. */
const history = (date: string, extra: Partial<DailyMetric> = {}) => Array.from({ length: 60 }, (_, i) => day(shiftDate(date, i - 60), extra));

test("TRIMP rate follows Banister's weighting for both sexes", () => {
  // x = (120 − 50) ÷ (190 − 50) = 0.5
  assert.equal(reserveFraction(120, 50, 190), 0.5);
  assert.equal(reserveFraction(40, 50, 190), 0, "below rest counts as 0");
  assert.equal(reserveFraction(200, 50, 190), 1, "above max counts as 1");
  assert.equal(reserveFraction(120, 190, 190), null, "max must exceed rest");
  // male: 0.5 × 0.64 × e^(1.92 × 0.5) = 0.32 × e^0.96 = 0.32 × 2.61170 = 0.83574 per minute
  close(trimpRate(0.5, "male"), 0.83574, 5);
  // female: 0.5 × 0.86 × e^(1.67 × 0.5) = 0.43 × e^0.835 = 0.43 × 2.30481 = 0.99107 per minute
  close(trimpRate(0.5, "female"), 0.99107, 5);
  // at max: 1 × 0.64 × e^1.92 = 0.64 × 6.82096 = 4.36541
  close(trimpRate(1, "male"), 4.36541, 5);
});

test("TRIMP from a stream sums each interval, skips pauses and counts missing heart rate as uncovered time", () => {
  // Four 30 s intervals at x = 0.5: 2 min × 0.83574 = 1.67149
  const steady = trimpFromStream({ t: [0, 30, 60, 90, 120], hr: [120, 120, 120, 120, 120] }, 50, 190);
  close(steady.trimp, 1.67149, 4);
  assert.equal(steady.method, "stream");
  assert.equal(steady.minutes, 2);
  assert.equal(steady.coverage, 1);
  // A 940 s gap is a pause (over 30 s): only the four 30 s intervals count, so the result is unchanged.
  const paused = trimpFromStream({ t: [0, 30, 60, 1000, 1030, 1060], hr: [120, 120, 120, 120, 120, 120] }, 50, 190);
  close(paused.trimp, 1.67149, 4);
  assert.equal(paused.minutes, 2);
  // Two of six 30 s intervals have no heart rate: 3 min counted, 2 with HR → coverage 2/3, TRIMP from those 2 min only.
  const gap = trimpFromStream({ t: [0, 30, 60, 90, 120, 150, 180], hr: [120, 120, null, null, 120, 120, 120] }, 50, 190);
  close(gap.trimp, 1.67149, 4);
  assert.equal(gap.minutes, 3);
  close(gap.coverage, 2 / 3, 4);
  // Implausible readings (< 30 or > 250 bpm) are treated as missing.
  assert.equal(trimpFromStream({ t: [0, 30], hr: [300, 120] }, 50, 190).trimp, null);
  assert.deepEqual(trimpFromStream(null, 50, 190), { trimp: null, method: "none", minutes: 0, coverage: null });
});

test("TRIMP falls back to the average heart rate when the stream is missing or mostly empty", () => {
  // 60 min × 0.83574 = 50.1446
  close(trimpFromAverage(60, 120, 50, 190).trimp, 50.1446, 3);
  assert.equal(trimpFromAverage(60, null, 50, 190).method, "none");
  // No stream: uses moving time if present (3000 s = 50 min), else duration. 50 × 0.83574 = 41.7871
  const avgOnly = activityTrimp(activity("2026-01-01", { movingSeconds: 3000 }), null, bounds);
  assert.equal(avgOnly.method, "average");
  close(avgOnly.trimp, 41.7871, 3);
  // Stream with heart rate in 1 of 8 intervals (coverage 0.125 < 0.5): the average is used instead (60 min × 0.83574).
  const sparse = activityTrimp(activity("2026-01-01"), { t: [0, 30, 60, 90, 120, 150, 180, 210, 240], hr: [120, null, null, null, null, null, null, null, null] }, bounds);
  assert.equal(sparse.method, "average");
  close(sparse.trimp, 50.1446, 3);
  // No heart rate anywhere: nothing is invented.
  assert.equal(activityTrimp(activity("2026-01-01", { avgHeartRate: null }), null, bounds).trimp, null);
});

test("heart-rate bounds: that morning's resting HR, else a 30-day median; Garmin's max unless a higher one was recorded", () => {
  const byDate = new Map([day("2026-01-10", { restingHeartRate: 48 }), ...[1, 2, 3, 4, 5].map((i) => day(`2026-01-0${i}`, { restingHeartRate: 50 + i }))].map((m) => [m.date, m]));
  assert.deepEqual(restingFor("2026-01-10", byDate, 60), { rest: 48, restSource: "garmin-day" });
  // 2026-01-09 has no value: median of 51, 52, 53, 54, 55 (and 48 is after) = 53
  assert.deepEqual(restingFor("2026-01-09", byDate, 60), { rest: 53, restSource: "garmin-30-day-median" });
  assert.deepEqual(restingFor("2025-12-01", byDate, 58), { rest: 58, restSource: "garmin-zones" }, "fewer than 5 days: the zone setting");
  assert.deepEqual(restingFor("2025-12-01", byDate, null), { rest: 60, restSource: "default" });
  assert.deepEqual(maxHeartRateFor(204, [activity("x", { maxHeartRate: 198 })]), { max: 204, maxSource: "garmin-zones", highestRecorded: 198 });
  assert.deepEqual(maxHeartRateFor(180, [activity("x", { maxHeartRate: 198 })]), { max: 198, maxSource: "highest-recorded", highestRecorded: 198 }, "a recorded HR above the setting wins");
});

test("daily strain counts rest days as zero and places training days only after 20 earlier training days", () => {
  const items = (list: [string, number | null][]): ActivityTrimp[] => list.map(([date, trimp]) => ({ ...activityTrimp(activity(date), null, bounds), trimp, method: trimp === null ? "none" : "average" }));
  // Two activities on one day add up; one has no heart rate and is flagged.
  const one = dailyStrain(items([["2026-01-01", 30], ["2026-01-01", 20], ["2026-01-01", null], ["2026-01-03", 40]]), "2026-01-01", "2026-01-04");
  assert.deepEqual(one.map((d) => d.trimp), [50, 0, 40, 0]);
  assert.equal(one[0].withoutHr, 1);
  assert.deepEqual(one.map((d) => d.level), [null, "rest", null, "rest"], "too little history for a level");
  // 20 training days of 10, 20, …, 200, then a day of 195: 19 of 20 below → percentile 95 → very high.
  const base = Array.from({ length: 20 }, (_, i) => [shiftDate("2026-01-01", i * 2), (i + 1) * 10] as [string, number]);
  const series = dailyStrain(items([...base, ["2026-03-01", 195], ["2026-03-02", 15]]), "2026-01-01", "2026-03-02");
  const top = series.find((d) => d.date === "2026-03-01")!;
  assert.equal(top.percentile, 95);
  assert.equal(top.level, "very high");
  // 15 against 21 earlier days (10 … 200 and 195): only 10 is below → (1 + 0/2) ÷ 21 = 4.8% → light.
  assert.equal(series.at(-1)!.level, "light");
});

test("sleep need: usual need plus stated extras, with debt from the last 7 complete nights", () => {
  const metrics = [
    ...history("2026-03-01"), // need 480 min = 8 h, slept 7.5 h every night → 0.5 h short per night
    day("2026-03-01", {}, { durationHours: 2 }), // incomplete recording: excluded from debt
  ];
  const strain = dailyStrain([], "2026-01-01", "2026-03-02").map((d) => (d.date === "2026-03-01" ? { ...d, trimp: 300, level: "very high" as const } : d));
  const [mar1, mar2] = sleepNeedSeries(metrics, strain, "2026-03-01", "2026-03-02");
  // 1 March: base 8 h (Garmin median), no strain extra (28 Feb was rest); debt = 7 nights × 0.5 h = 3.5 h; repay = min(3.5/4, 1) = 0.875 h
  assert.equal(mar1.baseSource, "garmin-60-night-median");
  assert.equal(mar1.debtHours, 3.5);
  assert.equal(mar1.repayHours, 0.88);
  assert.equal(mar1.needHours, 8.88);
  assert.equal(mar1.partial, true);
  assert.equal(mar1.actualHours, null, "a 2 h night is not counted as sleep");
  // 2 March: +0.5 h for the very high day before; debt over 23–28 Feb only (1 March incomplete) = 6 × 0.5 = 3 h; repay 0.75 h
  assert.equal(mar2.strainHours, 0.5);
  assert.equal(mar2.debtNights, 6);
  assert.equal(mar2.debtHours, 3);
  assert.equal(mar2.needHours, 8 + 0.5 + 0.75);
  // No Garmin need in history: 8 h default, and the repayment never exceeds 1 h.
  const short = sleepNeedSeries(Array.from({ length: 10 }, (_, i) => day(shiftDate("2026-01-01", i), {}, { needMinutes: null, durationHours: 4 })), [], "2026-01-10", "2026-01-10")[0];
  assert.equal(short.baseSource, "default");
  assert.equal(short.debtHours, 28, "7 nights × (8 − 4) h");
  assert.equal(short.repayHours, 1);
});

test("recovery score: weighted z-scores against your own 60 days, worked example", () => {
  const date = "2026-03-01";
  // Baselines are constant, so each spread is its floor: HRV max(0, 3% × 55, 1) = 1.65 ms; RHR max(0, 3% × 50, 0.5) = 1.5 bpm;
  // sleep max(0, 3% × 7.5, 0.25) = 0.25 h; respiration max(0, 3% × 15, 0.3) = 0.45.
  const today = day(date, { restingHeartRate: 53 }, { durationHours: 7 });
  const byDate = new Map([...history(date), today].map((m) => [m.date, m]));
  const r = recoveryScore(date, byDate, null);
  // HRV 55 → z 0; RHR 53 → (53 − 50) ÷ 1.5 = +2, inverted → −2; sleep 7 → (7 − 7.5) ÷ 0.25 = −2; respiration 15 → 0.
  assert.deepEqual(r.components.map((c) => c.z), [0, -2, -2, 0]);
  // Z = (0.40 × 0 + 0.25 × −2 + 0.25 × −2 + 0.10 × 0) ÷ 1.00 = −1.0 → score = 50 + 20 × −1 = 30
  assert.equal(r.score, 30);
  assert.equal(r.confidence, "high");
  assert.equal(r.coverage, 1);
  // Usual night → 50.
  const usual = recoveryScore(date, new Map([...history(date), day(date)].map((m) => [m.date, m])), null);
  assert.equal(usual.score, 50);
  // z is clamped: a resting HR 30 bpm lower would be +20 SD, counted as +2.
  const extreme = recoveryScore(date, new Map([...history(date), day(date, { restingHeartRate: 20 })].map((m) => [m.date, m])), null);
  assert.equal(extreme.components[1].z, 2);
});

test("recovery score without HRV is less certain, and is withheld when too little is recorded", () => {
  const date = "2026-03-01";
  const withoutHrv = recoveryScore(date, new Map([...history(date), day(date, { restingHeartRate: 53, hrv: null }, { durationHours: 7 })].map((m) => [m.date, m])), null);
  // Z = (0.25 × −2 + 0.25 × −2 + 0.10 × 0) ÷ 0.60 = −1.6667 → 50 − 33.33 = 16.67 → 17
  assert.equal(withoutHrv.score, 17);
  assert.equal(withoutHrv.confidence, "medium");
  assert.ok(withoutHrv.notes.some((n) => n.includes("No overnight HRV")));
  // Only resting heart rate: no score at all, rather than a score from one signal.
  const rhrOnly = recoveryScore(date, new Map([...history(date), day(date, { hrv: null }, { durationHours: null, respirationRate: null })].map((m) => [m.date, m])), null);
  assert.equal(rhrOnly.score, null);
  assert.equal(rhrOnly.confidence, "none");
  // A 2 h night is an incomplete recording: sleep is left out, with a note.
  const partial = recoveryScore(date, new Map([...history(date), day(date, {}, { durationHours: 2 })].map((m) => [m.date, m])), null);
  assert.equal(partial.components[2].z, null);
  assert.ok(partial.notes.some((n) => n.includes("Under 3 h")));
  // Fewer than 14 days of history: no baselines, no score.
  const fresh = recoveryScore(date, new Map([...history(date).slice(-10), day(date)].map((m) => [m.date, m])), null);
  assert.equal(fresh.score, null);
  // No data at all for the day.
  assert.equal(recoveryScore(date, new Map(history(date).map((m) => [m.date, m])), null).score, null);
});

test("trends report a relationship only with enough pairs", () => {
  const strain = dailyStrain([], "2026-01-01", "2026-01-10");
  const rec = (date: string, score: number | null): RecoveryScore => ({ date, score, confidence: score === null ? "none" : "high", coverage: 1, components: [], notes: [] });
  const few = strainVsRecovery(strain, strain.map((s) => rec(shiftDate(s.date, 1), 50)));
  assert.equal(few.r, null);
  assert.match(few.verdict, /at least 20/);
  // 30 days where recovery the next morning = 80 − strain ÷ 2: perfectly negative.
  const days = Array.from({ length: 30 }, (_, i) => shiftDate("2026-01-01", i));
  const trimps = days.map((d, i) => ({ ...activityTrimp(activity(d), null, bounds), trimp: (i % 5) * 20 }));
  const s = dailyStrain(trimps, days[0], days[29]);
  const r = strainVsRecovery(s, s.map((d) => rec(shiftDate(d.date, 1), 80 - d.trimp / 2)));
  assert.equal(r.n, 30);
  assert.equal(r.r, -1);
  const perf = sleepVsPerformance([{ date: "2026-03-01", residual: -2 }], [day("2026-03-01")]);
  assert.equal(perf.n, 1);
  assert.equal(perf.r, null);
});

test("strain and recovery across a training gap and missing days", () => {
  // 90 days of data, then 20 days with no watch data and no training, then data again.
  const metrics = [...Array.from({ length: 90 }, (_, i) => day(shiftDate("2026-01-01", i), { hrv: 50 + (i % 7) })), ...Array.from({ length: 10 }, (_, i) => day(shiftDate("2026-04-21", i)))];
  const activities = Array.from({ length: 30 }, (_, i) => activity(shiftDate("2026-01-01", i * 3)));
  const { trimps, maxHr } = trimpsFor(activities, metrics, { restingHeartRate: 50, maxHeartRate: 190 }, "male");
  const out = buildStrainRecovery({ activities: trimps, metrics, runResiduals: [], asOf: "2026-04-30", sex: "male", sexSource: "default", maxHr, windowDays: 120 });
  const gap = out.days.filter((d) => d.date >= "2026-04-01" && d.date <= "2026-04-20");
  assert.ok(gap.every((d) => d.strain.trimp === 0 && d.strain.level === "rest"), "no training: zero strain, never missing");
  assert.ok(gap.every((d) => d.recovery.score === null && d.recovery.confidence === "none"), "no watch data: no recovery score");
  assert.equal(out.days.length, 120);
  assert.equal(out.today?.date, "2026-04-30");
  // After the gap the 60-day window before 30 April still holds 40 days (1–31 March and 21–29 April): scored again.
  assert.equal(out.today?.recovery.confidence, "high");
  // The first day back (21 April) has 31 baseline days: scored, so a gap does not erase the baseline.
  assert.notEqual(out.days.find((d) => d.date === "2026-04-21")!.recovery.score, null);
});

test("GPS: start coordinates mark an activity as recorded with GPS (the Personal API has no hasPolyline)", () => {
  const raw = { activityId: 1, activityName: "Run", startTimeLocal: "2026-01-01 08:00:00", startTimeGMT: "2026-01-01 07:00:00", activityType: { typeKey: "running" }, distance: 5000, duration: 1500 };
  assert.equal(normalizeActivity({ ...raw, startLatitude: 41.33, startLongitude: 19.82 }).hasGps, true);
  assert.equal(normalizeActivity(raw).hasGps, false, "treadmill: no coordinates");
  assert.equal(normalizeActivity({ ...raw, startLatitude: 0, startLongitude: 0 }).hasGps, false, "0,0 is a placeholder, not a position");
});
