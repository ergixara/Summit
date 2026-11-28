import assert from "node:assert/strict";
import test from "node:test";
import { DemoDataProvider } from "../src/data/DemoDataProvider";
import { PersonalDataProvider } from "../src/data/PersonalDataProvider";
import type { Activity, DailyMetric, PlannedWorkout, Streams, StrengthWorkout } from "../src/data/types";
import { inPeriod, shiftDate, weekStart } from "../src/lib/dates";
import { loadSeries, loadState } from "../src/analytics/load";
import { calculateRecoveryTrend, calculateSleepTrend, calculateTrainingLoad, calculateVO2MaxTrend, calculateWeeklyMileage, generateWeeklyReview } from "../src/analytics/metrics";
import { analyse } from "../src/analytics/performance";
import { displayStatus, matchCandidates, suggestWeek } from "../src/analytics/planning";
import { bestEfforts, classifyRuns, effectiveZones, intensityDistribution, raceEstimates, recordTimeline, timeForVdot, vdot, weeklySummaries } from "../src/analytics/running";
import { percentileRank, regression } from "../src/analytics/stats";
import { kilometreSplits, summarizeStreams, zoneSecondsFromStream } from "../src/analytics/streams";
import { estimatedMax, exerciseHistory, legSessionsBeforeKeyRuns, muscleOf, strengthRecords, weeklyStrength } from "../src/analytics/strength";
import { habitProgress, summarizeActivities, weeklyActivitySeries } from "../src/analytics/summaries";
import { analyseActivity } from "../src/analytics/activity";

const run = (date: string, extra: Partial<Activity> = {}): Activity => ({
  id: `r-${date}-${extra.title ?? ""}`, date, type: "running", title: "Run", distanceKm: 10, durationSeconds: 3000, avgHeartRate: 140, maxHeartRate: 160,
  avgPaceSecondsPerKm: 300, calories: 600, trainingLoad: 100, ...extra,
});
const day = (date: string, extra: Partial<DailyMetric> = {}): DailyMetric => ({
  date, restingHeartRate: 50, hrv: 60, stressScore: 25, respirationRate: 14, spo2: 97, bodyBattery: { max: 90, min: 20, endOfDay: 40 },
  sleep: { durationHours: 7.5, score: 80, deepMinutes: 80, remMinutes: 100, lightMinutes: 250, awakeMinutes: 20 },
  steps: 9000, totalCalories: 2500, activeCalories: 600, weightKg: null, vo2Max: null, trainingLoad: 0, ...extra,
});
const zones = { floors: [95, 114, 133, 152, 171], maxHeartRate: 190, restingHeartRate: 50, lactateThresholdHeartRate: null, method: "HR_MAX", source: "garmin" as const };
const demo = new DemoDataProvider();
const demoData = async () => {
  const [activities, metrics, hrZones, strength] = await Promise.all([demo.getActivities(), demo.getDailyMetrics(), demo.getHrZones(), demo.getStrengthWorkouts()]);
  return { activities, metrics, hrZones, strength };
};

test("date-only windows survive DST and include exactly seven days", () => {
  assert.equal(shiftDate("2026-03-29", 1), "2026-03-30");
  assert.equal(weekStart("2026-11-15"), "2026-11-09");
  const items = Array.from({ length: 10 }, (_, i) => ({ date: shiftDate("2026-10-20", i) }));
  assert.equal(inPeriod(items, "2026-10-27", 7).length, 7);
  assert.equal(calculateWeeklyMileage([run("2026-11-09"), run("2026-11-15"), run("2026-11-16"), run("2026-11-10", { type: "cycling" })], "2026-11-09"), 20);
});

