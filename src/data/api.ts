/** Browser client for Summit's local server. Credentials never pass through here. */
import type { Coaching } from "../analytics/coaching.ts";
import type { CoachMode, MemoryItem, Recommendation } from "../analytics/coachEngine.ts";
import type { Report } from "../analytics/insights.ts";
import type { Evidence } from "../analytics/performance.ts";
import type {
  ActivityDetail,
  AthleteSettings,
  LoggedRecommendation,
  PersonalData,
  PlanDraft,
  PlannedWorkout,
  StrengthWorkout,
  SummitStatus,
} from "./types";
import type { ActivityReport } from "../analytics/report.ts";
import type { State } from "../analytics/state.ts";

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const OFFLINE =
  "Summit's local server is not running. Start it with npm run dev (or npm start), then try again.";

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; csv?: string; timeoutMs?: number } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init.method ?? (init.body !== undefined || init.csv !== undefined ? "POST" : "GET"),
      headers:
        init.csv !== undefined
          ? { "Content-Type": "text/csv" }
          : init.body !== undefined
            ? { "Content-Type": "application/json" }
            : undefined,
      body: init.csv ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
      cache: "no-store",
      signal: AbortSignal.timeout(init.timeoutMs ?? 20000),
    });
  } catch {
    throw new ApiError(0, OFFLINE);
  }
  // The dev proxy answers with HTML or an empty 5xx when the server is down.
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new ApiError(response.status, OFFLINE);
  const body = await response.json();
  // A remote session expired or was signed out: show the login form.
  if (response.status === 401 && path !== "/api/login") window.dispatchEvent(new Event("summit:login-required"));
  if (!response.ok)
    throw new ApiError(response.status, typeof body?.error === "string" ? body.error : "The request failed.");
  return body as T;
}

export const getAnalysisState = () => api<(State & { computedAt: string }) | null>("/api/analysis/state", { timeoutMs: 60000 });
export const getActivityReport = (id: string) => api<ActivityReport | null>(`/api/analysis/activity/${encodeURIComponent(id)}`, { timeoutMs: 60000 });
export const getReportSummaries = () => api<{ summaries: ReportSummary[] }>("/api/analysis/summaries").then((r) => r.summaries);
export const runAnalysis = () => api<{ analysed: number; skipped: number; ms: number }>("/api/analysis/run", { body: {}, timeoutMs: 300000 });
export interface ReportSummary {
  id: string;
  headline: string;
  positives: number;
  negatives: number;
  hrResidual: number | null;
}
export const getSession = () => api<{ loginRequired: boolean; authenticated: boolean }>("/api/session", { timeoutMs: 6000 });
export const login = (password: string) => api<{ authenticated: boolean }>("/api/login", { body: { password } });
export const logout = () => api<{ authenticated: boolean }>("/api/logout", { body: {} });
export const getStatus = () => api<SummitStatus>("/api/status", { timeoutMs: 6000 });
export const getPersonalData = () => api<PersonalData>("/api/data", { timeoutMs: 30000 });
export const getActivityDetail = (id: string) =>
  api<ActivityDetail>(`/api/activities/${encodeURIComponent(id)}`, { timeoutMs: 30000 });
export const syncGarmin = (mode: "recent" | "full", since?: string) =>
  api<SummitStatus>("/api/garmin/sync", { body: { mode, since } });
export const cancelGarminSync = () => api<SummitStatus>("/api/garmin/cancel", { body: {} });
export const syncHevy = () => api<SummitStatus>("/api/hevy/sync", { body: {} });
export const importHevyCsv = (csv: string) =>
  api<{ imported: number; skipped: number }>("/api/hevy/import", { csv, timeoutMs: 60000 });
export const getStrength = () =>
  api<{ workouts: StrengthWorkout[] }>("/api/strength").then((r) => r.workouts);
export const getPlans = () => api<{ plans: PlannedWorkout[] }>("/api/plans").then((r) => r.plans);
export const savePlan = (draft: PlanDraft, id?: number) =>
  api<PlannedWorkout>(id ? `/api/plans/${id}` : "/api/plans", { method: id ? "PUT" : "POST", body: draft });
export const deletePlan = (id: number) => api<unknown>(`/api/plans/${id}`, { method: "DELETE" });
export const getRecommendationLog = () =>
  api<{ recommendations: LoggedRecommendation[] }>("/api/recommendations").then((r) => r.recommendations);
export const logRecommendations = (entries: Omit<LoggedRecommendation, "id" | "createdAt">[]) =>
  api<{ recommendations: LoggedRecommendation[] }>("/api/recommendations", { body: { entries } }).then(
    (r) => r.recommendations,
  );
export const createBackup = () =>
  api<{ file: string; bytes: number }>("/api/backup", { body: {}, timeoutMs: 60000 });

export interface CoachMessage {
  id: number;
  createdAt: string;
  role: "user" | "coach";
  content: string;
  evidence: unknown;
  engine: string | null;
  mode?: string | null;
}
export interface CoachReply {
  answer: string;
  engine: "claude" | "rules";
  model: string | null;
  notice: string | null;
}
export const getCoachHistory = () =>
  api<{ messages: CoachMessage[] }>("/api/coach/history").then((r) => r.messages);
export const clearCoachHistory = () => api<unknown>("/api/coach/history", { method: "DELETE" });
export const askCoach = (body: {
  question: string;
  context: unknown;
  fallback: string;
  evidence: unknown;
  persist: boolean;
}) => api<CoachReply>("/api/coach/ask", { body, timeoutMs: 180000 });
/** Personal data: the server builds the evidence pack and the answer. */
export const askPersonalCoach = (question: string, activityId?: string) =>
  api<CoachAnswer>("/api/coach/ask", { body: { question, activityId }, timeoutMs: 180000 });
export const getSettings = () => api<AthleteSettings>("/api/settings");
export const saveSettings = (settings: AthleteSettings) => api<AthleteSettings>("/api/settings", { method: "PUT", body: settings, timeoutMs: 120000 });
export const getCoaching = () => api<Coaching | null>("/api/coaching", { timeoutMs: 60000 });
export const getReports = () => api<{ reports: Report[] }>("/api/reports").then((r) => r.reports);
export const getCoachMemory = () => api<{ memory: MemoryItem[] }>("/api/coach/memory").then((r) => r.memory);
export const sendCoachFeedback = (key: string, status: MemoryItem["status"], note?: string) =>
  api<{ memory: MemoryItem[] }>("/api/coach/feedback", { body: { key, status, note } }).then((r) => r.memory);
export interface CoachAnswer extends CoachReply {
  mode: CoachMode;
  evidence: Evidence[];
  recommendations: Recommendation[];
}
export const analyseActivity = (body: { activityId: string; context: unknown; persist: boolean }) =>
  api<{ analysis?: string; model?: string; notice?: string | null }>("/api/coach/activity", {
    body,
    timeoutMs: 180000,
  });
