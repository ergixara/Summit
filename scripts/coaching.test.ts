/**
 * Coaching system tests: data validation, metric consistency, the adaptive
 * programme (progression, missed weeks, breaks, deloads, phase changes), insight
 * tracking, like-for-like comparisons and the coach's memory.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { Activity, DailyMetric, PlannedWorkout, RaceGoal } from "../src/data/types";
import { shiftDate, weekStart } from "../src/lib/dates";
import { analyse } from "../src/analytics/performance";
import { buildState } from "../src/analytics/state";
import { assess } from "../src/analytics/assessment";
import { buildProgramme, sessionsToPlans, type CoachHistory } from "../src/analytics/programme";
import { validateData } from "../src/analytics/quality";
import { weeklyDistance, runsPerWeek, longestRun, monotonyStrain, consistentWeeks } from "../src/analytics/definitions";
import { candidateInsights, trackInsights, buildReports, type Candidate } from "../src/analytics/insights";
import { comparePeriods } from "../src/analytics/compare";
import { answerQuestion, dataLimits, detectMode, evidencePack, renderAnswer, type CoachContext } from "../src/analytics/coachEngine";
import { trimpsFor } from "../src/analytics/strain";
import { Coach, uncitedNumbers } from "../server/coach";
import { openDatabase, Store } from "../server/db";

const zones = { floors: [100, 120, 140, 160, 180], maxHeartRate: 200, restingHeartRate: 50, lactateThresholdHeartRate: 170, method: "HR_MAX", source: "garmin" as const };
const TODAY = "2026-11-15"; // a Sunday

/** A runner with `perWeek` runs a week (Tue/Thu/Sat/Sun), one long run on Sunday, mostly easy, over `days` days ending at `end`. */
function history(opts: { end?: string; days?: number; perWeek?: number; km?: number; gapDays?: number; hard?: boolean } = {}) {
  const end = opts.end ?? TODAY, days = opts.days ?? 200, km = opts.km ?? 7;
  const runDays = [[1], [1, 5], [1, 3, 6], [1, 3, 5, 6], [0, 1, 3, 5, 6]][(opts.perWeek ?? 4) - 1]; // Monday = 0
  const activities: Activity[] = [];
  const metrics: DailyMetric[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = shiftDate(end, -i);
    const dow = (new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7;
    metrics.push({ date, restingHeartRate: 52 + (i % 3), hrv: 60 + (i % 5) - 2, stressScore: 25, respirationRate: 14, spo2: 97, bodyBattery: { max: 85, min: 20, endOfDay: 40 }, sleep: { durationHours: 7.6, score: 80, deepMinutes: 80, remMinutes: 100, lightMinutes: 250, awakeMinutes: 20, needMinutes: 480 } as DailyMetric["sleep"], steps: 9000, totalCalories: 2500, activeCalories: 600, weightKg: null, vo2Max: 48, trainingLoad: 0 });
    if (opts.gapDays && i < opts.gapDays) continue;
    if (!runDays.includes(dow)) continue;
    const long = dow === 6;
    const hard = opts.hard && dow === 3;
    const distance = long ? km * 1.6 : km;
    const pace = hard ? 300 : 360 - (days - i) * 0.05;
    const hr = hard ? 168 : 135 + (i % 4);
    const t = Math.round(distance * pace);
    activities.push({
      id: `r-${date}`, date, type: "running", sport: "running", title: long ? "Long run" : hard ? "Tempo" : "Easy run", startTimeLocal: `${date}T07:00:00`, startTimeUtc: `${date}T06:00:00Z`,
      distanceKm: distance, durationSeconds: t, movingSeconds: t, avgHeartRate: hr, maxHeartRate: hr + 15, avgPaceSecondsPerKm: pace, cadenceSpm: 166 + (hard ? 8 : 0), strideLengthM: 1000 / pace / (166 / 60), groundContactTimeMs: 260, verticalOscillationCm: 8, verticalRatio: 7.5, powerW: 250,
      calories: 500, trainingLoad: hard ? 140 : long ? 120 : 60, aerobicEffect: 3, effectLabel: hard ? "LACTATE_THRESHOLD" : "AEROBIC_BASE", avgTempC: 15, elevationGainMeters: distance * 8,
      hrZoneSeconds: hard ? [60, 300, 300, t - 660, 0] : [t * 0.2, t * 0.75, t * 0.05, 0, 0],
      bestEfforts: hard ? [{ distanceMeters: 1609, seconds: 470 }, { distanceMeters: 5000, seconds: 1560 }] as never : null,
      dynamics: long ? { movingSeconds: t, hrDriftPct: 3, decouplingPct: 3, paceFadePct: 1, paceVariabilityPct: 4, cadenceChangePct: -1, groundContactChangePct: 1, verticalOscillationChangePct: 0, strideChangePct: -1 } : null,
    } as Activity);
  }
  return { activities, metrics };
}

function coach(data: { activities: Activity[]; metrics: DailyMetric[] }, opts: { history?: CoachHistory; plans?: PlannedWorkout[]; today?: string; goal?: RaceGoal | null; recovery?: { date: string; score: number | null; confidence: string } | null } = {}) {
  const today = opts.today ?? TODAY;
  const analysis = analyse({ activities: data.activities, metrics: data.metrics, hrZones: zones, strength: [] });
  const state = buildState({ analysis, metrics: data.metrics, plans: opts.plans ?? [], strength: [], today });
  const assessment = assess({ analysis, activities: data.activities, metrics: data.metrics, state, strength: [], today });
  const programme = buildProgramme({ analysis, assessment, readiness: state.readiness, activities: data.activities, plans: opts.plans ?? [], history: opts.history ?? { blocks: [], evaluations: [] }, today, goal: opts.goal ?? null, recovery: opts.recovery ?? null });
  return { analysis, state, assessment, programme };
}
const plansFrom = (sessions: ReturnType<typeof sessionsToPlans>): PlannedWorkout[] => sessions.map((p, i) => ({ ...p, id: i + 1 }));

test("validation keeps stored data intact, removes duplicates and treats impossible values as missing", () => {
  const { activities, metrics } = history({ days: 30 });
  const dup = { ...activities[3], id: "dup", startTimeUtc: activities[3].startTimeUtc!.replace("06:00:00", "06:01:00") };
  const zeroDistance = { ...activities[5], id: "treadmill", startTimeUtc: "2026-11-01T18:00:00Z", distanceKm: 0, avgPaceSecondsPerKm: null };
  const badCadence = { ...activities[6], cadenceSpm: 85, avgTempC: 0 };
  const input = [...activities.slice(0, 5), dup, zeroDistance, badCadence, ...activities.slice(7)];
  const snapshot = JSON.stringify(input);
  const v = validateData(input, [...metrics, { ...metrics[0] }, { ...metrics[1], date: "2026-11-20", restingHeartRate: 400 }]);
  assert.equal(JSON.stringify(input), snapshot, "inputs are not mutated");
  assert.ok(!v.activities.some((a) => a.id === "dup"), "a second copy of the same run is excluded");
  assert.equal(v.report.counts.duplicate, 2, "the duplicate run and the duplicate day are reported");
  assert.equal(v.activities.find((a) => a.id === "treadmill")!.distanceKm, null, "zero distance on a run is missing, not zero");
  const cadence = v.activities.find((a) => a.id === badCadence.id)!;
  assert.equal(cadence.cadenceSpm, null, "single-leg cadence is ignored");
  assert.equal(cadence.avgTempC, 0, "0 °C is a real temperature");
  assert.equal(v.days.find((d) => d.date === "2026-11-20")!.restingHeartRate, null);
  assert.ok(v.report.runCoverage.find((c) => c.field === "cadenceSpm")!.present < v.report.runs);
});

test("volume metrics have one definition used everywhere", () => {
  const { activities, metrics } = history({ days: 120, perWeek: 3, km: 8 });
  const { state, assessment } = coach({ activities, metrics });
  assert.equal(state.keyMetrics.find((m) => m.key === "weeklyKm")!.current, weeklyDistance(activities, TODAY));
  assert.equal(assessment.numbers.weekly4w, weeklyDistance(activities, TODAY));
  assert.equal(state.keyMetrics.find((m) => m.key === "runsPerWeek")!.current, runsPerWeek(activities, TODAY));
  assert.equal(state.keyMetrics.find((m) => m.key === "longest")!.current, longestRun(activities, TODAY));
  assert.equal(consistentWeeks(activities, TODAY, 8), 100);
  assert.deepEqual(monotonyStrain([10, 10, 10, 10, 10, 10, 10]), { monotony: null, strain: null }, "no variation: monotony undefined, not infinite");
  assert.ok((monotonyStrain([0, 50, 0, 80, 0, 50, 120]).monotony ?? 0) > 0);
});

test("a consistent runner skips the rebuild and gets a structured, well-spaced week", () => {
  const data = history({ perWeek: 4, km: 9, hard: true });
  const { programme: p } = coach(data);
  assert.notEqual(p.block.phase, "rebuild");
  assert.equal(p.decision.decision, "start");
  const sessions = p.weeks[1].sessions.filter((s) => s.type !== "strength");
  assert.ok(sessions.length >= 3);
  const hard = sessions.filter((s) => ["tempo", "interval", "race"].includes(s.type)).map((s) => s.date).sort();
  for (let i = 1; i < hard.length; i++) assert.ok(Date.parse(hard[i]) - Date.parse(hard[i - 1]) >= 2 * 86400000, "hard sessions are never on consecutive days");
  const long = sessions.find((s) => s.type === "long")!;
  assert.equal((new Date(long.date + "T00:00:00Z").getUTCDay() + 6) % 7, 6, "the long run is on the athlete's usual long-run day");
  for (const s of sessions) {
    assert.ok(s.structure.main && s.structure.objective && s.structure.develops && s.structure.why, "every session has a purpose and structure");
    if (s.type === "easy") assert.match(s.structure.hr ?? "", /139 bpm/, "easy runs are capped at the top of zone 2");
  }
  const total = sessions.reduce((t, s) => t + (s.structure.distanceKm ?? 0), 0);
  assert.ok(Math.abs(total - p.weeks[1].targetKm) / p.weeks[1].targetKm < 0.35, `sessions add up to the weekly target (${total} vs ${p.weeks[1].targetKm})`);
  assert.ok(p.weeks[1].targetKm <= Math.round(p.weeks[0].targetKm * 1.1) + 2, "weekly volume grows at most about 10%");
});

test("after a break the old schedule is not resumed: the programme restarts with a rebuild", () => {
  const before = history({ perWeek: 4, km: 9, end: shiftDate(TODAY, -21) });
  const first = coach(before, { today: shiftDate(TODAY, -21) });
  assert.notEqual(first.programme.block.phase, "rebuild");
  const after = history({ perWeek: 4, km: 9, gapDays: 20 });
  const { programme: p } = coach(after, { history: first.programme.history });
  assert.equal(p.decision.decision, "resume");
  assert.equal(p.block.phase, "rebuild");
  assert.ok(p.history.blocks.some((b) => b.end !== null && b.closedReason?.includes("No run")), "the interrupted block is closed with the reason");
  assert.ok(p.weeks.flatMap((w) => w.sessions).every((s) => !["tempo", "interval"].includes(s.type)), "no hard sessions while rebuilding");
});

test("missed sessions reset volume to what was run; a completed week progresses; every 4th week is easier", () => {
  const data = history({ perWeek: 4, km: 8 });
  // The plan made two weeks ago covered last week (Mon-Sun before this one).
  const start = coach(data, { today: shiftDate(TODAY, -14) });
  const lastWeek = start.programme.weeks[1];
  assert.equal(lastWeek.start, shiftDate(weekStart(TODAY), -7));
  const planned = plansFrom(sessionsToPlans([lastWeek])).filter((p) => p.type !== "strength");
  // Only the first planned run of last week was done; this week's runs are there.
  const inLast = (a: Activity) => a.date >= lastWeek.start && a.date < weekStart(TODAY);
  const firstDone = data.activities.filter(inLast).slice(0, 1);
  const missed = { activities: [...data.activities.filter((a) => !inLast(a)), ...firstDone], metrics: data.metrics };
  const m = coach(missed, { history: start.programme.history, plans: planned });
  assert.equal(m.programme.decision.decision, "adjust-volume");
  // Every planned run done.
  const completed = coach(data, { history: start.programme.history, plans: planned });
  assert.ok(["progress", "keep", "change-next"].includes(completed.programme.decision.decision), completed.programme.decision.decision);
  assert.ok(m.programme.weeks[0].targetKm < completed.programme.weeks[0].targetKm, "missed week: lower target than a completed one");
  // Deload: a block that started three weeks ago is in its 4th week now.
  const history4: CoachHistory = { blocks: [{ id: "b", phase: "aerobic-base", start: shiftDate(weekStart(TODAY), -21), end: null, reason: "test", targets: [{ week: shiftDate(weekStart(TODAY), -7), km: 40, runs: 4, deload: false }] }], evaluations: [] };
  const d = coach(data, { history: history4 });
  assert.equal(d.programme.weeks[0].deload, true);
  assert.ok(d.programme.weeks[0].targetKm <= 32, "deload week is about 75% of the previous target");
});

test("a phase ends when its exit criteria are met, not after a fixed number of weeks", () => {
  const data = history({ perWeek: 5, km: 9, days: 240 });
  const longAgo = shiftDate(weekStart(TODAY), -8 * 7);
  const h: CoachHistory = { blocks: [{ id: "base", phase: "aerobic-base", start: longAgo, end: null, reason: "test", targets: [] }], evaluations: [] };
  const { programme: p } = coach(data, { history: h });
  assert.equal(p.decision.decision, "new-phase");
  assert.notEqual(p.block.phase, "aerobic-base");
  const notYet = coach(history({ perWeek: 2, km: 5, days: 240 }), { history: h }).programme;
  assert.notEqual(notYet.decision.decision, "new-phase", "unmet criteria keep the athlete in the phase");
});

test("insights are tracked as new, continuing, improving, worsening and resolved", () => {
  const c = (value: number): Candidate => ({ key: "intensity", area: "intensity", title: "Easy days run too hard", detail: "", tone: "bad", value, unit: "%", better: "higher", tolerance: 5, confidence: "high" });
  const d1 = trackInsights([c(20)], [], "2026-11-01");
  assert.equal(d1[0].status, "new");
  assert.equal(trackInsights([c(20)], d1, "2026-11-01")[0].status, "new", "re-running the same day does not change the status");
  const d2 = trackInsights([c(22)], d1, "2026-11-02");
  assert.equal(d2[0].status, "continuing");
  assert.equal(trackInsights([c(40)], d2, "2026-11-03")[0].status, "improving");
  assert.equal(trackInsights([c(10)], d2, "2026-11-03")[0].status, "worsening");
  const resolved = trackInsights([], d2, "2026-11-04");
  assert.equal(resolved[0].status, "resolved");
  assert.equal(resolved[0].resolvedOn, "2026-11-04");
  assert.equal(trackInsights([], resolved, "2027-02-01").length, 0, "resolved insights are dropped after 8 weeks");
});

test("reports describe changes and never compare across run types", () => {
  const data = history({ perWeek: 4, km: 8, hard: true });
  const { analysis, state, assessment, programme } = coach(data);
  const tracked = trackInsights(candidateInsights(analysis, state, assessment, data.metrics, data.activities, TODAY), [], TODAY);
  const reports = buildReports({ analysis, state, assessment, programme, tracked, metrics: data.metrics, activities: data.activities, today: TODAY });
  assert.deepEqual(reports.map((r) => r.kind), ["daily", "weekly", "monthly", "block"]);
  assert.ok(reports.every((r) => !JSON.stringify(r).includes("NaN") && !JSON.stringify(r).includes("undefined")));
  const cmp = comparePeriods(analysis.runs, data.metrics, { start: shiftDate(TODAY, -29), end: TODAY, label: "A" }, { start: shiftDate(TODAY, -59), end: shiftDate(TODAY, -30), label: "B" }, () => null);
  const easy = cmp.groups.find((g) => g.key === "easy")!, threshold = cmp.groups.find((g) => g.key === "threshold")!;
  assert.ok(easy.rows.find((r) => r.key === "hr")!.a! < 145 && threshold.rows.find((r) => r.key === "hr")!.a! > 160, "easy runs and tempo runs are compared separately");
  const warm = data.activities.map((a) => (a.date > shiftDate(TODAY, -30) ? { ...a, avgTempC: 28 } : a));
  const warmCmp = comparePeriods(analyse({ activities: warm, metrics: data.metrics, hrZones: zones, strength: [] }).runs, data.metrics, { start: shiftDate(TODAY, -29), end: TODAY, label: "A" }, { start: shiftDate(TODAY, -59), end: shiftDate(TODAY, -30), label: "B" }, () => null);
  assert.ok(warmCmp.groups[0].caveats.some((x) => x.includes("warmer")), "a temperature difference is flagged");
});

test("the coach picks the right analysis, answers in six parts and does not repeat rejected advice", () => {
  const cases: [string, string][] = [
    ["Should I run easy or do intervals tomorrow?", "daily"], ["What should I focus on this week?", "weekly"], ["Am I improving compared with last month?", "monthly"],
    ["Why is my pace not improving?", "plateau"], ["Is my heart rate improving at the same pace?", "aerobic"], ["What is my biggest weakness right now?", "weakness"],
    ["Should I increase my weekly mileage?", "volume"], ["How has my cadence changed?", "mechanics"], ["What did my last long run tell us?", "activity"],
    ["Am I ready for a faster training block?", "block"], ["How far am I from being marathon-ready?", "marathon"], ["Am I recovering properly?", "recovery"],
  ];
  for (const [q, mode] of cases) assert.equal(detectMode(q), mode, q);
  const data = history({ perWeek: 2, km: 6, days: 200 });
  const { analysis, state, assessment, programme } = coach(data);
  const insights = trackInsights(candidateInsights(analysis, state, assessment, data.metrics, data.activities, TODAY), [], TODAY);
  const ctx: CoachContext = { today: TODAY, demo: false, analysis, state, assessment, programme, insights, reports: [], activities: data.activities, metrics: data.metrics, recentReports: [], residualOf: () => null, memory: [], history: [] };
  for (const [q] of cases) {
    const a = answerQuestion(q, ctx);
    const text = renderAnswer(a);
    assert.ok(a.direct.length > 10 && !/undefined|NaN/.test(text), `${q}: ${text.slice(0, 120)}`);
  }
  const first = answerQuestion("Why is my pace not improving?", ctx);
  const freq = first.recommendations.find((r) => r.key === "frequency")!;
  assert.equal(freq.status, "new");
  const repeat = answerQuestion("Why is my pace not improving?", { ...ctx, memory: [{ key: "frequency", area: "volume", text: freq.text, firstGiven: "2026-11-01", lastGiven: "2026-11-01", times: 1, status: "open", statusAt: null, note: null }] });
  assert.match(repeat.recommendations.find((r) => r.key === "frequency")!.text, /Still the same advice as on 2026-11-01/, "unchanged advice is not presented as new");
  const rejected = answerQuestion("Why is my pace not improving?", { ...ctx, memory: [{ key: "frequency", area: "volume", text: freq.text, firstGiven: "2026-11-01", lastGiven: "2026-11-01", times: 1, status: "rejected", statusAt: "2026-11-02T10:00:00Z", note: "no time on weekdays" }] });
  assert.ok(!rejected.recommendations.some((r) => r.key === "frequency"), "rejected advice is not repeated");
  assert.ok(rejected.memoryNotes.some((n) => n.includes("declined") && n.includes("no time on weekdays")));
});

test("the pipeline is incremental, re-plans without touching your own or completed sessions, and the coach remembers", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { openDatabase, Store } = await import("../server/db.ts");
  const { runPostProcessing, coachContext } = await import("../server/analysis/pipeline.ts");
  const { Coach } = await import("../server/coach.ts");
  const store = new Store(openDatabase(path.join(mkdtempSync(path.join(tmpdir(), "summit-coach-")), "summit.db")));
  const data = history({ perWeek: 4, km: 8, days: 150 });
  for (const a of data.activities) store.upsertActivity("garmin", a.id, a);
  for (const m of data.metrics) store.putDay(m.date, m);
  store.setMeta("garmin.hrZones", zones);
  const first = runPostProcessing(store, { today: TODAY });
  assert.ok(first.analysed > 50 && first.planned > 0);
  const second = runPostProcessing(store, { today: TODAY });
  assert.equal(second.analysed, 0, "nothing is recomputed when nothing changed");
  assert.equal(second.skipped, first.analysed);
  assert.equal(runPostProcessing(store, { today: TODAY, force: true }).analysed, first.analysed, "a full recalculation recomputes every report");
  const coachPlans = store.listPlans().filter((p) => p.origin === "coach");
  assert.ok(coachPlans.length >= 3 && coachPlans.every((p) => p.structure?.main));
  // An own plan and a coach session marked done survive the next re-planning.
  const mine = store.createPlan({ date: shiftDate(TODAY, 3), name: "Parkrun with friends", type: "race", targetDistanceKm: 5, targetDurationMin: null, targetPaceSecondsPerKm: null, targetHrZone: null, description: "", objective: "", status: "planned", activityId: null, origin: "manual" });
  const kept = coachPlans[0];
  store.updatePlan(kept.id, { ...kept, status: "skipped" });
  runPostProcessing(store, { today: TODAY });
  const after = store.listPlans();
  assert.ok(after.some((p) => p.id === mine.id), "your own plan is kept");
  assert.ok(after.some((p) => p.id === kept.id && p.status === "skipped"), "a session you marked stays");
  assert.ok(!after.some((p) => p.origin === "coach" && p.date === mine.date && p.status === "planned"), "the coach plans around your own session");
  assert.equal(store.getMeta<{ blocks: unknown[] }>("coach.history")!.blocks.length, 1, "re-running the same day does not start new blocks");
  // Coach without an API key: Summit's engine answers and remembers its advice.
  const ctx = coachContext(store, TODAY)!;
  const reply = await new Coach(store, "", "").askPersonal("Why is my pace not improving?", ctx);
  assert.equal(reply.engine, "rules");
  assert.equal(reply.mode, "plateau");
  assert.ok(reply.answer.includes("**What to do**") || reply.recommendations.length === 0);
  assert.equal(store.listCoachMessages().filter((m) => m.mode === "plateau").length, 2);
  for (const r of reply.recommendations.filter((x) => !x.key.startsWith("session:"))) assert.ok(store.listMemory().some((m) => m.key === r.key), `remembered ${r.key}`);
  store.db.close();
});