test("training load counts rest days as zero and judges the ratio against personal history", () => {
  const activities = Array.from({ length: 120 }, (_, i) => run(shiftDate("2026-01-01", i), { trainingLoad: i % 2 ? 100 : null })).filter((_, i) => i % 2);
  const series = loadSeries(activities, "2026-04-30");
  assert.equal(series.length, 119, "starts at the first activity");
  assert.equal(series[5].acute, null, "no 7-day average before seven days exist");
  assert.deepEqual([series[30].acute, series[31].acute], [57.1, 42.9], "a load of 100 on alternate days, with rest days counted as zero");
  assert.equal(series[30].chronic, 50);
  const steady = Array.from({ length: 120 }, (_, i) => run(shiftDate("2026-01-01", i), { trainingLoad: 50 }));
  assert.equal(loadState(loadSeries(steady, "2026-04-30")).status, "typical");
  const spike = loadSeries([...steady, ...[0, 1, 2, 3, 4].map((i) => run(shiftDate("2026-04-26", i), { title: "extra", trainingLoad: 300 }))], "2026-04-30");
  assert.equal(loadState(spike).status, "well above usual");
  assert.equal(loadState(loadSeries(activities.slice(0, 10), "2026-01-21")).status, "unavailable", "no status without eight weeks of ratios");
  assert.deepEqual(calculateTrainingLoad([], []), { acuteLoad: null, chronicLoad: null, ratio: null, status: "unavailable" }, "empty input is unavailable, never 'optimal'");
});

test("recovery is relative to the athlete's own baseline and unavailable without one", () => {
  const baseline = Array.from({ length: 70 }, (_, i) => day(shiftDate("2026-01-01", i), { hrv: 60 + (i % 5) - 2, restingHeartRate: 50 + (i % 3) - 1, sleep: { ...day("x").sleep, durationHours: 7.5 + ((i % 4) - 1.5) * 0.2 } }));
  const normal = calculateRecoveryTrend(baseline);
  assert.ok(normal.score !== null && normal.score >= 40 && normal.score <= 60, "a normal week scores near 50");
  assert.equal(normal.status, "stable");
  const worse = calculateRecoveryTrend([...baseline.slice(0, 63), ...baseline.slice(63).map((m) => ({ ...m, hrv: 45, restingHeartRate: 58 }))]);
  assert.ok(worse.score! < 30);
  assert.equal(worse.status, "declining");
  assert.equal(worse.factors.restingHR.status, "declining", "a higher resting heart rate is worse");
  assert.equal(calculateRecoveryTrend(baseline.slice(0, 10)).score, null, "ten days are not a baseline");
  const noCardiac = calculateRecoveryTrend(baseline.map((m) => ({ ...m, hrv: null, restingHeartRate: null })));
  assert.equal(noCardiac.score, null, "sleep alone does not make a recovery score");
  assert.equal(noCardiac.factors.hrv.value, "Not recorded");
  assert.deepEqual(calculateRecoveryTrend([]).status, "unavailable");
  assert.equal(calculateSleepTrend([], 7).averageDurationHours, null, "no data is null, not zero");
  assert.equal(calculateVO2MaxTrend([day("2026-01-01")]).current, null);
  const vo2 = calculateVO2MaxTrend([day("2026-01-01", { vo2Max: 50 }), day("2026-04-01", { vo2Max: 52 })]);
  assert.equal(vo2.change90Days, 2);
  assert.equal(vo2.change30Days, null, "no reading near 30 days ago means no 30-day change");
});

