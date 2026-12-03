/**
 * Post-processing pipeline. After every sync (and on start-up, after plan
 * changes, and via `npm run analyze`) it runs Summit's analysis over everything
 * stored and keeps the results in the `analyses` table:
 *   quality/current     data-validation report (duplicates, impossible values, coverage)
 *   activity/<id>       full report for each run, compared with earlier runs (incremental)
 *   state/current       where you are, what you do vs what to do, next session
 *   coaching/current    fitness assessment, programme, tracked insights, reports
 *   report/<kind>:<key> daily, weekly, monthly and block reports, kept as history
 * and it writes the coaching programme's sessions into the calendar.
 * Results are derived data: deleting them loses nothing, and changing an
 * analysis version recomputes them from the stored source data.
 */
import { createHash } from "node:crypto";
import { DEFAULT_SETTINGS, type Activity, type AthleteSettings, type DailyMetric, type HeartRateZones, type PersonalData, type PlannedWorkout } from "../../src/data/types.ts";
import { analyse } from "../../src/analytics/performance.ts";
import { buildActivityReport, REPORT_VERSION, type ActivityReport } from "../../src/analytics/report.ts";
import { buildState, STATE_VERSION, type State, type StateInput } from "../../src/analytics/state.ts";
import { heartRateModel } from "../../src/analytics/model.ts";
import { validateData, type QualityReport } from "../../src/analytics/quality.ts";
import { assess, type Assessment } from "../../src/analytics/assessment.ts";
import { buildProgramme, PROGRAMME_VERSION, sessionsToPlans, type CoachHistory, type Programme } from "../../src/analytics/programme.ts";
import { buildReports, candidateInsights, trackInsights, type Report, type TrackedInsight } from "../../src/analytics/insights.ts";
import type { CoachContext } from "../../src/analytics/coachEngine.ts";
import { todayIn } from "../config.ts";
import type { Store } from "../db.ts";
import { completeDay } from "../garmin/normalize.ts";
import { activityTrimp, boundsFor, maxHeartRateFor, STRAIN_VERSION, type ActivityTrimp, type Sex } from "../../src/analytics/strain.ts";

export const athleteSettings = (store: Store): AthleteSettings => ({ ...DEFAULT_SETTINGS, ...(store.getMeta<Partial<AthleteSettings>>("settings.athlete") ?? {}) });

/**
 * TRIMP for every activity, from its stored FIT heart-rate stream when it has one.
 * Results are cached in the analyses table and recomputed only when the activity,
 * its heart-rate bounds or the settings change. No network access.
 */
export function activityTrimps(store: Store, activities: Activity[], metrics: DailyMetric[], zones: HeartRateZones | null, sex: Sex) {
  const byDate = new Map(metrics.map((m) => [m.date, m]));
  const maxHr = maxHeartRateFor(zones?.maxHeartRate ?? null, activities);
  const parsed = new Map((store.db.prepare("SELECT activity_id, parsed_at FROM activity_details").all() as { activity_id: string; parsed_at: string }[]).map((r) => [r.activity_id, r.parsed_at]));
  const trimps: ActivityTrimp[] = activities.map((activity) => {
    const bounds = boundsFor(activity, byDate, zones?.restingHeartRate ?? null, maxHr);
    const key = hash([STRAIN_VERSION, sex, bounds, activity.avgHeartRate, activity.durationSeconds, activity.movingSeconds, activity.date, activity.title, activity.type, parsed.get(activity.id) ?? null]);
    if (store.getAnalysisHash("trimp", activity.id) === key) {
      const cached = store.getAnalysis<ActivityTrimp>("trimp", activity.id);
      if (cached) return cached.data;
    }
    const result = activityTrimp(activity, store.getDetail(activity.id)?.streams ?? null, bounds, sex);
    store.putAnalysis("trimp", activity.id, STRAIN_VERSION, key, result);
    return result;
  });
  return { trimps, maxHr };
}

