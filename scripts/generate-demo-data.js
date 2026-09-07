import fs from 'fs';
import path from 'path';

// Helper to format date YYYY-MM-DD
function formatDate(d) {
  return d.toISOString().split('T')[0];
}

// Gaussian / Box-Muller random float
function randomGaussian(mean = 0, stdev = 1) {
  const u1 = 1 - Math.random();
  const u2 = 1 - Math.random();
  const randStdNormal = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  return mean + stdev * randStdNormal;
}

function clamp(num, min, max) {
  return Math.min(Math.max(num, min), max);
}

const TOTAL_DAYS = 180;
const END_DATE = new Date(); // Today
const START_DATE = new Date(END_DATE);
START_DATE.setDate(END_DATE.getDate() - (TOTAL_DAYS - 1));

console.log(`Generating ${TOTAL_DAYS} days of athlete data from ${formatDate(START_DATE)} to ${formatDate(END_DATE)}...`);

let currentWeight = 73.2; // kg base
let baseVO2Max = 51.2; // starting VO2 max

const dailyMetrics = [];
const activities = [];

// Track previous day load for carry-over fatigue
let previousDayTrainingLoad = 0;
let previousDaySleepQuality = 80;

for (let i = 0; i < TOTAL_DAYS; i++) {
  const currentDate = new Date(START_DATE);
  currentDate.setDate(START_DATE.getDate() + i);
  const dateStr = formatDate(currentDate);
  const dayOfWeek = currentDate.getDay(); // 0 = Sun, 1 = Mon, ...
  const weekIndex = Math.floor(i / 7);
  const cycleWeek = weekIndex % 4; // 0 = Build 1, 1 = Build 2, 2 = Peak, 3 = Deload

  const isDeload = cycleWeek === 3;
  const loadMultiplier = isDeload ? 0.55 : 0.85 + cycleWeek * 0.12;

  // Generate sleep metrics
  // Weekend nights or random days might have lower/higher sleep
  const sleepBaseHours = 7.3 + (dayOfWeek === 6 || dayOfWeek === 0 ? 0.6 : 0) + randomGaussian(0, 0.7);
  const sleepHours = Number(clamp(sleepBaseHours, 4.5, 9.8).toFixed(2));
  
  // Sleep breakdown
  const totalSleepMinutes = Math.round(sleepHours * 60);
  const deepPct = clamp(0.18 + randomGaussian(0, 0.03), 0.10, 0.28);
  const remPct = clamp(0.22 + randomGaussian(0, 0.03), 0.12, 0.30);
  const awakeMinutes = Math.round(clamp(randomGaussian(25, 12), 10, 65));
  
  const deepMinutes = Math.round((totalSleepMinutes - awakeMinutes) * deepPct);
  const remMinutes = Math.round((totalSleepMinutes - awakeMinutes) * remPct);
  const lightMinutes = totalSleepMinutes - awakeMinutes - deepMinutes - remMinutes;

  let sleepScore = Math.round(
    clamp((sleepHours / 8.0) * 65 + (deepPct / 0.20) * 20 + (remPct / 0.22) * 15 - (awakeMinutes > 40 ? 10 : 0), 35, 98)
  );

  // Generate activities for the day
  let dayTrainingLoad = 0;
  let dayActiveCalories = 0;
  let daySteps = Math.round(clamp(randomGaussian(4000, 1000), 2500, 7000));
  const dayActivities = [];

  // Determine activity schedule based on day of week and cycle
  // Monday: Rest or Light Strength
  // Tuesday: Interval / Tempo Run
  // Wednesday: Easy Run + Strength
  // Thursday: Easy / Recovery Run
  // Friday: Rest or Short Easy
  // Saturday: Long Run
  // Sunday: Easy Recovery Run or Cross-training (Bike/Walk)

  let activityType = null;
  let runType = null; // 'interval', 'tempo', 'easy', 'long', 'recovery'

  if (dayOfWeek === 2) {
    activityType = 'running';
    runType = isDeload ? 'tempo' : (i % 2 === 0 ? 'interval' : 'tempo');
  } else if (dayOfWeek === 3) {
    activityType = 'running';
    runType = 'easy';
  } else if (dayOfWeek === 4) {
    activityType = 'running';
    runType = isDeload ? 'recovery' : 'easy';
  } else if (dayOfWeek === 6) {
    activityType = 'running';
    runType = 'long';
  } else if (dayOfWeek === 0) {
    if (Math.random() < 0.6) {
      activityType = 'running';
      runType = 'recovery';
    } else {
      activityType = 'cycling';
    }
  } else if (dayOfWeek === 1) {
    if (Math.random() < 0.5) activityType = 'strength';
  } else if (dayOfWeek === 5) {
    if (Math.random() < 0.3) activityType = 'walking';
  }

  // 10% chance of skipping a planned session due to life/fatigue
  if (previousDayTrainingLoad > 180 && Math.random() < 0.35) {
    activityType = null; // Forced rest day due to extreme strain
  }

  if (activityType === 'running') {
    let distKm = 0;
    let avgPaceSec = 300; // 5:00 min/km base
    let avgHR = 148;
    let maxHR = 168;
    let cadence = 174;
    let gct = 232; // ms
    let vertOsc = 8.2; // cm
    let elevation = 45;
    let title = 'Run';

    if (runType === 'interval') {
      title = 'Track Intervals (800m Repeats)';
      distKm = 8.5 * loadMultiplier + randomGaussian(0, 0.5);
      avgPaceSec = 255 + randomGaussian(0, 5); // ~4:15 /km
      avgHR = 162 + Math.round(randomGaussian(0, 3));
      maxHR = 184 + Math.round(randomGaussian(0, 2));
      cadence = 180 + Math.round(randomGaussian(0, 2));
      gct = 215 + Math.round(randomGaussian(0, 4));
      vertOsc = 9.1 + Number(randomGaussian(0, 0.2).toFixed(1));
      elevation = Math.round(30 + Math.random() * 20);
    } else if (runType === 'tempo') {
      title = 'Threshold Tempo Run';
      distKm = (9.0 + (cycleWeek * 1.2)) * loadMultiplier + randomGaussian(0, 0.5);
      avgPaceSec = 275 + randomGaussian(0, 5); // ~4:35 /km
      avgHR = 156 + Math.round(randomGaussian(0, 3));
      maxHR = 173 + Math.round(randomGaussian(0, 3));
      cadence = 176 + Math.round(randomGaussian(0, 2));
      gct = 225 + Math.round(randomGaussian(0, 4));
      vertOsc = 8.6 + Number(randomGaussian(0, 0.2).toFixed(1));
      elevation = Math.round(50 + Math.random() * 40);
    } else if (runType === 'easy') {
      title = 'Aerobic Easy Run';
      distKm = (8.0 + cycleWeek * 0.8) * loadMultiplier + randomGaussian(0, 0.6);
      avgPaceSec = 320 + randomGaussian(0, 8); // ~5:20 /km
      avgHR = 138 + Math.round(randomGaussian(0, 3));
      maxHR = 151 + Math.round(randomGaussian(0, 3));
      cadence = 171 + Math.round(randomGaussian(0, 2));
      gct = 240 + Math.round(randomGaussian(0, 5));
      vertOsc = 7.9 + Number(randomGaussian(0, 0.2).toFixed(1));
      elevation = Math.round(40 + Math.random() * 50);
    } else if (runType === 'long') {
      title = 'Weekend Long Run';
      distKm = (15.0 + cycleWeek * 2.5) * loadMultiplier + randomGaussian(0, 1.0);
      avgPaceSec = 310 + randomGaussian(0, 8); // ~5:10 /km
      avgHR = 144 + Math.round(randomGaussian(0, 4));
      maxHR = 162 + Math.round(randomGaussian(0, 3));
      cadence = 173 + Math.round(randomGaussian(0, 2));
      gct = 236 + Math.round(randomGaussian(0, 4));
      vertOsc = 8.2 + Number(randomGaussian(0, 0.2).toFixed(1));
      elevation = Math.round(110 + Math.random() * 90);
    } else { // recovery
      title = 'Recovery Run';
      distKm = (5.5 + cycleWeek * 0.5) * loadMultiplier + randomGaussian(0, 0.4);
      avgPaceSec = 345 + randomGaussian(0, 10); // ~5:45 /km
      avgHR = 129 + Math.round(randomGaussian(0, 3));
      maxHR = 141 + Math.round(randomGaussian(0, 3));
      cadence = 168 + Math.round(randomGaussian(0, 2));
      gct = 248 + Math.round(randomGaussian(0, 5));
      vertOsc = 7.5 + Number(randomGaussian(0, 0.2).toFixed(1));
      elevation = Math.round(20 + Math.random() * 25);
    }

    distKm = Number(Math.max(3.0, distKm).toFixed(2));
    const durationSec = Math.round(distKm * avgPaceSec);
    const calories = Math.round(distKm * 64 * (avgHR / 140));
    const tLoad = Math.round((durationSec / 60) * Math.pow(avgHR / 135, 2.2) * 0.85);

    const actObj = {
      id: `act_${dateStr}_run`,
      date: dateStr,
      type: 'running',
      title,
      distanceKm: distKm,
      durationSeconds: durationSec,
      avgHeartRate: avgHR,
      maxHeartRate: maxHR,
      avgPaceSecondsPerKm: Math.round(avgPaceSec),
      cadenceSpm: cadence,
      groundContactTimeMs: gct,
      verticalOscillationCm: vertOsc,
      elevationGainMeters: elevation,
      calories,
      trainingLoad: tLoad,
    };

    dayActivities.push(actObj);
    dayTrainingLoad += tLoad;
    dayActiveCalories += calories;
    daySteps += Math.round(distKm * 1050);
  } else if (activityType === 'strength') {
    const durationSec = Math.round((40 + Math.random() * 25) * 60);
    const avgHR = Math.round(118 + randomGaussian(0, 5));
    const maxHR = Math.round(152 + randomGaussian(0, 6));
    const calories = Math.round((durationSec / 3600) * 420);
    const tLoad = Math.round(45 + Math.random() * 35);

    dayActivities.push({
      id: `act_${dateStr}_strength`,
      date: dateStr,
      type: 'strength',
      title: 'Full Body Resistance Training',
      distanceKm: 0,
      durationSeconds: durationSec,
      avgHeartRate: avgHR,
      maxHeartRate: maxHR,
      calories,
      trainingLoad: tLoad,
    });
    dayTrainingLoad += tLoad;
    dayActiveCalories += calories;
    daySteps += 1500;
  } else if (activityType === 'cycling') {
    const distKm = Number((22 + Math.random() * 18).toFixed(2));
    const durationSec = Math.round((distKm / 24) * 3600);
    const avgHR = Math.round(132 + randomGaussian(0, 4));
    const maxHR = Math.round(158 + randomGaussian(0, 5));
    const calories = Math.round(distKm * 28);
    const tLoad = Math.round(70 + Math.random() * 50);

    dayActivities.push({
      id: `act_${dateStr}_cycling`,
      date: dateStr,
      type: 'cycling',
      title: 'Zone 2 Base Ride',
      distanceKm: distKm,
      durationSeconds: durationSec,
      avgHeartRate: avgHR,
      maxHeartRate: maxHR,
      elevationGainMeters: Math.round(140 + Math.random() * 120),
      calories,
      trainingLoad: tLoad,
    });
    dayTrainingLoad += tLoad;
    dayActiveCalories += calories;
    daySteps += 800;
  } else if (activityType === 'walking') {
    const distKm = Number((4.5 + Math.random() * 3).toFixed(2));
    const durationSec = Math.round((distKm / 4.8) * 3600);
    const avgHR = Math.round(98 + randomGaussian(0, 4));
    const maxHR = Math.round(115 + randomGaussian(0, 5));
    const calories = Math.round(distKm * 52);
    const tLoad = Math.round(18 + Math.random() * 12);

    dayActivities.push({
      id: `act_${dateStr}_walking`,
      date: dateStr,
      type: 'walking',
      title: 'Active Recovery Walk',
      distanceKm: distKm,
      durationSeconds: durationSec,
      avgHeartRate: avgHR,
      maxHeartRate: maxHR,
      calories,
      trainingLoad: tLoad,
    });
    dayTrainingLoad += tLoad;
    dayActiveCalories += calories;
    daySteps += Math.round(distKm * 1300);
  }

  // Also 20% chance of secondary strength session on non-running days
  if (activityType === 'running' && dayOfWeek === 3) {
    const durationSec = 30 * 60;
    const calories = 180;
    const tLoad = 30;
    dayActivities.push({
      id: `act_${dateStr}_core`,
      date: dateStr,
      type: 'strength',
      title: 'Core & Mobility',
      distanceKm: 0,
      durationSeconds: durationSec,
      avgHeartRate: 108,
      maxHeartRate: 132,
      calories,
      trainingLoad: tLoad,
    });
    dayTrainingLoad += tLoad;
    dayActiveCalories += calories;
  }

  activities.push(...dayActivities);

  // --- CORRELATION COMPUTATIONS FOR NEXT/CURRENT DAY ---
  // 1. High fatigue from previous day increases RHR and lowers HRV
  const fatigueImpact = Math.max(0, (previousDayTrainingLoad - 100) / 30); // 0 to ~3
  const poorSleepImpact = Math.max(0, (7.0 - sleepHours) * 1.8); // 0 to ~4

  const baseRHR = 52;
  const restingHeartRate = Math.round(
    clamp(baseRHR + fatigueImpact * 1.5 + poorSleepImpact * 1.2 + randomGaussian(0, 1.2), 47, 66)
  );

  const baseHRV = 72;
  const hrv = Math.round(
    clamp(baseHRV - fatigueImpact * 4.5 - poorSleepImpact * 3.8 + randomGaussian(0, 3.5), 38, 92)
  );

  // Body battery max charge depends heavily on sleep score and previous day fatigue
  const bbMaxCharge = clamp(
    Math.round(100 - fatigueImpact * 8 - (100 - sleepScore) * 0.4 + randomGaussian(0, 4)),
    45,
    100
  );
  const bbMinCharge = clamp(
    Math.round(bbMaxCharge - (dayTrainingLoad * 0.35 + 25) + randomGaussian(0, 5)),
    5,
    40
  );

  const stressScore = Math.round(
    clamp(22 + fatigueImpact * 6 + (100 - sleepScore) * 0.25 + (dayTrainingLoad > 140 ? 12 : 0) + randomGaussian(0, 4), 14, 82)
  );

  const respirationRate = Number(
    clamp(13.8 + (fatigueImpact > 1.5 ? 0.6 : 0) + randomGaussian(0, 0.3), 12.5, 16.5).toFixed(1)
  );

  const spo2 = Math.round(clamp(97.5 + randomGaussian(0, 0.8), 94, 100));

  // Weight drift: Slow downward trend from 73.2 kg to ~71.2 kg + random fluid noise ±0.3kg
  const weightProgress = i / TOTAL_DAYS;
  currentWeight = 73.2 - weightProgress * 1.9 + randomGaussian(0, 0.15);
  const weight = Number(currentWeight.toFixed(1));

  // VO2 Max slow trend: gains ~1.8-2.4 points over 180 days tied to training load
  const loadIncrement = (dayTrainingLoad / 100) * 0.022;
  const decay = 0.005;
  baseVO2Max += loadIncrement - decay;
  baseVO2Max = clamp(baseVO2Max, 51.0, 56.0);
  const vo2Max = Number((baseVO2Max + randomGaussian(0, 0.05)).toFixed(1));

  const totalCalories = 1950 + dayActiveCalories;

  dailyMetrics.push({
    date: dateStr,
    restingHeartRate,
    hrv,
    stressScore,
    respirationRate,
    spo2,
    bodyBattery: {
      max: bbMaxCharge,
      min: bbMinCharge,
      endOfDay: Math.max(bbMinCharge, Math.round(bbMaxCharge - (dayTrainingLoad * 0.3) - 20)),
    },
    sleep: {
      durationHours: sleepHours,
      score: sleepScore,
      deepMinutes,
      remMinutes,
      lightMinutes,
      awakeMinutes,
    },
    steps: daySteps,
    totalCalories,
    activeCalories: dayActiveCalories,
    weightKg: weight,
    vo2Max,
    trainingLoad: dayTrainingLoad,
  });

  // Carry over state
  previousDayTrainingLoad = dayTrainingLoad;
  previousDaySleepQuality = sleepScore;
}