test("runs are classified from Garmin labels, zone time and personal distances", () => {
  const history = Array.from({ length: 12 }, (_, i) => run(shiftDate("2026-01-01", i * 3), { distanceKm: 8, effectLabel: "AEROBIC_BASE" }));
  const classified = classifyRuns([
    ...history,
    run("2026-02-10", { title: "a", distanceKm: 16, effectLabel: "AEROBIC_BASE" }),
    run("2026-02-12", { title: "b", effectLabel: "LACTATE_THRESHOLD" }),
    run("2026-02-14", { title: "c", hrZoneSeconds: [100, 600, 500, 900, 900] }),
    run("2026-02-16", { title: "d", hrZoneSeconds: [200, 2500, 250, 50, 0] }),
    run("2026-02-18", { title: "e", avgHeartRate: 120, effectLabel: null }),
    run("2026-02-20", { title: "Parkrun race" }),
    run("2026-02-21", { title: "tiny", distanceKm: 0.2 }),
  ], zones);
  const kind = (title: string) => classified.find((r) => r.run.title === title);
  assert.deepEqual([kind("a")!.kind, kind("a")!.basis], ["long", "distance"], "twice the usual distance is a long run for this athlete");
  assert.deepEqual([kind("b")!.kind, kind("b")!.hard], ["tempo", true]);
  assert.deepEqual([kind("c")!.kind, kind("c")!.basis], ["interval", "time in zones"]);
  assert.equal(kind("d")!.kind, "easy");
  assert.deepEqual([kind("e")!.kind, kind("e")!.basis], ["easy", "average heart rate"]);
  assert.equal(kind("Parkrun race")!.kind, "race");
  assert.equal(kind("tiny"), undefined, "very short recordings are not analysed as runs");
  assert.equal(Number(kind("d")!.efficiency!.toFixed(3)), 1.429, "metres per heartbeat = (10000 m / 50 min) / 140 bpm");
  const split = intensityDistribution(classified.filter((r) => ["c", "d"].includes(r.run.title)))!;
  assert.deepEqual([split.method, split.lowPct, split.moderatePct, split.highPct], ["zones", 57, 13, 31]);
  assert.equal(intensityDistribution(classified.filter((r) => r.run.title === "b"))!.method, "sessions");
  assert.equal(effectiveZones(null, history.slice(0, 3)), null, "zones are not guessed from too little data");
  assert.equal(effectiveZones(null, history.map((r) => ({ ...r, maxHeartRate: 180 })))!.source, "estimated");
  const weeks = weeklySummaries(classified, "2026-02-21", 3, classified.map((r) => r.run));
  assert.equal(weeks[2].runs, 3);
  assert.equal(weeks[2].hard, 1);
  assert.equal(weeks[2].restDays, 3);
  assert.equal(weeks[2].partial, true, "the week extends past the latest data");
});

test("race estimates follow the Daniels formulas and best efforts track records", () => {
  assert.equal(Number(vdot(5000, 1200).toFixed(1)), 49.8, "a 20:00 5K is VDOT 49.8");
  assert.ok(Math.abs(timeForVdot(50, 42195) - 11449) < 20, "VDOT 50 is about a 3:10:49 marathon");
  assert.ok(Math.abs(timeForVdot(vdot(10000, 2400), 10000) - 2400) < 1, "the two formulas are inverses");
  const activities = [
    run("2026-01-10", { title: "a", distanceKm: 8, bestEfforts: { "1000": 250, "5000": 1400 } }),
    run("2026-02-10", { title: "b", distanceKm: 8, bestEfforts: { "1000": 255, "5000": 1380 } }),
    run("2026-03-10", { title: "c", distanceKm: 10.1, durationSeconds: 2700, bestEfforts: null }),
  ];
  assert.equal(bestEfforts(activities).get(5000)!.seconds, 1380);
  assert.equal(bestEfforts(activities).get(10000)!.source, "whole run");
  assert.equal(Math.round(bestEfforts(activities).get(10000)!.seconds), 2673);
  assert.equal(bestEfforts(activities, "2026-03-01").get(5000), undefined, "window is respected");
  const records = recordTimeline(activities);
  assert.deepEqual(records.map((r) => [r.metres, r.seconds, r.previousSeconds]), [[5000, 1380, 1400]], "the first effort is a baseline, not a record");
  const estimates = raceEstimates(activities, [day("2026-03-01", { vo2Max: 50 })], "2026-03-12");
  assert.equal(estimates.vo2Max, 50);
  assert.equal(estimates.effort!.metres, 10000, "the strongest recent effort is used");
  assert.ok(Math.abs(estimates.estimates.find((e) => e.metres === 5000)!.fromVo2Seconds! - 1197) < 5);
  assert.equal(raceEstimates([], [], "2026-03-12").estimates[0].fromVo2Seconds, null, "no VO2 max, no invented prediction");
});

