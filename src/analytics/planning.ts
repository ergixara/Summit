/**
 * Planning: matching planned workouts to recorded activities, and suggesting
 * next sessions from the athlete's own history. Suggestions are proposals only:
 * nothing here writes to the calendar, and a day that already has a plan is
 * never given a second one.
 */
import type { Activity, PlanDraft, PlannedWorkout, PlanStatus, WorkoutType } from "../data/types.ts";
import { shiftDate } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import type { Analysis } from "./performance.ts";
import type { ClassifiedRun } from "./running.ts";
import { median, round, type Num } from "./stats.ts";

export const WORKOUT_LABEL: Record<WorkoutType, string> = {
  easy: "Easy run", recovery: "Recovery run", long: "Long run", tempo: "Tempo run", interval: "Interval training",
  hill: "Hill training", race: "Race", strength: "Strength session", cross: "Cross-training", rest: "Rest day",
};
const RUN_TYPES: WorkoutType[] = ["easy", "recovery", "long", "tempo", "interval", "hill", "race"];

export function compatible(plan: Pick<PlannedWorkout, "type">, activity: Activity): boolean {
  if (RUN_TYPES.includes(plan.type)) return activity.type === "running";
  if (plan.type === "strength") return activity.type === "strength";
  if (plan.type === "cross") return activity.type === "cycling" || activity.type === "walking" || activity.type === "other";
  return false;
}
export interface MatchCandidate {
  activity: Activity;
  /** "strong": the only compatible activity that day and within tolerance of the targets. */
  fit: "strong" | "possible";
  note: string;
}
/**
 * Activities that could be the completed version of a plan: same date, compatible
 * type. Summit only proposes; linking always needs the athlete's confirmation,
 * so a wrong activity is never matched silently.
 */
export function matchCandidates(plan: PlannedWorkout, activities: Activity[], linked: Set<string> = new Set()): MatchCandidate[] {
  if (plan.type === "rest") return [];
  const sameDay = activities.filter((a) => a.date === plan.date && compatible(plan, a) && (!linked.has(a.id) || a.id === plan.activityId));
  return sameDay
    .map((activity) => {
      const distanceOff = isMeasured(plan.targetDistanceKm) && plan.targetDistanceKm > 0 && isMeasured(activity.distanceKm) ? Math.abs(activity.distanceKm - plan.targetDistanceKm) / plan.targetDistanceKm : null;
      const durationOff = isMeasured(plan.targetDurationMin) && plan.targetDurationMin > 0 && isMeasured(activity.durationSeconds) ? Math.abs(activity.durationSeconds / 60 - plan.targetDurationMin) / plan.targetDurationMin : null;
      const within = (distanceOff === null || distanceOff <= 0.25) && (durationOff === null || durationOff <= 0.3);
      const parts = [distanceOff !== null ? `distance ${Math.round(distanceOff * 100)}% from target` : null, durationOff !== null ? `duration ${Math.round(durationOff * 100)}% from target` : null].filter(Boolean);
      return {
        activity,
        fit: sameDay.length === 1 && within ? ("strong" as const) : ("possible" as const),
        note: sameDay.length > 1 ? `One of ${sameDay.length} matching activities that day${parts.length ? `; ${parts.join(", ")}` : ""}` : parts.length ? parts.join(", ") : "Same day and type; no targets to compare",
        off: (distanceOff ?? 0) + (durationOff ?? 0),
      };
    })
    .sort((a, b) => a.off - b.off)
    .map(({ activity, fit, note }) => ({ activity, fit, note }));
}
/** Status to display: a past, unlinked, still-"planned" workout shows as missed (rest days as completed). Stored status is not changed. */
export function displayStatus(plan: PlannedWorkout, today: string): PlanStatus {
  if (plan.status !== "planned" || plan.date >= today) return plan.status;
  return plan.type === "rest" ? "completed" : "missed";
}

export interface Suggestion {
  draft: PlanDraft;
  /** Why this session, citing the data it is based on. */
  reason: string;
}
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekday = (date: string) => new Date(date + "T00:00:00Z").getUTCDay();

/**
 * Proposes sessions for the seven days starting at `from`, shaped like the
 * athlete's recent weeks: their usual run days, long-run day and number of hard
 * sessions, with volume and intensity adjusted for recovery and for the current
 * improvement priorities. Returns notes explaining every adjustment.
 */
