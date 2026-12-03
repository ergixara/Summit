/**
 * Garmin Personal API payloads -> Summit records.
 *
 * Rules: only recorded measurements are mapped; anything absent, negative or
 * non-finite becomes null (never zero); units are converted exactly once here.
 * Bump NORMALIZER_VERSION when a mapping changes: stored raw payloads are then
 * re-normalized on the next start, without contacting Garmin.
 */
import type { RunDynamics } from "../../src/analytics/streams.ts";
import type { Activity, ActivityType, DailyMetric, GarminExerciseSummary, HeartRateZones } from "../../src/data/types.ts";

export const NORMALIZER_VERSION = 2;
type Raw = Record<string, unknown>;
type Num = number | null;

const obj = (value: unknown): Raw => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function num(value: unknown, options: { divisor?: number; positive?: boolean; max?: number } = {}): Num {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  if (options.positive && value === 0) return null;
  const result = value / (options.divisor ?? 1);
  return options.max !== undefined && result > options.max ? null : result;
}
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
/** m/s -> seconds per km. Speeds below walking pace are treated as not meaningful. */
const pace = (speed: Num): Num => (speed !== null && speed >= 0.5 ? 1000 / speed : null);

const RUNNING = new Set(["running", "trail_running", "treadmill_running", "track_running", "virtual_run", "indoor_running", "ultra_run", "street_running", "obstacle_run"]);
const WALKING = new Set(["walking", "casual_walking", "speed_walking", "indoor_walking"]);

export function activityKind(typeKey: string): ActivityType {
  if (RUNNING.has(typeKey)) return "running";
  if (typeKey === "strength_training") return "strength";
  if (typeKey.includes("cycling") || typeKey.includes("biking") || typeKey === "virtual_ride") return "cycling";
  if (WALKING.has(typeKey)) return "walking";
  return "other";
}

/** "2026-09-30 07:12:33" or ISO -> "2026-09-30T07:12:33". */
function timestamp(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(raw);
  return match ? `${match[1]}T${match[2]}` : null;
}
function isDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + "T00:00:00Z"));
}

const BEST_EFFORT_DISTANCES = [1000, 1609, 5000, 10000, 21098, 42195];

