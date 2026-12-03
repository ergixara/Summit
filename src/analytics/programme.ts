/**
 * The coaching programme: a long-term progression towards the marathon, built
 * from the fitness assessment and re-evaluated after every sync.
 *
 *   roadmap   ordered phases (rebuild, aerobic base, 5K speed, 10K threshold,
 *             half-marathon endurance, marathon base, marathon-specific, taper)
 *             chosen from the athlete's own numbers; phases already satisfied are skipped
 *   block     the phase being trained now, with exit criteria judged on real data;
 *             blocks end when the criteria are met (not after a fixed number of weeks),
 *             are extended when they are not, and restart as a rebuild after a break
 *   weeks     concrete sessions for the rest of this week and next week, with
 *             warm-up, main set, recoveries, cool-down, targets and purpose
 *   decision  what changed since the last evaluation and why (keep, progress,
 *             reduce, recovery, change next, adjust volume, extend, new phase, pause, resume)
 *
 * With a goal race (Settings), the phases follow the race plan (racePlan.ts)
 * counting back from race day instead of the open-ended roadmap, and the weekly
 * adaptation also uses the recovery score and missed key sessions.
 *
 * Pure: history in, programme out. The server persists blocks, weekly targets,
 * evaluations and the generated sessions.
 */
import type { Activity, PlannedWorkout, RaceGoal, WorkoutType } from "../data/types.ts";
import { buildRacePlan, phaseOn, taperFactor, type RacePlan } from "./racePlan.ts";
import { formatPace, shiftDate, weekStart } from "../lib/dates.ts";
import type { Assessment } from "./assessment.ts";
import { isRun, weeklyTotals } from "./definitions.ts";
import { trainingPaces, type TrainingPace } from "./model.ts";
import type { Analysis } from "./performance.ts";
import type { Readiness } from "./recovery.ts";
import type { ClassifiedRun } from "./running.ts";
import { avg, round, sum } from "./stats.ts";

export const PROGRAMME_VERSION = 2;

export type PhaseKey = "rebuild" | "aerobic-base" | "speed" | "threshold" | "half-endurance" | "marathon-base" | "marathon-specific" | "race-specific" | "taper" | "recovery";
export type SessionKind = "easy" | "recovery" | "long" | "progressive-long" | "strides" | "hills" | "tempo" | "threshold-intervals" | "vo2-intervals" | "speed-reps" | "marathon-pace" | "race-pace" | "race" | "benchmark" | "strength" | "rest";
export type DecisionKind = "start" | "keep" | "progress" | "reduce" | "recovery" | "change-next" | "adjust-volume" | "extend-block" | "new-phase" | "pause" | "resume";

export interface WorkoutStructure {
  kind: SessionKind;
  objective: string;
  warmup: string | null;
  main: string;
  recoveries: string | null;
  cooldown: string | null;
  distanceKm: number | null;
  durationMin: number | null;
  pace: string | null;
  /** Target pace in seconds per km, from your current VDOT (Summit calculation); null when the session is run by effort. */
  paceSeconds?: number | null;
  hr: string | null;
  develops: string;
  why: string;
  phase: PhaseKey;
  blockWeek: number;
  deload: boolean;
}
export interface Session {
  date: string;
  type: WorkoutType;
  name: string;
  structure: WorkoutStructure;
}
export interface WeekPlan {
  start: string;
  blockWeek: number;
  deload: boolean;
  targetKm: number;
  runs: number;
  focus: string;
  sessions: Session[];
}
export interface Criterion {
  label: string;
  current: string;
  target: string;
  met: boolean;
}
export interface Block {
  id: string;
  phase: PhaseKey;
  start: string;
  end: string | null;
  reason: string;
  closedReason?: string;
  /** Weekly targets set while this block ran, keyed by week start. */
  targets: { week: string; km: number; runs: number; deload: boolean }[];
}
export interface Evaluation {
  date: string;
  decision: DecisionKind;
  title: string;
  reasons: string[];
  changes: string[];
  signals: { label: string; value: string; status: "good" | "bad" | "neutral" }[];
}
export interface CoachHistory {
  blocks: Block[];
  evaluations: Evaluation[];
}
export interface PhaseView {
  key: PhaseKey;
  title: string;
  objective: string;
  weeks: [number, number];
  status: "done" | "current" | "next" | "later" | "skipped";
  why: string;
  started?: string;
  ended?: string;
}
export interface Programme {
  version: number;
  asOf: string;
  goal: string;
  approach: { title: string; why: string[] };
  horizon: { minMonths: number; maxMonths: number; note: string };
  roadmap: PhaseView[];
  block: {
    phase: PhaseKey;
    title: string;
    objective: string;
    start: string;
    week: number;
    weeks: [number, number];
    structure: string[];
    adaptations: string[];
    keyWorkouts: string[];
    recovery: string;
    evaluation: string[];
    criteria: Criterion[];
    readinessPct: number;
  };
  decision: Evaluation;
  weeks: WeekPlan[];
  thisWeek: { start: string; targetKm: number; doneKm: number; plannedRuns: number; doneRuns: number; sessions: { date: string; name: string; done: boolean | null }[] };
  milestone: { title: string; detail: string } | null;
  paces: { source: string; zones: TrainingPace[] } | null;
  history: CoachHistory;
  /** The goal-race plan when a race is set in Settings. */
  race: (RacePlan & { phaseTitles: Record<string, string>; adaptations: string[] }) | null;
}

interface PhaseSpec {
  title: string;
  objective: string;
  weeks: [number, number];
  /** Upper limit on weekly distance in this phase, km. */
  capKm: number;
  /** Upper limit on the long run in this phase, km. */
  longCapKm: number;
  /** Share of the week the long run may take. */
  longShare: number;
  deloadEvery: number | null;
  structure: string[];
  adaptations: string[];
  keyWorkouts: string[];
  recovery: string;
  evaluation: string[];
}
const PHASES: Record<PhaseKey, PhaseSpec> = {
  rebuild: { title: "Rebuild", objective: "Get back to running 3–4 times a week without strain, and restore the volume you had before the drop.", weeks: [2, 5], capKm: 40, longCapKm: 14, longShare: 0.42, deloadEvery: null,
    structure: ["3–4 easy runs", "One slightly longer easy run", "Strides once a week from week 2", "1 short strength session"],
    adaptations: ["Tendons, bones and muscles re-adapt to impact (they lose tolerance faster than the heart and lungs lose fitness)", "Running becomes routine again"],
    keyWorkouts: ["Easy run with strides", "Longer easy run"], recovery: "No hard sessions. Volume rises about 15% a week while every run stays easy; any sign of under-recovery holds the volume.",
    evaluation: ["Runs per week", "Weekly distance vs before the drop", "Completed sessions"] },
  "aerobic-base": { title: "Aerobic base", objective: "Raise weekly distance and the long run while almost all running stays easy: the foundation every distance, above all the marathon, is built on.", weeks: [6, 10], capKm: 50, longCapKm: 18, longShare: 0.35, deloadEvery: 4,
    structure: ["4–5 runs, 80–90% easy", "Weekly long run, +1–1.5 km most weeks", "Strides or short hill sprints once a week", "1–2 strength sessions"],
    adaptations: ["More capillaries and mitochondria: more speed at the same heart rate", "Better fat use and glycogen sparing", "Tissue tolerance for more mileage"],
    keyWorkouts: ["Long run kept easy with heart-rate drift under 5%", "Hill sprints for strength and economy"], recovery: "Every 4th week is an easier week (about 75% of the volume).",
    evaluation: ["Weekly distance", "Longest run", "Share of easy running", "Heart rate at the same pace"] },
  speed: { title: "5K speed", objective: "Raise your top-end aerobic power (VO2max) and running economy: a higher ceiling makes every longer race pace easier, including marathon pace.", weeks: [6, 8], capKm: 50, longCapKm: 18, longShare: 0.3, deloadEvery: 4,
    structure: ["One VO2max interval session", "One short-speed session or strides", "Weekly long run maintained", "Rest of the week easy"],
    adaptations: ["Higher VO2max", "Better economy at fast paces", "Faster 5K and higher VDOT"],
    keyWorkouts: ["3-minute intervals at interval pace", "200 m repetitions", "5K benchmark at start and end"], recovery: "Hard days separated by easy days; every 4th week easier.",
    evaluation: ["Quality sessions completed", "Benchmark or VDOT improvement", "Weekly distance held"] },
  threshold: { title: "10K threshold", objective: "Raise the pace you can hold for 30–60 minutes (lactate threshold): the strongest predictor of half and full marathon performance.", weeks: [6, 8], capKm: 55, longCapKm: 20, longShare: 0.3, deloadEvery: 4,
    structure: ["One threshold session (cruise intervals → continuous tempo)", "Strides or one short interval session", "Long run with a steady finish", "Rest easy"],
    adaptations: ["Higher lactate threshold and critical speed", "Longer time at strong paces"],
    keyWorkouts: ["Cruise intervals at threshold pace", "Continuous tempo 20–30 min", "Long run with a steady last part"], recovery: "Easy day after each quality day; every 4th week easier.",
    evaluation: ["Threshold sessions completed", "Threshold pace (critical speed)", "Long run"] },
  "half-endurance": { title: "Half-marathon endurance", objective: "Extend endurance to the half-marathon distance while keeping threshold work.", weeks: [8, 12], capKm: 60, longCapKm: 22, longShare: 0.32, deloadEvery: 4,
    structure: ["Long run building to 18–22 km", "One threshold session", "Medium-length steady run", "Easy runs"],
    adaptations: ["Endurance at strong aerobic paces", "Fuel efficiency on long runs"],
    keyWorkouts: ["Progressive long run", "Threshold intervals"], recovery: "Every 4th week easier.", evaluation: ["Longest run", "Weekly distance", "Decoupling on long runs"] },
  "marathon-base": { title: "Marathon base", objective: "Build the weekly distance and long runs a marathon needs.", weeks: [8, 12], capKm: 75, longCapKm: 28, longShare: 0.3, deloadEvery: 4,
    structure: ["5–6 runs", "Long run building towards 26–28 km", "Medium-long midweek run", "One threshold session"],
    adaptations: ["Marathon-specific endurance", "Glycogen storage and fat use at marathon pace"],
    keyWorkouts: ["Long run", "Medium-long run", "Threshold"], recovery: "Every 4th week easier.", evaluation: ["Weekly distance", "Longest run", "Heart-rate drift on long runs"] },
  "marathon-specific": { title: "Marathon-specific", objective: "Practise marathon pace inside long runs and choose a race 12–16 weeks out.", weeks: [8, 12], capKm: 85, longCapKm: 32, longShare: 0.32, deloadEvery: 4,
    structure: ["Long runs with marathon-pace segments", "Threshold session", "Easy volume"], adaptations: ["Marathon-pace economy and fuelling"],
    keyWorkouts: ["Long run with 2–3 × 5 km at marathon pace"], recovery: "Every 4th week easier.", evaluation: ["Marathon-pace sessions", "Two runs of 30 km or more"] },
  "race-specific": { title: "Race-specific", objective: "Practise race pace and sharpen for the goal race while weekly distance holds near its peak.", weeks: [2, 6], capKm: 70, longCapKm: 24, longShare: 0.3, deloadEvery: 4,
    structure: ["One race-pace session", "One supporting quality session (intervals or threshold)", "Long run", "Easy runs"], adaptations: ["Economy and confidence at race pace", "Pacing judgement"],
    keyWorkouts: ["Race-pace repetitions", "Threshold or interval session"], recovery: "Easy day after each quality day.", evaluation: ["Race-pace sessions completed", "Recovery score", "Weekly distance held"] },
  taper: { title: "Taper", objective: "Arrive at the race fresh: less volume, some intensity kept.", weeks: [2, 3], capKm: 60, longCapKm: 20, longShare: 0.3, deloadEvery: null,
    structure: ["Volume down 20–40%", "Short marathon-pace segments"], adaptations: ["Fatigue clears, fitness stays"], keyWorkouts: ["Marathon-pace tune-up"], recovery: "Mostly easy.", evaluation: ["Readiness", "Freshness"] },
  recovery: { title: "Recovery", objective: "Recover after the marathon before the next cycle.", weeks: [1, 3], capKm: 30, longCapKm: 10, longShare: 0.35, deloadEvery: null,
    structure: ["Rest and easy running"], adaptations: ["Repair"], keyWorkouts: [], recovery: "Easy only.", evaluation: ["Readiness back to baseline"] },
};
const ORDER: PhaseKey[] = ["rebuild", "aerobic-base", "speed", "threshold", "half-endurance", "marathon-base", "marathon-specific", "race-specific", "taper", "recovery"];

