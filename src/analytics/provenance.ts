/**
 * Where every metric in Summit comes from. Verified against the Garmin Connect
 * Personal API Swagger (26 endpoints, 2026) and the public FIT profile 21.x.
 *   garmin      – returned by the Personal API
 *   hevy        – from Hevy (public API or CSV export)
 *   fit         – read from the activity's original FIT file
 *   summit      – calculated by Summit from the above
 *   unavailable – not exposed by the Personal API and not in the public FIT profile
 */
export type Provenance = "garmin" | "fit" | "hevy" | "summit" | "unavailable";
export interface MetricSource {
  group: "Running activity" | "Daily health" | "Training & performance" | "Strength";
  metric: string;
  source: Provenance;
  detail: string;
}
const activity = "Activity search (/activitylist-service/activities/search/activities)";
const daily = "Daily summaries (/usersummary-service/v2/dailysummaries)";
const sleep = "Sleep summaries (/sleep-service/sleep/dailySleepSummariesByDate)";

export const METRIC_SOURCES: MetricSource[] = [
  { group: "Running activity", metric: "Distance, total / moving / elapsed time", source: "garmin", detail: activity },
  { group: "Running activity", metric: "Average pace and speed", source: "garmin", detail: `${activity}: averageSpeed, converted to min/km by Summit` },
  { group: "Running activity", metric: "Best pace", source: "garmin", detail: `${activity}: maxSpeed` },
  { group: "Running activity", metric: "Average and maximum heart rate", source: "garmin", detail: activity },
  { group: "Running activity", metric: "Time in heart-rate zones", source: "garmin", detail: `${activity}: hrTimeInZone_1–5; FIT time-in-zone when absent` },
  { group: "Running activity", metric: "Heart-rate zone boundaries", source: "garmin", detail: "/biometric-service/heartRateZones/v2; estimated from highest recorded heart rate only if Garmin returns none" },
  { group: "Running activity", metric: "Average and maximum cadence", source: "garmin", detail: activity },
  { group: "Running activity", metric: "Stride length", source: "garmin", detail: `${activity}: avgStrideLength` },
  { group: "Running activity", metric: "Ground contact time and balance", source: "garmin", detail: `${activity}; needs a watch or accessory that records running dynamics` },
  { group: "Running activity", metric: "Vertical oscillation and vertical ratio", source: "garmin", detail: activity },
  { group: "Running activity", metric: "Running power", source: "garmin", detail: `${activity}: avgPower, maxPower, normPower` },
  { group: "Running activity", metric: "Elevation gain and loss", source: "garmin", detail: activity },
  { group: "Running activity", metric: "Elevation profile", source: "fit", detail: "FIT record messages: enhanced altitude" },
  { group: "Running activity", metric: "Calories", source: "garmin", detail: activity },
  { group: "Running activity", metric: "Aerobic and anaerobic Training Effect, primary benefit", source: "garmin", detail: activity },
  { group: "Running activity", metric: "Exercise load", source: "garmin", detail: `${activity}: activityTrainingLoad` },
  { group: "Running activity", metric: "VO2 max (per run)", source: "garmin", detail: `${activity}: vO2MaxValue` },
  { group: "Running activity", metric: "Temperature", source: "garmin", detail: "Min/max from activity search; average from activity detail or the FIT session" },
  { group: "Running activity", metric: "Fastest 1 km, mile, 5K, 10K, half, marathon splits", source: "garmin", detail: `${activity}: fastestSplit_*` },
  { group: "Running activity", metric: "Laps", source: "fit", detail: "FIT lap messages" },
  { group: "Running activity", metric: "Kilometre splits", source: "summit", detail: "Calculated from the FIT distance stream" },
  { group: "Running activity", metric: "Pace, heart rate, cadence, power, stride and GPS throughout the run", source: "fit", detail: "FIT record messages (/download-service/files/activity/{id})" },
  { group: "Running activity", metric: "Heart-rate drift, decoupling, pace fade, form change", source: "summit", detail: "First versus second half / first versus last third of the FIT streams" },
  { group: "Running activity", metric: "Run type (easy, long, tempo, intervals)", source: "summit", detail: "From Garmin's primary-benefit label, else time in zones, else average heart rate; long runs relative to your own distances" },
  { group: "Running activity", metric: "Performance condition", source: "unavailable", detail: "Not in the Personal API and not in the public FIT profile" },

  { group: "Daily health", metric: "Resting heart rate", source: "garmin", detail: daily },
  { group: "Daily health", metric: "Overnight HRV, weekly average, baseline and HRV status", source: "garmin", detail: "/hrv-service/hrv/daily/{from}/{to}" },
  { group: "Daily health", metric: "Sleep duration, score, stages, sleep need, naps", source: "garmin", detail: sleep },
  { group: "Daily health", metric: "Sleep consistency", source: "summit", detail: "Spread of Garmin's bedtime and wake-time stamps" },
  { group: "Daily health", metric: "Body Battery (max, min, end of day, charged, drained)", source: "garmin", detail: daily },
  { group: "Daily health", metric: "Stress", source: "garmin", detail: daily },
  { group: "Daily health", metric: "Respiration rate", source: "garmin", detail: daily },
  { group: "Daily health", metric: "Blood oxygen (SpO2)", source: "garmin", detail: `${daily}; only if Pulse Ox is enabled on the watch` },
  { group: "Daily health", metric: "Steps, floors, intensity minutes", source: "garmin", detail: daily },
  { group: "Daily health", metric: "Total and active calories", source: "garmin", detail: daily },
  { group: "Daily health", metric: "Weight and body fat", source: "garmin", detail: "/weight-service/weight/range; only if you log weight in Garmin Connect" },
  { group: "Daily health", metric: "Recovery score (0–100)", source: "summit", detail: "Last night's HRV, resting heart rate, sleep duration and sleep respiration against your own previous 60 days (Recovery page)" },
  { group: "Daily health", metric: "Sleep need and 7-night sleep debt", source: "summit", detail: "Garmin's usual nightly need plus stated extras after hard days and for debt; debt over complete nights only" },
  { group: "Daily health", metric: "All-day heart rate", source: "unavailable", detail: "Not in the Personal API, so daily strain counts recorded activities only" },
  { group: "Training & performance", metric: "TRIMP and daily strain", source: "summit", detail: "Banister TRIMP from each activity's FIT heart-rate stream (else its average heart rate), with that morning's resting heart rate" },

  { group: "Training & performance", metric: "VO2 max trend", source: "garmin", detail: "Daily VO2 max endpoint used by Garmin's own client (/metrics-service/metrics/maxmet/daily); falls back to the per-run value" },
  { group: "Training & performance", metric: "Training Effect", source: "garmin", detail: activity },
  { group: "Training & performance", metric: "Daily and weekly training load", source: "summit", detail: "Sum of Garmin's per-activity exercise load" },
  { group: "Training & performance", metric: "Acute and chronic load, fitness / fatigue / form", source: "summit", detail: "7- and 28-day averages and 7/42-day exponentially weighted load. Not Garmin's Acute Load" },
  { group: "Training & performance", metric: "Race estimates", source: "summit", detail: "Daniels equivalent-performance formulas from VO2 max and your best recent effort. Not Garmin's race predictor" },
  { group: "Training & performance", metric: "Fitness trends and scorecard", source: "summit", detail: "Percentile of each measure against your own previous 12 months" },
  { group: "Training & performance", metric: "Garmin Training Status", source: "unavailable", detail: "Not in the Personal API" },
  { group: "Training & performance", metric: "Garmin Training Readiness", source: "unavailable", detail: "Not in the Personal API" },
  { group: "Training & performance", metric: "Garmin Acute Load and Load Focus (training load balance)", source: "unavailable", detail: "Not in the Personal API" },
  { group: "Training & performance", metric: "Garmin Recovery Time", source: "unavailable", detail: "Not in the Personal API and not in the public FIT profile" },
  { group: "Training & performance", metric: "Garmin Race Predictions", source: "unavailable", detail: "Not in the Personal API" },
  { group: "Training & performance", metric: "Lactate threshold heart rate", source: "garmin", detail: "Heart-rate zone settings and activity detail, when your watch has measured it" },

  { group: "Strength", metric: "Workouts, exercises, sets, reps, weight", source: "hevy", detail: "Hevy public API (Pro) or CSV export" },
  { group: "Strength", metric: "Muscle groups", source: "hevy", detail: "Hevy exercise templates (API); inferred from the exercise name for CSV imports, and marked as inferred" },
  { group: "Strength", metric: "Volume, estimated one-rep max, personal records", source: "summit", detail: "Weight x reps for working sets; Epley estimate for sets of 1–12 reps" },
  { group: "Strength", metric: "Garmin strength activity (time, heart rate, exercise categories)", source: "garmin", detail: `${activity}: summarizedExerciseSets` },
];
