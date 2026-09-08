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
  const endDate = new Date().toISOString().split('T')[0];
  const startDate = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

  const activities = await dataProvider.getActivities(startDate, endDate);
  const dailyMetrics = await dataProvider.getDailyMetrics(startDate, endDate);

  const weekStart = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

  console.log('\n=== calculateWeeklyMileage ===');
  console.log(calculateWeeklyMileage(activities, weekStart), 'km');

  console.log('\n=== calculateTrainingLoad ===');
  console.log(calculateTrainingLoad(activities, dailyMetrics));

  console.log('\n=== calculateSleepTrend (7 days) ===');
  console.log(calculateSleepTrend(dailyMetrics, 7));

  console.log('\n=== calculateHRVTrend (7 days) ===');
  console.log(calculateHRVTrend(dailyMetrics, 7));

  console.log('\n=== calculateRecoveryTrend ===');
  console.log(calculateRecoveryTrend(dailyMetrics));

  console.log('\n=== calculateVO2MaxTrend ===');
  console.log(calculateVO2MaxTrend(dailyMetrics));

  console.log('\n=== calculateRacePrediction ===');
  console.log(calculateRacePrediction(activities, dailyMetrics));

  console.log('\n=== calculateTrainingDistribution ===');
  console.log(calculateTrainingDistribution(activities));

  console.log('\n=== generateWeeklyReview ===');
  console.log(generateWeeklyReview(activities, dailyMetrics, weekStart));
}

runTests().catch(console.error);