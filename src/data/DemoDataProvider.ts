import type { DataProvider } from "./DataProvider";
import { DEFAULT_SETTINGS } from "./types";
import type {
  Activity,
  AthleteSettings,
  DailyMetric,
  HeartRateZones,
  LoggedRecommendation,
  PlanDraft,
  PlannedWorkout,
  StrengthWorkout,
} from "./types";
import { demoDetail } from "./demoStreams";
import { analyse, type Analysis } from "../analytics/performance.ts";
import { buildActivityReport, type ActivityReport } from "../analytics/report.ts";
import { buildState, type State } from "../analytics/state.ts";
import { trimpsFor } from "../analytics/strain.ts";
import { heartRateModel } from "../analytics/model.ts";
import { askCoach as askServerCoach, type CoachAnswer, type ReportSummary } from "./api.ts";
import { computeCoaching, type Coaching } from "../analytics/coaching.ts";
import { answerQuestion, evidencePack, renderAnswer, type CoachContext, type MemoryItem, type PastMessage } from "../analytics/coachEngine.ts";
import { sessionsToPlans, type CoachHistory } from "../analytics/programme.ts";
import { validateData } from "../analytics/quality.ts";
import type { TrackedInsight } from "../analytics/insights.ts";

const PLANS = "summit.demo.plans.v1";
const LOG = "summit.demo.recommendations.v1";
const MEMORY = "summit.demo.coachMemory.v1";
const SETTINGS = "summit.demo.settings.v1";

/** Browser storage when available; in-memory otherwise (tests, private mode). */
function stored<T>(key: string): { read: () => T[]; write: (value: T[]) => void } {
  let memory: T[] = [];
  return {
    read() {
      try {
        const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
        return Array.isArray(value) ? (value as T[]) : memory;
      } catch {
        return memory;
      }
    },
    write(value) {
      memory = value;
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        /* Kept in memory for this session. */
      }
    },
  };
}

