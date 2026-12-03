import * as server from "./api";
import type { DataProvider } from "./DataProvider";
import type { Activity, DailyMetric, PersonalData } from "./types";

/** Imported personal data, read from Summit's local database through the server. */
export class PersonalDataProvider implements DataProvider {
  readonly kind = "personal" as const;
  private pending: Promise<PersonalData> | null = null;
  private load: () => Promise<PersonalData>;
  constructor(load: () => Promise<PersonalData> = server.getPersonalData) {
    this.load = load;
  }
  /** Drops the cached snapshot so the next read fetches fresh data. */
  invalidate() {
    this.pending = null;
  }
  /** One request serves every concurrent reader; a failed request is not cached. */
  private snapshot(): Promise<PersonalData> {
    if (!this.pending) {
      const request = this.load();
      this.pending = request;
      request.catch(() => {
        if (this.pending === request) this.pending = null;
      });
    }
    return this.pending;
  }
  async getDailyMetrics(startDate?: string, endDate?: string): Promise<DailyMetric[]> {
    const { metrics } = await this.snapshot();
    return structuredClone(
      metrics.filter((m) => (!startDate || m.date >= startDate) && (!endDate || m.date <= endDate)),
    ).sort((a, b) => a.date.localeCompare(b.date));
  }
  async getActivities(startDate?: string, endDate?: string, type?: Activity["type"]): Promise<Activity[]> {
    const { activities } = await this.snapshot();
    return structuredClone(
      activities.filter(
        (a) => (!startDate || a.date >= startDate) && (!endDate || a.date <= endDate) && (!type || a.type === type),
      ),
    ).sort((a, b) => b.date.localeCompare(a.date));
  }
  async getActivityById(id: string) {
    return structuredClone((await this.snapshot()).activities.find((a) => a.id === id) ?? null);
  }
  async getActivityDetail(id: string) {
    try {
      return await server.getActivityDetail(id);
    } catch (error) {
      if (error instanceof server.ApiError && error.status === 404) return null;
      throw error;
    }
  }
  async getHrZones() {
    return structuredClone((await this.snapshot()).hrZones);
  }
  getStrengthWorkouts = server.getStrength;
  getPlans = server.getPlans;
  savePlan = server.savePlan;
  async deletePlan(id: number) {
    await server.deletePlan(id);
  }
  getRecommendationLog = server.getRecommendationLog;
  getState = () => server.getAnalysisState();
  getActivityReport = server.getActivityReport;
  getReportSummaries = server.getReportSummaries;
  logRecommendations = server.logRecommendations;
  getCoaching = () => server.getCoaching();
  askCoach = (question: string, activityId?: string) => server.askPersonalCoach(question, activityId);
  getCoachMemory = server.getCoachMemory;
  getSettings = server.getSettings;
  saveSettings = server.saveSettings;
  coachFeedback = server.sendCoachFeedback;
}