test("within-run analysis measures drift, fade and splits from the recording", () => {
  const n = 3600;
  const streams: Streams = { t: [], d: [], v: [], hr: [], cad: [] };
  let distance = 0;
  for (let i = 0; i < n; i++) {
    const speed = i < n / 2 ? 3.4 : 3.2;
    distance += speed;
    streams.t.push(i);
    streams.d!.push(distance);
    streams.v!.push(speed);
    streams.hr!.push(i < n / 2 ? 140 : 147);
    streams.cad!.push(i < n / 3 ? 172 : i < (2 * n) / 3 ? 170 : 166);
  }
  const dynamics = summarizeStreams(streams)!;
  assert.equal(dynamics.hrDriftPct, 5);
  assert.equal(Number(dynamics.decouplingPct!.toFixed(1)), 10.4);
  assert.equal(Number(dynamics.paceFadePct!.toFixed(1)), 5.9);
  assert.equal(Number(dynamics.cadenceChangePct!.toFixed(1)), -3.5);
  assert.equal(dynamics.groundContactChangePct, null, "a stream that was not recorded gives no value");
  const splits = kilometreSplits(streams);
  assert.equal(splits.length, 12);
  assert.equal(Math.round(splits[0].paceSecondsPerKm), 294);
  assert.ok(Math.abs(splits[10].paceSecondsPerKm - 312.5) < 1);
  assert.deepEqual(zoneSecondsFromStream(streams, zones), [0, 0, 3599, 0, 0]);
  assert.equal(summarizeStreams({ t: [0, 1, 2] }), null, "too short to analyse");
  assert.equal(zoneSecondsFromStream({ t: [0, 1] }, zones), null);

  const activity = run("2026-03-01", { title: "steady", distanceKm: distance / 1000, durationSeconds: n, hrZoneSeconds: [0, 0, 3600, 0, 0] });
  const runs = classifyRuns([activity], zones);
  const analysis = analyseActivity({ activity, laps: [], streams, detailSource: "fit" }, runs, zones)!;
  assert.ok(analysis.improve.some((p) => p.text.includes("slowed by 5.9%")));
  assert.ok(analysis.improve.some((p) => p.text.includes("less speed per heartbeat")));
  assert.ok(analysis.mechanics.some((p) => p.text.includes("cadence -3.5%")));
  assert.ok(analysis.limits.some((l) => l.includes("Fewer than two comparable")), "no comparison is invented");
  const bare = analyseActivity({ activity: run("2026-03-02", { hrZoneSeconds: null }), laps: [], streams: null, detailSource: "none" }, classifyRuns([run("2026-03-02")], null), null)!;
  assert.equal(bare.wentWell.length + bare.improve.length + bare.mechanics.length, 0, "no findings without data");
  assert.ok(bare.limits.length >= 2);
});

