/**
 * Analytics calculation functions and algorithms.
 * Performance metrics, load calculations, and trend analysis.
 */

import type { Activity, DailyMetric } from '../data/types';
import type {
  TrainingLoadResult,
  SleepTrendResult,
  HRVTrendResult,
  RecoveryTrendResult,
  VO2MaxTrendResult,
  RacePredictions,
  RacePrediction,
  TrainingDistribution,
  WeeklyReview,
} from './types';

function getEndDate(startDateStr: string): string {
  const d = new Date(startDateStr);
  d.setDate(d.getDate() + 6);
  return d.toISOString().split('T')[0];
}

export function calculateWeeklyMileage(activities: Activity[], weekStartDate: string): number {
  const endDate = getEndDate(weekStartDate);
  const runningActivities = activities.filter(
    a => a.type === 'running' && a.date >= weekStartDate && a.date <= endDate
  );
  const total = runningActivities.reduce((sum, a) => sum + a.distanceKm, 0);
  return Math.round(total * 10) / 10;
}

export function calculateTrainingLoad(
  activities: Activity[],
  dailyMetrics: DailyMetric[]
): TrainingLoadResult {
  const sortedMetrics = [...dailyMetrics].sort((a, b) => b.date.localeCompare(a.date));
  if (sortedMetrics.length === 0) {
    return { acuteLoad: 0, chronicLoad: 0, ratio: 0, status: 'optimal' };
  }

  // Acute load: average of last 7 days
  const acuteMetrics = sortedMetrics.slice(0, 7);
  const acuteSum = acuteMetrics.reduce((sum, m) => sum + m.trainingLoad, 0);
  const acuteLoad = acuteMetrics.length > 0 ? acuteSum / acuteMetrics.length : 0;

  // Chronic load: average of last 28 days
  const chronicMetrics = sortedMetrics.slice(0, 28);
  const chronicSum = chronicMetrics.reduce((sum, m) => sum + m.trainingLoad, 0);
  const chronicLoad = chronicMetrics.length > 0 ? chronicSum / chronicMetrics.length : 0;

  const ratio = chronicLoad > 0 ? acuteLoad / chronicLoad : 0;

  let status: TrainingLoadResult['status'] = 'optimal';
  if (ratio < 0.8) {
    status = 'underreaching';
  } else if (ratio <= 1.3) {
    status = 'optimal';
  } else if (ratio <= 1.5) {
    status = 'overreaching';
  } else {
    status = 'high-injury-risk';
  }

  return {
    acuteLoad: Math.round(acuteLoad * 10) / 10,
    chronicLoad: Math.round(chronicLoad * 10) / 10,
    ratio: Math.round(ratio * 100) / 100,
    status,
  };
}

export function calculateSleepTrend(dailyMetrics: DailyMetric[], days: number): SleepTrendResult {
  const sortedMetrics = [...dailyMetrics].sort((a, b) => b.date.localeCompare(a.date));

  const currentPeriod = sortedMetrics.slice(0, days);
  const prevPeriod = sortedMetrics.slice(days, 2 * days);

  const currentAvgDuration = currentPeriod.length > 0
    ? currentPeriod.reduce((sum, m) => sum + m.sleep.durationHours, 0) / currentPeriod.length
    : 0;
  const currentAvgScore = currentPeriod.length > 0
    ? currentPeriod.reduce((sum, m) => sum + m.sleep.score, 0) / currentPeriod.length
    : 0;

  const prevAvgDuration = prevPeriod.length > 0
    ? prevPeriod.reduce((sum, m) => sum + m.sleep.durationHours, 0) / prevPeriod.length
    : 0;
  const prevAvgScore = prevPeriod.length > 0
    ? prevPeriod.reduce((sum, m) => sum + m.sleep.score, 0) / prevPeriod.length
    : 0;

  const durationChangePercent = prevAvgDuration > 0
    ? ((currentAvgDuration - prevAvgDuration) / prevAvgDuration) * 100
    : 0;
  const scoreChangePercent = prevAvgScore > 0
    ? ((currentAvgScore - prevAvgScore) / prevAvgScore) * 100
    : 0;

  return {
    averageDurationHours: Math.round(currentAvgDuration * 10) / 10,
    averageScore: Math.round(currentAvgScore * 10) / 10,
    durationChangePercent: Math.round(durationChangePercent * 10) / 10,
    scoreChangePercent: Math.round(scoreChangePercent * 10) / 10,
  };
}

