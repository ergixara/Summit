import { dataProvider } from '../src/data';
import {
  calculateWeeklyMileage,
  calculateTrainingLoad,
  calculateSleepTrend,
  calculateHRVTrend,
  calculateRecoveryTrend,
  calculateVO2MaxTrend,
  calculateRacePrediction,
  calculateTrainingDistribution,
  generateWeeklyReview,
} from '../src/analytics';

async function runTests() {
  console.log('=== Loading Demo Data ===');
  const dailyMetrics = await dataProvider.getDailyMetrics();
  const activities = await dataProvider.getActivities();

  console.log(`Loaded ${dailyMetrics.length} daily metrics.`);
  console.log(`Loaded ${activities.length} activities.`);

  if (dailyMetrics.length === 0 || activities.length === 0) {
    console.error('Error: No data loaded!');
    return;
  }

  // Find a valid week start date from the activities/metrics
  // Let's use the date of the latest daily metric minus 7 days as a week start
  const latestDate = dailyMetrics[dailyMetrics.length - 1].date;
  const weekStart = dailyMetrics[Math.max(0, dailyMetrics.length - 7)].date;

  console.log('\n=== Testing calculateWeeklyMileage ===');
  const mileage = calculateWeeklyMileage(activities, weekStart);
  console.log(`Weekly mileage starting ${weekStart}: ${mileage} km`);

  console.log('\n=== Testing calculateTrainingLoad ===');
  const load = calculateTrainingLoad(activities, dailyMetrics);
  console.log('Training Load Result:', load);

  console.log('\n=== Testing calculateSleepTrend ===');
  const sleepTrend = calculateSleepTrend(dailyMetrics, 7);
  console.log('Sleep Trend (7 days):', sleepTrend);

  console.log('\n=== Testing calculateHRVTrend ===');
  const hrvTrend = calculateHRVTrend(dailyMetrics, 7);
  console.log('HRV Trend (7 days):', hrvTrend);

  console.log('\n=== Testing calculateRecoveryTrend ===');
  const recoveryTrend = calculateRecoveryTrend(dailyMetrics);
  console.log('Recovery Trend:', {
    status: recoveryTrend.status,
    score: recoveryTrend.score,
    factors: Object.keys(recoveryTrend.factors).map(k => ({
      name: recoveryTrend.factors[k as keyof typeof recoveryTrend.factors].name,
      value: recoveryTrend.factors[k as keyof typeof recoveryTrend.factors].value,
      status: recoveryTrend.factors[k as keyof typeof recoveryTrend.factors].status,
      score: recoveryTrend.factors[k as keyof typeof recoveryTrend.factors].score,
    }))
  });

  console.log('\n=== Testing calculateVO2MaxTrend ===');
  const vo2MaxTrend = calculateVO2MaxTrend(dailyMetrics);
  console.log('VO2 Max Trend:', vo2MaxTrend);

  console.log('\n=== Testing calculateRacePrediction ===');
  const racePrediction = calculateRacePrediction(activities, dailyMetrics);
  console.log('Race Predictions:', racePrediction);

  console.log('\n=== Testing calculateTrainingDistribution ===');
  const distribution = calculateTrainingDistribution(activities);
  console.log('Training Distribution:', distribution);

  console.log('\n=== Testing generateWeeklyReview ===');
  const review = generateWeeklyReview(activities, dailyMetrics, weekStart);
  console.log('Weekly Review:', review);
}

runTests().catch(console.error);