test("planned workouts are never matched automatically or overwritten", async () => {
  const plan: PlannedWorkout = { id: 1, date: "2026-11-10", name: "Tempo", type: "tempo", targetDistanceKm: 10, targetDurationMin: null, targetPaceSecondsPerKm: null, targetHrZone: 4, description: "", objective: "", status: "planned", activityId: null, origin: "manual" };
  const morning = run("2026-11-10", { title: "am" }), evening = run("2026-11-10", { title: "pm", distanceKm: 4 });
  assert.deepEqual(matchCandidates(plan, [morning, run("2026-11-11"), run("2026-11-10", { type: "cycling" })]).map((c) => [c.activity.id, c.fit]), [[morning.id, "strong"]]);
  const two = matchCandidates(plan, [evening, morning]);
  assert.deepEqual(two.map((c) => c.fit), ["possible", "possible"], "two runs that day: neither is a confident match");
  assert.equal(two[0].activity.id, morning.id, "closest to the target first");
  assert.equal(matchCandidates(plan, [evening])[0].fit, "possible", "far from the target distance");
  assert.equal(matchCandidates(plan, [morning], new Set([morning.id])).length, 0, "an activity linked to another plan is not offered again");
  assert.equal(displayStatus(plan, "2026-11-12"), "missed");
  assert.equal(displayStatus(plan, "2026-11-10"), "planned");
  assert.equal(displayStatus({ ...plan, status: "skipped" }, "2026-11-12"), "skipped");
  assert.equal(displayStatus({ ...plan, type: "rest" }, "2026-11-12"), "completed");

  const data = await demoData();
  const analysis = analyse(data);
  const from = shiftDate(analysis.end, 1);
  const strengthDays = data.strength.map((w) => ({ date: w.date, lowerBodySets: w.sets.filter((s) => s.setType !== "warmup" && ["quadriceps", "hamstrings", "glutes", "calves"].includes(muscleOf(s).muscle)).length }));
  const open = suggestWeek(analysis, [], strengthDays, from);
  assert.ok(open.suggestions.length >= 4);
  assert.ok(open.suggestions.every((s) => s.reason.length > 20 && s.draft.origin === "suggestion" && s.draft.date >= from && s.draft.date <= shiftDate(from, 6)));
  const long = open.suggestions.find((s) => s.draft.type === "long")!;
  const hard = open.suggestions.filter((s) => s.draft.type === "tempo" || s.draft.type === "interval");
  assert.ok(hard.every((s) => Math.abs(Date.parse(s.draft.date) - Date.parse(long.draft.date)) > 86400000), "hard sessions are not next to the long run");
  const blocked = suggestWeek(analysis, [{ ...plan, date: long.draft.date }], strengthDays, from);
  assert.ok(!blocked.suggestions.some((s) => s.draft.date === long.draft.date), "a day with a plan gets no suggestion");
  assert.ok(blocked.notes.some((n) => n.includes("already has a planned workout")));
  assert.equal(suggestWeek(analyse({ activities: [run("2026-01-01")], metrics: [], hrZones: null, strength: [] }), [], [], "2026-01-02").suggestions.length, 0, "no suggestions from one run");
});

test("strength analytics use working sets and flag inferred muscle groups", () => {
  const set = (exercise: string, weightKg: number | null, reps: number | null, extra: Partial<StrengthWorkout["sets"][number]> = {}) => ({ exercise, exerciseIndex: 0, setIndex: 0, setType: "normal", weightKg, reps, distanceM: null, durationSeconds: null, rpe: null, primaryMuscle: null, secondaryMuscles: [], ...extra });
  const workouts: StrengthWorkout[] = [
    { id: "1", source: "hevy", date: "2026-11-02", startTime: null, endTime: null, title: "Legs", notes: null, sets: [set("Squat (Barbell)", 60, 5, { setType: "warmup" }), ...[1, 2, 3].map(() => set("Squat (Barbell)", 100, 5)), ...[1, 2, 3].map(() => set("Standing Calf Raise", 40, 12)), set("Pull Up", null, 8), set("Mystery Move", 10, 10)] },
    { id: "2", source: "hevy", date: "2026-11-09", startTime: null, endTime: null, title: "Legs", notes: null, sets: [set("Squat (Barbell)", 105, 5, { primaryMuscle: "quadriceps" }), set("Pull Up", null, 10)] },
  ];
  assert.equal(estimatedMax(100, 5), 100 * (1 + 5 / 30));
  assert.equal(estimatedMax(100, 20), null, "Epley is not applied to very high reps");
  assert.deepEqual(muscleOf(workouts[0].sets[1]), { muscle: "quadriceps", inferred: true });
  assert.deepEqual(muscleOf(workouts[1].sets[0]), { muscle: "quadriceps", inferred: false });
  assert.equal(muscleOf(workouts[0].sets[8]).muscle, "other");
  const weeks = weeklyStrength(workouts, "2026-11-09", 2);
  assert.deepEqual([weeks[0].sessions, weeks[0].volumeKg, weeks[0].sets, weeks[0].lowerBodySets], [1, 3040, 8, 6], "the warm-up set is excluded");
  const records = strengthRecords(exerciseHistory(workouts));
  assert.deepEqual(records.find((r) => r.exercise === "Squat (Barbell)" && r.kind === "weight"), { exercise: "Squat (Barbell)", kind: "weight", value: 105, date: "2026-11-09", previous: 100 });
  assert.equal(records.find((r) => r.exercise === "Pull Up")!.kind, "reps", "bodyweight exercises are ranked by reps");
  const runs = classifyRuns([run("2026-11-03", { effectLabel: "VO2MAX" }), run("2026-11-10", { effectLabel: "VO2MAX" }), run("2026-11-05", { title: "e", effectLabel: "AEROBIC_BASE" })], null);
  const conflicts = legSessionsBeforeKeyRuns(workouts, runs, "2026-11-01");
  assert.deepEqual(conflicts.map((c) => [c.runDate, c.lowerBodySets]), [["2026-11-03", 6]], "only a real leg session before a key run counts");
});

