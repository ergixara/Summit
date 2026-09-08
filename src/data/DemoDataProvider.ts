import type { DataProvider } from './DataProvider';
import type { DailyMetric, Activity } from './types';
import dailyMetricsData from './demo/daily-metrics.json';
import activitiesData from './demo/activities.json';

export class DemoDataProvider implements DataProvider {
  private dailyMetrics: DailyMetric[];
  private activities: Activity[];

  constructor() {
    this.dailyMetrics = dailyMetricsData as DailyMetric[];
    this.activities = activitiesData as Activity[];
  }

  async getDailyMetrics(startDate?: string, endDate?: string): Promise<DailyMetric[]> {
    let filtered = this.dailyMetrics;
    if (startDate) {
      filtered = filtered.filter(m => m.date >= startDate);
    }
    if (endDate) {
      filtered = filtered.filter(m => m.date <= endDate);
    }
    return [...filtered].sort((a, b) => a.date.localeCompare(b.date));
  }

  async getActivities(startDate?: string, endDate?: string, type?: Activity['type']): Promise<Activity[]> {
    let filtered = this.activities;
    if (startDate) {
      filtered = filtered.filter(a => a.date >= startDate);
    }
    if (endDate) {
      filtered = filtered.filter(a => a.date <= endDate);
    }
    if (type) {
      filtered = filtered.filter(a => a.type === type);
    }
    return [...filtered].sort((a, b) => b.date.localeCompare(a.date));
  }

  async getActivityById(id: string): Promise<Activity | null> {
    const activity = this.activities.find(a => a.id === id);
    return activity || null;
  }
}
