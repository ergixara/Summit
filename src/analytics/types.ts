import type { Activity, DailyMetric } from '../data/types';

export interface TrainingLoadResult {
  acuteLoad: number;
  chronicLoad: number;
  ratio: number;
  status: 'optimal' | 'underreaching' | 'overreaching' | 'high-injury-risk';
}

export interface SleepTrendResult {
  averageDurationHours: number;
  averageScore: number;
  durationChangePercent: number;
  scoreChangePercent: number;
}

export interface HRVTrendResult {
  averageHRV: number;
  changePercent: number;
  status: 'improving' | 'stable' | 'declining';
}

export interface RecoveryFactor {
  name: string;
  value: number | string;
  status: 'improving' | 'stable' | 'declining';
  score: number; // 0 to 100
}

export interface RecoveryTrendResult {
  status: 'improving' | 'stable' | 'declining';
  score: number; // overall recovery score 0-100
  factors: {
    hrv: RecoveryFactor;
    restingHR: RecoveryFactor;
    sleep: RecoveryFactor;
    bodyBattery: RecoveryFactor;
  };
}

export interface VO2MaxTrendResult {
  current: number;
  change30Days: number;
  change90Days: number;
  change180Days: number;
}

export interface RacePrediction {
  distance: string;
  estimatedTimeSeconds: number;
  estimatedPaceSecondsPerKm: number;
}

export interface RacePredictions {
  fiveKm: RacePrediction;
  tenKm: RacePrediction;
  halfMarathon: RacePrediction;
  marathon: RacePrediction;
}

export interface TrainingDistribution {
  easyPercent: number;
  moderatePercent: number;
  thresholdPercent: number;
  vo2MaxPercent: number;
  anaerobicPercent: number;
}

export interface WeeklyReview {
  totalDistanceKm: number;
  totalDurationSeconds: number;
  runsCount: number;
  hardSessionsCount: number;
  easySessionsCount: number;
  avgPaceSecondsPerKm: number;
  avgHeartRate: number;
  trainingLoad: number;
  recoveryTrend: 'improving' | 'stable' | 'declining';
  summary: string;
}
