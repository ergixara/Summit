/**
 * Strength-training analytics on Hevy workouts (API or CSV). Summit calculations
 * throughout. Estimated one-rep max uses Epley's formula and is an estimate.
 */
import type { StrengthSet, StrengthWorkout } from "../data/types.ts";
import { shiftDate, weekStart } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import type { ClassifiedRun } from "./running.ts";
import { round, sum, type Num } from "./stats.ts";

const RULES: [RegExp, string][] = [
  [/calf|calves/, "calves"],
  [/hip thrust|glute|kickback|clamshell|bridge/, "glutes"],
  [/romanian|rdl|hamstring|leg curl|good morning|nordic|stiff/, "hamstrings"],
  [/deadlift/, "hamstrings"],
  [/squat|lunge|leg press|leg extension|step up|step-up|split squat|pistol|wall sit/, "quadriceps"],
  [/adduct/, "adductors"],
  [/abduct/, "abductors"],
  [/plank|crunch|sit up|sit-up|ab |abs|core|leg raise|russian twist|dead bug|hollow|pallof|rollout/, "abdominals"],
  [/back extension|hyperextension|superman/, "lower_back"],
  [/pull up|pull-up|chin up|chin-up|lat pull|pulldown/, "lats"],
  [/row|face pull|shrug|reverse fly/, "upper_back"],
  [/bench|push up|push-up|chest|pec|fly|dip/, "chest"],
  [/overhead|shoulder|lateral raise|front raise|arnold|military/, "shoulders"],
  [/tricep|skull|pushdown/, "triceps"],
  [/curl/, "biceps"],
];
export const LOWER_BODY = new Set(["quadriceps", "hamstrings", "glutes", "calves", "adductors", "abductors"]);
/** Muscle groups that carry most of the load in running. */
export const RUNNING_GROUPS = ["quadriceps", "hamstrings", "glutes", "calves", "abdominals"];
export const muscleLabel = (muscle: string) => muscle.replaceAll("_", " ").replace(/^\w/, (c) => c.toUpperCase());

/** Hevy's own muscle group when known; otherwise inferred from the exercise name (and flagged as inferred). */
export function muscleOf(set: Pick<StrengthSet, "exercise" | "primaryMuscle">): { muscle: string; inferred: boolean } {
  if (set.primaryMuscle) return { muscle: set.primaryMuscle, inferred: false };
  const name = set.exercise.toLowerCase();
  return { muscle: RULES.find(([pattern]) => pattern.test(name))?.[1] ?? "other", inferred: true };
}
const working = (set: StrengthSet) => set.setType !== "warmup";
/** Weight x reps for a working set; bodyweight and timed sets have no load volume. */
export const setVolume = (set: StrengthSet) => (working(set) && isMeasured(set.weightKg) && isMeasured(set.reps) ? set.weightKg * set.reps : 0);
/** Epley estimate of a one-rep max. Only for sets of 1–12 reps, where the formula is reasonable. */
export const estimatedMax = (weightKg: Num, reps: Num): Num =>
  isMeasured(weightKg) && isMeasured(reps) && weightKg > 0 && reps >= 1 && reps <= 12 ? weightKg * (1 + reps / 30) : null;

export interface StrengthWeek {
  start: string;
  sessions: number;
  volumeKg: number;
  sets: number;
  lowerBodySets: number;
}
export function weeklyStrength(workouts: StrengthWorkout[], end: string, weeks: number): StrengthWeek[] {
  if (!end) return [];
  const current = weekStart(end);
  return Array.from({ length: weeks }, (_, i) => {
    const start = shiftDate(current, (i - weeks + 1) * 7), finish = shiftDate(start, 6);
    const inside = workouts.filter((w) => w.date >= start && w.date <= finish);
    const sets = inside.flatMap((w) => w.sets).filter(working);
    return {
      start,
      sessions: inside.length,
      volumeKg: Math.round(sum(sets.map(setVolume))),
      sets: sets.length,
      lowerBodySets: sets.filter((s) => LOWER_BODY.has(muscleOf(s).muscle)).length,
    };
  });
}