// ── Goal races (Phase 2) ──────────────────────────────────────────────────
/** The test runner plus a recent 5 km effort of 22:30 on its last tempo day (VDOT about 43.5), so paces exist. */
function withEffort(data: { activities: Activity[]; metrics: DailyMetric[] }) {
  const last = [...data.activities].reverse().find((a) => a.title === "Tempo")!;
  return { ...data, activities: data.activities.map((a) => (a === last ? { ...a, bestEfforts: { "1000": 262, "1609": 425, "5000": 1350 } } : a)) };
}
const raceGoal = (extra: Partial<RaceGoal> = {}): RaceGoal => ({ distance: "10k", date: "2027-02-14", name: "City 10K", runsPerWeek: 4, planWeeks: null, targetSeconds: null, setOn: TODAY, ...extra });

test("with a goal race the phase follows the race calendar, with your runs per week and paces from current fitness", () => {
  const data = withEffort(history({ perWeek: 4, km: 9, hard: true }));
  const { programme: p } = coach(data, { goal: raceGoal({ runsPerWeek: 5 }) });
  // 10K on Sunday 14 Feb; race week 8 Feb; this week 9 Nov → 13 weeks → 14-week plan:
  // taper 1; 13 × (0.3, 0.2, 0.25, 0.25) = 3.9, 2.6, 3.25, 3.25 → 3, 2, 3, 3 = 11, +2 to remainders 0.9, 0.6 → 4, 3, 3, 3.
  assert.equal(p.race!.planWeeks, 14);
  assert.deepEqual(p.race!.phases.map((x) => [x.phase, x.weeks]), [["aerobic-base", 4], ["speed", 3], ["threshold", 3], ["race-specific", 3], ["taper", 1]]);
  assert.equal(p.block.phase, "aerobic-base", "week 1 of the plan is base");
  assert.match(p.goal, /10K \(City 10K\) on 2027-02-14/);
  assert.equal(p.weeks[1].runs, 5, "the chosen runs per week");
  const easy = p.weeks[1].sessions.find((s) => s.type === "easy")!;
  const zone = p.paces!.zones[0];
  assert.equal(easy.structure.paceSeconds, Math.round((zone.fast + zone.slow) / 2), "easy pace target = middle of the Daniels easy band");
  assert.equal(sessionsToPlans([p.weeks[1]]).find((x) => x.type === "easy")!.targetPaceSecondsPerKm, easy.structure.paceSeconds, "the target reaches the calendar");
  assert.ok(p.roadmap.every((r) => r.why.includes("week")), "the roadmap is the race calendar");
});