test("the performance engine explains its scores and never reports without data", async () => {
  const data = await demoData();
  const analysis = analyse(data);
  assert.deepEqual(analysis.scorecard.map((c) => c.key), ["aerobic", "endurance", "speed", "efficiency", "consistency", "recovery", "balance", "strength"]);
  for (const category of analysis.scorecard) {
    assert.ok(category.definition.length > 60, `${category.label} states how it is calculated`);
    assert.ok(category.score === null || (category.score >= 0 && category.score <= 100));
    assert.ok(category.components.every((c) => c.value === null || Number.isFinite(c.value)));
  }
  assert.ok(analysis.recommendations.length >= 1 && analysis.recommendations.length <= 3, "at most three priorities");
  for (const rec of analysis.recommendations) for (const field of [rec.title, rec.why, rec.action, rec.frequency, rec.measure]) assert.ok(field.length > 8);
  assert.ok(analysis.recommendations.every((r) => r.evidence.length > 0), "every recommendation cites data");
  assert.ok(analysis.insights.every((i) => i.evidence.length > 0 && i.evidence.every((e) => e.value !== "")), "every insight cites data");
  assert.ok(!JSON.stringify(analysis.insights).includes("NaN") && !JSON.stringify(analysis.scorecard).includes("NaN"));
  const earlier = analyse(data, shiftDate(analysis.end, -200));
  assert.ok(earlier.runs.every((r) => r.run.date <= earlier.end), "an earlier date sees no later data");

  const empty = analyse({ activities: [], metrics: [], hrZones: null, strength: [] });
  assert.equal(empty.insights.length + empty.recommendations.length, 0, "no data, no claims");
  assert.ok(empty.scorecard.every((c) => c.score === null && c.status === "Not enough data"));
  const sparse = analyse({ activities: [run("2026-11-01"), run("2026-11-03")], metrics: [day("2026-11-03")], hrZones: null, strength: [] });
  assert.equal(sparse.insights.length, 0, "two runs are not a trend");

});

test("summaries, weekly reviews and habits handle missing data", () => {
  const activities = [run("2026-11-10", { distanceKm: 10, durationSeconds: 3000, avgHeartRate: 150 }), run("2026-11-11", { title: "x", distanceKm: 5, durationSeconds: 2000, avgHeartRate: null, trainingLoad: null }), { ...run("2026-11-12", { type: "strength", distanceKm: null, avgHeartRate: 110, durationSeconds: 1000 }) }];
  const summary = summarizeActivities(activities);
  assert.equal(summary.distance, 15, "strength sessions do not make the distance unknown");
  assert.equal(Math.round(summary.pace!), 400);
  assert.equal(summary.averageHeartRate, 140, "weighted by duration over activities that have a heart rate");
  assert.equal(summary.load, 200);
  assert.equal(summarizeActivities([]).distance, 0);
  assert.equal(weeklyActivitySeries(activities, "2026-11-12", 3).length, 3, "empty weeks remain visible");
  const review = generateWeeklyReview(activities, [day("2026-11-10")], "2026-11-09", zones);
  assert.equal(review.runsCount, 2);
  assert.equal(review.totalDistanceKm, 15);
  assert.equal(review.recoveryTrend, "unavailable");
  assert.ok(review.summary.includes("not enough recovery history"));
  const metrics = [day("2026-11-10"), day("2026-11-12", { steps: null })];
  const habits = habitProgress(metrics, activities, { steps: 8000, sleepHours: 7, activeMinutes: 30 }, "2026-11-12");
  assert.equal(habits[0].results.length, 1, "a day without a step count is not a failed day");
  assert.equal(habits[0].streak, 0, "a missing day breaks the streak");
  assert.equal(percentileRank(5, [1, 2, 3]), null, "too little history for a percentile");
  assert.equal(regression([{ x: 1, y: 1 }, { x: 1, y: 2 }, { x: 1, y: 3 }]), null);
});

