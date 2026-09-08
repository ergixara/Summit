import type { DailyMetric, Activity } from './types';

export interface DataProvider {
  getDailyMetrics(startDate?: string, endDate?: string): Promise<DailyMetric[]>;
  getActivities(startDate?: string, endDate?: string, type?: Activity['type']): Promise<Activity[]>;
  getActivityById(id: string): Promise<Activity | null>;
}