/** SummarizedActivityDTO (activity search) -> Activity. Throws on a record with no ID or start date. */
export function normalizeActivity(input: unknown): Activity {
  const raw = obj(input);
  const identifier = raw.activityId;
  if (typeof identifier !== "number" && typeof identifier !== "string") throw new Error("Activity without an ID");
  const startLocal = timestamp(raw.startTimeLocal);
  // The local start date is the training day. A missing value must not silently fall back to UTC.
  if (!startLocal || !isDate(startLocal.slice(0, 10))) throw new Error("Activity without a local start time");
  const startUtc = timestamp(raw.startTimeGMT);
  const typeKey = text(obj(raw.activityType).typeKey) ?? "other";
  const type = activityKind(typeKey);
  const distanceKm = num(raw.distance, { divisor: 1000 });
  const duration = num(raw.duration);
  const speed = num(raw.averageSpeed, { positive: true });
  const onFoot = type === "running" || type === "walking";
  const zones = [1, 2, 3, 4, 5].map((zone) => num(raw[`hrTimeInZone_${zone}`]));
  const efforts: Record<string, number> = {};
  for (const metres of BEST_EFFORT_DISTANCES) {
    const seconds = num(raw[`fastestSplit_${metres}`], { positive: true });
    if (seconds !== null) efforts[String(metres)] = seconds;
  }
  const exercises: GarminExerciseSummary[] = list(raw.summarizedExerciseSets).map((entry) => {
    const set = obj(entry);
    return {
      category: (text(set.category) ?? "UNKNOWN").replaceAll("_", " ").toLowerCase(),
      sets: num(set.sets),
      reps: num(set.reps),
      volumeKg: num(set.volume, { divisor: 1000 }),
      maxWeightKg: num(set.maxWeight, { divisor: 1000 }),
    };
  });
  return {
    id: `garmin:${identifier}`,
    date: startLocal.slice(0, 10),
    type,
    sport: typeKey.replaceAll("_", " "),
    title: text(raw.activityName) ?? typeKey.replaceAll("_", " ").replace(/^\w/, (c) => c.toUpperCase()),
    startTimeLocal: startLocal,
    startTimeUtc: startUtc ? startUtc + "Z" : null,
    distanceKm,
    durationSeconds: duration,
    movingSeconds: num(raw.movingDuration),
    elapsedSeconds: num(raw.elapsedDuration),
    avgHeartRate: num(raw.averageHR, { positive: true }),
    maxHeartRate: num(raw.maxHR, { positive: true }),
    avgPaceSecondsPerKm: !onFoot || distanceKm === null || distanceKm < 0.1 ? null : (pace(speed) ?? (duration !== null ? duration / distanceKm : null)),
    bestPaceSecondsPerKm: onFoot ? pace(num(raw.maxSpeed, { positive: true })) : null,
    gradeAdjustedPaceSecondsPerKm: onFoot ? pace(num(raw.avgGradeAdjustedSpeed, { positive: true })) : null,
    cadenceSpm: num(raw.averageRunningCadenceInStepsPerMinute, { positive: true }),
    maxCadenceSpm: num(raw.maxRunningCadenceInStepsPerMinute, { positive: true }),
    strideLengthM: num(raw.avgStrideLength, { divisor: 100, positive: true }),
    groundContactTimeMs: num(raw.avgGroundContactTime, { positive: true }),
    groundContactBalanceLeft: num(raw.avgGroundContactBalance, { positive: true, max: 100 }),
    // Garmin reports centimetres here (e.g. 8.6), unlike FIT records (millimetres).
    verticalOscillationCm: num(raw.avgVerticalOscillation, { positive: true }),
    verticalRatio: num(raw.avgVerticalRatio, { positive: true }),
    powerW: num(raw.avgPower, { positive: true }),
    maxPowerW: num(raw.maxPower, { positive: true }),
    normalizedPowerW: num(raw.normPower, { positive: true }),
    elevationGainMeters: num(raw.elevationGain),
    elevationLossMeters: num(raw.elevationLoss),
    calories: num(raw.calories),
    trainingLoad: num(raw.activityTrainingLoad),
    aerobicEffect: num(raw.aerobicTrainingEffect),
    anaerobicEffect: num(raw.anaerobicTrainingEffect),
    effectLabel: text(raw.trainingEffectLabel),
    vo2Max: num(raw.vO2MaxValue, { positive: true }),
    minTempC: typeof raw.minTemperature === "number" && Number.isFinite(raw.minTemperature) ? raw.minTemperature : null,
    maxTempC: typeof raw.maxTemperature === "number" && Number.isFinite(raw.maxTemperature) ? raw.maxTemperature : null,
    avgTempC: null,
    hrZoneSeconds: zones.some((value) => value !== null) ? zones : null,
    lactateThresholdHr: num(raw.lactateThresholdBpm, { positive: true }),
    respirationRate: num(raw.avgRespirationRate, { positive: true }),
    steps: num(raw.steps),
    lapCount: num(raw.lapCount),
    location: text(raw.locationName),
    isPr: raw.isPR === true || raw.pr === true,
    bestEfforts: Object.keys(efforts).length ? efforts : null,
    bodyBatteryChange: typeof raw.differenceBodyBattery === "number" && Number.isFinite(raw.differenceBodyBattery) ? raw.differenceBodyBattery : null,
    rpe: null,
    // The Personal API omits hasPolyline; start coordinates show that the activity was recorded with GPS.
    hasGps: raw.hasPolyline === true || (typeof raw.startLatitude === "number" && typeof raw.startLongitude === "number" && !(raw.startLatitude === 0 && raw.startLongitude === 0)),
    exercises: exercises.length ? exercises : null,
    origin: "garmin-api",
  };
}

/** Fills measurements the list endpoint omits, from ActivitySummaryDTO.summaryDTO. API values already present are kept. */
export function applyActivityDetail(activity: Activity, detail: unknown): Activity {
  const summary = obj(obj(detail).summaryDTO);
  const fill = <K extends keyof Activity>(key: K, value: Activity[K]) => {
    if ((activity[key] === null || activity[key] === undefined) && value !== null) activity[key] = value;
  };
  fill("avgTempC", typeof summary.averageTemperature === "number" && Number.isFinite(summary.averageTemperature) ? summary.averageTemperature : null);
  // Garmin stores the 1–10 perceived effort scale multiplied by ten.
  fill("rpe", num(summary.directWorkoutRpe, { divisor: 10, positive: true, max: 10 }));
  fill("movingSeconds", num(summary.movingDuration));
  fill("groundContactBalanceLeft", num(summary.groundContactBalanceLeft, { positive: true, max: 100 }));
  fill("verticalRatio", num(summary.verticalRatio, { positive: true }));
  fill("strideLengthM", num(summary.strideLength, { divisor: 100, positive: true }));
  fill("powerW", num(summary.averagePower, { positive: true }));
  fill("lactateThresholdHr", num(summary.lactateThresholdHeartRate, { positive: true }));
  return activity;
}