test("race-specific weeks practise race pace; race week has a tune-up, a shakeout and the race", () => {
  const data = withEffort(history({ perWeek: 4, km: 9, hard: true, end: "2027-01-24" }));
  const specific = coach(data, { today: "2027-01-24", goal: raceGoal() }).programme;
  assert.equal(specific.block.phase, "race-specific");
  const racePace = specific.weeks.flatMap((w) => w.sessions).find((s) => s.structure.kind === "race-pace")!;
  assert.ok(racePace, "a race-pace session is planned");
  assert.equal(racePace.structure.paceSeconds, specific.race!.pace!.paceSeconds, "at 10K pace from current VDOT");
  const raceWeek = coach(withEffort(history({ perWeek: 4, km: 9, hard: true, end: "2027-02-08" })), { today: "2027-02-08", goal: raceGoal() }).programme;
  assert.equal(raceWeek.race!.status, "race-week");
  const sessions = raceWeek.weeks[0].sessions;
  assert.equal(sessions.find((s) => s.type === "race")?.date, "2027-02-14", "the race is on race day");
  assert.ok(sessions.some((s) => s.date === "2027-02-13" && s.type === "easy" && s.structure.distanceKm === 3), "3 km shakeout the day before");
  assert.ok(sessions.some((s) => s.date === "2027-02-10" && s.structure.kind === "race-pace"), "tune-up four days before");
  assert.ok(!sessions.some((s) => s.type === "long"), "no long run in race week");
  assert.equal(raceWeek.weeks[1].focus.includes("Race week"), false);
  assert.ok(raceWeek.weeks[1].sessions.every((s) => !["tempo", "interval", "race"].includes(s.type)), "the week after the race is easy recovery");
  const after = coach(history({ perWeek: 4, km: 9, hard: true, end: "2027-02-16" }), { today: "2027-02-16", goal: raceGoal() }).programme;
  assert.equal(after.block.phase, "recovery");
});