// Write to src/data/demo/
const outputDir = path.join(process.cwd(), 'src', 'data', 'demo');
if (!fs.existsSync(outputDir)) {
  fs.mkdirSync(outputDir, { recursive: true });
}

fs.writeFileSync(path.join(outputDir, 'daily-metrics.json'), JSON.stringify(dailyMetrics, null, 2));
fs.writeFileSync(path.join(outputDir, 'activities.json'), JSON.stringify(activities, null, 2));

// Summary calculation
const runningActs = activities.filter((a) => a.type === 'running');
const totalRunKm = runningActs.reduce((acc, a) => acc + (a.distanceKm || 0), 0);
const avgWeeklyMileage = (totalRunKm / (TOTAL_DAYS / 7)).toFixed(1);

const actCounts = activities.reduce((acc, a) => {
  acc[a.type] = (acc[a.type] || 0) + 1;
  return acc;
}, {});

console.log('\n==================================================');
console.log('       AETHER PERFORMANCE DEMO DATA GENERATED      ');
console.log('==================================================');
console.log(`Date Range          : ${formatDate(START_DATE)} to ${formatDate(END_DATE)} (${TOTAL_DAYS} days)`);
console.log(`Total Activities    : ${activities.length}`);
console.log(`  - Running         : ${actCounts.running || 0} workouts (${totalRunKm.toFixed(1)} total km)`);
console.log(`  - Strength        : ${actCounts.strength || 0} sessions`);
console.log(`  - Cycling         : ${actCounts.cycling || 0} rides`);
console.log(`  - Walking         : ${actCounts.walking || 0} walks`);
console.log(`Avg Weekly Running  : ${avgWeeklyMileage} km / week`);
console.log(`VO2 Max Range       : 51.2 -> ${dailyMetrics[dailyMetrics.length - 1].vo2Max} ml/kg/min`);
console.log(`Files Output        : ${outputDir}`);
console.log('  - daily-metrics.json');
console.log('  - activities.json');
console.log('==================================================\n');