export interface StrengthDay {
  date: string;
  /** Working lower-body sets, or null when only the session date is known (Garmin strength activities). */
  lowerBodySets: number | null;
}
export function suggestWeek(analysis: Analysis, plans: PlannedWorkout[], strengthDays: StrengthDay[], from: string): { suggestions: Suggestion[]; notes: string[] } {
  const { runs, weeks, end } = analysis;
  const notes: string[] = [];
  const complete = weeks.filter((w) => !w.partial).slice(-8);
  if (complete.length < 4 || runs.length < 8) return { suggestions: [], notes: ["Suggestions need at least four weeks and eight runs of history."] };
  const recentRuns = runs.filter((r) => r.run.date > shiftDate(end, -56));
  const has = (id: string) => analysis.insights.some((i) => i.id === id);
  const tired = has("recovery-low"), jumped = has("ramp");

  const perWeek = Math.min(6, Math.max(2, Math.round(median(complete.map((w) => w.runs)) ?? 3)));
  const dayCounts = (list: ClassifiedRun[]) => [0, 1, 2, 3, 4, 5, 6].map((d) => list.filter((r) => weekday(r.run.date) === d).length);
  const runCounts = dayCounts(recentRuns), longCounts = dayCounts(recentRuns.filter((r) => r.kind === "long"));
  const longDay = Math.max(...longCounts) > 0 ? longCounts.indexOf(Math.max(...longCounts)) : runCounts.indexOf(Math.max(...runCounts));
  const runDays = [0, 1, 2, 3, 4, 5, 6].sort((a, b) => runCounts[b] - runCounts[a]).slice(0, perWeek);
  if (!runDays.includes(longDay)) runDays[runDays.length - 1] = longDay;

  const baseKm = (complete.slice(-4).reduce((total, w) => total + w.km, 0) / 4) || 0;
  const factor = tired || jumped ? 0.85 : has("inconsistent") ? 1 : 1.05;
  const weekKm = baseKm * factor;
  notes.push(tired ? `Volume reduced to about ${weekKm.toFixed(0)} km (85% of your 4-week average) and hard sessions removed because recovery signals are below your baseline.` : jumped ? `Volume held at about ${weekKm.toFixed(0)} km after last week's jump.` : factor > 1 ? `Volume set to about ${weekKm.toFixed(0)} km, 5% above your 4-week average of ${baseKm.toFixed(0)} km.` : `Volume kept at your 4-week average of ${baseKm.toFixed(0)} km while regularity is the priority.`);

  const hardTypical = Math.round(median(complete.map((w) => w.hard)) ?? 0);
  const hardCount = tired ? 0 : Math.min(2, Math.max(has("no-quality") || analysis.limiter?.category.key === "speed" ? 1 : 0, hardTypical), Math.max(0, perWeek - 2));
  const lastHard = [...runs].reverse().find((r) => r.kind === "tempo" || r.kind === "interval");
  const longest28 = Math.max(0, ...runs.filter((r) => r.run.date > shiftDate(end, -28)).map((r) => r.run.distanceKm ?? 0));
  const longKm = Math.max(5, tired ? longest28 * 0.85 : has("long-run-stalled") ? Math.min(longest28 + 1.5, longest28 * 1.1) : has("decoupling-high") ? longest28 : longest28 + (jumped ? 0 : 0.5));
  const paceOf = (kinds: string[], days: number): Num => round(median(runs.filter((r) => kinds.includes(r.kind) && r.run.date > shiftDate(end, -days)).map((r) => r.run.avgPaceSecondsPerKm)), 0);
  const easyPace = paceOf(["easy", "long", "steady"], 42), tempoPace = paceOf(["tempo"], 90), intervalPace = paceOf(["interval"], 90);

  // Assign session types to the run days in calendar order from `from`.
  const dates = Array.from({ length: 7 }, (_, i) => shiftDate(from, i));
  const taken = new Set(plans.filter((p) => p.date >= from && p.date <= dates[6]).map((p) => p.date));
  const kinds = new Map<string, WorkoutType>();
  const longDate = dates.find((d) => weekday(d) === longDay)!;
  kinds.set(longDate, "long");
  let hardLeft = hardCount, nextHard: WorkoutType = lastHard?.kind === "tempo" ? "interval" : "tempo";
  const candidates = dates.filter((d) => runDays.includes(weekday(d)) && d !== longDate);
  // Hard sessions go on run days that are not adjacent to the long run or to each other.
  for (const date of candidates) {
    const neighbours = [shiftDate(date, -1), shiftDate(date, 1)];
    const clash = neighbours.some((n) => n === longDate || kinds.get(n) === "tempo" || kinds.get(n) === "interval");
    if (hardLeft > 0 && !clash) {
      kinds.set(date, nextHard);
      nextHard = nextHard === "tempo" ? "interval" : "tempo";
      hardLeft--;
    }
  }
  for (const date of candidates) if (!kinds.has(date)) kinds.set(date, ["tempo", "interval", "long"].includes(kinds.get(shiftDate(date, -1)) ?? "") ? "recovery" : "easy");

  const hardKm = Math.max(6, Math.min(10, weekKm * 0.18));
  const easyDates = [...kinds].filter(([, kind]) => kind === "easy" || kind === "recovery");
  const hardTotal = [...kinds.values()].filter((k) => k === "tempo" || k === "interval").length * hardKm;
  const easyEach = easyDates.length ? Math.max(4, (weekKm - longKm - hardTotal) / easyDates.length) : 0;
  const zone2 = analysis.zones ? ` (below ${analysis.zones.floors[2]} bpm)` : "";

  const suggestions: Suggestion[] = [];
  const push = (date: string, type: WorkoutType, fields: Partial<PlanDraft>, reason: string) => {
    if (taken.has(date)) {
      notes.push(`${WEEKDAYS[weekday(date)]} ${date} already has a planned workout, so nothing is suggested for it.`);
      return;
    }
    suggestions.push({
      draft: { date, name: WORKOUT_LABEL[type], type, targetDistanceKm: null, targetDurationMin: null, targetPaceSecondsPerKm: null, targetHrZone: null, description: "", objective: "", status: "planned", activityId: null, origin: "suggestion", ...fields },
      reason,
    });
  };
  for (const date of dates) {
    const kind = kinds.get(date);
    if (!kind) continue;
    const usual = `${WEEKDAYS[weekday(date)]} is one of your usual run days (${runCounts[weekday(date)]} runs in 8 weeks)`;
    if (kind === "long") push(date, "long", { targetDistanceKm: round(longKm, 1), targetPaceSecondsPerKm: easyPace, targetHrZone: 2, description: `Steady, conversational effort in zone 2${zone2}. Take fluids if it runs past 75 minutes.`, objective: "Aerobic endurance" }, `${WEEKDAYS[longDay]} is your usual long-run day. ${has("long-run-stalled") ? `Your longest run has been stuck at ${longest28.toFixed(1)} km, so this adds a little.` : has("decoupling-high") ? "Heart rate drifts on your long runs, so the distance stays the same and the effort stays easy." : tired ? "Shortened while you recover." : `Your longest run in the last four weeks was ${longest28.toFixed(1)} km.`}`);
    else if (kind === "tempo") push(date, "tempo", { targetDistanceKm: round(hardKm, 1), targetPaceSecondsPerKm: tempoPace, targetHrZone: 4, description: "15 min easy, 20–25 min continuous at threshold effort (zone 4), 10 min easy.", objective: "Raise threshold pace" }, `${usual}. You average ${hardTypical} hard session${hardTypical === 1 ? "" : "s"} a week and your last one was ${lastHard ? `${lastHard.kind === "tempo" ? "a tempo run" : "intervals"} on ${lastHard.run.date}` : "some time ago"}; it sits away from the long run.`);
    else if (kind === "interval") push(date, "interval", { targetDistanceKm: round(hardKm, 1), targetPaceSecondsPerKm: intervalPace, targetHrZone: 5, description: "15 min easy, 5 x 3 min hard with 2 min easy jog, 10 min easy.", objective: "Speed and VO2 max" }, `${usual}. Alternates with your last hard session${lastHard ? ` (${lastHard.kind === "tempo" ? "tempo" : "intervals"} on ${lastHard.run.date})` : ""} and sits away from the long run.`);
    else push(date, kind, { targetDistanceKm: round(kind === "recovery" ? Math.max(4, easyEach * 0.8) : easyEach, 1), targetPaceSecondsPerKm: kind === "recovery" || easyPace === null ? null : easyPace, targetHrZone: kind === "recovery" ? 1 : 2, description: kind === "recovery" ? "Very easy, shorter than usual. Walk breaks are fine." : `Easy, conversational effort in zone 2${zone2}.`, objective: kind === "recovery" ? "Recover from yesterday" : "Aerobic base" }, `${usual}. ${kind === "recovery" ? "It follows a hard or long day, so it is kept very easy." : has("too-much-moderate") ? "Keep it truly easy: too little of your recent running has been in zones 1–2." : "Easy volume makes up the rest of the week."}`);
  }

  // Strength on the athlete's usual days, moved if that would put it right before a key run.
  const recentStrength = strengthDays.filter((s) => s.date > shiftDate(end, -56));
  const strengthCounts = [0, 1, 2, 3, 4, 5, 6].map((d) => recentStrength.filter((s) => weekday(s.date) === d).length);
  for (const day of [0, 1, 2, 3, 4, 5, 6].filter((d) => strengthCounts[d] >= 3)) {
    let date = dates.find((d) => weekday(d) === day)!;
    const key = (d: string) => ["long", "tempo", "interval"].includes(kinds.get(d) ?? "");
    let reason = `You usually lift on ${WEEKDAYS[day]}s (${strengthCounts[day]} sessions in 8 weeks).`;
    // Only a leg-heavy day is moved: upper-body work the day before a run is not a conflict.
    const legDay = (median(recentStrength.filter((s) => weekday(s.date) === day).map((s) => s.lowerBodySets)) ?? 0) >= 6;
    if (legDay && key(shiftDate(date, 1))) {
      const moved = dates.find((d) => !key(shiftDate(d, 1)) && !key(d) && !suggestions.some((s) => s.draft.date === d && s.draft.type === "strength"));
      if (moved && moved !== date) {
        reason = `Your ${WEEKDAYS[day]} session is usually leg-heavy and ${WEEKDAYS[day]} is the day before the ${kinds.get(shiftDate(date, 1))} session, so it is moved.`;
        date = moved;
      }
    }
    push(date, "strength", { targetDurationMin: 45, description: "Your usual session. Keep heavy lower-body work at least 48 hours before the long run.", objective: "Strength for running" }, reason);
  }
  suggestions.sort((a, b) => a.draft.date.localeCompare(b.draft.date));
  return { suggestions, notes };
}