test("a low recovery score replaces the key session; a missed key session is repeated, not stacked", () => {
  const data = history({ perWeek: 4, km: 9, hard: true });
  const low = coach(data, { goal: raceGoal(), recovery: { date: TODAY, score: 20, confidence: "high" } }).programme;
  const base = coach(data, { goal: raceGoal() });
  // Recovery needs an ongoing block: evaluate the week after the plan started.
  const next = coach(data, { goal: raceGoal(), history: base.programme.history, recovery: { date: TODAY, score: 20, confidence: "high" } }).programme;
  assert.equal(next.decision.decision, "recovery");
  assert.ok(next.decision.reasons[0].includes("recovery score 20/100"));
  assert.ok(next.decision.signals.some((s) => s.label.startsWith("Recovery score") && s.status === "bad"));
  assert.ok(low.decision.signals.some((s) => s.label.startsWith("Recovery score")));
  // A low-confidence or old score is shown but not acted on.
  const ignored = coach(data, { goal: raceGoal(), history: base.programme.history, recovery: { date: shiftDate(TODAY, -5), score: 20, confidence: "high" } }).programme;
  assert.notEqual(ignored.decision.decision, "recovery");
  assert.ok(ignored.decision.signals.some((s) => s.value.includes("too old")));
  // Last week's coach tempo on Thursday was not run (no run within a day).
  const thursday = shiftDate(weekStart(TODAY), -4);
  const plans: PlannedWorkout[] = [{ id: 1, date: thursday, name: "Tempo run", type: "tempo", targetDistanceKm: 9, targetDurationMin: null, targetPaceSecondsPerKm: null, targetHrZone: 4, description: "", objective: "", status: "planned", activityId: null, origin: "coach" }];
  const skipped = { activities: data.activities.filter((a) => Math.abs(Date.parse(a.date) - Date.parse(thursday)) > 86400000), metrics: data.metrics };
  const missed = coach(skipped, { goal: raceGoal(), history: base.programme.history, plans }).programme;
  assert.ok(missed.decision.reasons.some((r) => r.startsWith("Missed tempo run")), missed.decision.reasons.join(" | "));
  assert.ok(missed.decision.signals.some((s) => s.label.startsWith("Key sessions missed")));
});