test("data providers filter inclusively, return isolated copies and keep demo plans apart", async () => {
  const all = await demo.getActivities();
  const first = all[all.length - 1].date;
  assert.ok(all.every((a, i) => i === 0 || all[i - 1].date >= a.date), "newest first");
  assert.equal((await demo.getActivities(first, first)).every((a) => a.date === first), true);
  all[0].title = "mutated";
  assert.notEqual((await demo.getActivities())[0].title, "mutated");
  assert.ok(all.every((a) => a.origin === "demo"), "demo records are labelled");
  const detail = await demo.getActivityDetail(all.find((a) => a.type === "running")!.id);
  assert.equal(detail!.detailSource, "demo", "synthetic streams are labelled as demo");
  assert.ok(detail!.streams!.t.length > 300 && detail!.laps.length > 0);
  const saved = await demo.savePlan({ date: "2026-12-01", name: "Easy", type: "easy", targetDistanceKm: 8, targetDurationMin: null, targetPaceSecondsPerKm: null, targetHrZone: 2, description: "", objective: "", status: "planned", activityId: null, origin: "manual" });
  await demo.savePlan({ ...saved, name: "Easy 8" }, saved.id);
  assert.deepEqual((await demo.getPlans()).map((p) => p.name), ["Easy 8"]);
  await demo.deletePlan(saved.id);
  assert.equal((await demo.getPlans()).length, 0);

  let requests = 0;
  const personal = new PersonalDataProvider(async () => {
    requests++;
    return { activities: [run("2026-11-10"), run("2026-11-12", { type: "cycling" })], metrics: [day("2026-11-12", { hrv: null })], hrZones: null, lastSync: "2026-11-12T10:00:00Z" };
  });
  const [runsOnly, days] = await Promise.all([personal.getActivities(undefined, undefined, "running"), personal.getDailyMetrics("2026-11-12", "2026-11-12")]);
  assert.equal(requests, 1, "concurrent readers share one request");
  assert.equal(runsOnly.length, 1);
  assert.equal(days[0].hrv, null, "a missing measurement stays null");
  personal.invalidate();
  await personal.getHrZones();
  assert.equal(requests, 2);
  const failing = new PersonalDataProvider(async () => { throw new Error("offline"); });
  await assert.rejects(failing.getActivities());
});

import { regression2 } from "../src/analytics/stats";
import { readinessOn, recoveryResponse, signalsFor } from "../src/analytics/recovery";
import { buildActivityReport, comparableRuns, expectedHeartRate } from "../src/analytics/report";
import { aerobicTrend, buildState, formatMetric } from "../src/analytics/state";
import { demoDetail } from "../src/data/demoStreams";

test("two-predictor regression recovers known coefficients", () => {
  const points = Array.from({ length: 40 }, (_, i) => ({ x1: 9 + (i % 5) * 0.4, x2: i * 4, y: 0 }));
  for (const p of points) p.y = 80 + 7 * p.x1 - 0.05 * p.x2;
  const fit = regression2(points)!;
  assert.ok(Math.abs(fit.b1 - 7) < 1e-9 && Math.abs(fit.b2 + 0.05) < 1e-9 && fit.r2 > 0.999);
  assert.equal(regression2(points.slice(0, 4)), null, "too few points");
});