/** Synthetic records for exploring Summit. Nothing here is real or leaves the browser. */
export class DemoDataProvider implements DataProvider {
  readonly kind = "demo" as const;
  private loaded: Promise<{ metrics: DailyMetric[]; activities: Activity[]; strength: StrengthWorkout[]; zones: HeartRateZones }> | null = null;
  /** The demo dataset is fetched only when demo data is actually shown, keeping it out of the main bundle. */
  private data() {
    this.loaded ??= Promise.all([import("./demo/daily-metrics.json"), import("./demo/activities.json"), import("./demo/strength.json"), import("./demo/zones.json")]).then(
      ([metrics, activities, strength, zones]) => ({
        metrics: metrics.default as DailyMetric[],
        activities: activities.default as Activity[],
        strength: strength.default as StrengthWorkout[],
        zones: zones.default as HeartRateZones,
      }),
    );
    return this.loaded;
  }
  private analysisCache: Promise<Analysis> | null = null;
  private analysis() {
    this.analysisCache ??= this.data().then((d) => analyse({ activities: d.activities, metrics: d.metrics, hrZones: d.zones, strength: d.strength }));
    return this.analysisCache;
  }
  /** Demo strain: TRIMP from each activity's average heart rate (demo activities have no real recordings). */
  private strainInput(d: { activities: Activity[]; metrics: DailyMetric[]; zones: HeartRateZones }) {
    const sex = this.settings().sex;
    const { trimps, maxHr } = trimpsFor(d.activities, d.metrics, d.zones, sex ?? "male");
    return { trimps, maxHr, sex: sex ?? ("male" as const), sexSource: sex ? ("setting" as const) : ("default" as const) };
  }
  async getState(today: string): Promise<State | null> {
    const [analysis, d] = await Promise.all([this.analysis(), this.data()]);
    // The demo athlete lives at the end of the generated data, whatever today's date is.
    return buildState({ analysis, metrics: d.metrics, plans: this.plans.read(), strength: d.strength, today: today > analysis.end ? analysis.end : today, strain: this.strainInput(d) });
  }
  async getActivityReport(id: string): Promise<ActivityReport | null> {
    const [analysis, d] = await Promise.all([this.analysis(), this.data()]);
    const activity = d.activities.find((a) => a.id === id);
    if (!activity) return null;
    return buildActivityReport({ detail: demoDetail(structuredClone(activity)), runs: analysis.runs, metrics: d.metrics, load: analysis.load, zones: analysis.zones, plan: this.plans.read().find((p) => p.activityId === id) ?? null, model: heartRateModel(analysis.runs, d.metrics, analysis.end) });
  }
  private summaries: Promise<ReportSummary[]> | null = null;
  getReportSummaries(): Promise<ReportSummary[]> {
    // Without second-by-second streams, so the whole history is summarised quickly.
    this.summaries ??= Promise.all([this.analysis(), this.data()]).then(([analysis, d]) => {
      const byDate = new Map(d.metrics.map((m) => [m.date, m]));
      const model = heartRateModel(analysis.runs, d.metrics, analysis.end, 240, byDate);
      return analysis.runs.map((r) => buildActivityReport({ detail: { activity: r.run, laps: [], streams: null, detailSource: "none" }, runs: analysis.runs, metrics: d.metrics, load: analysis.load, zones: analysis.zones, plan: null, byDate, model })).filter((x): x is ActivityReport => x !== null).map((x) => ({ id: x.activityId, headline: x.headline, positives: x.conclusions.filter((c) => c.tone === "positive").length, negatives: x.conclusions.filter((c) => c.tone === "negative").length, hrResidual: x.expectedHr?.residual ?? null }));
    });
    return this.summaries;
  }
  private plans = stored<PlannedWorkout>(PLANS);
  private settingsStore = stored<AthleteSettings>(SETTINGS);
  private settings(): AthleteSettings {
    return { ...DEFAULT_SETTINGS, ...(this.settingsStore.read()[0] ?? {}) };
  }
  async getSettings() {
    return structuredClone(this.settings());
  }
  async saveSettings(settings: AthleteSettings) {
    this.settingsStore.write([settings]);
    this.coaching = null;
    return structuredClone(settings);
  }
  private memory = stored<MemoryItem>(MEMORY);
  private chat: PastMessage[] = [];
  private coachHistory: CoachHistory = { blocks: [], evaluations: [] };
  private tracked: TrackedInsight[] = [];
  private coaching: Coaching | null = null;
  private demoToday(today: string, end: string) {
    return today > end ? end : today;
  }
  async getCoaching(today: string): Promise<Coaching | null> {
    const [analysis, d] = await Promise.all([this.analysis(), this.data()]);
    const day = this.demoToday(today, analysis.end);
    const plans = this.plans.read();
    const state = buildState({ analysis, metrics: d.metrics, plans, strength: d.strength, today: day, strain: this.strainInput(d) });
    this.coaching = computeCoaching({ analysis, state, activities: d.activities, metrics: d.metrics, strength: d.strength, plans, history: this.coachHistory, previousInsights: this.tracked, quality: validateData(d.activities, d.metrics).report, today: day, goal: this.settings().goal });
    this.coachHistory = this.coaching.programme.history;
    this.tracked = this.coaching.insights;
    return structuredClone(this.coaching);
  }
  /** The programme's sessions, shown in the calendar alongside your own plans (negative ids: not stored). */
  private coachPlans(): PlannedWorkout[] {
    if (!this.coaching) return [];
    const own = new Set(this.plans.read().map((p) => p.date));
    return sessionsToPlans(this.coaching.programme.weeks).filter((p) => !own.has(p.date)).map((p, i) => ({ ...p, id: -(i + 1) }));
  }
  async askCoach(question: string, activityId?: string): Promise<CoachAnswer> {
    const [analysis, d] = await Promise.all([this.analysis(), this.data()]);
    const coaching = this.coaching ?? (await this.getCoaching(analysis.end));
    const today = coaching!.asOf;
    const state = buildState({ analysis, metrics: d.metrics, plans: this.plans.read(), strength: d.strength, today, strain: this.strainInput(d) });
    const summaries = new Map((await this.getReportSummaries()).map((x) => [x.id, x.hrResidual]));
    const latest = analysis.runs[analysis.runs.length - 1], long = [...analysis.runs].reverse().find((r) => r.kind === "long");
    const ids = [...new Set([activityId, latest?.run.id, long?.run.id].filter((x): x is string => !!x))];
    const recentReports = (await Promise.all(ids.map((id) => this.getActivityReport(id)))).filter((x): x is ActivityReport => x !== null);
    const ctx: CoachContext = { today, demo: true, analysis, state, assessment: coaching!.assessment, programme: coaching!.programme, insights: coaching!.insights, reports: coaching!.reports, activities: d.activities, metrics: d.metrics, recentReports, residualOf: (id) => summaries.get(id) ?? null, memory: this.memory.read(), history: this.chat };
    const structured = answerQuestion(question, ctx, undefined, activityId);
    const fallback = renderAnswer(structured);
    let reply: CoachAnswer = { answer: fallback, engine: "rules", model: null, notice: null, mode: structured.mode, evidence: structured.evidence, recommendations: structured.recommendations };
    try {
      const ai = await askServerCoach({ question, context: evidencePack(structured, ctx), fallback, evidence: structured.evidence, persist: false });
      reply = { ...reply, answer: ai.answer, engine: ai.engine, model: ai.model, notice: ai.notice };
    } catch {
      /* Server not running: Summit's own answer. */
    }
    const now = new Date().toISOString();
    this.chat.push({ role: "user", content: question, mode: structured.mode, createdAt: now }, { role: "coach", content: reply.answer, mode: structured.mode, createdAt: now });
    const memory = this.memory.read();
    for (const r of structured.recommendations) {
      if (r.key.startsWith("session:") || r.key.startsWith("activity:") || r.status === "accepted") continue;
      const m = memory.find((x) => x.key === r.key);
      if (m) { m.lastGiven = today; m.times++; } else memory.push({ key: r.key, area: r.area, text: r.text, firstGiven: today, lastGiven: today, times: 1, status: "open", statusAt: null, note: null });
    }
    this.memory.write(memory);
    return reply;
  }
  async getCoachMemory() {
    return structuredClone(this.memory.read());
  }
  async coachFeedback(key: string, status: MemoryItem["status"], note?: string) {
    this.memory.write(this.memory.read().map((m) => (m.key === key ? { ...m, status, statusAt: new Date().toISOString(), note: note ?? null } : m)));
    return this.getCoachMemory();
  }
  private log = stored<LoggedRecommendation>(LOG);

