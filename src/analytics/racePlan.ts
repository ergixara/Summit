/**
 * A plan towards a goal race, built on the coaching programme's phases.
 *
 * Structure follows Daniels' four-phase approach (foundation, early quality,
 * transition quality, final quality and taper): the weeks to race day are
 * split into phases by distance, counting back from the race. Paces come from
 * your current VDOT (best recent effort), never from the goal time: you train
 * at the fitness you have, and the plan says whether the goal fits it.
 * Pure: goal and numbers in, plan out.
 */
import { GOAL_LABEL, GOAL_METRES, type GoalDistance, type RaceGoal } from "../data/types.ts";
import { shiftDate, weekStart } from "../lib/dates.ts";
import { enduranceReadiness } from "./definitions.ts";
import { timeForVdot, vdot as vdotOf } from "./running.ts";
import { round } from "./stats.ts";

export type RacePhase = "aerobic-base" | "speed" | "threshold" | "half-endurance" | "marathon-base" | "marathon-specific" | "race-specific" | "taper";

export interface DistanceSpec {
  /** Shortest plan that is still a proper build (weeks, race week included). */
  minWeeks: number;
  taperWeeks: (planWeeks: number) => number;
  /** Peak weekly distance and long run a plan for this distance aims for (Summit caps, from common coaching practice). */
  peakKm: number;
  longPeakKm: number;
  /** Phases before the taper and the share of those weeks each takes. */
  split: [RacePhase, number][];
  /** Weekly distance that makes a comfortable starting point for this plan. */
  startKm: number;
  /** Volume multipliers for the taper weeks, race week last. */
  taper: number[];
}
export const DISTANCE_SPECS: Record<GoalDistance, DistanceSpec> = {
  "5k": { minWeeks: 6, taperWeeks: () => 1, peakKm: 45, longPeakKm: 14, startKm: 15, taper: [0.6], split: [["aerobic-base", 0.3], ["speed", 0.35], ["race-specific", 0.35]] },
  "10k": { minWeeks: 8, taperWeeks: () => 1, peakKm: 50, longPeakKm: 16, startKm: 20, taper: [0.6], split: [["aerobic-base", 0.3], ["speed", 0.2], ["threshold", 0.25], ["race-specific", 0.25]] },
  half: { minWeeks: 10, taperWeeks: () => 2, peakKm: 60, longPeakKm: 21, startKm: 25, taper: [0.75, 0.5], split: [["aerobic-base", 0.25], ["threshold", 0.3], ["half-endurance", 0.25], ["race-specific", 0.2]] },
  marathon: { minWeeks: 16, taperWeeks: (n) => (n >= 14 ? 3 : 2), peakKm: 75, longPeakKm: 32, startKm: 35, taper: [0.8, 0.65, 0.45], split: [["aerobic-base", 0.2], ["threshold", 0.15], ["marathon-base", 0.3], ["marathon-specific", 0.35]] },
};

export interface PlanPhase {
  phase: RacePhase;
  /** Monday of the first and last week. */
  start: string;
  end: string;
  weeks: number;
}

/**
 * Splits `total` weeks into phases. The taper (race week included) comes last; the
 * rest is shared by `split` with largest-remainder rounding. When weeks are short,
 * the earliest phases are dropped first so race-specific work is kept.
 */
export function allocatePhases(spec: DistanceSpec, total: number): { phase: RacePhase; weeks: number }[] {
  if (total <= 0) return [];
  const taper = Math.min(total, spec.taperWeeks(total));
  const rest = total - taper;
  let split = spec.split;
  while (split.length > rest && split.length > 1) split = split.slice(1);
  const shareTotal = split.reduce((s, [, f]) => s + f, 0);
  const exact = split.map(([phase, f]) => ({ phase, exact: (f / shareTotal) * rest }));
  const out = exact.map((e) => ({ phase: e.phase, weeks: Math.floor(e.exact), frac: e.exact - Math.floor(e.exact) }));
  let left = rest - out.reduce((s, o) => s + o.weeks, 0);
  for (const o of [...out].sort((a, b) => b.frac - a.frac)) if (left > 0) { o.weeks++; left--; }
  // Every kept phase gets at least a week when there are enough weeks; borrow from the longest.
  for (const o of out) if (o.weeks === 0 && rest >= out.length) {
    const donor = out.reduce((m, x) => (x.weeks > m.weeks ? x : m));
    donor.weeks--; o.weeks++;
  }
  return [...out.filter((o) => o.weeks > 0).map(({ phase, weeks }) => ({ phase, weeks })), { phase: "taper" as const, weeks: taper }];
}