/** Activities and daily records as stored, with daily load and VO2 max filled the same way everywhere. */
function loadRaw(store: Store, from?: string, to?: string) {
  const activities = store.listActivities(from, to);
  const byDate = new Map<string, Activity[]>();
  for (const activity of activities) byDate.set(activity.date, [...(byDate.get(activity.date) ?? []), activity]);
  const metrics: DailyMetric[] = store.listDays(from, to).map((partial) => {
    const day = completeDay(partial as Partial<DailyMetric> & { date: string });
    const sessions = byDate.get(day.date) ?? [];
    const loads = sessions.map((a) => a.trainingLoad).filter((load): load is number => load !== null);
    // Summit calculation: the day's total of Garmin's per-activity loads. Rest days are zero.
    day.trainingLoad = sessions.length && !loads.length ? null : loads.reduce((sum, load) => sum + load, 0);
    // Where Garmin's daily VO2 max series has no value, use the estimate attached to that day's run.
    if (day.vo2Max === null) day.vo2Max = sessions.find((a) => a.type === "running" && a.vo2Max != null)?.vo2Max ?? null;
    return day;
  });
  return { activities, metrics };
}

/** The most recent scored recovery morning, for the programme's weekly adaptation. */
export function latestRecovery(state: State): { date: string; score: number | null; confidence: string } | null {
  const days = state.strain?.days ?? [];
  const day = [...days].reverse().find((d) => d.recovery.score !== null) ?? days[days.length - 1];
  return day ? { date: day.date, score: day.recovery.score, confidence: day.recovery.confidence } : null;
}