  async getDailyMetrics(startDate?: string, endDate?: string): Promise<DailyMetric[]> {
    const { metrics } = await this.data();
    return structuredClone(
      metrics.filter((m) => (!startDate || m.date >= startDate) && (!endDate || m.date <= endDate)),
    ).sort((a, b) => a.date.localeCompare(b.date));
  }
  async getActivities(startDate?: string, endDate?: string, type?: Activity["type"]): Promise<Activity[]> {
    const { activities } = await this.data();
    return structuredClone(
      activities.filter(
        (a) => (!startDate || a.date >= startDate) && (!endDate || a.date <= endDate) && (!type || a.type === type),
      ),
    ).sort((a, b) => b.date.localeCompare(a.date));
  }
  async getActivityById(id: string): Promise<Activity | null> {
    return structuredClone((await this.data()).activities.find((a) => a.id === id) ?? null);
  }
  async getActivityDetail(id: string) {
    const activity = await this.getActivityById(id);
    return activity ? demoDetail(activity) : null;
  }
  async getHrZones(): Promise<HeartRateZones> {
    return structuredClone((await this.data()).zones);
  }
  async getStrengthWorkouts(): Promise<StrengthWorkout[]> {
    return structuredClone((await this.data()).strength);
  }
  async getPlans(): Promise<PlannedWorkout[]> {
    return structuredClone([...this.plans.read(), ...this.coachPlans()]).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  }
  async savePlan(draft: PlanDraft, id?: number): Promise<PlannedWorkout> {
    const plans = this.plans.read();
    // Editing a programme session (negative id) saves it as your own plan.
    const own = id !== undefined && id > 0 ? id : undefined;
    const saved: PlannedWorkout = { ...draft, id: own ?? Math.max(0, ...plans.map((p) => p.id)) + 1 };
    this.plans.write(own ? plans.map((p) => (p.id === own ? saved : p)) : [...plans, saved]);
    return structuredClone(saved);
  }
  async deletePlan(id: number): Promise<void> {
    this.plans.write(this.plans.read().filter((p) => p.id !== id));
  }
  async getRecommendationLog(): Promise<LoggedRecommendation[]> {
    return structuredClone(this.log.read());
  }
  async logRecommendations(entries: Omit<LoggedRecommendation, "id" | "createdAt">[]) {
    const log = this.log.read();
    for (const entry of entries)
      if (!log.some((item) => item.week === entry.week && item.area === entry.area))
        log.push({ ...entry, id: Math.max(0, ...log.map((item) => item.id)) + 1, createdAt: new Date().toISOString() });
    this.log.write(log);
    return structuredClone(log);
  }
}