export type RacePlanStatus = "before-plan" | "in-plan" | "race-week" | "after-race";
export type TargetVerdict = "within current fitness" | "realistic" | "ambitious" | "unlikely by this date";

export interface RacePlan {
  goal: RaceGoal;
  label: string;
  metres: number;
  status: RacePlanStatus;
  /** Monday of race week. */
  raceWeek: string;
  /** Whole weeks from this week to race week (0 = race this week). */
  weeksToRace: number;
  planStart: string;
  planWeeks: number;
  /** 1-based week of the plan this week is, or null outside it. */
  weekOfPlan: number | null;
  phases: PlanPhase[];
  spec: DistanceSpec;
  /** From your current VDOT. Equivalent: Daniels' time for that VDOT; realistic: adjusted for missing endurance (half, marathon). */
  pace: { vdot: number; certainty: string; equivalentSeconds: number; realisticSeconds: number; paceSeconds: number; enduranceReadiness: number | null } | null;
  target: { seconds: number; paceSeconds: number; requiredVdot: number; vdotGap: number | null; possibleGain: number; verdict: TargetVerdict | null; note: string } | null;
  warnings: string[];
}

export interface RacePlanInput {
  vdot: { value: number; certainty: string } | null;
  weekly4w: number;
  weekly8w: number;
  longest8w: number;
}