test("readiness is judged against the athlete's own baseline and says when data is missing", () => {
  const base = Array.from({ length: 75 }, (_, i) => day(shiftDate("2026-01-01", i), { hrv: 60 + (i % 5) - 2, restingHeartRate: 50 + (i % 3) - 1 }));
  const byDate = new Map(base.map((m) => [m.date, m]));
  const last = base[base.length - 1].date;
  const normal = readinessOn(last, base, [], [], byDate);
  assert.equal(normal.verdict, "ready");
  const tired = base.map((m, i) => (i === base.length - 1 ? { ...m, hrv: 40, restingHeartRate: 60 } : m));
  const low = readinessOn(last, tired, [], [], new Map(tired.map((m) => [m.date, m])));
  assert.equal(low.verdict, "rest", "two clearly worse overnight signals mean rest");
  assert.ok(low.reasons[0].includes("overnight hrv") && low.reasons[0].includes("resting heart rate"));
  const blind = base.map((m, i) => (i === base.length - 1 ? { ...m, hrv: null, sleep: { ...m.sleep, durationHours: null } } : m));
  assert.equal(readinessOn(last, blind, [], [], new Map(blind.map((m) => [m.date, m]))).verdict, "unknown", "no HRV and no sleep: no verdict");
  assert.equal(signalsFor("2026-01-05", byDate).find((s) => s.key === "hrv")!.baseline, null, "under 14 days is not a baseline");
});

test("post-processing reports compare a run only with earlier comparable runs", async () => {
  const data = await demoData();
  const analysis = analyse(data);
  const target = analysis.runs.filter((r) => r.kind === "easy").at(-1)!;
  const peers = comparableRuns(target, analysis.runs);
  assert.ok(peers.length >= 3);
  assert.ok(peers.every((p) => p.run.date <= target.run.date && Math.abs((p.run.distanceKm ?? 0) - target.run.distanceKm!) <= target.run.distanceKm! * 0.25));
  const expected = expectedHeartRate(target, analysis.runs)!;
  assert.ok(expected && expected.runs >= 8 && Math.abs(expected.actual - expected.expected - expected.residual) < 0.6);
  const report = buildActivityReport({ detail: demoDetail(target.run), runs: analysis.runs, metrics: data.metrics, load: analysis.load, zones: analysis.zones, plan: null })!;
  assert.ok(report.headline.length > 20 && report.comparisons.length >= 10);
  assert.ok(report.comparisons.every((c) => c.percentile === null || (c.percentile >= 0 && c.percentile <= 100)));
  assert.ok(report.conclusions.every((c) => c.text.length > 10));
  assert.equal(JSON.stringify(report).includes("NaN"), false);
  const first = analysis.runs[0];
  const lonely = buildActivityReport({ detail: { activity: first.run, laps: [], streams: null, detailSource: "none" }, runs: analysis.runs, metrics: data.metrics, load: analysis.load, zones: analysis.zones, plan: null })!;
  assert.ok(lonely.headline.includes("Not enough comparable"), "the first run has nothing to compare with");
  assert.ok(lonely.limits.length > 0);
});

test("the state is JSON-safe, explains every priority and never suggests hard work when most running is hard", async () => {
  const data = await demoData();
  const analysis = analyse(data);
  const state = buildState({ analysis, metrics: data.metrics, plans: [], strength: data.strength, today: analysis.end });
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state, "no functions or undefined-only values: the server stores it as JSON");
  assert.ok(state.summary.length >= 3 && state.focus.length <= 3 && state.habits.length >= 6);
  for (const f of state.focus) for (const field of [f.title, f.instead, f.why, f.howOften, f.measure]) assert.ok(field.length > 5);
  assert.ok(state.next && state.next.why.length > 0);
  assert.ok(state.keyMetrics.every((m) => m.trend.length === 26));
  assert.equal(formatMetric("pace", 300), "5:00/km");
  assert.ok(recoveryResponse(analysis.runs, data.metrics).every((r) => r.sessions >= 3));
  // An athlete whose running is almost all hard gets an easy run next, even when recovered.
  const hardOnly = { ...analysis, runs: analysis.runs.map((r) => ({ ...r, hard: true, kind: "tempo" as const, run: { ...r.run, hrZoneSeconds: [0, 60, 60, 900, 300] } })) };
  const hardState = buildState({ analysis: hardOnly, metrics: data.metrics, plans: [], strength: data.strength, today: analysis.end });
  assert.ok(hardState.next && hardState.next.type !== "quality", "no quality session suggested when easy running is under 60%");
  const trend = aerobicTrend(analysis.runs, analysis.end);
  assert.ok(trend && trend.runs >= 8 && Number.isFinite(trend.t));
});