test("without a goal the open-ended programme is unchanged", () => {
  const data = history({ perWeek: 4, km: 9, hard: true });
  const p = coach(data).programme;
  assert.equal(p.race, null);
  assert.match(p.goal, /marathon/);
});

// ── AI coach (Phase 3) ────────────────────────────────────────────────────
/** A full coaching context with strain and recovery, as the server builds it. */
function coachCtx(data: { activities: Activity[]; metrics: DailyMetric[] }, opts: { today?: string; goal?: RaceGoal | null } = {}): CoachContext {
  const today = opts.today ?? TODAY;
  const analysis = analyse({ activities: data.activities, metrics: data.metrics, hrZones: zones, strength: [] });
  const { trimps, maxHr } = trimpsFor(data.activities, data.metrics, zones, "male");
  const state = buildState({ analysis, metrics: data.metrics, plans: [], strength: [], today, strain: { trimps, maxHr, sex: "male", sexSource: "default" } });
  const assessment = assess({ analysis, activities: data.activities, metrics: data.metrics, state, strength: [], today });
  const programme = buildProgramme({ analysis, assessment, readiness: state.readiness, activities: data.activities, plans: [], history: { blocks: [], evaluations: [] }, today, goal: opts.goal ?? null });
  return { today, demo: false, analysis, state, assessment, programme, insights: [], reports: [], activities: data.activities, metrics: data.metrics, recentReports: [], residualOf: () => null, memory: [], history: [] };
}
/** A stand-in for the Anthropic client: records the request and returns a fixed reply. */
function fakeClient(reply: { text?: string; stop?: string }) {
  const calls: { system: { text: string }[]; messages: { content: string }[] }[] = [];
  const client = { beta: { messages: { stream: (params: never) => { calls.push(params); return { finalMessage: async () => ({ model: "claude-opus-5-5", stop_reason: reply.stop ?? "end_turn", content: reply.text === undefined ? [] : [{ type: "text", text: reply.text }] }) }; } } } };
  return { client: client as never, calls };
}
const tempStore = () => new Store(openDatabase(":memory:"));

