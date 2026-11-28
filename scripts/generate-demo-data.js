/**
 * Generates Summit's synthetic demo dataset (src/data/demo/*.json).
 * Demo records are invented and tagged origin "demo"; they are never mixed with
 * imported data. Output is deterministic for a given end date:
 *   node scripts/generate-demo-data.js [YYYY-MM-DD]
 */
import fs from "node:fs";
import path from "node:path";

const END = process.argv[2] ?? new Date().toISOString().slice(0, 10);
const DAYS = 540;
const WEIGHT = 71;
const MAX_HR = 190;
const ZONE_FLOORS = [95, 114, 133, 152, 171];

// Deterministic PRNG (mulberry32) so regenerating does not churn the fixture.
let seed = 20260930;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const gauss = (mean = 0, sd = 1) => mean + sd * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);
const round = (n, d = 0) => Number(n.toFixed(d));
const shift = (date, days) => {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const START = shift(END, 1 - DAYS);

/** Fitness 0→1 across the period with a plateau, so the demo shows improvement and a stall. */
const fitness = (i) => {
  const x = i / DAYS;
  return x < 0.55 ? x * 1.2 : x < 0.72 ? 0.66 + (x - 0.55) * 0.1 : 0.677 + (x - 0.72) * 1.15;
};

const KINDS = {
  recovery: { title: "Recovery Run", label: "RECOVERY", pace: [372, 28], hr: [128, 7], zones: [0.3, 0.68, 0.02, 0, 0], te: [1.6, 0], cadence: 164 },
  easy: { title: "Aerobic Easy Run", label: "AEROBIC_BASE", pace: [348, 30], hr: [141, 6], zones: [0.06, 0.74, 0.19, 0.01, 0], te: [2.7, 0], cadence: 167 },
  long: { title: "Weekend Long Run", label: "AEROBIC_BASE", pace: [342, 27], hr: [146, 6], zones: [0.03, 0.55, 0.37, 0.05, 0], te: [3.6, 0.1], cadence: 168 },
  tempo: { title: "Threshold Tempo Run", label: "LACTATE_THRESHOLD", pace: [296, 24], hr: [162, 4], zones: [0.03, 0.2, 0.25, 0.5, 0.02], te: [3.8, 0.6], cadence: 173 },
  interval: { title: "Track Intervals", label: "VO2MAX", pace: [282, 22], hr: [165, 4], zones: [0.05, 0.22, 0.2, 0.33, 0.2], te: [4.1, 2.2], cadence: 176 },
  race: { title: "Race", label: "VO2MAX", pace: [262, 0], hr: [176, 0], zones: [0.01, 0.03, 0.1, 0.46, 0.4], te: [4.8, 2.6], cadence: 180 },
};

const activities = [];
const metrics = [];
const strength = [];
const lifts = {
  "Squat (Barbell)": { muscle: "quadriceps", secondary: ["glutes", "hamstrings"], base: 60, gain: 22, reps: 5, sets: 4 },
  "Romanian Deadlift (Barbell)": { muscle: "hamstrings", secondary: ["glutes", "lower_back"], base: 55, gain: 20, reps: 8, sets: 3 },
  "Bulgarian Split Squat": { muscle: "quadriceps", secondary: ["glutes"], base: 14, gain: 8, reps: 10, sets: 3 },
  "Standing Calf Raise": { muscle: "calves", secondary: [], base: 40, gain: 18, reps: 12, sets: 3 },
  "Hip Thrust (Barbell)": { muscle: "glutes", secondary: ["hamstrings"], base: 60, gain: 30, reps: 8, sets: 3 },
  "Bench Press (Barbell)": { muscle: "chest", secondary: ["triceps", "shoulders"], base: 50, gain: 12, reps: 6, sets: 3 },
  "Bent Over Row (Barbell)": { muscle: "upper_back", secondary: ["biceps", "lats"], base: 45, gain: 12, reps: 8, sets: 3 },
  "Pull Up": { muscle: "lats", secondary: ["biceps"], base: 0, gain: 0, reps: 7, sets: 3 },
  "Plank": { muscle: "abdominals", secondary: [], base: 0, gain: 0, reps: 0, sets: 3, seconds: 60 },
};
const SESSIONS = {
  legs: ["Squat (Barbell)", "Romanian Deadlift (Barbell)", "Bulgarian Split Squat", "Standing Calf Raise", "Plank"],
  upper: ["Bench Press (Barbell)", "Bent Over Row (Barbell)", "Pull Up", "Plank"],
  posterior: ["Hip Thrust (Barbell)", "Romanian Deadlift (Barbell)", "Standing Calf Raise", "Plank"],
};

function addRun(i, date, kind, km, f, hour) {
  const spec = KINDS[kind];
  const fatigue = kind === "long" ? clamp((km - 11) / 11, 0, 1) : 0;
  const pace = spec.pace[0] - spec.pace[1] * f + gauss(0, kind === "race" ? 0 : 4) + (kind === "long" ? fatigue * 5 : 0);
  const speed = 1000 / pace;
  const month = Number(date.slice(5, 7));
  const temp = round(13 + 9 * Math.cos(((month - 7) / 12) * 2 * Math.PI) + gauss(0, 2.5), 1);
  const heat = Math.max(0, temp - 20) * 0.5;
  const hr = Math.round(spec.hr[0] - spec.hr[1] * f + heat + gauss(0, 2));
  const duration = Math.round(km * pace);
  const cadence = round(spec.cadence + 3 * f + (speed - 3) * 2 + gauss(0, 1.2), 1);
  const stride = round((speed * 60) / cadence, 3);
  const oscillation = round(8.9 - 0.5 * f + gauss(0, 0.2) + (kind === "recovery" ? -0.3 : 0), 1);
  const contact = Math.round(262 - 16 * f - (speed - 3) * 22 + gauss(0, 3));
  const zones = spec.zones.map((share) => Math.round(share * duration));
  const hard = kind === "tempo" || kind === "interval" || kind === "race";
  const efforts = {};
  const best = (metres, factor) => {
    if (km * 1000 >= metres) efforts[metres] = Math.round((metres / 1000) * pace * factor);
  };
  best(1000, kind === "interval" ? 0.84 : hard ? 0.95 : 0.955);
  best(1609, kind === "interval" ? 0.87 : 0.965);
  best(5000, kind === "race" ? 1 : 0.985);
  best(10000, kind === "race" ? 1 : 0.992);
  best(21098, 1);
  // Long runs fade and cadence drops with distance; shorter runs are steadier.
  const dynamics = {
    movingSeconds: duration,
    hrDriftPct: round(2 + fatigue * 6.5 + (hard ? 1.5 : 0) + gauss(0, 0.8), 2),
    decouplingPct: round(1.5 + fatigue * 7 + heat * 0.6 + gauss(0, 0.9), 2),
    paceFadePct: round(fatigue * 4 + gauss(0, 1), 2),
    paceVariabilityPct: round(kind === "interval" ? 19 + gauss(0, 2) : 3.5 + gauss(0, 0.8), 2),
    cadenceChangePct: round(-fatigue * 3.2 + gauss(0, 0.5), 2),
    groundContactChangePct: round(fatigue * 4.4 + gauss(0, 0.6), 2),
    verticalOscillationChangePct: round(fatigue * 2 + gauss(0, 0.7), 2),
    strideChangePct: round(-fatigue * 2.4 + gauss(0, 0.6), 2),
  };
  const load = round((duration / 60) * Math.pow(hr / 138, 2.6) * (hard ? 1.25 : 0.95), 1);
  const gain = Math.round(km * (kind === "long" ? 9 : kind === "interval" ? 2 : 5) * (0.6 + random() * 0.9));
  activities.push({
    id: `demo-${date}-${kind}`, date, type: "running", sport: kind === "interval" ? "track running" : "running",
    title: kind === "race" ? `${km < 6 ? "5K" : km < 12 ? "10K" : "Half Marathon"} Race` : spec.title,
    startTimeLocal: `${date}T${String(hour).padStart(2, "0")}:${String(Math.floor(random() * 50)).padStart(2, "0")}:00`,
    distanceKm: round(km, 2), durationSeconds: duration, movingSeconds: duration - Math.round(random() * 20), elapsedSeconds: duration + Math.round(random() * (kind === "interval" ? 500 : 90)),
    avgHeartRate: hr, maxHeartRate: Math.min(MAX_HR - 1, hr + (hard ? 15 : 12) + Math.round(random() * 4)),
    avgPaceSecondsPerKm: round(pace, 1), bestPaceSecondsPerKm: round(pace * (kind === "interval" ? 0.72 : 0.86), 1),
    gradeAdjustedPaceSecondsPerKm: round(pace - gain / km * 0.9, 1),
    cadenceSpm: cadence, maxCadenceSpm: round(cadence + 8 + random() * 6, 0), strideLengthM: stride,
    groundContactTimeMs: contact, groundContactBalanceLeft: round(49.6 + gauss(0, 0.3), 1),
    verticalOscillationCm: oscillation, verticalRatio: round((oscillation / (stride * 100)) * 100, 1),
    powerW: Math.round(WEIGHT * speed * 1.04 + gauss(0, 4)), maxPowerW: Math.round(WEIGHT * speed * 1.04 * (hard ? 1.6 : 1.25)),
    elevationGainMeters: gain, elevationLossMeters: Math.round(gain * (0.9 + random() * 0.2)),
    calories: Math.round(km * WEIGHT * 0.98), trainingLoad: load,
    aerobicEffect: round(clamp(spec.te[0] + (km - 9) * 0.05 + gauss(0, 0.15), 1, 5), 1), anaerobicEffect: round(clamp(spec.te[1] + gauss(0, 0.1), 0, 5), 1),
    effectLabel: spec.label, vo2Max: null, avgTempC: temp, minTempC: round(temp - 1.5, 0), maxTempC: round(temp + 2, 0),
    hrZoneSeconds: zones, lactateThresholdHr: null, respirationRate: round(26 + (hard ? 9 : 0) + gauss(0, 1.5), 0),
    steps: Math.round((cadence * duration) / 60), lapCount: Math.ceil(km), location: "Demo City", isPr: false,
    bestEfforts: efforts, rpe: hard ? 7 + Math.round(random()) : kind === "long" ? 6 : 3 + Math.round(random()),
    hasGps: true, hasDetail: true, dynamics, origin: "demo",
  });
  return load;
}

function addStrength(i, date, plan, f) {
  const exercises = SESSIONS[plan];
  const duration = Math.round((38 + random() * 20) * 60);
  activities.push({
    id: `demo-${date}-strength`, date, type: "strength", sport: "strength training", title: plan === "legs" ? "Lower Body Strength" : plan === "upper" ? "Upper Body Strength" : "Posterior Chain",
    startTimeLocal: `${date}T18:30:00`, distanceKm: null, durationSeconds: duration, avgHeartRate: Math.round(112 + gauss(0, 5)), maxHeartRate: Math.round(148 + gauss(0, 6)),
    calories: Math.round((duration / 3600) * 400), trainingLoad: round(35 + random() * 30, 1), hasGps: false, hasDetail: false, origin: "demo",
  });
  const sets = [];
  exercises.forEach((name, exerciseIndex) => {
    const lift = lifts[name];
    const top = lift.base + lift.gain * f;
    for (let setIndex = 0; setIndex < lift.sets; setIndex++)
      sets.push({
        exercise: name, exerciseIndex, setIndex, setType: setIndex === 0 && lift.base > 0 ? "warmup" : "normal",
        weightKg: lift.base > 0 ? Math.round(((setIndex === 0 ? top * 0.6 : top) + gauss(0, 0.8)) / 2.5) * 2.5 : null,
        reps: lift.seconds ? null : lift.reps + (random() < 0.25 ? 1 : 0) - (setIndex === lift.sets - 1 && random() < 0.3 ? 1 : 0),
        distanceM: null, durationSeconds: lift.seconds ?? null, rpe: setIndex === lift.sets - 1 ? 8 : null,
        primaryMuscle: lift.muscle, secondaryMuscles: lift.secondary,
      });
  });
  strength.push({ id: `demo:${date}`, source: "demo", date, startTime: `${date}T16:30:00.000Z`, endTime: null, title: activities[activities.length - 1].title, notes: null, sets });
  return activities[activities.length - 1].trainingLoad;
}

let previousLoad = 0;
let vo2 = 47.4;
for (let i = 0; i < DAYS; i++) {
  const date = shift(START, i);
  const weekday = new Date(date + "T00:00:00Z").getUTCDay();
  const week = Math.floor(i / 7);
  const cycle = week % 4;
  const f = fitness(i);
  const deload = cycle === 3;
  const volume = (deload ? 0.62 : 0.86 + cycle * 0.09) * (0.72 + 0.5 * f);
  // Two interruptions: a nine-day illness gap and five weeks without strength training.
  const ill = i >= 196 && i < 205;
  const noStrength = i >= 400 && i < 436;
  let load = 0;
  const race = i === 250 ? ["race", 5] : i === 432 ? ["race", 10] : i === DAYS - 37 ? ["race", 21.1] : null;
  if (race) load += addRun(i, date, race[0], race[1], f + 0.12, 9);
  else if (!ill) {
    const skip = random() < 0.07;
    if (weekday === 2 && !skip) load += addRun(i, date, deload ? "tempo" : week % 2 ? "interval" : "tempo", (week % 2 && !deload ? 8.5 : 9.5) * volume + gauss(0, 0.4), f, 18);
    if (weekday === 3 && !skip) load += addRun(i, date, "easy", 10 * volume + gauss(0, 0.5), f, 7);
    if (weekday === 4 && !skip && random() < 0.85) load += addRun(i, date, deload ? "recovery" : "easy", 9 * volume + gauss(0, 0.5), f, 7);
    if (weekday === 6 && !skip) load += addRun(i, date, "long", (13.5 + cycle * 1.7) * volume + gauss(0, 0.7), f, 8);
    if (weekday === 0 && random() < 0.6) load += addRun(i, date, "recovery", 6 * volume + gauss(0, 0.4), f, 9);
    if (weekday === 0 && random() < 0.18) {
      const km = round(24 + random() * 16, 1);
      activities.push({ id: `demo-${date}-ride`, date, type: "cycling", sport: "cycling", title: "Zone 2 Base Ride", startTimeLocal: `${date}T15:00:00`, distanceKm: km, durationSeconds: Math.round((km / 25) * 3600), avgHeartRate: Math.round(128 + gauss(0, 4)), maxHeartRate: 156, elevationGainMeters: Math.round(150 + random() * 150), calories: Math.round(km * 27), trainingLoad: round(60 + random() * 40, 1), hasGps: true, origin: "demo" });
      load += activities[activities.length - 1].trainingLoad;
    }
    if (!noStrength) {
      if (weekday === 1 && random() < 0.85) load += addStrength(i, date, "upper", f);
      // Heavy legs the day before the long run, most weeks: the demo's schedule conflict.
      if (weekday === 5 && random() < 0.7) load += addStrength(i, date, week % 2 ? "legs" : "posterior", f);
    }
  }

  const fatigue = Math.max(0, (previousLoad - 110) / 35);
  const sleepHours = round(clamp(7.25 + (weekday === 6 || weekday === 0 ? 0.5 : 0) + gauss(0, 0.65) - (ill ? 0.4 : 0), 4.6, 9.6), 2);
  const total = Math.round(sleepHours * 60);
  const awake = Math.round(clamp(gauss(26, 11), 8, 70));
  const deep = Math.round((total - awake) * clamp(gauss(0.18, 0.03), 0.1, 0.27));
  const rem = Math.round((total - awake) * clamp(gauss(0.22, 0.03), 0.12, 0.3));
  const sleepScore = Math.round(clamp((sleepHours / 8) * 68 + (deep / total) * 90 + (rem / total) * 55 - (awake > 42 ? 9 : 0), 30, 97));
  const poorSleep = Math.max(0, (7 - sleepHours) * 1.7);
  const hrvBase = 56 + 13 * f;
  const hrv = Math.round(clamp(hrvBase - fatigue * 4.2 - poorSleep * 3.4 - (ill ? 12 : 0) + gauss(0, 3.4), 30, 95));
  const resting = Math.round(clamp(56.5 - 5.5 * f + fatigue * 1.5 + poorSleep * 1.1 + (ill ? 6 : 0) + gauss(0, 1.1), 44, 70));
  const batteryMax = Math.round(clamp(98 - fatigue * 8 - (100 - sleepScore) * 0.42 + gauss(0, 4), 35, 100));
  const batteryMin = Math.round(clamp(batteryMax - (load * 0.33 + 26) + gauss(0, 5), 5, 45));
  vo2 = clamp(47.4 + 5.4 * f + gauss(0, 0.12), 46, 54);
  const runToday = activities.filter((a) => a.date === date && a.type === "running");
  // Garmin updates VO2 max on qualifying runs only; other days have no new value.
  const vo2Today = runToday.length ? round(vo2, 1) : null;
  for (const run of runToday) run.vo2Max = round(vo2, 0);
  const steps = Math.round(clamp(gauss(4300, 1100), 1800, 8000) + runToday.reduce((sum, a) => sum + a.steps, 0));
  const active = Math.round(activities.filter((a) => a.date === date).reduce((sum, a) => sum + (a.calories ?? 0), 0) + 180 + random() * 120);
  const bedtime = 22.6 + gauss(0, 0.5);
  const clock = (h) => `${String(Math.floor(((h % 24) + 24) % 24)).padStart(2, "0")}:${String(Math.floor((h % 1 + 1) % 1 * 60)).padStart(2, "0")}:00`;
  metrics.push({
    date, restingHeartRate: resting, hrv, hrvWeeklyAvg: null, hrvBaselineLow: Math.round(hrvBase - 7), hrvBaselineHigh: Math.round(hrvBase + 7),
    hrvStatus: hrv < hrvBase - 12 ? "LOW" : hrv < hrvBase - 7 ? "UNBALANCED" : "BALANCED",
    stressScore: Math.round(clamp(24 + fatigue * 6 + (100 - sleepScore) * 0.24 + (ill ? 12 : 0) + gauss(0, 4), 12, 80)),
    respirationRate: round(clamp(13.9 + (ill ? 1 : 0) + gauss(0, 0.3), 12, 17), 1), spo2: Math.round(clamp(gauss(96.8, 0.9), 93, 100)),
    bodyBattery: { max: batteryMax, min: batteryMin, endOfDay: Math.max(batteryMin, Math.round(batteryMax - load * 0.3 - 22)), charged: Math.round(batteryMax - batteryMin + gauss(0, 4)), drained: Math.round(batteryMax - batteryMin + gauss(0, 4)) },
    sleep: {
      durationHours: sleepHours, score: sleepScore, deepMinutes: deep, remMinutes: rem, lightMinutes: total - awake - deep - rem, awakeMinutes: awake,
      startLocal: `${bedtime >= 24 ? date : shift(date, -1)}T${clock(bedtime)}`, endLocal: `${date}T${clock(bedtime + sleepHours + awake / 60)}`,
      needMinutes: Math.round(480 + fatigue * 20), avgHeartRate: resting + 3, respirationRate: 13.5, awakeCount: Math.round(awake / 12),
    },
    steps, totalCalories: 1880 + active, activeCalories: active,
    weightKg: i % 3 === 0 ? round(73.4 - 2.3 * (i / DAYS) + gauss(0, 0.25), 1) : null,
    vo2Max: vo2Today, trainingLoad: round(load, 1), minHeartRate: resting - 3, maxHeartRate: runToday.length ? Math.max(...runToday.map((a) => a.maxHeartRate)) : resting + 55,
    moderateMinutes: Math.round(runToday.reduce((sum, a) => sum + (a.hrZoneSeconds[1] + a.hrZoneSeconds[2]) / 60, 0)), vigorousMinutes: Math.round(runToday.reduce((sum, a) => sum + (a.hrZoneSeconds[3] + a.hrZoneSeconds[4]) / 60, 0)),
    origin: "demo",
  });
  previousLoad = load;
}
// Weekly HRV average as Garmin reports it: trailing seven nights.
metrics.forEach((m, i) => {
  const window = metrics.slice(Math.max(0, i - 6), i + 1).map((d) => d.hrv);
  m.hrvWeeklyAvg = Math.round(window.reduce((sum, v) => sum + v, 0) / window.length);
});
// Mark personal records: the first time each best-effort distance is beaten.
const records = {};
for (const run of activities.filter((a) => a.type === "running").sort((a, b) => a.date.localeCompare(b.date)))
  for (const [metres, seconds] of Object.entries(run.bestEfforts))
    if (!records[metres] || seconds < records[metres]) {
      if (records[metres]) run.isPr = true;
      records[metres] = seconds;
    }

const out = path.join(process.cwd(), "src", "data", "demo");
fs.mkdirSync(out, { recursive: true });
activities.sort((a, b) => b.date.localeCompare(a.date));
strength.sort((a, b) => b.date.localeCompare(a.date));
fs.writeFileSync(path.join(out, "activities.json"), JSON.stringify(activities));
fs.writeFileSync(path.join(out, "daily-metrics.json"), JSON.stringify(metrics));
fs.writeFileSync(path.join(out, "strength.json"), JSON.stringify(strength));
fs.writeFileSync(path.join(out, "zones.json"), JSON.stringify({ floors: ZONE_FLOORS, maxHeartRate: MAX_HR, restingHeartRate: 52, lactateThresholdHeartRate: 168, method: "HR_MAX", source: "garmin" }));
const runs = activities.filter((a) => a.type === "running");
console.log(`Summit demo data: ${START} to ${END} · ${activities.length} activities (${runs.length} runs, ${runs.reduce((s, a) => s + a.distanceKm, 0).toFixed(0)} km) · ${strength.length} strength workouts · ${metrics.length} days`);