const dow = (date: string) => (new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7; // Monday = 0
const DAY = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const paceText = (s: number) => formatPace(s).replace(" /km", "");
const band = (z: TrainingPace) => `${paceText(z.fast)}–${paceText(z.slow)}/km`;
const r1 = (v: number) => Math.round(v * 2) / 2;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

export interface ProgrammeInput {
  analysis: Analysis;
  assessment: Assessment;
  readiness: Readiness | null;
  activities: Activity[];
  plans: PlannedWorkout[];
  history: CoachHistory;
  today: string;
  /** Goal race from Settings; null = the open-ended marathon roadmap. */
  goal?: RaceGoal | null;
  /** Latest morning recovery score (strain.ts), used by the weekly adaptation. */
  recovery?: { date: string; score: number | null; confidence: string } | null;
}

/** Exit criteria for a phase, judged on the assessment and the block so far. */
function criteriaFor(phase: PhaseKey, a: Assessment, runs: ClassifiedRun[], blockStart: string, today: string): Criterion[] {
  const n = a.numbers;
  const inBlock = runs.filter((r) => r.run.date >= blockStart && r.run.date <= today);
  const kinds = (k: string[]) => inBlock.filter((r) => k.includes(r.kind)).length;
  const weeks = weeklyTotals(runs.map((r) => r.run), today, 5).filter((w) => !w.partial).slice(-3);
  const steadyWeeks = weeks.filter((w) => w.runs >= 3).length;
  const lastLong = [...runs].reverse().find((r) => r.kind === "long" && r.run.dynamics?.decouplingPct != null);
  const c = (label: string, current: string, target: string, met: boolean): Criterion => ({ label, current, target, met });
  switch (phase) {
    case "rebuild": {
      const goal = Math.max(15, Math.min(35, (n.preBreakWeekly ?? n.weekly12w) * 0.65));
      return [
        c("Weeks with 3+ runs (last 3)", `${steadyWeeks} of ${weeks.length}`, "2 or more", steadyWeeks >= 2),
        c("Weekly distance (4 weeks)", `${n.weekly4w.toFixed(1)} km`, `${goal.toFixed(0)} km`, n.weekly4w >= goal),
        c("Runs per week (4 weeks)", n.runsPerWeek4w.toFixed(1), "3.0", n.runsPerWeek4w >= 3),
      ];
    }
    case "aerobic-base":
      return [
        c("Weekly distance (4 weeks)", `${n.weekly4w.toFixed(1)} km`, "30 km", n.weekly4w >= 30),
        c("Longest run (8 weeks)", `${n.longest8w.toFixed(1)} km`, "14 km", n.longest8w >= 14),
        c("Easy share of running time", n.lowSharePct === null ? "—" : `${n.lowSharePct}%`, "75% or more", (n.lowSharePct ?? 0) >= 75),
        c("Weeks with 3+ runs (last 3)", `${steadyWeeks} of ${weeks.length}`, "3 of 3", steadyWeeks >= 3),
      ];
    case "speed":
      return [
        c("Interval / speed sessions in this block", String(kinds(["interval", "race"])), "6", kinds(["interval", "race"]) >= 6),
        c("Benchmark run in this block", inBlock.some((r) => r.kind === "race" || /time trial|5k|parkrun/i.test(r.run.title)) ? "done" : "not yet", "done", inBlock.some((r) => r.kind === "race" || /time trial|5k|parkrun/i.test(r.run.title))),
        c("Weekly distance held", `${n.weekly4w.toFixed(1)} km`, "30 km", n.weekly4w >= 30),
      ];
    case "threshold":
      return [
        c("Threshold sessions in this block", String(kinds(["tempo"])), "6", kinds(["tempo"]) >= 6),
        c("Longest run (8 weeks)", `${n.longest8w.toFixed(1)} km`, "16 km", n.longest8w >= 16),
        c("Weekly distance (4 weeks)", `${n.weekly4w.toFixed(1)} km`, "35 km", n.weekly4w >= 35),
      ];
    case "half-endurance":
      return [
        c("Longest run (8 weeks)", `${n.longest8w.toFixed(1)} km`, "20 km", n.longest8w >= 20),
        c("Weekly distance (4 weeks)", `${n.weekly4w.toFixed(1)} km`, "45 km", n.weekly4w >= 45),
        c("Heart-rate drift, last long run", lastLong ? `${lastLong.run.dynamics!.decouplingPct!.toFixed(1)}%` : "—", "under 5%", (lastLong?.run.dynamics?.decouplingPct ?? 99) < 5),
      ];
    case "marathon-base":
      return [
        c("Longest run (8 weeks)", `${n.longest8w.toFixed(1)} km`, "26 km", n.longest8w >= 26),
        c("Weekly distance (4 weeks)", `${n.weekly4w.toFixed(1)} km`, "55 km", n.weekly4w >= 55),
      ];
    case "marathon-specific":
      return [c("Longest run (8 weeks)", `${n.longest8w.toFixed(1)} km`, "30 km", n.longest8w >= 30), c("Weekly distance", `${n.weekly4w.toFixed(1)} km`, "60 km", n.weekly4w >= 60)];
    default:
      return [c("Days in phase", String(daysBetween(blockStart, today)), "14", daysBetween(blockStart, today) >= 14)];
  }
}

/** Which phases the athlete needs, in order, and why that order. */
function chooseRoadmap(a: Assessment, runs: ClassifiedRun[], today: string): { phases: PhaseKey[]; skipped: Partial<Record<PhaseKey, string>>; approach: Programme["approach"] } {
  const n = a.numbers;
  const skipped: Partial<Record<PhaseKey, string>> = {};
  const phases: PhaseKey[] = [];
  const brokeOff = (n.daysSinceLastRun ?? 99) >= 14 || n.preBreakWeekly !== null || n.runsPerWeek4w < 2.5;
  if (brokeOff) phases.push("rebuild");
  else skipped.rebuild = "You are running regularly, so no rebuild is needed.";
  const met = (p: PhaseKey) => criteriaFor(p, a, runs, shiftDate(today, -56), today).every((c) => c.met);
  if (brokeOff || !met("aerobic-base")) phases.push("aerobic-base");
  else skipped["aerobic-base"] = "Your volume, long run and easy share already meet the base criteria.";
  const vdot = a.vdot?.value ?? 0;
  const shortFirst = a.endurance.weekly8w < 40 || vdot < 45;
  if (shortFirst) phases.push("speed", "threshold", "half-endurance");
  else phases.push("threshold", "half-endurance");
  phases.push("marathon-base", "marathon-specific", "taper", "recovery");
  const why: string[] = [];
  if (brokeOff) why.push(n.preBreakWeekly ? `Your weekly distance fell from about ${n.preBreakWeekly.toFixed(0)} km to ${n.weekly4w.toFixed(1)} km, so the first job is to rebuild frequency and volume safely; most of your earlier fitness returns quickly when running is regular again.` : `You ran ${n.runsPerWeek4w.toFixed(1)} times a week recently; regular running comes before anything else.`);
  if (shortFirst) {
    why.push(`Shorter distances first: your weekly distance (${a.endurance.weekly8w.toFixed(0)} km over 8 weeks) is far from the 55+ km a marathon build needs, and volume can only grow about 5–10% a week. Speed and threshold blocks fit inside that growing volume and raise your ceiling (VDOT ${a.vdot ? a.vdot.value : "not yet measured"}); marathon pace is a fraction of that ceiling, so a faster 5K and 10K make the eventual marathon faster.`);
    why.push("Endurance then builds on top of the higher ceiling: half-marathon distance first, then the marathon base and marathon-specific work.");
  } else why.push(`Your volume (${a.endurance.weekly8w.toFixed(0)} km/week) already supports longer work, so the path goes through threshold and endurance rather than 5K speed.`);
  if (a.benchmark) why.push("A 5 km benchmark early on replaces estimates from training splits with a real measurement, so paces and the plan can be set precisely.");
  return { phases, skipped, approach: { title: shortFirst ? "Rebuild the base, raise speed with 5K and 10K blocks, then build endurance to the marathon" : "Threshold and endurance towards the marathon", why } };
}

/** The athlete's usual run days (Monday = 0), most used first. */
function usualDays(activities: Activity[], today: string): { order: number[]; longDay: number } {
  const counts = [0, 0, 0, 0, 0, 0, 0], long = [0, 0, 0, 0, 0, 0, 0];
  const runs = activities.filter((a) => isRun(a) && a.date > shiftDate(today, -182));
  const median = runs.map((r) => r.distanceKm ?? 0).sort((a, b) => a - b)[Math.floor(runs.length / 2)] ?? 0;
  for (const r of runs) {
    counts[dow(r.date)]++;
    if ((r.distanceKm ?? 0) >= median * 1.4) long[dow(r.date)]++;
  }
  const maxLong = Math.max(...long);
  const longDay = maxLong >= 2 ? long.indexOf(maxLong) : 6;
  return { order: [0, 1, 2, 3, 4, 5, 6].sort((a, b) => counts[b] - counts[a] || a - b), longDay };
}

/** Run days for a week: long day, then the most used days, avoiding three days in a row when possible. */
function pickDays(count: number, usual: { order: number[]; longDay: number }): number[] {
  const chosen = new Set<number>([usual.longDay]);
  const consecutive = (set: Set<number>, d: number) => [d - 2, d - 1, d + 1, d + 2].filter((x) => set.has((x + 7) % 7)).length;
  const spread = [1, 3, 5, 2, 4, 0, 6];
  const candidates = [...usual.order, ...spread];
  for (const pass of [1, 2, 4]) for (const d of candidates) if (chosen.size < count && !chosen.has(d) && consecutive(chosen, d) < pass) chosen.add(d);
  return [...chosen].sort((a, b) => a - b);
}

interface Ctx {
  phase: PhaseKey;
  week: number;
  deload: boolean;
  paces: TrainingPace[] | null;
  pacesNote: string;
  hrCap: number | null;
  floors: number[] | null;
  a: Assessment;
  /** Goal race and its pace from current VDOT, when a race is set. */
  race: { distance: RaceGoal["distance"]; label: string; date: string; name: string; paceS: number | null } | null;
}
const easyPace = (x: Ctx) => (x.paces ? band(x.paces[0]) : x.a.numbers.easyPace ? `around ${paceText(x.a.numbers.easyPace + 15)}/km or slower` : "conversational");
const easyHr = (x: Ctx) => (x.hrCap ? `under ${x.hrCap} bpm (zone 2); slow down or walk hills to stay there` : null);

function session(x: Ctx, date: string, kind: SessionKind, km: number, why: string): Session {
  const z = x.paces;
  const base = { phase: x.phase, blockWeek: x.week, deload: x.deload, why };
  // Target pace for the calendar: the middle of the session's Daniels pace band.
  const mid = (i: number) => (z ? Math.round((z[i].fast + z[i].slow) / 2) : null);
  const defaultPace: Partial<Record<SessionKind, number | null>> = { easy: mid(0), strides: mid(0), hills: mid(0), long: mid(0), "progressive-long": mid(0), recovery: z ? z[0].slow : null, tempo: mid(2), "threshold-intervals": mid(2), "vo2-intervals": mid(3), "speed-reps": mid(4), "marathon-pace": mid(1), "race-pace": x.race?.paceS ?? null, race: x.race?.paceS ?? null };
  const s = (type: WorkoutType, name: string, w: Omit<WorkoutStructure, "kind" | "phase" | "blockWeek" | "deload" | "why">): Session => ({ date, type, name, structure: { kind, ...base, ...w, paceSeconds: w.paceSeconds ?? defaultPace[kind] ?? null } });
  const dur = (distance: number, paceS: number | null) => (paceS ? Math.round((distance * paceS) / 60) : null);
  const ep = z ? (z[0].fast + z[0].slow) / 2 : x.a.numbers.easyPace;
  switch (kind) {
    case "rest": return s("rest", "Rest day", { objective: "Recovery", warmup: null, main: "No running. Walking and mobility are fine.", recoveries: null, cooldown: null, distanceKm: null, durationMin: null, pace: null, hr: null, develops: "Adaptation happens during recovery." });
    case "recovery": return s("recovery", "Recovery run", { objective: "Blood flow and routine without adding fatigue", warmup: null, main: `${km} km very easy`, recoveries: null, cooldown: null, distanceKm: km, durationMin: dur(km, ep ? ep + 20 : null), pace: z ? `slower than ${paceText(z[0].slow)}/km` : "very easy, RPE 2/10", hr: x.floors ? `under ${x.floors[1] + 10} bpm` : null, develops: "Recovery between harder days." });
    case "easy": return s("easy", "Easy run", { objective: "Aerobic base", warmup: "First 5 minutes at the slow end of the range", main: `${km} km easy, even effort`, recoveries: null, cooldown: null, distanceKm: km, durationMin: dur(km, ep), pace: easyPace(x), hr: easyHr(x), develops: "Capillaries, mitochondria and fat use: more speed at the same heart rate. Most of your running should feel like this." });
    case "strides": return s("easy", "Easy run + strides", { objective: "Aerobic base plus relaxed speed", warmup: "Run the first part easy", main: `${km} km easy, then ${x.week <= 2 ? 4 : 6} × 20 s strides: build to fast but relaxed (about mile pace), not a sprint`, recoveries: "Walk or jog 60–90 s between strides until fully recovered", cooldown: "2–3 min easy jog", distanceKm: km, durationMin: dur(km, ep), pace: `${easyPace(x)}; strides ${z ? `around ${paceText(z[4].fast)}/km` : "fast but relaxed"}`, hr: easyHr(x), develops: "Neuromuscular coordination and economy at speed, with almost no fatigue cost." });
    case "hills": return s("hill", "Easy run + hill sprints", { objective: "Strength and power without muscle damage", warmup: "15 min easy to the foot of a steep hill (6–10%)", main: `${x.deload ? 5 : Math.min(8, 4 + x.week)} × 10 s hard uphill sprints, tall posture, quick feet. Total ${km} km easy`, recoveries: "Walk back down and wait until fully recovered (about 2 min)", cooldown: "Easy back home", distanceKm: km, durationMin: dur(km, ep), pace: `${easyPace(x)} between sprints`, hr: easyHr(x), develops: "Leg strength, stiffness and running economy; recruits fibres easy running misses. Very short, so it adds little fatigue." });
    case "long":
    case "progressive-long": {
      const prog = kind === "progressive-long";
      return s("long", prog ? "Long run, steady finish" : "Long run", { objective: "Endurance", warmup: null, main: prog ? `${km} km: first ${r1(km * 0.75)} km easy, last ${r1(km * 0.25)} km steady` : `${km} km easy and even. Take water if over 75 minutes.`, recoveries: null, cooldown: null, distanceKm: km, durationMin: dur(km, ep), pace: prog && z ? `${easyPace(x)}, last part ${band(z[1])}` : easyPace(x), hr: x.hrCap ? `${easyHr(x)}${prog && x.floors ? `; steady part up to ${x.floors[3] - 1} bpm` : ""}` : null, develops: "Endurance: the body learns to keep pace and heart rate together for longer. Judge it by heart-rate drift: under 5% means ready to extend." });
    }
    case "tempo": return s("tempo", "Tempo run", { objective: "Lactate threshold", warmup: "15 min easy + 3 strides", main: `${x.deload ? 15 : Math.min(30, 15 + x.week * 2)} min continuous at threshold pace: comfortably hard, you could say a few words`, recoveries: null, cooldown: "10 min easy", distanceKm: km, durationMin: null, pace: z ? band(z[2]) : "comfortably hard, RPE 6–7/10", hr: x.floors ? `${x.floors[3]}–${x.floors[4] - 1} bpm (zone 4)` : null, develops: "Raises the pace you can sustain for 30–60 minutes, the strongest single predictor of half and full marathon times." });
    case "threshold-intervals": {
      const reps = x.deload ? 3 : Math.min(5, 3 + Math.floor(x.week / 2));
      return s("tempo", "Threshold intervals", { objective: "Lactate threshold", warmup: "15 min easy + 3 strides", main: `${reps} × ${x.week <= 3 ? 6 : 8} min at threshold pace`, recoveries: "1 min easy jog between reps", cooldown: "10 min easy", distanceKm: km, durationMin: null, pace: z ? band(z[2]) : "comfortably hard, RPE 6–7/10", hr: x.floors ? `${x.floors[3]}–${x.floors[4] - 1} bpm (zone 4) by the end of each rep` : null, develops: "Threshold work broken into reps: more time at threshold for less fatigue than one continuous block." });
    }
    case "vo2-intervals": {
      const reps = x.deload ? 3 : Math.min(6, 4 + Math.floor((x.week - 1) / 2));
      return s("interval", "VO2max intervals", { objective: "VO2max", warmup: "15 min easy + 4 strides", main: `${reps} × 3 min at interval pace (hard, but the same pace on every rep)`, recoveries: "2–3 min easy jog between reps", cooldown: "10 min easy", distanceKm: km, durationMin: null, pace: z ? band(z[3]) : "hard, about your 3–5 km race effort", hr: "Heart rate lags in short reps: run by pace or effort, not heart rate", develops: "Raises the ceiling of your aerobic system (VO2max). Every longer race pace is a share of it." });
    }
    case "speed-reps": return s("interval", "200 m repetitions", { objective: "Speed and economy", warmup: "15 min easy + drills", main: `${x.deload ? 6 : 8} × 200 m fast and relaxed`, recoveries: "200 m slow jog between reps", cooldown: "10 min easy", distanceKm: km, durationMin: null, pace: z ? `${Math.round((z[4].fast * 0.2))}–${Math.round(z[4].slow * 0.2)} s per 200 m` : "fast but relaxed, not a sprint", hr: null, develops: "Running economy and leg speed. Full recoveries keep it fast without heavy fatigue." });
    case "marathon-pace": return s("long", "Long run with marathon pace", { objective: "Marathon-specific endurance", warmup: "Easy first third", main: `${km} km: ${x.week <= 2 ? 2 : 3} × 3 km at marathon pace inside the run`, recoveries: "1 km easy between blocks", cooldown: "Easy to the end", distanceKm: km, durationMin: null, pace: z ? `easy ${easyPace(x)}; marathon pace ${band(z[1])}` : "steady blocks", hr: x.floors ? `marathon blocks ${x.floors[2]}–${x.floors[3] - 1} bpm` : null, develops: "Economy and fuelling at the pace you will race." });
    case "race-pace": {
      const r = x.race!;
      const p = r.paceS ? `${paceText(r.paceS - 3)}–${paceText(r.paceS + 3)}/km (${r.label} pace from your current VDOT)` : `${r.label} race effort`;
      const set = raceReps(r.distance, x.week, x.deload);
      return s("tempo", `${r.label}-pace session`, { objective: `Practise ${r.label.toLowerCase()} race pace`, warmup: "15 min easy + 4 strides", main: `${set.reps} × ${set.km} km at ${r.label.toLowerCase()} race pace`, recoveries: set.recovery, cooldown: "10 min easy", distanceKm: km, durationMin: null, pace: p, hr: "Run by pace; heart rate rises through each rep", develops: "Economy, pacing judgement and confidence at the speed you will race." });
    }
    case "race": {
      const r = x.race!;
      return s("race", `Race: ${r.name || r.label}`, { objective: `Goal race: ${r.label}`, warmup: r.distance === "marathon" || r.distance === "half" ? "10 min very easy + 2 strides" : "15 min easy + 4 strides", main: `${r.label}. Start at or slightly slower than ${r.paceS ? `${paceText(r.paceS)}/km` : "goal effort"} for the first part, settle, then race the last part.`, recoveries: null, cooldown: "Walk, then easy jog if you feel like it", distanceKm: km, durationMin: null, pace: r.paceS ? `${paceText(r.paceS)}/km from your current VDOT` : null, hr: null, develops: "The goal." });
    }
    case "benchmark": return s("race", "Benchmark: 5 km time trial", { objective: "Measure current fitness", warmup: "15 min easy + 4 × 20 s strides", main: "5 km at the fastest pace you can hold evenly. Start controlled, finish hard.", recoveries: null, cooldown: "10 min easy", distanceKm: 8, durationMin: null, pace: x.paces ? `start near ${paceText(x.paces[3].slow)}/km and adjust` : "even, hard effort", hr: "Note your peak heart rate: it checks your zones", develops: "Replaces estimates with a measurement: sets VDOT, training paces, threshold and race potential." });
    case "strength": return s("strength", "Strength for runners", { objective: "Resilience and economy", warmup: "5 min mobility", main: "2–3 rounds: split squats or step-ups 8/leg, single-leg Romanian deadlift 8/leg, calf raises 15 (straight and bent knee), glute bridge 12, side plank 30 s/side", recoveries: "60–90 s between exercises", cooldown: null, distanceKm: null, durationMin: 30, pace: null, hr: null, develops: "Stronger calves, hips and core tolerate more mileage and improve running economy. Kept away from the day before key runs." });
  }
}

/** Race-pace repetitions for each goal distance, growing through the phase. */
function raceReps(distance: RaceGoal["distance"], week: number, deload: boolean): { reps: number; km: number; recovery: string } {
  switch (distance) {
    case "5k": return { reps: deload ? 3 : Math.min(6, 4 + Math.floor(week / 2)), km: 1, recovery: "2 min easy jog between reps" };
    case "10k": return deload ? { reps: 2, km: 2, recovery: "2–3 min easy jog" } : week <= 2 ? { reps: 3, km: 2, recovery: "2–3 min easy jog" } : { reps: 3, km: 3, recovery: "3 min easy jog" };
    case "half": return deload ? { reps: 2, km: 3, recovery: "3 min easy jog" } : week <= 2 ? { reps: 2, km: 4, recovery: "3 min easy jog" } : { reps: 3, km: 4, recovery: "3 min easy jog" };
    default: return { reps: deload ? 2 : 3, km: 5, recovery: "1 km easy" };
  }
}

/** Distance of a quality session including warm-up and cool-down, km. */
function qualityKm(kind: SessionKind, x: Ctx): number {
  const t = x.paces;
  const km = (min: number, paceS: number | null) => (paceS ? (min * 60) / paceS : min / 6);
  const wu = km(25, t ? (t[0].fast + t[0].slow) / 2 : x.a.numbers.easyPace);
  switch (kind) {
    case "tempo": return r1(wu + km(x.deload ? 15 : Math.min(30, 15 + x.week * 2), t ? t[2].fast : null));
    case "threshold-intervals": return r1(wu + km((x.deload ? 3 : Math.min(5, 3 + Math.floor(x.week / 2))) * (x.week <= 3 ? 6 : 8), t ? t[2].fast : null) + 0.5);
    case "vo2-intervals": return r1(wu + km((x.deload ? 3 : Math.min(6, 4 + Math.floor((x.week - 1) / 2))) * 3, t ? t[3].fast : null) + 1.5);
    case "speed-reps": return r1(wu + 3.2);
    case "benchmark": return 8;
    case "race-pace": { const set = x.race ? raceReps(x.race.distance, x.week, x.deload) : { reps: 3, km: 2 }; return r1(wu + set.reps * set.km + (set.reps - 1) * 0.5); }
    default: return 0;
  }
}

/** Sessions for one week of a phase. */
function buildWeek(x: Ctx, start: string, from: string, targetKm: number, runs: number, longKm: number, usual: ReturnType<typeof usualDays>, opts: { benchmark: boolean; noQuality: boolean; manual: Set<string>; manualKm: { date: string; km: number }[]; easyFirst: number }): Session[] {
  const days = pickDays(runs, usual);
  const dates = days.map((d) => shiftDate(start, d));
  const longDate = shiftDate(start, usual.longDay);
  // Quality kinds for this phase and week.
  let quality: SessionKind[] = [];
  let extras: SessionKind[] = [];
  const w = x.week;
  switch (x.phase) {
    case "rebuild": extras = w >= 2 ? ["strides"] : []; break;
    case "aerobic-base": extras = w >= 3 && !x.deload ? ["hills", "strides"] : ["strides"]; break;
    case "speed": quality = x.deload ? ["vo2-intervals"] : w % 2 ? ["vo2-intervals", "speed-reps"] : ["vo2-intervals"]; extras = ["strides"]; break;
    case "threshold": quality = x.deload ? ["threshold-intervals"] : w % 2 ? ["threshold-intervals"] : ["tempo"]; extras = w % 2 ? ["strides"] : ["speed-reps"]; break;
    case "half-endurance": case "marathon-base": quality = [w % 2 ? "threshold-intervals" : "tempo"]; extras = ["strides"]; break;
    case "marathon-specific": quality = ["threshold-intervals"]; break;
    case "race-specific":
      quality = x.race?.distance === "5k" ? ["race-pace", "vo2-intervals"] : x.race?.distance === "10k" ? ["race-pace", w % 2 ? "vo2-intervals" : "threshold-intervals"] : ["race-pace", "threshold-intervals"];
      extras = ["strides"];
      break;
    case "taper": quality = x.race ? ["race-pace"] : ["threshold-intervals"]; break;
    default: break;
  }
  if (opts.benchmark) quality = ["benchmark", ...quality.slice(1)];
  if (opts.noQuality) quality = [];
  if (runs <= 3 && quality.length > 1) quality = quality.slice(0, 1);
  // With a goal race, quality never takes over a low-volume week: the supporting session goes first.
  if (x.race && quality.length > 1 && sum(quality.map((k) => qualityKm(k, x))) > targetKm * 0.6) quality = quality.slice(0, 1);
  // Place quality sessions away from the long run and from each other.
  const ok = (d: string, taken: string[]) => Math.abs(daysBetween(d, longDate)) >= 2 && taken.every((t) => Math.abs(daysBetween(d, t)) >= 2);
  const qualityDates: string[] = [];
  for (const kind of quality) {
    const pick = dates.filter((d) => d !== longDate && d >= from && !opts.manual.has(d) && ok(d, qualityDates)).sort((a, b) => Math.abs(dow(a) - 2) - Math.abs(dow(b) - 2))[0];
    if (pick) qualityDates.push(pick);
    else quality = quality.filter((k) => k !== kind);
  }
  const plan: { date: string; kind: SessionKind; km: number }[] = [];
  const longKind: SessionKind = x.phase === "marathon-specific" && !x.deload ? "marathon-pace" : (["threshold", "half-endurance", "marathon-base"].includes(x.phase) || (x.phase === "race-specific" && x.race?.distance === "half")) && x.week % 2 === 0 && !x.deload ? "progressive-long" : "long";
  if (longDate >= from && !opts.manual.has(longDate)) plan.push({ date: longDate, kind: longKind, km: longKm });
  quality.forEach((kind, i) => plan.push({ date: qualityDates[i], kind, km: qualityKm(kind, x) }));
  const rest = dates.filter((d) => d >= from && !opts.manual.has(d) && !plan.some((p) => p.date === d));
  const used = sum(plan.map((p) => p.km));
  // Distance already run this week counts against the target.
  // Distance already run this week, and the athlete's own planned runs, count against the target.
  const ownKm = opts.manualKm.filter((m) => m.date >= start && m.date <= shiftDate(start, 6)).reduce((t, m) => t + m.km, 0);
  const remaining = Math.max(0, targetKm - used - opts.easyFirst - ownKm);
  const each = rest.length ? Math.max(3, r1(remaining / rest.length)) : 0;
  rest.forEach((d, i) => plan.push({ date: d, kind: i < extras.length && !x.deload ? extras[i] : i === 0 && extras.length ? extras[0] : "easy", km: each }));
  // A recovery run the day after a hard session when the runs are close together.
  for (const p of plan) if (p.kind === "easy" && plan.some((q) => ["vo2-intervals", "speed-reps", "tempo", "threshold-intervals", "race-pace", "benchmark"].includes(q.kind) && daysBetween(q.date, p.date) === 1)) { p.kind = "recovery"; p.km = Math.max(3, r1(p.km * 0.75)); }
  const why = (p: { kind: SessionKind; date: string }) => {
    if (p.kind === "benchmark") return "Your current paces come from training splits; a real 5 km sets them precisely.";
    if (p.kind === "long" || p.kind === "progressive-long" || p.kind === "marathon-pace") return `Long run on your usual long-run day (${DAY[usual.longDay]}); ${x.deload ? "shortened in this easier week" : `progresses from your recent longest (${x.a.numbers.longest8w.toFixed(1)} km in 8 weeks)`}.`;
    if (p.kind === "race-pace") return `Race-specific work for your ${x.race?.label.toLowerCase() ?? "goal race"}, at least two days from the long run.`;
    if (["vo2-intervals", "speed-reps", "tempo", "threshold-intervals"].includes(p.kind)) return `Key session of the ${PHASES[x.phase].title.toLowerCase()} phase, at least two days from the long run.`;
    if (p.kind === "recovery") return "The day after a hard session: easy enough to recover.";
    return x.phase === "rebuild" ? "Regular easy running rebuilds tissue tolerance before any intensity." : "Easy volume between key sessions.";
  };
  const sessions = plan.sort((a, b) => a.date.localeCompare(b.date)).map((p) => session(x, p.date, p.kind, p.km, why(p)));
  // Strength: on a quality day (after the run) or an easy day that is not the day before a key run.
  if (["rebuild", "aerobic-base", "speed", "threshold", "half-endurance", "race-specific"].includes(x.phase)) {
    const key = new Set(sessions.filter((s) => ["long", "tempo", "interval", "race"].includes(s.type)).map((s) => s.date));
    const runDays = new Set(sessions.map((s) => s.date));
    const offDays = [0, 1, 2, 3, 4, 5, 6].map((i) => shiftDate(start, i)).filter((d) => !runDays.has(d) && !opts.manual.has(d));
    const candidates = [...qualityDates, ...sessions.filter((s) => s.type === "easy").map((s) => s.date), ...offDays].filter((d) => d >= from && !key.has(shiftDate(d, 1)));
    const count = x.phase === "rebuild" || x.phase === "race-specific" || x.deload ? 1 : 2;
    const chosen: string[] = [];
    for (const d of candidates) if (chosen.length < count && chosen.every((c) => Math.abs(daysBetween(c, d)) >= 2)) chosen.push(d);
    for (const d of chosen) sessions.push(session(x, d, "strength", 0, `Your last strength session was a while ago; 1–2 short sessions a week support the mileage increase. Placed ${qualityDates.includes(d) ? "after the hard session so hard days stay hard" : "on an easy day, not before a key run"}.`));
  }
  return sessions.sort((a, b) => a.date.localeCompare(b.date) || (a.type === "strength" ? 1 : -1));
}

/** Race week: a short race-pace tune-up, a shakeout the day before, easy runs, and the race. */
function raceWeekSessions(x: Ctx, start: string, from: string, raceDate: string, raceKm: number, targetKm: number, runs: number, usual: ReturnType<typeof usualDays>, manual: Set<string>): Session[] {
  const out: Session[] = [];
  const ok = (d: string) => d >= from && d >= start && d <= shiftDate(start, 6) && !manual.has(d);
  if (raceDate >= from) out.push(session(x, raceDate, "race", raceKm, "Race day: everything in the plan has been building to this."));
  const tune = shiftDate(raceDate, -4);
  const tuneCtx = { ...x, deload: true };
  const tuneKm = qualityKm("race-pace", tuneCtx);
  if (ok(tune)) out.push(session(tuneCtx, tune, "race-pace", tuneKm, "A short race-pace tune-up early in race week keeps you sharp without adding fatigue."));
  const shake = shiftDate(raceDate, -1);
  if (ok(shake)) out.push(session(x, shake, "easy", 3, "Short shakeout the day before the race: loosens up, adds no fatigue."));
  const taken = new Set(out.map((s) => s.date));
  const easyDays = pickDays(7, usual).map((d) => shiftDate(start, d)).filter((d) => ok(d) && d < shake && !taken.has(d) && Math.abs(daysBetween(d, tune)) >= 1);
  const count = Math.max(0, Math.min(easyDays.length, runs - out.length));
  const easyKm = Math.max(3, r1((targetKm - raceKm - tuneKm - 3) / Math.max(1, count)));
  for (const d of easyDays.slice(0, count)) out.push(session(x, d, "easy", Math.min(easyKm, 8), "Easy running in race week: volume down, legs fresh."));
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function buildProgramme(input: ProgrammeInput): Programme {
  const { analysis, assessment: a, readiness, activities, plans, today } = input;
  const runs = analysis.runs;
  const n = a.numbers;
  const history: CoachHistory = { blocks: input.history.blocks.map((b) => ({ ...b, targets: [...b.targets] })), evaluations: [...input.history.evaluations] };
  const { phases: roadmapPhases, skipped, approach } = chooseRoadmap(a, runs, today);
  const reasons: string[] = [], changes: string[] = [];
  const signals: Evaluation["signals"] = [];
  let decision: DecisionKind = "keep";

  // ── Signals for adaptation ──
  const thisWeek = weekStart(today);
  const lastWeek = shiftDate(thisWeek, -7);
  const runsIn = (from: string, to: string) => activities.filter((x) => isRun(x) && x.date >= from && x.date <= to);
  const km = (list: Activity[]) => round(sum(list.map((x) => x.distanceKm ?? 0)), 1)!;
  const coachPlans = plans.filter((p) => p.origin === "coach" && p.type !== "rest" && p.type !== "strength");
  const plannedLast = coachPlans.filter((p) => p.date >= lastWeek && p.date < thisWeek);
  const doneLast = runsIn(lastWeek, shiftDate(thisWeek, -1));
  const compliance = plannedLast.length ? Math.min(1.5, doneLast.length / plannedLast.length) : null;
  const kmCompliance = plannedLast.length ? (() => { const t = sum(plannedLast.map((p) => p.targetDistanceKm ?? 0)); return t ? km(doneLast) / t : null; })() : null;
  const gap = n.daysSinceLastRun ?? 99;
  const hrvZ = readiness?.signals.find((s) => s.key === "hrv")?.z ?? null;
  const ratioHigh = analysis.loadState.status === "well above usual";
  const easyRecent = runs.filter((r) => ["easy", "steady", "recovery"].includes(r.kind)).slice(-3);
  const lastLong = [...runs].reverse().find((r) => r.kind === "long");
  const drift = lastLong?.run.dynamics?.decouplingPct ?? null;
  const cadenceFade = lastLong?.run.dynamics?.cadenceChangePct ?? null;
  signals.push({ label: "Days since last run", value: String(n.daysSinceLastRun ?? "—"), status: gap >= 10 ? "bad" : "good" });
  if (compliance !== null) signals.push({ label: "Last week: sessions done / planned", value: `${doneLast.length} / ${plannedLast.length}`, status: compliance >= 0.85 ? "good" : compliance >= 0.6 ? "neutral" : "bad" });
  if (kmCompliance !== null) signals.push({ label: "Last week: distance done / planned", value: `${km(doneLast)} / ${round(sum(plannedLast.map((p) => p.targetDistanceKm ?? 0)), 1)} km`, status: kmCompliance >= 0.85 ? "good" : kmCompliance >= 0.6 ? "neutral" : "bad" });
  signals.push({ label: "Readiness", value: readiness ? readiness.verdict : "—", status: readiness?.verdict === "ready" ? "good" : readiness?.verdict === "rest" ? "bad" : "neutral" });
  if (hrvZ !== null) signals.push({ label: "HRV vs baseline", value: `${hrvZ > 0 ? "+" : ""}${hrvZ.toFixed(1)} SD`, status: hrvZ <= -1 ? "bad" : hrvZ >= 0 ? "good" : "neutral" });
  signals.push({ label: "7-day load vs your usual", value: analysis.loadState.status, status: ratioHigh ? "bad" : "neutral" });
  if (drift !== null) signals.push({ label: `Heart-rate drift, last long run (${lastLong!.run.date})`, value: `${drift.toFixed(1)}%`, status: drift < 5 ? "good" : "bad" });
  if (cadenceFade !== null) signals.push({ label: "Cadence change in last long run", value: `${cadenceFade > 0 ? "+" : ""}${cadenceFade.toFixed(1)}%`, status: cadenceFade <= -4 ? "bad" : "neutral" });
  // Recovery score (Summit, strain.ts): used when recent and at least medium confidence.
  const rec = input.recovery && input.recovery.score !== null && input.recovery.date >= shiftDate(today, -2) && ["high", "medium"].includes(input.recovery.confidence) ? input.recovery : null;
  if (input.recovery) signals.push({ label: "Recovery score (Summit)", value: rec ? `${rec.score}/100 on ${rec.date}, ${rec.confidence} confidence` : input.recovery.score === null ? `no score on ${input.recovery.date}` : `${input.recovery.score}/100 on ${input.recovery.date} (not used: ${input.recovery.date < shiftDate(today, -2) ? "too old" : "low confidence"})`, status: !rec ? "neutral" : rec.score! < 40 ? "bad" : rec.score! >= 55 ? "good" : "neutral" });
  // Key coach sessions in the last 14 days with no run within a day of them.
  const missedKey = coachPlans.filter((p) => p.date >= shiftDate(thisWeek, -7) && p.date < today && ["tempo", "interval", "long", "race"].includes(p.type) && !activities.some((x) => isRun(x) && Math.abs(daysBetween(p.date, x.date)) <= 1));
  if (missedKey.length) signals.push({ label: "Key sessions missed, last 2 weeks", value: missedKey.map((p) => `${p.name} (${p.date})`).join(", "), status: "bad" });
  if (easyRecent.length) signals.push({ label: "Easy runs, last 3: avg heart rate", value: `${Math.round(avg(easyRecent.map((r) => r.run.avgHeartRate)) ?? 0)} bpm`, status: "neutral" });

  // ── Goal race ──
  const goal = input.goal && input.goal.date >= shiftDate(today, -14) ? input.goal : null;
  const race = goal ? buildRacePlan(goal, today, { vdot: a.vdot ? { value: a.vdot.value, certainty: a.vdot.certainty } : null, weekly4w: n.weekly4w, weekly8w: a.endurance.weekly8w, longest8w: n.longest8w }) : null;
  const raceActive = !!race && (race.status === "in-plan" || race.status === "race-week");
  const goalPhaseNow: PhaseKey | null = raceActive ? phaseOn(race!, thisWeek)?.phase ?? null : race?.status === "after-race" ? "recovery" : null;
  const goalNotes: string[] = [];
  if (race?.status === "before-plan") goalNotes.push(`Your ${race.label.toLowerCase()} plan starts in the week of ${race.planStart} (${race.planWeeks} weeks before race day). Until then the programme keeps building your base.`);

  // ── Current block ──
  let block = history.blocks.find((b) => b.end === null) ?? null;
  const open = (phase: PhaseKey, reason: string) => {
    if (block) { block.end = today; block.closedReason = reason; }
    block = { id: `${today}-${phase}`, phase, start: today, end: null, reason, targets: [] };
    history.blocks.push(block);
  };
  if (!block) {
    const first = goalPhaseNow && !(roadmapPhases[0] === "rebuild" && !["race-specific", "marathon-specific", "taper", "recovery"].includes(goalPhaseNow)) ? goalPhaseNow : roadmapPhases[0];
    const after = race?.status === "after-race";
    open(first, goalPhaseNow === first ? (after ? `Your ${race!.label.toLowerCase()} on ${race!.goal.date} is done.` : `Race plan for your ${race!.label.toLowerCase()} on ${race!.goal.date}.`) : "Programme started from your fitness assessment.");
    decision = "start";
    reasons.push(goalPhaseNow === first ? (after ? `Your ${race!.label.toLowerCase()} on ${race!.goal.date} is done: easy running to recover before the next goal.` : `Started with ${PHASES[first].title.toLowerCase()}, week ${race!.weekOfPlan} of your ${race!.planWeeks}-week ${race!.label.toLowerCase()} plan.`) : `Started with ${PHASES[first].title.toLowerCase()}: ${approach.why[0]}`);
  } else if (gap >= 14 && block.phase !== "rebuild") {
    open("rebuild", `No run for ${gap} days.`);
    decision = "resume";
    reasons.push(`No run for ${gap} days, so the old schedule is not resumed: fitness and tissue tolerance have dropped. A rebuild restarts at about half your previous volume.`);
  } else if (gap >= 7 && gap < 14) {
    decision = "pause";
    reasons.push(`No run for ${gap} days. The plan is paused at easy running until you are back; the block continues once you run regularly again.`);
  }
  // With a goal race the phase follows the race calendar, except that a rebuild continues until regular running is back.
  if (goalPhaseNow && decision !== "resume" && decision !== "pause") {
    const current = block as Block | null;
    const late = ["race-specific", "marathon-specific", "taper", "recovery"].includes(goalPhaseNow);
    const rebuilding = current?.phase === "rebuild" && !late && !criteriaFor("rebuild", a, runs, current.start, today).every((c) => c.met);
    if (rebuilding) goalNotes.push(`The race plan is in its ${PHASES[goalPhaseNow].title.toLowerCase()} phase, but regular running is not back yet, so the rebuild continues first and the remaining phases are shorter.`);
    else if (current?.phase !== goalPhaseNow) {
      const why = race!.status === "after-race" ? `Your ${race!.label.toLowerCase()} on ${race!.goal.date} is done: recover before the next goal.` : `Race plan: week ${race!.weekOfPlan} of ${race!.planWeeks} towards your ${race!.label.toLowerCase()} on ${race!.goal.date}.`;
      open(goalPhaseNow, why);
      if (decision === "keep") decision = "new-phase";
      reasons.push(`${why} The ${PHASES[goalPhaseNow].title.toLowerCase()} phase starts.`);
    }
  }
  const b = block as Block;
  const spec = PHASES[b.phase];
  const blockWeek = Math.floor(daysBetween(weekStart(b.start), thisWeek) / 7) + 1;
  const criteria = criteriaFor(b.phase, a, runs, b.start, today);
  const metShare = criteria.length ? criteria.filter((c) => c.met).length / criteria.length : 0;
  if (!goalPhaseNow && decision === "keep" && metShare === 1 && blockWeek > spec.weeks[0]) {
    const next = roadmapPhases[roadmapPhases.indexOf(b.phase) + 1] ?? ORDER[ORDER.indexOf(b.phase) + 1] ?? "aerobic-base";
    open(next, `Exit criteria of ${spec.title.toLowerCase()} met.`);
    decision = "new-phase";
    reasons.push(`All exit criteria of the ${spec.title.toLowerCase()} phase are met (${criteria.map((c) => `${c.label.toLowerCase()} ${c.current}`).join("; ")}), so the ${PHASES[next].title.toLowerCase()} phase starts.`);
  } else if (!goalPhaseNow && decision === "keep" && blockWeek > spec.weeks[1]) {
    decision = "extend-block";
    reasons.push(`Week ${blockWeek} of a phase planned for ${spec.weeks[0]}–${spec.weeks[1]} weeks, and ${criteria.filter((c) => !c.met).map((c) => c.label.toLowerCase()).join(", ")} ${criteria.filter((c) => !c.met).length === 1 ? "is" : "are"} not met yet. The phase continues rather than moving on before the base is there.`);
  }
  const cur = block as Block;
  const curSpec = PHASES[cur.phase];
  const week = Math.floor(daysBetween(weekStart(cur.start), thisWeek) / 7) + 1;
  const deload = curSpec.deloadEvery !== null && week % curSpec.deloadEvery === 0;

  // ── Adaptation decisions (when the block itself did not change) ──
  let noQuality = decision === "pause" || decision === "resume";
  let volumeFactor = 1;
  let firstSessionEasy = false;
  let progressOk = false;
  if (decision === "keep" || decision === "extend-block") {
    if (readiness?.verdict === "rest" || (hrvZ !== null && hrvZ <= -1.5) || (rec && rec.score! < 25)) {
      decision = "recovery";
      volumeFactor = 0.8;
      noQuality = true;
      reasons.push(`Recovery signals are low (${[rec && rec.score! < 25 ? `recovery score ${rec.score}/100 on ${rec.date}` : "", readiness?.verdict === "rest" ? readiness.reasons.join(" ") : ""].filter(Boolean).join("; ") || `HRV ${hrvZ?.toFixed(1)} SD below baseline`}). Volume is reduced by 20% and this week's hard session is replaced with easy running.`);
    } else if (compliance !== null && compliance < 0.6) {
      decision = "adjust-volume";
      reasons.push(`Last week ${doneLast.length} of ${plannedLast.length} planned runs were done. Volume is reset to what you actually ran plus a small step, instead of stacking missed work onto this week.`);
    } else if (ratioHigh) {
      decision = "reduce";
      volumeFactor = 0.85;
      reasons.push("Your 7-day load is well above your usual range: volume is held back 15% so it can be absorbed.");
    } else if (readiness?.verdict === "easy" || (rec && rec.score! < 40)) {
      decision = "change-next";
      firstSessionEasy = true;
      reasons.push(rec && rec.score! < 40 ? `Recovery score ${rec.score}/100 on ${rec.date} (below 40, your usual is 50). The next session is easy; the key session moves later in the week.` : `Readiness says easy only today (${readiness!.reasons[0] ?? ""}). The next session is easy; the key session moves later in the week.`);
    } else if (deload) {
      reasons.push(`Week ${week} is a planned easier week: volume about 75%, the long run shorter, so the last weeks' work is absorbed.`);
    } else if (compliance !== null && compliance >= 0.85 && (kmCompliance ?? 1) >= 0.8) {
      decision = "progress";
      reasons.push(`Last week was completed (${doneLast.length}/${plannedLast.length} runs, ${km(doneLast)} km) and recovery is fine, so volume steps up.`);
    } else reasons.push(compliance === null ? "No planned week to compare with yet; the plan continues as designed." : "Last week was partly completed; volume holds at the same level.");
    // Progression is decided on the completed week; a change to the next session does not block it.
    progressOk = compliance !== null && compliance >= 0.85 && (kmCompliance ?? 1) >= 0.8 && ["progress", "change-next", "keep", "extend-block"].includes(decision) && !deload;
    if (missedKey.length) {
      progressOk = false;
      reasons.push(`Missed ${missedKey.map((p) => `${p.name.toLowerCase()} (${p.date})`).join(", ")}. Missed sessions are not squeezed into this week; the next key session repeats that level instead of progressing.`);
    }
    if (progressOk && decision === "change-next") reasons.push(`Last week was completed (${doneLast.length}/${plannedLast.length} runs), so weekly volume still steps up.`);
    if (drift !== null && drift >= 5 && lastLong && lastLong.run.date > shiftDate(today, -10)) reasons.push(`Heart-rate drift on your last long run was ${drift.toFixed(1)}% (over 5%): the long run is not extended this week.`);
    if (cadenceFade !== null && cadenceFade <= -4) reasons.push(`Cadence fell ${Math.abs(cadenceFade).toFixed(1)}% in the last third of your last long run: form fades with fatigue. Strides and strength work are kept in the plan for this.`);
  }

  // ── Weekly targets ──
  const totals = weeklyTotals(activities, today, 6);
  const done = totals.filter((w) => !w.partial);
  const lastActual = done[done.length - 1]?.km ?? 0;
  const recent3 = avg(done.slice(-3).map((w) => w.km)) ?? 0;
  const prevTarget = cur.targets.find((t) => t.week === lastWeek) ?? null;
  const existing = cur.targets.find((t) => t.week === thisWeek) ?? null;
  const runsTarget = (km: number) => {
    // With a goal race: the runs per week you chose (at most 4 while rebuilding), as long as each run is at least 3 km.
    if (goal) return Math.max(3, Math.min(cur.phase === "rebuild" ? Math.min(goal.runsPerWeek, 4) : goal.runsPerWeek, Math.floor(km / 3)));
    const want = cur.phase === "rebuild" ? 3 + (week >= 2 && km >= 18 ? 1 : 0) : km >= 45 ? 5 : 4;
    return Math.max(3, Math.min(want, Math.floor(km / 4)));
  };
  // Goal races cap weekly distance and the long run at the distance's peak.
  const capFor = (phase: PhaseKey) => (race ? Math.min(PHASES[phase].capKm, race.spec.peakKm) : PHASES[phase].capKm);
  const longCapFor = (phase: PhaseKey) => (race ? Math.min(PHASES[phase].longCapKm, race.spec.longPeakKm) : PHASES[phase].longCapKm);
  // Taper weeks are a share of the peak weekly target reached in this race plan.
  const peakKm = race ? Math.max(0, ...history.blocks.flatMap((x) => x.targets).filter((t) => t.week >= race.planStart && !t.deload && t.week < (race.phases.find((p) => p.phase === "taper")?.start ?? "9999")).map((t) => t.km)) : 0;
  let target: number;
  if (existing && (decision === "keep" || decision === "progress" || decision === "extend-block" || decision === "change-next")) target = existing.km;
  else if (cur.phase === "rebuild") {
    // Restart at half the earlier level, but never below what you already run now.
    const startKm = Math.max(12, Math.min(30, Math.max(n.weekly4w, (n.preBreakWeekly ?? Math.max(recent3, 20)) * 0.5)));
    target = week <= 1 || !prevTarget ? Math.max(startKm, Math.min(lastActual * 1.15, startKm * 1.3)) : prevTarget.km * ((compliance ?? 1) >= 0.75 ? 1.15 : 1);
    target = Math.min(target, (n.preBreakWeekly ?? 40) * 0.85);
  } else {
    const basis = prevTarget && (compliance ?? 0) >= 0.85 ? prevTarget.km : Math.max(lastActual, recent3);
    const step = decision === "progress" || progressOk || (!prevTarget && decision !== "adjust-volume") ? Math.min(basis * 0.1, Math.max(2, basis * 0.08)) : 0;
    target = deload ? basis * 0.75 : basis + step;
    if (decision === "adjust-volume") target = lastActual * 1.05 + 2;
  }
  target = Math.round(Math.min(capFor(cur.phase), Math.max(10, target * volumeFactor)));
  if (raceActive && cur.phase === "taper" && peakKm > 0) {
    target = Math.round(Math.max(10, peakKm * taperFactor(race!, thisWeek) * volumeFactor));
    changes.push(`Taper: ${Math.round(taperFactor(race!, thisWeek) * 100)}% of your peak week (${peakKm} km).`);
  }
  const runsThis = runsTarget(target);
  cur.targets = cur.targets.filter((t) => t.week !== thisWeek).concat({ week: thisWeek, km: target, runs: runsThis, deload });
  const nextStart = shiftDate(thisWeek, 7);
  // Next week may fall in the race plan's next phase.
  const nextPhase: PhaseKey = raceActive && nextStart > race!.raceWeek ? "recovery" : raceActive && cur.phase !== "rebuild" ? phaseOn(race!, nextStart)?.phase ?? cur.phase : cur.phase;
  const nextWeekNo = nextPhase === cur.phase ? week + 1 : 1;
  const nextSpec = PHASES[nextPhase];
  const nextDeload = nextSpec.deloadEvery !== null && nextWeekNo % nextSpec.deloadEvery === 0;
  let nextTarget = Math.round(Math.min(capFor(nextPhase), nextDeload ? target * 0.75 : deload ? target / 0.75 : cur.phase === "rebuild" ? target * 1.15 : target + Math.min(target * 0.1, Math.max(2, target * 0.08))));
  if (raceActive && nextPhase === "taper") nextTarget = Math.round(Math.max(10, Math.max(peakKm, cur.phase === "taper" ? 0 : target) * taperFactor(race!, nextStart)));
  if (decision === "progress" && prevTarget) changes.push(`Weekly distance ${prevTarget.km} → ${target} km.`);
  if (decision === "recovery" || decision === "reduce") changes.push(`Weekly distance reduced to ${target} km.`);
  if (decision === "adjust-volume") changes.push(`Weekly distance reset to ${target} km (last week you ran ${lastActual} km).`);
  if (deload) changes.push(`Easier week: ${target} km.`);

  // ── Long run ──
  const longest = Math.max(n.longest8w, ...done.slice(-3).map((w) => w.longest));
  const holdLong = drift !== null && drift >= 5 && lastLong && lastLong.run.date > shiftDate(today, -10);
  const holdForMissed = missedKey.some((p) => p.type === "long");
  const longFor = (km: number, isDeload: boolean, phase: PhaseKey = cur.phase) => {
    const ps = PHASES[phase];
    const progressed = holdLong || holdForMissed ? longest : phase === "rebuild" ? Math.min(longest + 1, Math.max(6, km * ps.longShare)) : longest + 1.5;
    return r1(Math.max(5, Math.min(longCapFor(phase), km * (ps.longShare + 0.05), isDeload || phase === "taper" ? progressed * 0.8 : progressed)));
  };

  // ── Paces and heart rate ──
  const paces = a.vdot ? trainingPaces(a.vdot.value) : null;
  const zonesOk = a.zones.reliable && analysis.zones;
  const raceCtx: Ctx["race"] = race ? { distance: race.goal.distance, label: race.label, date: race.goal.date, name: race.goal.name, paceS: race.pace?.paceSeconds ?? null } : null;
  const ctx = (wk: number, dl: boolean, phase: PhaseKey = cur.phase): Ctx => ({ phase, week: wk, deload: dl, paces, pacesNote: a.vdot ? `VDOT ${a.vdot.value} (${a.vdot.certainty} certainty)` : "", hrCap: zonesOk ? analysis.zones!.floors[2] - 1 : null, floors: zonesOk ? analysis.zones!.floors : null, a, race: raceCtx });

  // ── Sessions ──
  const usual = usualDays(activities, today);
  const own = plans.filter((p) => p.origin !== "coach" && p.status === "planned" && p.date >= today);
  const manual = new Set(own.map((p) => p.date));
  const manualKm = own.filter((p) => !["strength", "rest", "cross"].includes(p.type)).map((p) => ({ date: p.date, km: p.targetDistanceKm ?? 0 }));
  // The athlete's own sessions are kept, but sessions that do not fit the current phase are flagged.
  const ownWarnings = own.filter((p) => p.date <= shiftDate(thisWeek, 13)).flatMap((p) => {
    const cap = longFor(p.date >= shiftDate(thisWeek, 7) ? nextTarget : target, false);
    if (["tempo", "interval", "hill", "race"].includes(p.type) && cur.phase === "rebuild") return [`Your own ${p.name.toLowerCase()} on ${p.date} is a hard session; in the rebuild phase every run should stay easy. Consider changing it to an easy run.`];
    if ((p.targetDistanceKm ?? 0) > cap * 1.25) return [`Your own ${p.name.toLowerCase()} on ${p.date} (${p.targetDistanceKm} km) is longer than this phase supports (about ${cap} km). Consider shortening it.`];
    return [];
  });
  reasons.push(...ownWarnings);
  if (own.length) changes.push(`${own.length} session${own.length === 1 ? "" : "s"} you planned yourself kept; the coach plans around ${own.length === 1 ? "it" : "them"}.`);
  const ranToday = activities.some((x) => isRun(x) && x.date === today);
  const from = ranToday ? shiftDate(today, 1) : today;
  const doneThisWeek = km(runsIn(thisWeek, today));
  const benchmarkDone = runs.some((r) => r.run.date > shiftDate(today, -60) && (r.kind === "race" || /time trial|parkrun|\b5k\b/i.test(r.run.title)));
  const wantBenchmark = !!a.benchmark && !benchmarkDone && !noQuality && readiness?.verdict !== "rest" && (cur.phase !== "rebuild" || week >= 3);
  const raceKm = race ? round(race.metres / 1000, 1)! : 0;
  let weekSessions = race && race.status === "race-week"
    ? raceWeekSessions(ctx(week, false), thisWeek, from, race.goal.date, raceKm, target, runsThis, usual, manual)
    : buildWeek(ctx(week, deload), thisWeek, from, target, runsThis, longFor(target, deload), usual, { benchmark: wantBenchmark && !(race && race.weeksToRace <= 2), noQuality, manual, manualKm, easyFirst: doneThisWeek });
  if (firstSessionEasy) {
    // Swap the first key session with the next easy day after it.
    const first = weekSessions.find((s) => s.date === from && ["tempo", "interval", "race"].includes(s.type));
    if (first) {
      const later = weekSessions.find((s) => s.date > from && s.type === "easy");
      if (later) { const d = first.date; first.date = later.date; later.date = d; changes.push(`${first.name} moved from ${DAY[dow(d)]} to ${DAY[dow(first.date)]}.`); }
      else { weekSessions = weekSessions.filter((s) => s !== first); changes.push(`${first.name} dropped this week.`); }
    }
  }
  if (decision === "pause") weekSessions = weekSessions.filter((s) => s.type !== "long" || (s.structure.distanceKm ?? 0) <= 8);
  const nextIsRaceWeek = !!race && raceActive && nextStart === race.raceWeek;
  const nextSessions = nextIsRaceWeek
    ? raceWeekSessions(ctx(nextWeekNo, false, nextPhase), nextStart, nextStart, race!.goal.date, raceKm, nextTarget, runsTarget(nextTarget), usual, manual)
    : buildWeek(ctx(nextWeekNo, nextDeload, nextPhase), nextStart, nextStart, nextTarget, runsTarget(nextTarget), longFor(nextTarget, nextDeload, nextPhase), usual, { benchmark: wantBenchmark && !weekSessions.some((s) => s.structure.kind === "benchmark") && !(race && race.weeksToRace <= 3), noQuality: decision === "pause" || decision === "resume" ? cur.phase !== "rebuild" : false, manual, manualKm, easyFirst: 0 });
  const focusOf = (dl: boolean, phase: PhaseKey = cur.phase) => (dl ? "Easier week: absorb the last weeks" : PHASES[phase].objective);
  const weeks: WeekPlan[] = [
    { start: thisWeek, blockWeek: week, deload, targetKm: target, runs: runsThis, focus: race?.status === "race-week" ? `Race week: ${race.label} on ${race.goal.date}` : focusOf(deload), sessions: weekSessions.sort((x, y) => x.date.localeCompare(y.date)) },
    { start: nextStart, blockWeek: nextWeekNo, deload: nextDeload, targetKm: nextTarget, runs: runsTarget(nextTarget), focus: nextIsRaceWeek ? `Race week: ${race!.label} on ${race!.goal.date}` : focusOf(nextDeload, nextPhase), sessions: nextSessions },
  ];

  // ── This week's progress ──
  const weekCoach = coachPlans.filter((p) => p.date >= thisWeek && p.date < today);
  const thisWeekView = {
    start: thisWeek, targetKm: target, doneKm: doneThisWeek, plannedRuns: runsThis, doneRuns: runsIn(thisWeek, today).length,
    sessions: [...weekCoach.map((p) => ({ date: p.date, name: p.name, done: activities.some((x) => isRun(x) && x.date === p.date) })), ...weekSessions.filter((s) => s.type !== "strength" && s.type !== "rest").map((s) => ({ date: s.date, name: s.name, done: s.date === today && ranToday ? true : null }))],
  };

  // ── Roadmap view ──
  const pastBlocks = history.blocks.filter((x) => x.end !== null);
  const currentIndex = roadmapPhases.indexOf(cur.phase);
  const upcoming = currentIndex >= 0 ? roadmapPhases.slice(currentIndex + 1) : roadmapPhases.filter((p) => ORDER.indexOf(p) > ORDER.indexOf(cur.phase));
  const roadmap: PhaseView[] = [
    ...pastBlocks.map((x) => ({ key: x.phase, title: PHASES[x.phase].title, objective: PHASES[x.phase].objective, weeks: PHASES[x.phase].weeks, status: "done" as const, why: x.closedReason ?? "", started: x.start, ended: x.end ?? undefined })),
    { key: cur.phase, title: curSpec.title, objective: curSpec.objective, weeks: curSpec.weeks, status: "current", why: cur.reason, started: cur.start },
    ...upcoming.map((p, i) => ({ key: p, title: PHASES[p].title, objective: PHASES[p].objective, weeks: PHASES[p].weeks, status: (i === 0 ? "next" : "later") as PhaseView["status"], why: "" })),
    ...(Object.entries(skipped) as [PhaseKey, string][]).filter(([p]) => p !== cur.phase && !pastBlocks.some((x) => x.phase === p)).map(([p, why]) => ({ key: p, title: PHASES[p].title, objective: PHASES[p].objective, weeks: PHASES[p].weeks, status: "skipped" as const, why })),
  ];
  if (race && (raceActive || race.status === "before-plan")) {
    // The race plan's own calendar replaces the open-ended roadmap.
    const firstFuture = race.phases.find((p) => p.start > thisWeek);
    roadmap.splice(0, roadmap.length, ...race.phases.map((p) => ({
      key: p.phase as PhaseKey, title: PHASES[p.phase as PhaseKey].title, objective: PHASES[p.phase as PhaseKey].objective, weeks: [p.weeks, p.weeks] as [number, number],
      status: (p.end < thisWeek ? "done" : p.start <= thisWeek ? "current" : p === firstFuture ? "next" : "later") as PhaseView["status"],
      why: `${p.weeks} week${p.weeks === 1 ? "" : "s"}, ${p.start} to ${shiftDate(p.end, 6)}`, started: p.start,
    })));
  }
  const remaining = [cur.phase, ...upcoming].filter((p) => p !== "recovery");
  const minWeeks = Math.max(0, curSpec.weeks[0] - week + 1) + sum(upcoming.filter((p) => p !== "recovery").map((p) => PHASES[p].weeks[0]));
  const maxWeeks = Math.max(1, curSpec.weeks[1] - week + 1) + sum(upcoming.filter((p) => p !== "recovery").map((p) => PHASES[p].weeks[1]));
  const unmet = criteria.filter((c) => !c.met);

  reasons.push(...goalNotes);
  const evaluation: Evaluation = { date: today, decision, title: DECISION_TITLE[decision], reasons, changes, signals };
  const last = history.evaluations[history.evaluations.length - 1];
  if (!last || last.decision !== decision || last.reasons.join("|") !== reasons.join("|") || weekStart(last.date) !== thisWeek) history.evaluations = [...history.evaluations, evaluation].slice(-120);

  return {
    version: PROGRAMME_VERSION, asOf: today,
    goal: race && race.status !== "after-race" ? `${race.label}${race.goal.name ? ` (${race.goal.name})` : ""} on ${race.goal.date}` : "Run a marathon as fast as your natural ability and sustainable training allow.",
    approach: race && race.status !== "after-race" ? { title: `${race.planWeeks}-week ${race.label.toLowerCase()} plan, counting back from race day`, why: [`Phases follow Daniels' structure: build the aerobic base, then quality work that moves from general to race-specific, then a ${race.phases.find((p) => p.phase === "taper")?.weeks ?? 1}-week taper so you arrive fresh.`, race.pace ? `Paces come from your current fitness (VDOT ${race.pace.vdot}, ${race.pace.certainty} certainty), not from a goal time: you train at the fitness you have.` : "Paces are by effort until a hard effort or the benchmark run gives a VDOT.", `Every week adapts to what you actually ran, your recovery score and any missed sessions; you chose ${race.goal.runsPerWeek} runs a week.`] } : approach,
    horizon: race && race.status !== "after-race" ? { minMonths: Math.round(race.weeksToRace / 4.35), maxMonths: Math.round(race.weeksToRace / 4.35), note: `${race.weeksToRace} week${race.weeksToRace === 1 ? "" : "s"} to race day (${race.goal.date}); the race plan runs ${race.planWeeks} weeks from ${race.planStart}.` } : { minMonths: Math.round(minWeeks / 4.35), maxMonths: Math.round(maxWeeks / 4.35), note: `${remaining.length} phases to the marathon start line if each phase's criteria are met in its planned time; breaks, illness and a chosen race date move this.` },
    roadmap,
    block: {
      phase: cur.phase, title: curSpec.title, objective: curSpec.objective, start: cur.start, week, weeks: curSpec.weeks,
      structure: curSpec.structure, adaptations: curSpec.adaptations, keyWorkouts: curSpec.keyWorkouts, recovery: curSpec.recovery, evaluation: curSpec.evaluation,
      criteria: criteriaFor(cur.phase, a, runs, cur.start, today), readinessPct: Math.round(criteriaFor(cur.phase, a, runs, cur.start, today).filter((c) => c.met).length / Math.max(1, criteriaFor(cur.phase, a, runs, cur.start, today).length) * 100),
    },
    decision: evaluation,
    weeks,
    thisWeek: thisWeekView,
    milestone: unmet.length ? { title: unmet[0].label, detail: `Now ${unmet[0].current}; target ${unmet[0].target}.` } : { title: `Ready to move on from ${curSpec.title.toLowerCase()}`, detail: week < curSpec.weeks[0] ? `After the minimum ${curSpec.weeks[0]} weeks.` : "At the next evaluation." },
    paces: paces ? { source: `VDOT ${a.vdot!.value} from ${a.vdot!.basis} (${a.vdot!.date}); ${a.vdot!.certainty} certainty`, zones: paces } : null,
    history,
    race: race ? { ...race, phaseTitles: Object.fromEntries(race.phases.map((p) => [p.phase, PHASES[p.phase as PhaseKey].title])), adaptations: goalNotes } : null,
  };
}

const DECISION_TITLE: Record<DecisionKind, string> = {
  start: "Programme started", keep: "Plan unchanged", progress: "Progressing", reduce: "Load reduced", recovery: "Recovery added", "change-next": "Next session changed",
  "adjust-volume": "Volume adjusted to what you ran", "extend-block": "Phase extended", "new-phase": "New phase", pause: "Paused", resume: "Restarting after a break",
};

/** Sessions as plan drafts for the calendar. */
export function sessionsToPlans(weeks: WeekPlan[]): Omit<PlannedWorkout, "id">[] {
  return weeks.flatMap((w) => w.sessions).map((s) => ({
    date: s.date, name: s.name, type: s.type,
    targetDistanceKm: s.structure.distanceKm, targetDurationMin: s.structure.durationMin, targetPaceSecondsPerKm: s.structure.paceSeconds ?? null,
    targetHrZone: s.type === "easy" || s.type === "long" || s.type === "recovery" ? 2 : s.type === "tempo" && s.structure.kind !== "race-pace" ? 4 : null,
    description: [s.structure.warmup && `Warm-up: ${s.structure.warmup}`, `Main: ${s.structure.main}`, s.structure.recoveries && `Recoveries: ${s.structure.recoveries}`, s.structure.cooldown && `Cool-down: ${s.structure.cooldown}`, s.structure.pace && `Pace: ${s.structure.pace}`, s.structure.hr && `Heart rate: ${s.structure.hr}`].filter(Boolean).join("\n"),
    objective: s.structure.objective, status: "planned" as const, activityId: null, origin: "coach" as const, structure: s.structure,
  }));
}
export const PHASE_INFO = PHASES;
