import type {
  Activity,
  AthleteSettings,
  ActivityDetail,
  DailyMetric,
  HeartRateZones,
  LoggedRecommendation,
  PlanDraft,
  PlannedWorkout,
  StrengthWorkout,
} from "./types";
import type { ActivityReport } from "../analytics/report.ts";
import type { State } from "../analytics/state.ts";
import type { CoachAnswer, ReportSummary } from "./api.ts";
import type { Coaching } from "../analytics/coaching.ts";
import type { MemoryItem } from "../analytics/coachEngine.ts";

export type DataSource = "demo" | "personal";

/**
 * Source-neutral, asynchronous access to normalized Summit records.
 * Dates are ISO YYYY-MM-DD in the athlete's own timezone. Ranges are inclusive;
 * omitted bounds are unbounded; no results returns [].
 * Daily metrics: one record per date, ascending. Activities: unique IDs, newest first.
 * Missing measurements are null and must never be replaced with zero or invented.
 * Implementations reject on source errors so pages can offer a retry, and return
 * isolated copies. Demo and personal data never share storage: demo plans and
 * recommendation history live in the browser, personal ones in Summit's database.
 */
export interface DataProvider {
  readonly kind: DataSource;
  getDailyMetrics(startDate?: string, endDate?: string): Promise<DailyMetric[]>;
  getActivities(startDate?: string, endDate?: string, type?: Activity["type"]): Promise<Activity[]>;
  getActivityById(id: string): Promise<Activity | null>;
  /** Laps and second-by-second streams; `detailSource` says whether they are a real recording. */
  getActivityDetail(id: string): Promise<ActivityDetail | null>;
  getHrZones(): Promise<HeartRateZones | null>;
  getStrengthWorkouts(): Promise<StrengthWorkout[]>;
  getPlans(): Promise<PlannedWorkout[]>;
  savePlan(draft: PlanDraft, id?: number): Promise<PlannedWorkout>;
  deletePlan(id: number): Promise<void>;
  getRecommendationLog(): Promise<LoggedRecommendation[]>;
  /** Post-processed view of the whole history: where you are and what next. */
  getState(today: string): Promise<State | null>;
  /** Post-processed report for one run, compared with your earlier runs. */
  getActivityReport(id: string): Promise<ActivityReport | null>;
  /** One line per analysed run, for tables. */
  getReportSummaries(): Promise<ReportSummary[]>;
  logRecommendations(entries: Omit<LoggedRecommendation, "id" | "createdAt">[]): Promise<LoggedRecommendation[]>;
  /** Fitness assessment, coaching programme, tracked insights, reports and data quality. */
  getCoaching(today: string): Promise<Coaching | null>;
  /** Asks the coach; the answer is built from the evidence and coaching memory. */
  askCoach(question: string, activityId?: string): Promise<CoachAnswer>;
  getCoachMemory(): Promise<MemoryItem[]>;
  /** Athlete settings: TRIMP sex coefficients and the goal race. */
  getSettings(): Promise<AthleteSettings>;
  saveSettings(settings: AthleteSettings): Promise<AthleteSettings>;
  coachFeedback(key: string, status: MemoryItem["status"], note?: string): Promise<MemoryItem[]>;
}