/** Values read from the FIT session message, already in Summit units. */
export interface FitSession {
  aerobicEffect: Num;
  anaerobicEffect: Num;
  avgTempC: Num;
  hrZoneSeconds: Num[] | null;
  strideLengthM: Num;
  verticalRatio: Num;
  verticalOscillationCm: Num;
  groundContactTimeMs: Num;
  groundContactBalanceLeft: Num;
  powerW: Num;
  normalizedPowerW: Num;
  cadenceSpm: Num;
  movingSeconds: Num;
  rpe: Num;
  /** Summit's within-run summary of the recording (drift, fade, mechanics change). */
  dynamics: RunDynamics | null;
}

/** Fills gaps from the FIT file and records which fields came from it. Garmin API values are never overwritten. */
export function applyFitSession(activity: Activity, session: FitSession): Activity {
  const filled = new Set(activity.fitFields ?? []);
  for (const key of Object.keys(session) as (keyof FitSession)[]) {
    const value = session[key];
    const current = activity[key];
    if (value !== null && (current === null || current === undefined)) {
      (activity as unknown as Raw)[key] = value;
      filled.add(key);
    }
  }
  activity.fitFields = [...filled].sort();
  return activity;
}

// ── Daily health ──────────────────────────────────────────────────────────

/** UserDailySummaryV2DTO -> the fields that endpoint owns. */
export function dailyFromSummary(input: unknown): { date: string; data: Partial<DailyMetric> } | null {
  const raw = obj(input);
  if (!isDate(raw.calendarDate)) return null;
  const movement = obj(raw.movement), calories = obj(raw.calories), heart = obj(raw.heartRate);
  const stress = obj(raw.stress), battery = obj(raw.bodyBattery), intensity = obj(raw.intensityMinutes);
  return {
    date: raw.calendarDate,
    data: {
      steps: num(obj(movement.steps).value),
      floors: num(obj(movement.floorsAscended).value),
      totalCalories: num(calories.burnedTotal),
      activeCalories: num(calories.burnedActive),
      restingHeartRate: num(heart.restingValue, { positive: true }),
      minHeartRate: num(heart.minValue, { positive: true }),
      maxHeartRate: num(heart.maxValue, { positive: true }),
      stressScore: num(stress.avgLevel, { max: 100 }),
      maxStress: num(stress.maxLevel, { max: 100 }),
      respirationRate: num(obj(raw.respiration).avgValue, { positive: true }),
      spo2: num(obj(raw.pulseOx).avgValue, { positive: true, max: 100 }),
      moderateMinutes: num(intensity.moderate),
      vigorousMinutes: num(intensity.vigorous),
      bodyBattery: {
        max: num(battery.maxValue, { max: 100 }),
        min: num(battery.minValue, { max: 100 }),
        endOfDay: num(battery.endOfDayValue, { max: 100 }),
        charged: num(battery.chargedValue),
        drained: num(battery.drainedValue),
      },
    },
  };
}

/** Garmin "local" timestamps are either ISO strings or epoch milliseconds encoding local wall-clock time. */
function localTimestamp(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return new Date(value).toISOString().slice(0, 19);
  return timestamp(value);
}

/** DailySleepDTO -> sleep fields. Nights without a measured sleep duration are skipped. */
export function dailyFromSleep(input: unknown): { date: string; data: Partial<DailyMetric> } | null {
  const raw = obj(input);
  if (!isDate(raw.calendarDate)) return null;
  const seconds = num(raw.sleepTimeSeconds, { positive: true });
  if (seconds === null) return null;
  return {
    date: raw.calendarDate,
    data: {
      sleep: {
        durationHours: seconds / 3600,
        score: num(obj(obj(raw.sleepScores).overall).value, { max: 100 }),
        deepMinutes: num(raw.deepSleepSeconds, { divisor: 60 }),
        remMinutes: num(raw.remSleepSeconds, { divisor: 60 }),
        lightMinutes: num(raw.lightSleepSeconds, { divisor: 60 }),
        awakeMinutes: num(raw.awakeSleepSeconds, { divisor: 60 }),
        startLocal: localTimestamp(raw.sleepStartTimestampLocal),
        endLocal: localTimestamp(raw.sleepEndTimestampLocal),
        needMinutes: num(obj(raw.sleepNeed).actual, { positive: true }),
        napMinutes: num(raw.napTimeSeconds, { divisor: 60 }),
        avgHeartRate: num(raw.avgHeartRate, { positive: true }),
        respirationRate: num(raw.averageRespirationValue, { positive: true }),
        avgStress: num(raw.avgSleepStress),
        awakeCount: num(raw.awakeCount),
      },
    },
  };
}