export interface ExerciseSession {
  date: string;
  topWeightKg: Num;
  estimatedMaxKg: Num;
  volumeKg: number;
  sets: number;
  bestReps: Num;
}
/** Per-exercise history, oldest first, one entry per workout. */
export function exerciseHistory(workouts: StrengthWorkout[]): Map<string, ExerciseSession[]> {
  const history = new Map<string, ExerciseSession[]>();
  for (const workout of [...workouts].sort((a, b) => a.date.localeCompare(b.date))) {
    const groups = new Map<string, StrengthSet[]>();
    for (const set of workout.sets.filter(working)) groups.set(set.exercise, [...(groups.get(set.exercise) ?? []), set]);
    for (const [exercise, sets] of groups) {
      const weights = sets.map((s) => s.weightKg).filter(isMeasured);
      const maxes = sets.map((s) => estimatedMax(s.weightKg, s.reps)).filter(isMeasured);
      const reps = sets.map((s) => s.reps).filter(isMeasured);
      history.set(exercise, [
        ...(history.get(exercise) ?? []),
        {
          date: workout.date,
          topWeightKg: weights.length ? Math.max(...weights) : null,
          estimatedMaxKg: maxes.length ? round(Math.max(...maxes), 1) : null,
          volumeKg: Math.round(sum(sets.map(setVolume))),
          sets: sets.length,
          bestReps: reps.length ? Math.max(...reps) : null,
        },
      ]);
    }
  }
  return history;
}

export interface StrengthRecord {
  exercise: string;
  kind: "weight" | "estimated max" | "reps";
  value: number;
  date: string;
  previous: Num;
}
/** Current best per exercise and metric, with the value it replaced. Bodyweight exercises are ranked by reps. */
export function strengthRecords(history: Map<string, ExerciseSession[]>): StrengthRecord[] {
  const records: StrengthRecord[] = [];
  for (const [exercise, sessions] of history) {
    const track = (kind: StrengthRecord["kind"], value: (s: ExerciseSession) => Num) => {
      let best = null as StrengthRecord | null;
      for (const session of sessions) {
        const v = value(session);
        if (v !== null && v > 0 && (!best || v > best.value)) best = { exercise, kind, value: v, date: session.date, previous: best?.value ?? null };
      }
      if (best) records.push(best);
    };
    if (sessions.some((s) => s.topWeightKg)) {
      track("weight", (s) => s.topWeightKg);
      track("estimated max", (s) => s.estimatedMaxKg);
    } else track("reps", (s) => s.bestReps);
  }
  return records.sort((a, b) => b.date.localeCompare(a.date));
}

/** Working sets per muscle group in a window, with the share whose group was inferred from the exercise name. */
export function muscleDistribution(workouts: StrengthWorkout[], from: string, to: string) {
  const counts = new Map<string, { sets: number; inferred: number }>();
  for (const set of workouts.filter((w) => w.date >= from && w.date <= to).flatMap((w) => w.sets).filter(working)) {
    const { muscle, inferred } = muscleOf(set);
    const entry = counts.get(muscle) ?? { sets: 0, inferred: 0 };
    counts.set(muscle, { sets: entry.sets + 1, inferred: entry.inferred + (inferred ? 1 : 0) });
  }
  const total = sum([...counts.values()].map((c) => c.sets));
  return [...counts].map(([muscle, c]) => ({ muscle, sets: c.sets, share: total ? Math.round((c.sets / total) * 100) : 0, inferred: c.inferred > 0 })).sort((a, b) => b.sets - a.sets);
}

export interface LegConflict {
  runId: string;
  runDate: string;
  runTitle: string;
  runKind: string;
  workoutDate: string;
  workoutTitle: string;
  lowerBodySets: number;
}
/**
 * Hard or long runs that followed a lower-body session (six or more working
 * lower-body sets) on the same day or the day before. An observation about the
 * schedule, not a judgement that the run suffered.
 */
export function legSessionsBeforeKeyRuns(workouts: StrengthWorkout[], runs: ClassifiedRun[], from: string): LegConflict[] {
  const conflicts: LegConflict[] = [];
  for (const { run, kind, hard } of runs) {
    if (run.date < from || !(hard || kind === "long")) continue;
    const before = workouts.find((w) => {
      if (w.date === shiftDate(run.date, -1)) return true;
      return w.date === run.date && !!w.startTime && !!run.startTimeUtc && w.startTime < run.startTimeUtc;
    });
    if (!before) continue;
    const lower = before.sets.filter((s) => working(s) && LOWER_BODY.has(muscleOf(s).muscle)).length;
    if (lower >= 6) conflicts.push({ runId: run.id, runDate: run.date, runTitle: run.title, runKind: kind, workoutDate: before.date, workoutTitle: before.title, lowerBodySets: lower });
  }
  return conflicts;
}

/**
 * Exercises commonly used by runners, by the muscle group they train. Shown as
 * ideas when a group has had no work recently; Summit does not know the
 * athlete's injury history or equipment, so these are not prescriptions.
 */
export const RUNNER_EXERCISES: Record<string, string[]> = {
  calves: ["Standing or seated calf raise", "Single-leg calf raise"],
  glutes: ["Hip thrust or glute bridge", "Side-lying or banded hip abduction"],
  hamstrings: ["Romanian deadlift", "Hamstring curl or Nordic lower"],
  quadriceps: ["Split squat or lunge", "Step-up"],
  abdominals: ["Plank and side plank", "Dead bug or Pallof press"],
};