export function calculateHRVTrend(dailyMetrics: DailyMetric[], days: number): HRVTrendResult {
  const sortedMetrics = [...dailyMetrics].sort((a, b) => b.date.localeCompare(a.date));

  const currentPeriod = sortedMetrics.slice(0, days);
  const prevPeriod = sortedMetrics.slice(days, 2 * days);

  const currentAvg = currentPeriod.length > 0
    ? currentPeriod.reduce((sum, m) => sum + m.hrv, 0) / currentPeriod.length
    : 0;
  const prevAvg = prevPeriod.length > 0
    ? prevPeriod.reduce((sum, m) => sum + m.hrv, 0) / prevPeriod.length
    : 0;

  const changePercent = prevAvg > 0
    ? ((currentAvg - prevAvg) / prevAvg) * 100
    : 0;

  let status: HRVTrendResult['status'] = 'stable';
  if (changePercent > 5) {
    status = 'improving';
  } else if (changePercent < -5) {
    status = 'declining';
  }

  return {
    averageHRV: Math.round(currentAvg * 10) / 10,
    changePercent: Math.round(changePercent * 10) / 10,
    status,
  };
}

export function calculateRecoveryTrend(dailyMetrics: DailyMetric[]): RecoveryTrendResult {
  const sortedMetrics = [...dailyMetrics].sort((a, b) => b.date.localeCompare(a.date));

  const currentPeriod = sortedMetrics.slice(0, 7);
  const prevPeriod = sortedMetrics.slice(7, 14);

  const clamp = (num: number, min: number, max: number) => Math.min(Math.max(num, min), max);

  // 1. HRV Factor
  const curHRV = currentPeriod.length > 0 ? currentPeriod.reduce((sum, m) => sum + m.hrv, 0) / currentPeriod.length : 0;
  const prevHRV = prevPeriod.length > 0 ? prevPeriod.reduce((sum, m) => sum + m.hrv, 0) / prevPeriod.length : 0;
  const hrvChange = prevHRV > 0 ? ((curHRV - prevHRV) / prevHRV) * 100 : 0;
  const hrvStatus = hrvChange > 3 ? 'improving' : hrvChange < -3 ? 'declining' : 'stable';
  const hrvScore = clamp(curHRV, 20, 100);

  // 2. Resting HR Factor
  const curRHR = currentPeriod.length > 0 ? currentPeriod.reduce((sum, m) => sum + m.restingHeartRate, 0) / currentPeriod.length : 0;
  const prevRHR = prevPeriod.length > 0 ? prevPeriod.reduce((sum, m) => sum + m.restingHeartRate, 0) / prevPeriod.length : 0;
  const rhrChange = prevRHR > 0 ? ((curRHR - prevRHR) / prevRHR) * 100 : 0;
  const rhrStatus = rhrChange < -2 ? 'improving' : rhrChange > 2 ? 'declining' : 'stable';
  const rhrScore = clamp(100 - (curRHR - 45) * 2.5, 0, 100);

  // 3. Sleep Factor
  const curSleep = currentPeriod.length > 0 ? currentPeriod.reduce((sum, m) => sum + m.sleep.score, 0) / currentPeriod.length : 0;
  const prevSleep = prevPeriod.length > 0 ? prevPeriod.reduce((sum, m) => sum + m.sleep.score, 0) / prevPeriod.length : 0;
  const sleepChange = prevSleep > 0 ? ((curSleep - prevSleep) / prevSleep) * 100 : 0;
  const sleepStatus = sleepChange > 2 ? 'improving' : sleepChange < -2 ? 'declining' : 'stable';
  const sleepScore = curSleep;

  // 4. Body Battery Factor
  const curBB = currentPeriod.length > 0 ? currentPeriod.reduce((sum, m) => sum + m.bodyBattery.max, 0) / currentPeriod.length : 0;
  const prevBB = prevPeriod.length > 0 ? prevPeriod.reduce((sum, m) => sum + m.bodyBattery.max, 0) / prevPeriod.length : 0;
  const bbChange = prevBB > 0 ? ((curBB - prevBB) / prevBB) * 100 : 0;
  const bbStatus = bbChange > 5 ? 'improving' : bbChange < -5 ? 'declining' : 'stable';
  const bbScore = curBB;

  const overallScore = (hrvScore + rhrScore + sleepScore + bbScore) / 4;
  let status: RecoveryTrendResult['status'] = 'stable';
  if (overallScore >= 75) {
    status = 'improving';
  } else if (overallScore < 55) {
    status = 'declining';
  }

  return {
    status,
    score: Math.round(overallScore),
    factors: {
      hrv: {
        name: 'HRV',
        value: `${Math.round(curHRV)} ms`,
        status: hrvStatus,
        score: Math.round(hrvScore),
      },
      restingHR: {
        name: 'Resting HR',
        value: `${Math.round(curRHR)} bpm`,
        status: rhrStatus,
        score: Math.round(rhrScore),
      },
      sleep: {
        name: 'Sleep Score',
        value: `${Math.round(curSleep)}/100`,
        status: sleepStatus,
        score: Math.round(sleepScore),
      },
      bodyBattery: {
        name: 'Body Battery Max',
        value: `${Math.round(curBB)}/100`,
        status: bbStatus,
        score: Math.round(bbScore),
      },
    },
  };
}

