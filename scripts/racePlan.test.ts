// Goal-race plans (src/analytics/racePlan.ts). Expected values are worked out by hand
// in the comments; race times are checked against Daniels' published VDOT table.
import assert from "node:assert/strict";
import test from "node:test";
import type { RaceGoal } from "../src/data/types";
import { allocatePhases, buildRacePlan, DISTANCE_SPECS, phaseOn, taperFactor } from "../src/analytics/racePlan";

const goal = (extra: Partial<RaceGoal> = {}): RaceGoal => ({ distance: "half", date: "2027-04-11", name: "", runsPerWeek: 4, planWeeks: null, targetSeconds: null, setOn: null, ...extra });
const fit = { vdot: { value: 50, certainty: "high" }, weekly4w: 35, weekly8w: 35, longest8w: 18 };
const weeks = (list: { phase: string; weeks: number }[]) => list.map((p) => `${p.phase}×${p.weeks}`).join(" ");

test("phases split the weeks to race day by distance, taper last", () => {
  // Half, 19 weeks: taper 2; 17 left × (0.25, 0.30, 0.25, 0.20) = 4.25, 5.1, 4.25, 3.4 → 4, 5, 4, 3 = 16;
  // the spare week goes to the largest remainder (0.4, race-specific) → 4, 5, 4, 4.
  assert.equal(weeks(allocatePhases(DISTANCE_SPECS.half, 19)), "aerobic-base×4 threshold×5 half-endurance×4 race-specific×4 taper×2");
  // Marathon, 16 weeks: taper 3 (16 ≥ 14); 13 × (0.2, 0.15, 0.3, 0.35) = 2.6, 1.95, 3.9, 4.55 → 2, 1, 3, 4 = 10;
  // 3 spare weeks to remainders 0.95, 0.9, 0.6 → threshold 2, marathon base 4, aerobic base 3.
  assert.equal(weeks(allocatePhases(DISTANCE_SPECS.marathon, 16)), "aerobic-base×3 threshold×2 marathon-base×4 marathon-specific×4 taper×3");
  // 5K in 3 weeks: taper 1; 2 weeks cannot hold 3 phases, so the earliest (base) is dropped.
  assert.equal(weeks(allocatePhases(DISTANCE_SPECS["5k"], 3)), "speed×1 race-specific×1 taper×1");
  // Race this week: taper only.
  assert.equal(weeks(allocatePhases(DISTANCE_SPECS["10k"], 1)), "taper×1");
  for (const n of [1, 2, 5, 8, 12, 19, 24]) for (const d of ["5k", "10k", "half", "marathon"] as const)
    assert.equal(allocatePhases(DISTANCE_SPECS[d], n).reduce((s, p) => s + p.weeks, 0), n, `${d} in ${n} weeks adds up`);
});

test("the plan counts back from race week and stays anchored as weeks pass", () => {
  // Race Sunday 11 April 2027 → race week starts Monday 5 April. Today Thursday 3 December → this week 30 November.
  // 5 April − 30 November = 126 days = 18 weeks, so 19 plan weeks including race week.
  const plan = buildRacePlan(goal({ setOn: "2026-12-03" }), "2026-12-03", fit);
  assert.equal(plan.raceWeek, "2027-04-05");
  assert.equal(plan.weeksToRace, 18);
  assert.equal(plan.planWeeks, 19);
  assert.equal(plan.planStart, "2026-11-30");
  assert.equal(plan.weekOfPlan, 1);
  assert.equal(phaseOn(plan, "2026-11-30")!.phase, "aerobic-base");
  assert.equal(phaseOn(plan, "2027-04-05")!.phase, "taper");
  // Fifteen weeks later the same plan is in week 16, race-specific: the phases did not shrink.
  const later = buildRacePlan(goal({ setOn: "2026-12-03" }), "2027-03-17", fit);
  assert.equal(later.planWeeks, 19);
  assert.equal(later.weekOfPlan, 16);
  assert.equal(phaseOn(later, "2027-03-15")!.phase, "race-specific");
  // A chosen plan length starts the race plan later: 12 weeks → starts 12 weeks before race week's end.
  const short = buildRacePlan(goal({ planWeeks: 12, setOn: "2026-12-03" }), "2026-12-03", fit);
  assert.equal(short.planStart, "2027-01-18", "5 April − 11 weeks");
  assert.equal(short.status, "before-plan");
  assert.equal(buildRacePlan(goal(), "2027-04-07", fit).status, "race-week");
  assert.equal(buildRacePlan(goal(), "2027-04-12", fit).status, "after-race");
});