test("rule-based answers use the recovery score and strain, with sources, and say what the data cannot tell", () => {
  const data = history({ perWeek: 4, km: 9, hard: true });
  const ctx = coachCtx(data);
  const scored = [...ctx.state.strain!.days].reverse().find((d) => d.recovery.score !== null)!;
  const rec = answerQuestion("Am I recovering properly?", ctx);
  assert.equal(rec.mode, "recovery");
  assert.ok(rec.direct.includes(`Recovery score ${scored.recovery.score}/100 on ${scored.date}`), rec.direct);
  assert.ok(rec.evidence.some((e) => e.label.startsWith("Recovery score, morning of") && e.source === "summit"));
  assert.ok(rec.evidence.some((e) => e.label.startsWith("Overnight HRV") && e.source === "garmin"));
  assert.ok(rec.evidence.some((e) => e.label.startsWith("Strain, 7 days") && e.value.includes("TRIMP")));
  const text = renderAnswer(rec);
  assert.match(text, /\(Summit calculation\)/);
  assert.match(text, /\(Garmin\)/);
  assert.match(text, /What the data can't tell/, "the synthetic data has fewer than 20 sleep-run pairs, which is stated");
  // Data up to date and complete: no staleness warning.
  assert.ok(!rec.limits.some((l) => l.startsWith("No watch data since")));
});

test("insufficient data is stated plainly: stale watch data, missing HRV, no recovery score", () => {
  const data = history({ perWeek: 4, km: 9, hard: true });
  // Five days after the last recorded day.
  const stale = dataLimits(coachCtx(data, { today: shiftDate(TODAY, 5) }), "daily");
  assert.ok(stale.some((l) => l === `No watch data since ${TODAY} (5 days): today's recovery and last night's sleep are not known, so advice for today rests on older data.`), stale.join(" | "));
  // HRV missing on the last 10 nights.
  const noHrv = { ...data, metrics: data.metrics.map((m, i) => (i >= data.metrics.length - 10 ? { ...m, hrv: null } : m)) };
  const limits = dataLimits(coachCtx(noHrv), "recovery");
  assert.ok(limits.some((l) => l.startsWith("Overnight HRV was recorded on only 4 of the last 14 nights")), limits.join(" | "));
  // Last night: no HRV and no sleep, only resting HR → no score, and the answer says so.
  const last = data.metrics.length - 1;
  const blank = { ...data, metrics: data.metrics.map((m, i) => (i === last ? { ...m, hrv: null, sleep: { ...m.sleep, durationHours: null, respirationRate: null } } : m)) };
  const daily = answerQuestion("Should I run today?", coachCtx(blank));
  assert.ok(daily.limits.some((l) => l.startsWith(`No recovery score for ${TODAY}`)), daily.limits.join(" | "));
  assert.ok(renderAnswer(daily).includes("No recovery score for"));
  // No daily data at all.
  assert.ok(dataLimits(coachCtx({ ...data, metrics: [] }), "general").includes("No daily health data (HRV, sleep, resting heart rate) has been recorded."));
});

test("the evidence for the AI coach carries scores, the race plan, recent data and data limits", () => {
  const data = history({ perWeek: 4, km: 9, hard: true });
  const ctx = coachCtx(data, { goal: raceGoal() });
  const answer = answerQuestion("How far am I from race-ready?", ctx);
  assert.equal(answer.mode, "marathon");
  assert.match(answer.direct, /^10K \(City 10K\) on 2027-02-14: 13 weeks to go/);
  type Pack = { scores: { days: { date: string }[] }; racePlan: { goal: RaceGoal; source: string }; recentData: { days: unknown[]; runs: { date: string }[] }; dataLimits: string[] };
  const pack = evidencePack(answer, ctx) as unknown as Pack;
  assert.equal(pack.scores.days.length, 14);
  assert.equal(pack.scores.days.at(-1).date, TODAY);
  assert.ok("recovery" in pack.scores.days.at(-1)! && "strainTrimp" in pack.scores.days.at(-1)!);
  assert.equal(pack.racePlan.goal.name, "City 10K");
  assert.equal(pack.racePlan.source, "summit");
  assert.equal(pack.recentData.days.length, 14);
  assert.equal(pack.recentData.runs[0].date >= pack.recentData.runs[1].date, true, "newest run first");
  assert.deepEqual(pack.dataLimits, answer.limits);
});

test("citation check: numbers in an AI answer must come from the evidence", () => {
  const evidence = { hrv: 38, rhr: 59.4, score: 35, pace: "5:39/km", time: "1:59:03", debt: 11.08, date: "2026-11-25" };
  assert.deepEqual(uncitedNumbers("HRV 38 ms on 2026-11-25 (Garmin), resting HR 59.4, score 35/100, debt 11.1 h, pace 5:39/km, 1:59:03.", evidence), [], "copied and rounded values pass; dates are ignored");
  assert.deepEqual(uncitedNumbers("1. Run 3 times this week. 2. Sleep 8 h.", evidence), [], "small counts and list numbers are ignored");
  assert.deepEqual(uncitedNumbers("Your VO2 max is 61.2 and your 10K would be 41:30.", evidence), ["61.2", "41:30"]);
});

test("the AI coach gets the new evidence and rules; invented numbers are flagged; without a key the rules answer", async () => {
  const data = history({ perWeek: 4, km: 9, hard: true });
  const ctx = coachCtx(data);
  const scored = [...ctx.state.strain!.days].reverse().find((d) => d.recovery.score !== null)!;
  const honest = fakeClient({ text: `Recovery score ${scored.recovery.score}/100 on ${scored.date} (Summit). Data limits: none that matter.` });
  const ok = await new Coach(tempStore(), "", "claude-opus-5-5", honest.client).askPersonal("Am I recovering properly?", ctx);
  assert.equal(ok.engine, "claude");
  assert.ok(!ok.answer.includes("Summit check"), ok.answer);
  const sent = honest.calls[0];
  assert.match(sent.system[0].text, /Cite each number with its date and source/);
  assert.match(sent.system[0].text, /Data limits/);
  assert.match(sent.messages.at(-1)!.content, /"scores":\{/);
  assert.match(sent.messages.at(-1)!.content, /"dataLimits":/);
  const inventive = fakeClient({ text: `Recovery score ${scored.recovery.score}/100. Your lactate threshold is 171.3 bpm.` });
  const flagged = await new Coach(tempStore(), "", "claude-opus-5-5", inventive.client).askPersonal("Am I recovering properly?", ctx);
  assert.match(flagged.answer, /Summit check: 171.3 does not appear in the evidence/);
  // No API key: the rule-based answer, unchanged.
  const rules = await new Coach(tempStore(), "", "claude-opus-5-5").askPersonal("Am I recovering properly?", ctx);
  assert.equal(rules.engine, "rules");
  assert.equal(rules.answer, renderAnswer(answerQuestion("Am I recovering properly?", ctx)));
  assert.equal(rules.notice, null);
  // A refusal falls back to the rule-based answer with a notice.
  const refused = await new Coach(tempStore(), "", "claude-opus-5-5", fakeClient({ stop: "refusal" }).client).askPersonal("Am I recovering properly?", ctx);
  assert.equal(refused.engine, "rules");
  assert.match(refused.notice ?? "", /declined/);
});
