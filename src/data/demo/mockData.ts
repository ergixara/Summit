import type { DailyMetric, Activity } from '../types';

// Mock daily metrics data
export const dailyMetricsData: DailyMetric[] = [
  {
    date: '2023-01-01',
    restingHeartRate: 65,
    hrv: 50,
    stressScore: 30,
    respirationRate: 16,
    spo2: 98,
    bodyBattery: {
      max: 100,
      min: 20,
      endOfDay: 50
    },
    sleep: {
      durationHours: 7.5,
      score: 85,
      deepMinutes: 120,
      remMinutes: 90,
      lightMinutes: 270,
      awakeMinutes: 30
    },
    steps: 8000,
    totalCalories: 2200,
    activeCalories: 500,
    weightKg: 70.5,
    vo2Max: 45,
    trainingLoad: 5
  },
  // Add more mock data as needed
];

// Mock activities data
export const activitiesData: Activity[] = [
  {
    id: '1',
    date: '2023-01-01',
    type: 'strength',
    title: 'Upper Body Workout',
    distanceKm: 0,
    durationSeconds: 3600,
    avgHeartRate: 120,
    maxHeartRate: 150,
    calories: 300,
    trainingLoad: 8
  },
  // Add more mock data as needed
];