export function calculateVO2MaxTrend(dailyMetrics: DailyMetric[]): VO2MaxTrendResult {
  const sortedMetrics = [...dailyMetrics].sort((a, b) => b.date.localeCompare(a.date));
  if (sortedMetrics.length === 0) {
    return { current: 0, change30Days: 0, change90Days: 0, change180Days: 0 };
  }

  const current = sortedMetrics[0].vo2Max;

  const getVO2MaxDaysAgo = (days: number): number => {
    const targetDate = new Date(sortedMetrics[0].date);
    targetDate.setDate(targetDate.getDate() - days);
    const targetStr = targetDate.toISOString().split('T')[0];

    let closestMetric = sortedMetrics[0];
    let minDiff = Infinity;
    for (const m of sortedMetrics) {
      const diff = Math.abs(new Date(m.date).getTime() - new Date(targetStr).getTime());
      if (diff < minDiff) {
        minDiff = diff;
        closestMetric = m;
      }
    }
    return closestMetric.vo2Max;
  };

  const vo2Max30 = getVO2MaxDaysAgo(30);
  const vo2Max90 = getVO2MaxDaysAgo(90);
  const vo2Max180 = getVO2MaxDaysAgo(180);

  return {
    current,
    change30Days: Math.round((current - vo2Max30) * 10) / 10,
    change90Days: Math.round((current - vo2Max90) * 10) / 10,
    change180Days: Math.round((current - vo2Max180) * 10) / 10,
  };
}

export function calculateRacePrediction(activities: Activity[], dailyMetrics: DailyMetric[]): RacePredictions {
  const sortedMetrics = [...dailyMetrics].sort((a, b) => b.date.localeCompare(a.date));
  const vo2Max = sortedMetrics.length > 0 ? sortedMetrics[0].vo2Max : 50;

  const estimate = (distance: string, baseTime: number, exponent: number): RacePrediction => {
    const estimatedTimeSeconds = baseTime * Math.pow(50 / vo2Max, exponent);
    let distKm = 5;
    if (distance === '10K') distKm = 10;
    else if (distance === 'Half Marathon') distKm = 21.0975;
    else if (distance === 'Marathon') distKm = 42.195;

    const estimatedPaceSecondsPerKm = estimatedTimeSeconds / distKm;

    return {
      distance,
      estimatedTimeSeconds: Math.round(estimatedTimeSeconds),
      estimatedPaceSecondsPerKm: Math.round(estimatedPaceSecondsPerKm),
    };
  };

  return {
    fiveKm: estimate('5K', 1200, 1.05),
    tenKm: estimate('10K', 2490, 1.08),
    halfMarathon: estimate('Half Marathon', 5520, 1.12),
    marathon: estimate('Marathon', 11400, 1.15),
  };
}