/** Summit rule of thumb for target-time judgements: about one VDOT point per six weeks of consistent training. */
export const VDOT_GAIN_PER_WEEK = 1 / 6;
const ENDURANCE_K: Partial<Record<GoalDistance, number>> = { half: 0.06, marathon: 0.15 };
const clock = (s: number) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.round(s % 60); return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`; };

export function buildRacePlan(goal: RaceGoal, today: string, input: RacePlanInput): RacePlan {
  const spec = DISTANCE_SPECS[goal.distance];
  const label = GOAL_LABEL[goal.distance];
  const metres = GOAL_METRES[goal.distance];
  const thisWeek = weekStart(today);
  const raceWeek = weekStart(goal.date);
  const weeksToRace = Math.max(0, Math.round((Date.parse(raceWeek) - Date.parse(thisWeek)) / (7 * 86400000)));
  const available = weeksToRace + 1;
  // The plan is anchored to the week the goal was set, so its phases do not shrink as race day approaches.
  const anchor = goal.setOn && goal.setOn <= today ? weekStart(goal.setOn) : thisWeek;
  const fromAnchor = Math.max(1, Math.round((Date.parse(raceWeek) - Date.parse(anchor)) / (7 * 86400000)) + 1);
  const planWeeks = Math.max(1, Math.min(goal.planWeeks ?? fromAnchor, fromAnchor));
  const planStart = shiftDate(raceWeek, -(planWeeks - 1) * 7);
  const phases: PlanPhase[] = [];
  let cursor = planStart;
  for (const { phase, weeks } of allocatePhases(spec, planWeeks)) {
    phases.push({ phase, start: cursor, end: shiftDate(cursor, (weeks - 1) * 7), weeks });
    cursor = shiftDate(cursor, weeks * 7);
  }
  const status: RacePlanStatus = today > goal.date ? "after-race" : thisWeek === raceWeek ? "race-week" : thisWeek < planStart ? "before-plan" : "in-plan";
  const weekOfPlan = thisWeek >= planStart && thisWeek <= raceWeek ? Math.round((Date.parse(thisWeek) - Date.parse(planStart)) / (7 * 86400000)) + 1 : null;

  const warnings: string[] = [];
  if (planWeeks < spec.minWeeks && available <= planWeeks) warnings.push(`${available} week${available === 1 ? "" : "s"} to race day is shorter than the ${spec.minWeeks} weeks a ${label.toLowerCase()} plan usually needs. The plan is compressed: arriving healthy matters more than any one session.`);
  if (input.weekly4w < spec.startKm * 0.5) warnings.push(`You ran ${input.weekly4w.toFixed(1)} km a week over the last 4 weeks; a ${label.toLowerCase()} plan usually starts from about ${spec.startKm} km. Volume can only rise about 10% a week, so early weeks rebuild regular running first.`);
  if (goal.distance === "marathon" && input.weekly4w < 20 && available < 20) warnings.push(`A marathon in ${available} weeks from ${input.weekly4w.toFixed(1)} km a week is not advisable: the long runs and weekly distance a marathon needs cannot be built safely in that time. A half marathon on this date, or a marathon at least 20 weeks away, would fit your current base.`);

  let pace: RacePlan["pace"] = null;
  if (input.vdot) {
    const equivalentSeconds = timeForVdot(input.vdot.value, metres);
    const k = ENDURANCE_K[goal.distance];
    const readiness = k !== undefined ? enduranceReadiness(input.longest8w, input.weekly8w, goal.distance as "half" | "marathon") : null;
    const realisticSeconds = k !== undefined && readiness !== null ? equivalentSeconds * (1 + k * (1 - readiness)) : equivalentSeconds;
    pace = { vdot: input.vdot.value, certainty: input.vdot.certainty, equivalentSeconds: Math.round(equivalentSeconds), realisticSeconds: Math.round(realisticSeconds), paceSeconds: Math.round(equivalentSeconds / (metres / 1000)), enduranceReadiness: readiness };
    if (input.vdot.certainty !== "high") warnings.push(`Paces come from VDOT ${input.vdot.value} (${input.vdot.certainty} certainty). The plan includes a benchmark run; paces update when a harder recent effort is recorded.`);
  } else warnings.push("No hard effort of a mile or more in the last 120 days, so race pace cannot be calculated yet. Paces are by effort until the benchmark run is done.");

  let target: RacePlan["target"] = null;
  if (goal.targetSeconds) {
    const requiredVdot = round(vdotOf(metres, goal.targetSeconds), 1)!;
    // Judge against the endurance-adjusted time for long races: a fast 5K does not make a marathon.
    const effective = pace ? round(vdotOf(metres, pace.realisticSeconds), 1)! : null;
    const gap = effective === null ? null : round(requiredVdot - effective, 1)!;
    const possibleGain = round(weeksToRace * VDOT_GAIN_PER_WEEK, 1)!;
    const verdict: TargetVerdict | null = gap === null ? null : gap <= 0 ? "within current fitness" : gap <= possibleGain ? "realistic" : gap <= possibleGain * 2 ? "ambitious" : "unlikely by this date";
    const note = gap === null
      ? `Needs VDOT ${requiredVdot}; your current level is not measured yet.`
      : `${clock(goal.targetSeconds)} needs VDOT ${requiredVdot}; your current level for this distance is ${effective}${pace && pace.realisticSeconds !== pace.equivalentSeconds ? " (endurance-adjusted)" : ""}. A gain of about ${possibleGain} points is plausible in ${weeksToRace} weeks of consistent training (Summit rule of thumb: about 1 point per 6 weeks).`;
    target = { seconds: goal.targetSeconds, paceSeconds: Math.round(goal.targetSeconds / (metres / 1000)), requiredVdot, vdotGap: gap, possibleGain, verdict, note };
  }
  return { goal, label, metres, status, raceWeek, weeksToRace, planStart, planWeeks, weekOfPlan, phases, spec, pace, target, warnings };
}

/** The plan phase for the week starting `monday`, or null outside the plan. */
export function phaseOn(plan: RacePlan, monday: string): PlanPhase | null {
  return plan.phases.find((p) => monday >= p.start && monday <= p.end) ?? null;
}

/** Taper volume factor for the week starting `monday` (1 outside the taper). */
export function taperFactor(plan: RacePlan, monday: string): number {
  const taper = plan.phases.find((p) => p.phase === "taper");
  if (!taper || monday < taper.start || monday > taper.end) return 1;
  const factors = plan.spec.taper.slice(-taper.weeks);
  const index = Math.round((Date.parse(monday) - Date.parse(taper.start)) / (7 * 86400000));
  return factors[index] ?? factors[factors.length - 1] ?? 1;
}
