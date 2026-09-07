/**
 * Data layer exports and type definitions for Aether Performance.
 */

export interface SleepData {
  durationHours: number;
  score: number;
  deepMinutes: number;
  remMinutes: number;
  lightMinutes: number;
  awakeMinutes: number;
}

export interface BodyBatteryData {
  max: number;
  min: number;
  endOfDay: number;
}

export interface DailyMetric {
  date: string;
  restingHeartRate: number;
  hrv: number;
  stressScore: number;
  respirationRate: number;
  spo2: number;
  bodyBattery: BodyBatteryData;
  sleep: SleepData;
  steps: number;
  totalCalories: number;
  activeCalories: number;
  weightKg: number;
  vo2Max: number;
  trainingLoad: number;
}

export interface Activity {
  id: string;
  date: string;
  type: 'running' | 'strength' | 'cycling' | 'walking';
  title: string;
  distanceKm: number;
  durationSeconds: number;
  avgHeartRate: number;
  maxHeartRate: number;
  avgPaceSecondsPerKm?: number;
  cadenceSpm?: number;
  groundContactTimeMs?: number;
  verticalOscillationCm?: number;
  elevationGainMeters?: number;
  calories: number;
  trainingLoad: number;
}
