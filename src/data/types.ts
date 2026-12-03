import type { RunDynamics } from "../analytics/streams.ts";
import type { WorkoutStructure } from "../analytics/programme.ts";
import type { Measurement } from "../lib/measurements.ts";

/**
 * Normalized Summit records. Every measurement is `number | null`: null means
 * "not recorded by the source", never zero. Units are in the field names.
 * Field provenance (Garmin API / FIT file / Summit calculation) is documented
 * in src/analytics/provenance.ts.
 */
export interface SleepData {
  durationHours: Measurement;
  score: Measurement;
  deepMinutes: Measurement;
  remMinutes: Measurement;
  lightMinutes: Measurement;
  awakeMinutes: Measurement;
  /** Local wall-clock ISO timestamps of the main sleep window. */
  startLocal?: string | null;
  endLocal?: string | null;
  needMinutes?: Measurement;
  napMinutes?: Measurement;
  avgHeartRate?: Measurement;
  respirationRate?: Measurement;
  avgStress?: Measurement;
  awakeCount?: Measurement;
}

export interface BodyBatteryData {
  max: Measurement;
  min: Measurement;
  endOfDay: Measurement;
  charged?: Measurement;
  drained?: Measurement;
}

export interface DailyMetric {
  date: string;
  restingHeartRate: Measurement;
  hrv: Measurement;
  stressScore: Measurement;
  respirationRate: Measurement;
  spo2: Measurement;
  bodyBattery: BodyBatteryData;
  sleep: SleepData;
  steps: Measurement;
  totalCalories: Measurement;
  activeCalories: Measurement;
  weightKg: Measurement;
  vo2Max: Measurement;
  /** Summit: sum of Garmin activity loads recorded that day (0 on rest days). */
  trainingLoad: Measurement;
  hrvWeeklyAvg?: Measurement;
  hrvBaselineLow?: Measurement;
  hrvBaselineHigh?: Measurement;
  /** Garmin's own HRV status label, e.g. BALANCED, UNBALANCED, LOW, POOR. */
  hrvStatus?: string | null;
  minHeartRate?: Measurement;
  maxHeartRate?: Measurement;
  maxStress?: Measurement;
  moderateMinutes?: Measurement;
  vigorousMinutes?: Measurement;
  floors?: Measurement;
  bodyFatPercent?: Measurement;
  origin?: RecordOrigin;
}

export type ActivityType =
  | "running"
  | "strength"
  | "cycling"
  | "walking"
  | "other";
export type RecordOrigin = "garmin-api" | "legacy-snapshot" | "demo";

export interface GarminExerciseSummary {
  category: string;
  sets: Measurement;
  reps: Measurement;
  /** Garmin reports grams; converted to kg. */
  volumeKg: Measurement;
  maxWeightKg: Measurement;
}

export interface Activity {
  id: string;
  date: string;
  type: ActivityType;
  title: string;
  sport?: string;
  startTimeLocal?: string | null;
  startTimeUtc?: string | null;
  distanceKm: Measurement;
  /** Timer time. */
  durationSeconds: Measurement;
  avgHeartRate: Measurement;
  maxHeartRate: Measurement;
  avgPaceSecondsPerKm?: Measurement;
  cadenceSpm?: Measurement;
  groundContactTimeMs?: Measurement;
  verticalOscillationCm?: Measurement;
  elevationGainMeters?: Measurement;
  calories: Measurement;
  /** Garmin exercise load (EPOC-based) for this activity. */
  trainingLoad: Measurement;
  movingSeconds?: Measurement;
  elapsedSeconds?: Measurement;
  bestPaceSecondsPerKm?: Measurement;
  gradeAdjustedPaceSecondsPerKm?: Measurement;
  maxCadenceSpm?: Measurement;
  strideLengthM?: Measurement;
  groundContactBalanceLeft?: Measurement;
  verticalRatio?: Measurement;
  powerW?: Measurement;
  maxPowerW?: Measurement;
  normalizedPowerW?: Measurement;
  elevationLossMeters?: Measurement;
  aerobicEffect?: Measurement;
  anaerobicEffect?: Measurement;
  /** Garmin's primary-benefit label, e.g. AEROBIC_BASE, TEMPO, VO2MAX. */
  effectLabel?: string | null;
  vo2Max?: Measurement;
  avgTempC?: Measurement;
  minTempC?: Measurement;
  maxTempC?: Measurement;
  /** Seconds in Garmin heart-rate zones 1–5. */
  hrZoneSeconds?: Measurement[] | null;
  lactateThresholdHr?: Measurement;
  respirationRate?: Measurement;
  steps?: Measurement;
  lapCount?: Measurement;
  location?: string | null;
  isPr?: boolean;
  /** Fastest continuous split in seconds, keyed by metres (1000, 1609, 5000, …). */
  bestEfforts?: Record<string, number> | null;
  bodyBatteryChange?: Measurement;
  rpe?: Measurement;
  hasGps?: boolean;
  /** True when laps and second-by-second streams were parsed from the FIT file. */
  hasDetail?: boolean;
  /** Fields above that were filled from the FIT file, not the API. */
  fitFields?: string[];
  exercises?: GarminExerciseSummary[] | null;
  /** Summit: how pace, heart rate and mechanics changed within the run (needs the FIT recording). */
  dynamics?: RunDynamics | null;
  origin?: RecordOrigin;
}

export interface Lap {
  index: number;
  startSeconds: number;
  durationSeconds: Measurement;
  distanceM: Measurement;
  avgHeartRate: Measurement;
  maxHeartRate: Measurement;
  avgSpeedMps: Measurement;
  maxSpeedMps: Measurement;
  cadenceSpm: Measurement;
  ascentM: Measurement;
  descentM: Measurement;
  powerW: Measurement;
  groundContactTimeMs: Measurement;
  verticalOscillationCm: Measurement;
  strideLengthM: Measurement;
  intensity: string | null;
  trigger: string | null;
}