test("race pace and equivalent times follow Daniels' VDOT table", () => {
  // Daniels' table for VDOT 50: half marathon 1:31:35 (5495 s), 10K 41:21 (2481 s), marathon 3:10:49 (11449 s).
  const half = buildRacePlan(goal(), "2026-12-03", fit).pace!;
  assert.ok(Math.abs(half.equivalentSeconds - 5495) <= 10, `half ${half.equivalentSeconds}`);
  assert.equal(half.paceSeconds, Math.round(half.equivalentSeconds / 21.0975));
  // Endurance readiness: 18 km long run of 18 needed, 35 km of 35 → 1.0, so realistic = equivalent.
  assert.equal(half.enduranceReadiness, 1);
  assert.equal(half.realisticSeconds, half.equivalentSeconds);
  const tenK = buildRacePlan(goal({ distance: "10k" }), "2026-12-03", fit).pace!;
  assert.ok(Math.abs(tenK.equivalentSeconds - 2481) <= 10, `10K ${tenK.equivalentSeconds}`);
  // Less endurance: long run 9 of 18 km (0.5 × 0.5) and 17.5 of 35 km a week (0.5 × 0.5) → readiness 0.5;
  // realistic = equivalent × (1 + 0.06 × (1 − 0.5)) = equivalent × 1.03.
  const thin = buildRacePlan(goal(), "2026-12-03", { ...fit, weekly8w: 17.5, longest8w: 9 }).pace!;
  assert.equal(thin.enduranceReadiness, 0.5);
  assert.ok(Math.abs(thin.realisticSeconds - thin.equivalentSeconds * 1.03) <= 1);
  const marathon = buildRacePlan(goal({ distance: "marathon" }), "2026-12-03", fit).pace!;
  assert.ok(Math.abs(marathon.equivalentSeconds - 11449) <= 15, `marathon ${marathon.equivalentSeconds}`);
});

test("a target time is judged against current fitness and the time available", () => {
  // 1:30:00 for a half needs VDOT 51.0. Current 50 (full endurance). Gap 1.0; in 18 weeks about 18 ÷ 6 = 3 points
  // are plausible, so the target is realistic.
  const realistic = buildRacePlan(goal({ targetSeconds: 5400 }), "2026-12-03", fit).target!;
  assert.equal(realistic.requiredVdot, 51);
  assert.equal(realistic.vdotGap, 1);
  assert.equal(realistic.possibleGain, 3);
  assert.equal(realistic.verdict, "realistic");
  // 25:00 for a 5K needs VDOT 38.3; current 36.8 → gap 1.5; 2 weeks → 0.3 plausible; 1.5 > 2 × 0.3 → unlikely.
  const unlikely = buildRacePlan(goal({ distance: "5k", date: "2026-12-20", targetSeconds: 1500 }), "2026-12-03", { ...fit, vdot: { value: 36.8, certainty: "low" } }).target!;
  assert.equal(unlikely.requiredVdot, 38.3);
  assert.equal(unlikely.verdict, "unlikely by this date");
  assert.equal(buildRacePlan(goal({ targetSeconds: 6000 }), "2026-12-03", fit).target!.verdict, "within current fitness");
  // Without a measured VDOT, no verdict is invented.
  const unknown = buildRacePlan(goal({ targetSeconds: 5400 }), "2026-12-03", { ...fit, vdot: null });
  assert.equal(unknown.target!.verdict, null);
  assert.equal(unknown.pace, null);
  assert.ok(unknown.warnings.some((w) => w.includes("No hard effort")));
});

test("warnings: too little time, too little base, and a marathon that is not advisable", () => {
  const close = buildRacePlan(goal({ distance: "5k", date: "2026-12-20" }), "2026-12-03", fit);
  assert.ok(close.warnings.some((w) => w.includes("shorter than the 6 weeks")));
  const lowBase = buildRacePlan(goal(), "2026-12-03", { ...fit, weekly4w: 6.3 });
  assert.ok(lowBase.warnings.some((w) => w.includes("6.3 km a week")));
  const marathon = buildRacePlan(goal({ distance: "marathon", date: "2027-03-14" }), "2026-12-03", { ...fit, weekly4w: 10 });
  assert.ok(marathon.warnings.some((w) => w.includes("not advisable")));
  assert.deepEqual(buildRacePlan(goal(), "2026-12-03", fit).warnings, [], "a fit runner with 19 weeks gets no warnings");
});

test("taper volume steps down to race week", () => {
  const plan = buildRacePlan(goal({ setOn: "2026-12-03" }), "2026-12-03", fit);
  // Half-marathon taper is 2 weeks: 75% of peak, then 50% in race week.
  assert.equal(taperFactor(plan, "2027-03-29"), 0.75);
  assert.equal(taperFactor(plan, "2027-04-05"), 0.5);
  assert.equal(taperFactor(plan, "2027-03-22"), 1, "not tapering yet");
  // A 2-week marathon taper uses the last two of the three steps (65%, 45%).
  const m = buildRacePlan(goal({ distance: "marathon", date: "2027-01-17", setOn: "2026-12-03" }), "2026-12-03", fit);
  const taper = m.phases.find((p) => p.phase === "taper")!;
  assert.equal(taper.weeks, 2);
  assert.equal(taperFactor(m, taper.start), 0.65);
});