/** HrvSummaryDTO -> overnight HRV fields. */
export function dailyFromHrv(input: unknown): { date: string; data: Partial<DailyMetric> } | null {
  const raw = obj(input);
  if (!isDate(raw.calendarDate)) return null;
  const baseline = obj(raw.baseline);
  const status = text(raw.status);
  return {
    date: raw.calendarDate,
    data: {
      hrv: num(raw.lastNightAvg, { positive: true }),
      hrvWeeklyAvg: num(raw.weeklyAvg, { positive: true }),
      hrvBaselineLow: num(baseline.balancedLow, { positive: true }),
      hrvBaselineHigh: num(baseline.balancedUpper, { positive: true }),
      hrvStatus: status && status !== "NONE" && status !== "INVALID" ? status : null,
    },
  };
}

/** DailyWeightSummary -> latest weigh-in of the day (Garmin stores grams). */
export function dailyFromWeight(input: unknown): { date: string; data: Partial<DailyMetric> } | null {
  const raw = obj(input);
  if (!isDate(raw.summaryDate)) return null;
  const latest = obj(raw.latestWeight);
  const weightKg = num(latest.weight, { divisor: 1000, positive: true, max: 500 });
  if (weightKg === null) return null;
  return { date: raw.summaryDate, data: { weightKg, bodyFatPercent: num(latest.bodyFat, { positive: true, max: 100 }) } };
}

/** Daily VO2 max entry (metrics-service maxmet) -> running VO2 max. */
export function dailyFromVo2(input: unknown): { date: string; data: Partial<DailyMetric> } | null {
  const generic = obj(obj(input).generic);
  const date = generic.calendarDate ?? obj(input).calendarDate;
  if (!isDate(date)) return null;
  const vo2Max = num(generic.vo2MaxPreciseValue, { positive: true, max: 100 }) ?? num(generic.vo2MaxValue, { positive: true, max: 100 });
  return vo2Max === null ? null : { date, data: { vo2Max } };
}

const EMPTY_DAY: Omit<DailyMetric, "date"> = {
  restingHeartRate: null,
  hrv: null,
  stressScore: null,
  respirationRate: null,
  spo2: null,
  bodyBattery: { max: null, min: null, endOfDay: null },
  sleep: { durationHours: null, score: null, deepMinutes: null, remMinutes: null, lightMinutes: null, awakeMinutes: null },
  steps: null,
  totalCalories: null,
  activeCalories: null,
  weightKg: null,
  vo2Max: null,
  trainingLoad: null,
};

/** A stored partial day -> a complete record with explicit nulls for everything not recorded. */
export function completeDay(partial: Partial<DailyMetric> & { date: string }): DailyMetric {
  return {
    ...EMPTY_DAY,
    ...partial,
    bodyBattery: { ...EMPTY_DAY.bodyBattery, ...partial.bodyBattery },
    sleep: { ...EMPTY_DAY.sleep, ...partial.sleep },
  };
}

/** HeartRateZonesDTO[] -> the running zones if configured, else the default set. */
export function normalizeZones(input: unknown): HeartRateZones | null {
  const entries = list(input).map(obj);
  const chosen = entries.find((z) => z.sport === "RUNNING") ?? entries.find((z) => z.sport === "DEFAULT") ?? entries[0];
  if (!chosen) return null;
  const floors = [1, 2, 3, 4, 5].map((zone) => num(chosen[`zone${zone}Floor`], { positive: true }));
  if (floors.some((floor) => floor === null)) return null;
  return {
    floors: floors as number[],
    maxHeartRate: num(chosen.maxHeartRateUsed, { positive: true }),
    restingHeartRate: num(chosen.restingHeartRateUsed, { positive: true }),
    lactateThresholdHeartRate: num(chosen.lactateThresholdHeartRateUsed, { positive: true }),
    method: text(chosen.trainingMethod),
    source: "garmin",
  };
}
