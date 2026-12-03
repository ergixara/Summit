/**
 * The coaching bundle shown by the app: fitness assessment, programme, tracked
 * insights, reports and the data-quality report. The server stores it after
 * every sync; the demo computes it in the browser with the same functions.
 */
import type { Activity, DailyMetric, PlannedWorkout, RaceGoal, StrengthWorkout } from "../data/types.ts";
import { assess, type Assessment } from "./assessment.ts";
import { buildReports, candidateInsights, trackInsights, type Report, type TrackedInsight } from "./insights.ts";
import type { Analysis } from "./performance.ts";
import { buildProgramme, PROGRAMME_VERSION, type CoachHistory, type Programme } from "./programme.ts";
import type { QualityReport } from "./quality.ts";
import type { State } from "./state.ts";

export interface Coaching {
  version: number;
  asOf: string;
  assessment: Assessment;
  programme: Programme;
  insights: TrackedInsight[];
  reports: Report[];
  quality: QualityReport;
}

export function computeCoaching(input: { analysis: Analysis; state: State; activities: Activity[]; metrics: DailyMetric[]; strength: StrengthWorkout[]; plans: PlannedWorkout[]; history: CoachHistory; previousInsights: TrackedInsight[]; quality: QualityReport; today: string; goal?: RaceGoal | null }): Coaching {
  const { analysis, state, activities, metrics, strength, plans, history, previousInsights, quality, today } = input;
  const assessment = assess({ analysis, activities, metrics, state, strength, today });
  const days = state.strain?.days ?? [];
  const scored = [...days].reverse().find((d) => d.recovery.score !== null) ?? days[days.length - 1];
  const programme = buildProgramme({ analysis, assessment, readiness: state.readiness, activities, plans, history, today, goal: input.goal ?? null, recovery: scored ? { date: scored.date, score: scored.recovery.score, confidence: scored.recovery.confidence } : null });
  const insights = trackInsights(candidateInsights(analysis, state, assessment, metrics, activities, today), previousInsights, today);
  const reports = buildReports({ analysis, state, assessment, programme, tracked: insights, metrics, activities, today });
  return { version: PROGRAMME_VERSION, asOf: today, assessment, programme, insights, reports, quality };
}