/** Validated data for analysis and for the app: duplicates removed, impossible values treated as missing. Stored records are untouched. */
export function loadValidated(store: Store, from?: string, to?: string): { data: PersonalData; quality: QualityReport } {
  const raw = loadRaw(store, from, to);
  const v = validateData(raw.activities, raw.metrics);
  return {
    data: {
      activities: v.activities,
      metrics: v.days,
      hrZones: store.getMeta<HeartRateZones>("garmin.hrZones"),
      lastSync: store.lastRun("garmin", "ok")?.finishedAt ?? store.getMeta<{ at: string }>("legacy.imported")?.at ?? null,
    },
    quality: v.report,
  };
}
export function loadPersonalData(store: Store, from?: string, to?: string): PersonalData {
  return loadValidated(store, from, to).data;
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

export interface PipelineResult {
  analysed: number;
  skipped: number;
  days: number;
  ms: number;
  planned: number;
  issues: number;
}
export interface Coaching {
  version: number;
  asOf: string;
  assessment: Assessment;
  programme: Programme;
  insights: TrackedInsight[];
  reports: Report[];
  quality: QualityReport;
}

export function runPostProcessing(store: Store, options: { force?: boolean; timezone?: string; today?: string } = {}): PipelineResult {
  const started = Date.now();
  const { data, quality } = loadValidated(store);
  const { activities, metrics, hrZones } = data;
  store.putAnalysis("quality", "current", 1, hash([quality.activities, quality.days, quality.issues.length]), quality);
  if (!activities.length && !metrics.length) return { analysed: 0, skipped: 0, days: 0, ms: 0, planned: 0, issues: quality.issues.length };
  const strength = store.listWorkouts();
  const today = options.today ?? todayIn(options.timezone ?? "");
  const analysis = analyse({ activities, metrics, hrZones, strength });
  const settings = athleteSettings(store);
  let strainInput: StateInput["strain"];
  try {
    const { trimps, maxHr } = activityTrimps(store, activities, metrics, hrZones, settings.sex ?? "male");
    strainInput = { trimps, maxHr, sex: settings.sex ?? "male", sexSource: settings.sex ? "setting" : "default" };
  } catch (error) {
    console.warn("[analysis] strain failed:", error instanceof Error ? error.message : error);
  }
  const byDate = new Map(metrics.map((m) => [m.date, m]));
  // One personal model for all reports, so every run is judged on the same scale.
  const model = heartRateModel(analysis.runs, metrics, analysis.end, 240, byDate);
  const modelKey = model ? [model.runs, model.r2, model.effects.map((e) => e.bpm)] : null;
  let analysed = 0, skipped = 0;
  let plans: PlannedWorkout[] = store.listPlans();
  const runsSorted = analysis.runs;
  for (const [index, classified] of runsSorted.entries()) {
    const activity = classified.run;
    // A report depends on the run itself and on what came before it.
    const inputHash = hash([REPORT_VERSION, modelKey, activity, index, metrics.filter((m) => m.date <= activity.date).length, hrZones, plans.find((p) => p.activityId === activity.id) ?? null]);
    if (!options.force && store.getAnalysisHash("activity", activity.id) === inputHash) {
      skipped++;
      continue;
    }
    const detail = store.getDetail(activity.id);
    let report: ActivityReport | null = null;
    try {
      report = buildActivityReport({
        detail: { activity, laps: detail?.laps ?? [], streams: detail?.streams ?? null, detailSource: detail ? "fit" : "none" },
        runs: runsSorted, metrics, load: analysis.load, zones: analysis.zones, plan: plans.find((p) => p.activityId === activity.id) ?? null, byDate, model,
      });
    } catch (error) {
      console.warn(`[analysis] report failed for ${activity.id}:`, error instanceof Error ? error.message : error);
    }
    if (report) {
      store.putAnalysis("activity", activity.id, REPORT_VERSION, inputHash, report);
      analysed++;
    }
  }

  // Coaching: assessment → programme (persisted history, sessions into the calendar) → insights → reports.
  let planned = 0;
  let state: State = buildState({ analysis, metrics, plans, strength, today, strain: strainInput });
  try {
    const assessment = assess({ analysis, activities, metrics, state, strength, today });
    const history = store.getMeta<CoachHistory>("coach.history") ?? { blocks: [], evaluations: [] };
    const programme = buildProgramme({ analysis, assessment, readiness: state.readiness, activities, plans, history, today, goal: settings.goal, recovery: latestRecovery(state) });
    store.setMeta("coach.history", programme.history);
    const ranToday = activities.some((a) => a.type === "running" && a.date === today);
    planned = store.replaceCoachPlans(ranToday ? shift(today, 1) : today, sessionsToPlans(programme.weeks));
    plans = store.listPlans();
    // The next session shown everywhere comes from the updated calendar.
    state = buildState({ analysis, metrics, plans, strength, today, strain: strainInput });
    const tracked = trackInsights(candidateInsights(analysis, state, assessment, metrics, activities, today), store.getMeta<TrackedInsight[]>("insights.tracked") ?? [], today);
    store.setMeta("insights.tracked", tracked);
    const reports = buildReports({ analysis, state, assessment, programme, tracked, metrics, activities, today });
    for (const r of reports) store.putAnalysis("report", `${r.kind}:${r.key}`, 1, hash(r), r);
    const coaching: Coaching = { version: PROGRAMME_VERSION, asOf: today, assessment, programme, insights: tracked, reports, quality };
    store.putAnalysis("coaching", "current", PROGRAMME_VERSION, hash([today, analysis.end]), coaching);
  } catch (error) {
    console.warn("[analysis] coaching failed:", error instanceof Error ? error.stack : error);
  }
  store.putAnalysis("state", "current", STATE_VERSION, hash([STATE_VERSION, analysis.end, today]), state);
  store.setMeta("analysis.last", { at: new Date().toISOString(), analysed, skipped });
  return { analysed, skipped, days: metrics.length, ms: Date.now() - started, planned, issues: quality.issues.length };
}

const shift = (date: string, days: number) => new Date(Date.parse(date + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);

/** Everything the coach needs for one conversation turn, from stored analyses (no recomputation). */
export function coachContext(store: Store, today: string, activityId?: string): CoachContext | null {
  const coaching = store.getAnalysis<Coaching>("coaching", "current")?.data;
  const state = store.getAnalysis<State>("state", "current")?.data;
  if (!coaching || !state) return null;
  const { activities, metrics, hrZones } = loadPersonalData(store);
  const analysis = analyse({ activities, metrics, hrZones, strength: store.listWorkouts() });
  const report = (id: string) => store.getAnalysis<ActivityReport>("activity", id)?.data ?? null;
  const latest = analysis.runs[analysis.runs.length - 1];
  const long = [...analysis.runs].reverse().find((r) => r.kind === "long");
  const ids = [activityId, latest?.run.id, long?.run.id].filter((x): x is string => !!x);
  const summaries = new Map(store.listReportSummaries().map((s) => [s.id, s.hrResidual]));
  return {
    today, demo: false, analysis, state, assessment: coaching.assessment, programme: coaching.programme, insights: coaching.insights, reports: coaching.reports,
    activities, metrics, recentReports: [...new Set(ids)].map(report).filter((r): r is ActivityReport => r !== null),
    residualOf: (id) => summaries.get(id) ?? null,
    memory: store.listMemory(),
    history: store.listCoachMessages(16).map((m) => ({ role: m.role, content: m.content, mode: m.mode, createdAt: m.createdAt })),
  };
}