export function calculateTrainingDistribution(activities: Activity[]): TrainingDistribution {
  let totalDuration = 0;
  let easyDuration = 0;
  let moderateDuration = 0;
  let thresholdDuration = 0;
  let vo2MaxDuration = 0;
  let anaerobicDuration = 0;

  const maxHR = 190;

  for (const a of activities) {
    if (!a.avgHeartRate || !a.durationSeconds) continue;

    const hrPct = a.avgHeartRate / maxHR;
    totalDuration += a.durationSeconds;

    if (hrPct < 0.70) {
      easyDuration += a.durationSeconds;
    } else if (hrPct < 0.80) {
      moderateDuration += a.durationSeconds;
    } else if (hrPct < 0.90) {
      thresholdDuration += a.durationSeconds;
    } else if (hrPct < 0.95) {
      vo2MaxDuration += a.durationSeconds;
    } else {
      anaerobicDuration += a.durationSeconds;
    }
  }

  if (totalDuration === 0) {
    return {
      easyPercent: 0,
      moderatePercent: 0,
      thresholdPercent: 0,
      vo2MaxPercent: 0,
      anaerobicPercent: 0,
    };
  }

  return {
    easyPercent: Math.round((easyDuration / totalDuration) * 100),
    moderatePercent: Math.round((moderateDuration / totalDuration) * 100),
    thresholdPercent: Math.round((thresholdDuration / totalDuration) * 100),
    vo2MaxPercent: Math.round((vo2MaxDuration / totalDuration) * 100),
    anaerobicPercent: Math.round((anaerobicDuration / totalDuration) * 100),
  };
}

export function generateWeeklyReview(
  activities: Activity[],
  dailyMetrics: DailyMetric[],
  weekStartDate: string
): WeeklyReview {
  const endDate = getEndDate(weekStartDate);

  const weeklyActivities = activities.filter(a => a.date >= weekStartDate && a.date <= endDate);
  const weeklyMetrics = dailyMetrics.filter(m => m.date >= weekStartDate && m.date <= endDate);

  const runningActivities = weeklyActivities.filter(a => a.type === 'running');

  const totalDistanceKm = runningActivities.reduce((sum, a) => sum + a.distanceKm, 0);
  const totalDurationSeconds = runningActivities.reduce((sum, a) => sum + a.durationSeconds, 0);
  const runsCount = runningActivities.length;

  const avgPaceSecondsPerKm = totalDistanceKm > 0 ? totalDurationSeconds / totalDistanceKm : 0;

  const totalHRDuration = runningActivities.reduce((sum, a) => sum + (a.avgHeartRate * a.durationSeconds), 0);
  const avgHeartRate = totalDurationSeconds > 0 ? totalHRDuration / totalDurationSeconds : 0;

  const hardSessionsCount = runningActivities.filter(a => a.avgHeartRate >= 152).length;
  const easySessionsCount = runningActivities.filter(a => a.avgHeartRate < 152).length;

  const trainingLoad = weeklyActivities.reduce((sum, a) => sum + a.trainingLoad, 0);

  const recoveryTrendResult = calculateRecoveryTrend(weeklyMetrics.length > 0 ? weeklyMetrics : dailyMetrics);
  const recoveryTrend = recoveryTrendResult.status;

  const paceMin = Math.floor(avgPaceSecondsPerKm / 60);
  const paceSec = Math.round(avgPaceSecondsPerKm % 60).toString().padStart(2, '0');
  const paceStr = totalDistanceKm > 0 ? `${paceMin}:${paceSec}/km` : 'N/A';

  let summary = `You completed ${runsCount} run${runsCount === 1 ? '' : 's'} this week, covering a total of ${totalDistanceKm.toFixed(1)} km`;
  if (runsCount > 0) {
    summary += ` at an average pace of ${paceStr} and average heart rate of ${Math.round(avgHeartRate)} bpm.`;
  } else {
    summary += `.`;
  }

  summary += ` Your total training load was ${Math.round(trainingLoad)}.`;

  if (recoveryTrend === 'improving') {
    summary += ` Your recovery trend is improving, suggesting you are adapting well and could consider increasing intensity or volume next week.`;
  } else if (recoveryTrend === 'declining') {
    summary += ` Your recovery trend is declining. Consider adding an extra rest day or reducing intensity to avoid overtraining.`;
  } else {
    summary += ` Your recovery trend is stable, indicating a good balance between training stress and adaptation.`;
  }

  return {
    totalDistanceKm: Math.round(totalDistanceKm * 10) / 10,
    totalDurationSeconds,
    runsCount,
    hardSessionsCount,
    easySessionsCount,
    avgPaceSecondsPerKm: Math.round(avgPaceSecondsPerKm),
    avgHeartRate: Math.round(avgHeartRate),
    trainingLoad: Math.round(trainingLoad),
    recoveryTrend,
    summary,
  };
}
