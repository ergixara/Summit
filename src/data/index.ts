/**
 * Data layer for Summit: one selectable provider (synthetic demo records, or the
 * personal data imported into Summit's local database) behind a small store that
 * pages read through `useSummitData`.
 */
import { DemoDataProvider } from "./DemoDataProvider";
import { PersonalDataProvider } from "./PersonalDataProvider";
import { ApiError, getStatus, type ReportSummary } from "./api";
import type { State } from "../analytics/state.ts";
import type { Coaching } from "../analytics/coaching.ts";
import type { DataProvider, DataSource } from "./DataProvider";
import type {
  Activity,
  DailyMetric,
  HeartRateZones,
  LoggedRecommendation,
  PlanDraft,
  PlannedWorkout,
  StrengthWorkout,
} from "./types";

export * from "./types";
export * from "./DataProvider";
export * from "./DemoDataProvider";
export * from "./PersonalDataProvider";

// v3: start from auto-detection again, so imported personal data is shown by default.
const SOURCE_KEY = "summit.source.v3";
const demo = new DemoDataProvider();
const personal = new PersonalDataProvider();

export interface SummitState {
  source: DataSource;
  loading: boolean;
  error: string | null;
  activities: Activity[];
  metrics: DailyMetric[];
  hrZones: HeartRateZones | null;
  strength: StrengthWorkout[];
  plans: PlannedWorkout[];
  recommendationLog: LoggedRecommendation[];
  /** Post-processed analysis of the whole history (null until computed or when there is no data). */
  analysis: State | null;
  /** Why the analysis could not be loaded, if it could not. */
  analysisError: string | null;
  reportSummaries: Map<string, ReportSummary>;
  /** Assessment, programme, insights and reports (null until computed). */
  coaching: Coaching | null;
}
const empty = { activities: [], metrics: [], hrZones: null, strength: [], plans: [], recommendationLog: [], analysis: null, analysisError: null, reportSummaries: new Map<string, ReportSummary>(), coaching: null };
export const localToday = () => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

let source: DataSource = "demo";
let chosen = false;
try {
  const saved = typeof localStorage !== "undefined" ? localStorage.getItem(SOURCE_KEY) : null;
  if (saved === "demo" || saved === "personal") {
    source = saved;
    chosen = true;
  }
} catch {
  /* Demo is available without browser storage. */
}

let state: SummitState = { source, loading: true, error: null, ...empty };
const listeners = new Set<() => void>();
let generation = 0;
let started = false;

function set(next: Partial<SummitState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}
export const provider = (): DataProvider => (source === "personal" ? personal : demo);
export const getState = () => state;
export function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!started) {
    started = true;
    void start();
  }
  return () => listeners.delete(listener);
}

/**
 * First visit with no saved choice: show personal data if Summit's database
 * already holds some, otherwise the demo. An explicit choice is never overridden.
 */
async function start() {
  if (!chosen) {
    try {
      const status = await getStatus();
      if (status.counts.activities > 0 || status.counts.days > 0) source = "personal";
    } catch {
      /* Server not running: demo data. */
    }
  }
  await load();
}

export async function load() {
  const current = ++generation;
  personal.invalidate();
  set({ source, loading: true, error: null });
  const active = provider();
  try {
    const [activities, metrics, hrZones] = await Promise.all([
      active.getActivities(),
      active.getDailyMetrics(),
      active.getHrZones(),
    ]);
    // Strength, plans and history are additions: their failure must not hide training data.
    const [strength, plans, recommendationLog] = await Promise.all([
      active.getStrengthWorkouts().catch(() => []),
      active.getPlans().catch(() => []),
      active.getRecommendationLog().catch(() => []),
    ]);
    if (current === generation)
      set({ loading: false, error: null, activities, metrics, hrZones, strength, plans, recommendationLog });
    // The analysis arrives after the raw data so pages render immediately.
    let analysisError: string | null = null;
    const [analysis, summaries] = await Promise.all([
      active.getState(localToday()).catch((error) => {
        // A 404 here means the API server predates the analysis endpoints: it must be restarted.
        analysisError = error instanceof ApiError && error.status === 404 ? "The Summit server is running an older version. Stop npm run dev and start it again." : error instanceof Error ? error.message : "The analysis could not be loaded.";
        return null;
      }),
      active.getReportSummaries().catch(() => []),
    ]);
    const coaching = analysis ? await active.getCoaching(localToday()).catch(() => null) : null;
    // The coaching programme writes its sessions into the calendar: refresh the plans after it.
    const refreshedPlans = coaching ? await active.getPlans().catch(() => null) : null;
    if (current === generation) set({ coaching, ...(refreshedPlans ? { plans: refreshedPlans } : {}), analysis, analysisError: analysis ? null : (analysisError ?? (activities.length ? null : "No data to analyse yet.")), reportSummaries: new Map(summaries.map((s) => [s.id, s])) });
  } catch (error) {
    if (current === generation)
      set({
        loading: false,
        ...empty,
        error:
          error instanceof Error && error.message
            ? error.message
            : "Unable to load your data. Check the connection in Settings, then try again.",
      });
  }
}

export function setDataSource(next: DataSource) {
  source = next;
  chosen = true;
  try {
    localStorage.setItem(SOURCE_KEY, next);
  } catch {
    /* In-memory selection still works. */
  }
  void load();
}
/** Re-reads everything from the active source, e.g. after a sync finishes. */
export const refreshData = () => void load();

async function refreshAfterPlanChange() {
  const active = provider();
  const [analysis, coaching] = await Promise.all([active.getState(localToday()).catch(() => state.analysis), active.getCoaching(localToday()).catch(() => state.coaching)]);
  set({ plans: await active.getPlans(), analysis, coaching });
}
export async function savePlan(draft: PlanDraft, id?: number): Promise<PlannedWorkout> {
  const saved = await provider().savePlan(draft, id);
  await refreshAfterPlanChange();
  return saved;
}
export async function deletePlan(id: number) {
  await provider().deletePlan(id);
  await refreshAfterPlanChange();
}
export async function logRecommendations(entries: Omit<LoggedRecommendation, "id" | "createdAt">[]) {
  set({ recommendationLog: await provider().logRecommendations(entries) });
}

export const sourceLabel = (kind: DataSource) =>
  kind === "personal" ? { name: "Personal data · Summit database", short: "Personal" } : { name: "Demo data · synthetic", short: "Demo" };