/** Parallel arrays, one entry per FIT record. Absent keys were never recorded. */
export interface Streams {
  /** Seconds since activity start. */
  t: number[];
  d?: Measurement[];
  v?: Measurement[];
  hr?: Measurement[];
  cad?: Measurement[];
  alt?: Measurement[];
  pw?: Measurement[];
  gct?: Measurement[];
  vo?: Measurement[];
  sl?: Measurement[];
  vr?: Measurement[];
  temp?: Measurement[];
  lat?: Measurement[];
  lon?: Measurement[];
}
export type StreamKey = Exclude<keyof Streams, "t">;

export interface ActivityDetail {
  activity: Activity;
  laps: Lap[];
  streams: Streams | null;
  /** "fit" for real recordings; "demo" for synthetic streams. */
  detailSource: "fit" | "demo" | "none";
}

export interface HeartRateZones {
  /** Lower bound (bpm) of zones 1–5. */
  floors: number[];
  maxHeartRate: Measurement;
  restingHeartRate: Measurement;
  lactateThresholdHeartRate: Measurement;
  method: string | null;
  source: "garmin" | "estimated";
}

export interface StrengthSet {
  exercise: string;
  exerciseIndex: number;
  setIndex: number;
  setType: string | null;
  weightKg: Measurement;
  reps: Measurement;
  distanceM: Measurement;
  durationSeconds: Measurement;
  rpe: Measurement;
  primaryMuscle: string | null;
  secondaryMuscles: string[];
}

export interface StrengthWorkout {
  id: string;
  source: "hevy" | "hevy-csv" | "demo";
  date: string;
  startTime: string | null;
  endTime: string | null;
  title: string;
  notes: string | null;
  sets: StrengthSet[];
}

export const WORKOUT_TYPES = [
  "easy",
  "recovery",
  "long",
  "tempo",
  "interval",
  "hill",
  "race",
  "strength",
  "cross",
  "rest",
] as const;
export type WorkoutType = (typeof WORKOUT_TYPES)[number];
export const PLAN_STATUSES = ["planned", "completed", "missed", "skipped"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export interface PlannedWorkout {
  id: number;
  date: string;
  name: string;
  type: WorkoutType;
  targetDistanceKm: Measurement;
  targetDurationMin: Measurement;
  targetPaceSecondsPerKm: Measurement;
  targetHrZone: Measurement;
  description: string;
  objective: string;
  status: PlanStatus;
  /** Activity the user confirmed as the completed session. */
  activityId: string | null;
  origin: "manual" | "suggestion" | "coach";
  /** Full session structure for workouts generated by the coaching programme. */
  structure?: WorkoutStructure | null;
}
export type PlanDraft = Omit<PlannedWorkout, "id">;

export interface LoggedRecommendation {
  id: number;
  createdAt: string;
  week: string;
  area: string;
  title: string;
  metric: string | null;
  baseline: Measurement;
  direction: "up" | "down" | null;
}

export interface SourceStatus {
  configured: boolean;
  state:
    | "not_configured"
    | "idle"
    | "syncing"
    | "error"
    | "auth_error"
    | "rate_limited";
  message: string;
  lastSuccess: string | null;
  lastAttempt: string | null;
  progress: { phase: string; done: number; total: number } | null;
  warnings: string[];
}

export interface SummitStatus {
  garmin: SourceStatus & {
    tokenExpiresAt: string | null;
    retryAfter: string | null;
  };
  hevy: SourceStatus;
  coach: { configured: boolean; model: string | null };
  counts: {
    activities: number;
    activitiesWithDetail: number;
    days: number;
    strengthWorkouts: number;
    firstDate: string | null;
    lastDate: string | null;
    legacyActivities: number;
  };
  timezone: string;
  /** Incremented whenever the server's API changes; the app compares it with API_VERSION. */
  apiVersion?: number;
}
/** The API version this build of the app expects from the server. */
export const API_VERSION = 5;

export const GOAL_DISTANCES = ["5k", "10k", "half", "marathon"] as const;
export type GoalDistance = (typeof GOAL_DISTANCES)[number];
export const GOAL_METRES: Record<GoalDistance, number> = { "5k": 5000, "10k": 10000, half: 21097.5, marathon: 42195 };
export const GOAL_LABEL: Record<GoalDistance, string> = { "5k": "5K", "10k": "10K", half: "Half marathon", marathon: "Marathon" };
/** A goal race chosen by the athlete; the coaching programme plans towards it. */
export interface RaceGoal {
  distance: GoalDistance;
  /** Race day, YYYY-MM-DD. */
  date: string;
  name: string;
  /** Runs per week the athlete can manage, 3–6. */
  runsPerWeek: number;
  /** Length of the race-specific plan in weeks (6–24); null = everything from now until race day. */
  planWeeks: number | null;
  /** Optional target time; the plan says whether it is realistic. */
  targetSeconds: number | null;
  /** When the goal was set (server), so the plan's start stays fixed as weeks pass. */
  setOn?: string | null;
}
export interface AthleteSettings {
  /** Selects Banister's TRIMP coefficients; Garmin's Personal API does not report it. Null = not set (male coefficients, labelled). */
  sex: "male" | "female" | null;
  goal: RaceGoal | null;
}
export const DEFAULT_SETTINGS: AthleteSettings = { sex: null, goal: null };

export interface PersonalData {
  activities: Activity[];
  metrics: DailyMetric[];
  hrZones: HeartRateZones | null;
  lastSync: string | null;
}
