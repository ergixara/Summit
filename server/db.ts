/**
 * SQLite storage. Three layers, kept apart so analytics can be improved later
 * without losing source data:
 *   raw_records / FIT files  – exactly what Garmin and Hevy returned
 *   activities, daily_metrics, strength_* – normalized records (re-derivable from raw)
 *   planned_workouts, recommendations, coach_messages, ai_cache – user and derived content
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type {
  Activity,
  DailyMetric,
  Lap,
  LoggedRecommendation,
  PlanDraft,
  PlannedWorkout,
  Streams,
  StrengthSet,
  StrengthWorkout,
} from "../src/data/types.ts";

/** Append-only. Never edit a released migration; add a new one. */
const MIGRATIONS = [
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE raw_records (
    source TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
    payload TEXT NOT NULL, sha256 TEXT NOT NULL, fetched_at TEXT NOT NULL,
    PRIMARY KEY (source, kind, key)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE activities (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL,
    date TEXT NOT NULL, start_utc TEXT, type TEXT NOT NULL,
    data TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE (source, source_id)
  ) STRICT;
  CREATE INDEX activities_date ON activities (date);
  CREATE TABLE activity_details (
    activity_id TEXT PRIMARY KEY REFERENCES activities (id) ON DELETE CASCADE,
    laps TEXT NOT NULL, streams TEXT NOT NULL, session TEXT NOT NULL,
    fit_file TEXT, fit_sha256 TEXT, parser_version INTEGER NOT NULL, parsed_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE fit_status (
    activity_id TEXT PRIMARY KEY, status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, message TEXT, updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE daily_metrics (date TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
  CREATE TABLE sync_runs (
    id INTEGER PRIMARY KEY, source TEXT NOT NULL, mode TEXT NOT NULL,
    started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL,
    message TEXT, stats TEXT
  ) STRICT;
  CREATE TABLE strength_workouts (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL,
    date TEXT NOT NULL, start_time TEXT, end_time TEXT,
    title TEXT NOT NULL, notes TEXT, updated_at TEXT NOT NULL,
    UNIQUE (source, source_id)
  ) STRICT;
  CREATE INDEX strength_workouts_date ON strength_workouts (date);
  CREATE TABLE strength_sets (
    workout_id TEXT NOT NULL REFERENCES strength_workouts (id) ON DELETE CASCADE,
    exercise_index INTEGER NOT NULL, set_index INTEGER NOT NULL,
    exercise TEXT NOT NULL, template_id TEXT, set_type TEXT,
    weight_kg REAL, reps REAL, distance_m REAL, duration_s REAL, rpe REAL,
    PRIMARY KEY (workout_id, exercise_index, set_index)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE exercise_templates (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, primary_muscle TEXT,
    secondary_muscles TEXT NOT NULL DEFAULT '[]', equipment TEXT
  ) STRICT;
  CREATE INDEX exercise_templates_title ON exercise_templates (title);
  CREATE TABLE planned_workouts (
    id INTEGER PRIMARY KEY, date TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
    target_distance_km REAL, target_duration_min REAL, target_pace_s REAL, target_hr_zone REAL,
    description TEXT NOT NULL DEFAULT '', objective TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'planned', activity_id TEXT,
    origin TEXT NOT NULL DEFAULT 'manual', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX planned_workouts_date ON planned_workouts (date);
  CREATE TABLE recommendations (
    id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, week TEXT NOT NULL, area TEXT NOT NULL,
    title TEXT NOT NULL, metric TEXT, baseline REAL, direction TEXT,
    UNIQUE (week, area)
  ) STRICT;
  CREATE TABLE coach_messages (
    id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, role TEXT NOT NULL,
    content TEXT NOT NULL, evidence TEXT, engine TEXT
  ) STRICT;
  CREATE TABLE ai_cache (
    kind TEXT NOT NULL, key TEXT NOT NULL, input_hash TEXT NOT NULL,
    engine TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (kind, key)
  ) STRICT, WITHOUT ROWID;
  `,
  `
  CREATE TABLE analyses (
    kind TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL, input_hash TEXT NOT NULL,
    data TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (kind, key)
  ) STRICT, WITHOUT ROWID;
  `,
  `
  ALTER TABLE planned_workouts ADD COLUMN structure TEXT;
  ALTER TABLE coach_messages ADD COLUMN mode TEXT;
  CREATE TABLE coach_memory (
    key TEXT PRIMARY KEY, area TEXT NOT NULL, text TEXT NOT NULL,
    first_given TEXT NOT NULL, last_given TEXT NOT NULL, times INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'open', status_at TEXT, note TEXT
  ) STRICT;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;
type Row = Record<string, unknown>;
const now = () => new Date().toISOString();
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

export function openDatabase(file: string): DatabaseSync {
  const existed = file !== ":memory:" && existsSync(file);
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const current = Number((db.prepare("PRAGMA user_version").get() as Row).user_version);
  if (current > MIGRATIONS.length)
    throw new Error(
      `Database schema v${current} is newer than this version of Summit (v${MIGRATIONS.length}). Update Summit or restore a backup.`,
    );
  if (existed && current > 0 && current < MIGRATIONS.length) {
    // A consistent copy before any schema change, so a failed upgrade is recoverable.
    const backup = `${file}.before-v${MIGRATIONS.length}.bak`;
    if (!existsSync(backup)) db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
  }
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return db;
}

export interface TemplateInfo {
  id: string;
  title: string;
  primaryMuscle: string | null;
  secondaryMuscles: string[];
  equipment: string | null;
}
export interface WorkoutInput {
  source: StrengthWorkout["source"];
  sourceId: string;
  date: string;
  startTime: string | null;
  endTime: string | null;
  title: string;
  notes: string | null;
  sets: (Omit<StrengthSet, "primaryMuscle" | "secondaryMuscles"> & {
    templateId: string | null;
  })[];
}

export class Store {
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // ── meta ────────────────────────────────────────────────────────────────
  getMeta<T>(key: string): T | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as Row | undefined;
    return row ? (JSON.parse(String(row.value)) as T) : null;
  }
  setMeta(key: string, value: unknown) {
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .run(key, JSON.stringify(value));
  }

  // ── raw layer ───────────────────────────────────────────────────────────
  /** Stores a source payload verbatim. Returns false when it is unchanged. */
  putRaw(source: string, kind: string, key: string, payload: unknown): boolean {
    const text = JSON.stringify(payload);
    const hash = sha(text);
    const existing = this.db
      .prepare("SELECT sha256 FROM raw_records WHERE source = ? AND kind = ? AND key = ?")
      .get(source, kind, key) as Row | undefined;
    if (existing?.sha256 === hash) return false;
    this.db
      .prepare(
        `INSERT INTO raw_records (source, kind, key, payload, sha256, fetched_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (source, kind, key) DO UPDATE SET payload = excluded.payload, sha256 = excluded.sha256, fetched_at = excluded.fetched_at`,
      )
      .run(source, kind, key, text, hash, now());
    return true;
  }
  getRaw<T>(source: string, kind: string, key: string): T | null {
    const row = this.db
      .prepare("SELECT payload FROM raw_records WHERE source = ? AND kind = ? AND key = ?")
      .get(source, kind, key) as Row | undefined;
    return row ? (JSON.parse(String(row.payload)) as T) : null;
  }
  allRaw<T>(source: string, kind: string): { key: string; payload: T }[] {
    return (
      this.db.prepare("SELECT key, payload FROM raw_records WHERE source = ? AND kind = ? ORDER BY key").all(source, kind) as Row[]
    ).map((row) => ({ key: String(row.key), payload: JSON.parse(String(row.payload)) as T }));
  }

  // ── activities ──────────────────────────────────────────────────────────
  /** Insert or replace by (source, source_id): one row per Garmin activity ID, ever. */
  upsertActivity(source: string, sourceId: string, activity: Activity) {
    this.db
      .prepare(
        `INSERT INTO activities (id, source, source_id, date, start_utc, type, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (source, source_id) DO UPDATE SET date = excluded.date, start_utc = excluded.start_utc,
           type = excluded.type, data = excluded.data, updated_at = excluded.updated_at`,
      )
      .run(activity.id, source, sourceId, activity.date, activity.startTimeUtc ?? null, activity.type, JSON.stringify(activity), now());
  }
  getActivity(id: string): Activity | null {
    const row = this.db.prepare("SELECT data FROM activities WHERE id = ?").get(id) as Row | undefined;
    return row ? (JSON.parse(String(row.data)) as Activity) : null;
  }
  listActivities(from?: string, to?: string): Activity[] {
    const rows = this.db
      .prepare(
        `SELECT a.data, d.activity_id IS NOT NULL AS detail FROM activities a
         LEFT JOIN activity_details d ON d.activity_id = a.id
         WHERE a.date >= ? AND a.date <= ? ORDER BY a.date DESC, a.start_utc DESC`,
      )
      .all(from ?? "0000-00-00", to ?? "9999-12-31") as Row[];
    return rows.map((row) => ({ ...(JSON.parse(String(row.data)) as Activity), hasDetail: Boolean(row.detail) }));
  }
  deleteActivity(id: string) {
    this.db.prepare("DELETE FROM activities WHERE id = ?").run(id);
  }

  putDetail(activityId: string, detail: { laps: Lap[]; streams: Streams; session: unknown; fitFile: string | null; fitSha256: string | null; parserVersion: number }) {
    this.db
      .prepare(
        `INSERT INTO activity_details (activity_id, laps, streams, session, fit_file, fit_sha256, parser_version, parsed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (activity_id) DO UPDATE SET laps = excluded.laps, streams = excluded.streams, session = excluded.session,
           fit_file = excluded.fit_file, fit_sha256 = excluded.fit_sha256, parser_version = excluded.parser_version, parsed_at = excluded.parsed_at`,
      )
      .run(activityId, JSON.stringify(detail.laps), JSON.stringify(detail.streams), JSON.stringify(detail.session), detail.fitFile, detail.fitSha256, detail.parserVersion, now());
  }
  getDetail(activityId: string): { laps: Lap[]; streams: Streams } | null {
    const row = this.db.prepare("SELECT laps, streams FROM activity_details WHERE activity_id = ?").get(activityId) as Row | undefined;
    return row ? { laps: JSON.parse(String(row.laps)), streams: JSON.parse(String(row.streams)) } : null;
  }
  setFitStatus(activityId: string, status: "ok" | "none" | "error", message: string | null) {
    this.db
      .prepare(
        `INSERT INTO fit_status (activity_id, status, attempts, message, updated_at) VALUES (?, ?, 1, ?, ?)
         ON CONFLICT (activity_id) DO UPDATE SET status = excluded.status, attempts = attempts + 1, message = excluded.message, updated_at = excluded.updated_at`,
      )
      .run(activityId, status, message, now());
  }
  /** Activities that still need their FIT file: never tried, or failed fewer than three times. */
  activitiesNeedingDetail(parserVersion: number): { id: string; sourceId: string }[] {
    return (
      this.db
        .prepare(
          `SELECT a.id, a.source_id FROM activities a
           LEFT JOIN fit_status f ON f.activity_id = a.id
           LEFT JOIN activity_details d ON d.activity_id = a.id
           WHERE a.source = 'garmin'
             AND (f.activity_id IS NULL OR (f.status = 'error' AND f.attempts < 3) OR (f.status = 'ok' AND (d.activity_id IS NULL OR d.parser_version < ?)))
           ORDER BY a.date DESC`,
        )
        .all(parserVersion) as Row[]
    ).map((row) => ({ id: String(row.id), sourceId: String(row.source_id) }));
  }

  // ── daily metrics ───────────────────────────────────────────────────────
  getDay(date: string): Partial<DailyMetric> | null {
    const row = this.db.prepare("SELECT data FROM daily_metrics WHERE date = ?").get(date) as Row | undefined;
    return row ? JSON.parse(String(row.data)) : null;
  }
  putDay(date: string, data: Partial<DailyMetric>) {
    this.db
      .prepare("INSERT INTO daily_metrics (date, data, updated_at) VALUES (?, ?, ?) ON CONFLICT (date) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at")
      .run(date, JSON.stringify({ ...data, date }), now());
  }
  listDays(from?: string, to?: string): Partial<DailyMetric>[] {
    return (
      this.db.prepare("SELECT data FROM daily_metrics WHERE date >= ? AND date <= ? ORDER BY date").all(from ?? "0000-00-00", to ?? "9999-12-31") as Row[]
    ).map((row) => JSON.parse(String(row.data)));
  }

  // ── sync runs ───────────────────────────────────────────────────────────
  startRun(source: string, mode: string): number {
    return Number(this.db.prepare("INSERT INTO sync_runs (source, mode, started_at, status) VALUES (?, ?, ?, 'running')").run(source, mode, now()).lastInsertRowid);
  }
  finishRun(id: number, status: "ok" | "error", message: string, stats: unknown) {
    this.db.prepare("UPDATE sync_runs SET finished_at = ?, status = ?, message = ?, stats = ? WHERE id = ?").run(now(), status, message, JSON.stringify(stats), id);
  }
  lastRun(source: string, status?: string): { finishedAt: string | null; startedAt: string; status: string; message: string | null } | null {
    const row = this.db
      .prepare(`SELECT started_at, finished_at, status, message FROM sync_runs WHERE source = ? ${status ? "AND status = ?" : ""} ORDER BY id DESC LIMIT 1`)
      .get(...(status ? [source, status] : [source])) as Row | undefined;
    return row ? { startedAt: String(row.started_at), finishedAt: row.finished_at as string | null, status: String(row.status), message: row.message as string | null } : null;
  }

  // ── strength ────────────────────────────────────────────────────────────
  upsertTemplates(templates: TemplateInfo[]) {
    const statement = this.db.prepare(
      `INSERT INTO exercise_templates (id, title, primary_muscle, secondary_muscles, equipment) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET title = excluded.title, primary_muscle = excluded.primary_muscle, secondary_muscles = excluded.secondary_muscles, equipment = excluded.equipment`,
    );
    for (const t of templates) statement.run(t.id, t.title, t.primaryMuscle, JSON.stringify(t.secondaryMuscles), t.equipment);
  }
  upsertWorkout(workout: WorkoutInput) {
    const id = `${workout.source}:${workout.sourceId}`;
    this.db
      .prepare(
        `INSERT INTO strength_workouts (id, source, source_id, date, start_time, end_time, title, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (source, source_id) DO UPDATE SET date = excluded.date, start_time = excluded.start_time, end_time = excluded.end_time,
           title = excluded.title, notes = excluded.notes, updated_at = excluded.updated_at`,
      )
      .run(id, workout.source, workout.sourceId, workout.date, workout.startTime, workout.endTime, workout.title, workout.notes, now());
    this.db.prepare("DELETE FROM strength_sets WHERE workout_id = ?").run(id);
    const insert = this.db.prepare(
      "INSERT OR REPLACE INTO strength_sets (workout_id, exercise_index, set_index, exercise, template_id, set_type, weight_kg, reps, distance_m, duration_s, rpe) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const s of workout.sets)
      insert.run(id, s.exerciseIndex, s.setIndex, s.exercise, s.templateId, s.setType, s.weightKg, s.reps, s.distanceM, s.durationSeconds, s.rpe);
  }
  deleteWorkout(source: string, sourceId: string) {
    this.db.prepare("DELETE FROM strength_workouts WHERE source = ? AND source_id = ?").run(source, sourceId);
  }
  /** A workout with the same title starting in the same minute, from any source. */
  hasWorkoutAt(title: string, startTime: string, exceptSource: string): boolean {
    return Boolean(
      this.db
        .prepare("SELECT 1 FROM strength_workouts WHERE title = ? AND substr(start_time, 1, 16) = ? AND source <> ? LIMIT 1")
        .get(title, startTime.slice(0, 16), exceptSource),
    );
  }
  listWorkouts(): StrengthWorkout[] {
    const workouts = this.db.prepare("SELECT * FROM strength_workouts ORDER BY date DESC, start_time DESC").all() as Row[];
    const sets = this.db
      .prepare(
        `SELECT s.*, COALESCE(t.primary_muscle, n.primary_muscle) AS primary_muscle,
                COALESCE(t.secondary_muscles, n.secondary_muscles, '[]') AS secondary_muscles
         FROM strength_sets s
         LEFT JOIN exercise_templates t ON t.id = s.template_id
         LEFT JOIN exercise_templates n ON s.template_id IS NULL AND n.id = (SELECT id FROM exercise_templates WHERE title = s.exercise LIMIT 1)
         ORDER BY s.workout_id, s.exercise_index, s.set_index`,
      )
      .all() as Row[];
    const grouped = new Map<string, StrengthSet[]>();
    for (const row of sets) {
      const list = grouped.get(String(row.workout_id)) ?? [];
      list.push({
        exercise: String(row.exercise),
        exerciseIndex: Number(row.exercise_index),
        setIndex: Number(row.set_index),
        setType: row.set_type as string | null,
        weightKg: row.weight_kg as number | null,
        reps: row.reps as number | null,
        distanceM: row.distance_m as number | null,
        durationSeconds: row.duration_s as number | null,
        rpe: row.rpe as number | null,
        primaryMuscle: row.primary_muscle as string | null,
        secondaryMuscles: JSON.parse(String(row.secondary_muscles)),
      });
      grouped.set(String(row.workout_id), list);
    }
    return workouts.map((row) => ({
      id: String(row.id),
      source: row.source as StrengthWorkout["source"],
      date: String(row.date),
      startTime: row.start_time as string | null,
      endTime: row.end_time as string | null,
      title: String(row.title),
      notes: row.notes as string | null,
      sets: grouped.get(String(row.id)) ?? [],
    }));
  }

  // ── planned workouts ────────────────────────────────────────────────────
  private plan(row: Row): PlannedWorkout {
    return {
      id: Number(row.id),
      date: String(row.date),
      name: String(row.name),
      type: row.type as PlannedWorkout["type"],
      targetDistanceKm: row.target_distance_km as number | null,
      targetDurationMin: row.target_duration_min as number | null,
      targetPaceSecondsPerKm: row.target_pace_s as number | null,
      targetHrZone: row.target_hr_zone as number | null,
      description: String(row.description),
      objective: String(row.objective),
      status: row.status as PlannedWorkout["status"],
      activityId: row.activity_id as string | null,
      origin: row.origin as PlannedWorkout["origin"],
      structure: row.structure ? JSON.parse(String(row.structure)) : null,
    };
  }
  listPlans(): PlannedWorkout[] {
    return (this.db.prepare("SELECT * FROM planned_workouts ORDER BY date, id").all() as Row[]).map((row) => this.plan(row));
  }
  getPlan(id: number): PlannedWorkout | null {
    const row = this.db.prepare("SELECT * FROM planned_workouts WHERE id = ?").get(id) as Row | undefined;
    return row ? this.plan(row) : null;
  }
  createPlan(draft: PlanDraft): PlannedWorkout {
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO planned_workouts (date, name, type, target_distance_km, target_duration_min, target_pace_s, target_hr_zone,
             description, objective, status, activity_id, origin, structure, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(draft.date, draft.name, draft.type, draft.targetDistanceKm, draft.targetDurationMin, draft.targetPaceSecondsPerKm, draft.targetHrZone,
          draft.description, draft.objective, draft.status, draft.activityId, draft.origin, draft.structure ? JSON.stringify(draft.structure) : null, now(), now()).lastInsertRowid,
    );
    return this.getPlan(id)!;
  }
  updatePlan(id: number, draft: PlanDraft): PlannedWorkout | null {
    this.db
      .prepare(
        `UPDATE planned_workouts SET date = ?, name = ?, type = ?, target_distance_km = ?, target_duration_min = ?, target_pace_s = ?,
           target_hr_zone = ?, description = ?, objective = ?, status = ?, activity_id = ?, origin = ?, structure = ?, updated_at = ? WHERE id = ?`,
      )
      .run(draft.date, draft.name, draft.type, draft.targetDistanceKm, draft.targetDurationMin, draft.targetPaceSecondsPerKm, draft.targetHrZone,
        draft.description, draft.objective, draft.status, draft.activityId, draft.origin, draft.structure ? JSON.stringify(draft.structure) : null, now(), id);
    return this.getPlan(id);
  }
  deletePlan(id: number): boolean {
    return Number(this.db.prepare("DELETE FROM planned_workouts WHERE id = ?").run(id).changes) > 0;
  }
  /**
   * Replaces the coaching programme's future sessions. Past sessions, sessions
   * linked to an activity or marked done/skipped, and the athlete's own plans are kept.
   */
  replaceCoachPlans(from: string, drafts: PlanDraft[]): number {
    return this.transaction(() => {
      this.db.prepare("DELETE FROM planned_workouts WHERE origin = 'coach' AND date >= ? AND status = 'planned' AND activity_id IS NULL").run(from);
      const taken = new Set((this.db.prepare("SELECT date || '|' || type AS k FROM planned_workouts WHERE origin = 'coach' AND date >= ?").all(from) as Row[]).map((r) => String(r.k)));
      let added = 0;
      for (const d of drafts) if (d.date >= from && !taken.has(`${d.date}|${d.type}`)) { this.createPlan(d); added++; }
      return added;
    });
  }

  // ── coach memory: recommendations given in conversation and what the athlete decided ──
  rememberRecommendation(key: string, area: string, text: string, date: string) {
    this.db.prepare(`INSERT INTO coach_memory (key, area, text, first_given, last_given) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET text = excluded.text, last_given = excluded.last_given, times = times + 1`).run(key, area, text, date, date);
  }
  setRecommendationStatus(key: string, status: "open" | "accepted" | "rejected" | "done", note: string | null): boolean {
    return Number(this.db.prepare("UPDATE coach_memory SET status = ?, status_at = ?, note = ? WHERE key = ?").run(status, now(), note, key).changes) > 0;
  }
  listMemory(): { key: string; area: string; text: string; firstGiven: string; lastGiven: string; times: number; status: "open" | "accepted" | "rejected" | "done"; statusAt: string | null; note: string | null }[] {
    return (this.db.prepare("SELECT * FROM coach_memory ORDER BY last_given DESC").all() as Row[]).map((r) => ({
      key: String(r.key), area: String(r.area), text: String(r.text), firstGiven: String(r.first_given), lastGiven: String(r.last_given), times: Number(r.times),
      status: r.status as "open" | "accepted" | "rejected" | "done", statusAt: r.status_at as string | null, note: r.note as string | null,
    }));
  }

  // ── recommendations and coach ───────────────────────────────────────────
  /** One entry per ISO week and focus area: the first recommendation of the week is the record. */
  logRecommendation(entry: Omit<LoggedRecommendation, "id" | "createdAt">) {
    this.db
      .prepare("INSERT OR IGNORE INTO recommendations (created_at, week, area, title, metric, baseline, direction) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(now(), entry.week, entry.area, entry.title, entry.metric, entry.baseline, entry.direction);
  }
  listRecommendations(): LoggedRecommendation[] {
    return (this.db.prepare("SELECT * FROM recommendations ORDER BY week DESC, id").all() as Row[]).map((row) => ({
      id: Number(row.id),
      createdAt: String(row.created_at),
      week: String(row.week),
      area: String(row.area),
      title: String(row.title),
      metric: row.metric as string | null,
      baseline: row.baseline as number | null,
      direction: row.direction as LoggedRecommendation["direction"],
    }));
  }
  addCoachMessage(role: "user" | "coach", content: string, evidence: unknown, engine: string | null, mode: string | null = null) {
    this.db.prepare("INSERT INTO coach_messages (created_at, role, content, evidence, engine, mode) VALUES (?, ?, ?, ?, ?, ?)").run(now(), role, content, JSON.stringify(evidence ?? null), engine, mode);
  }
  listCoachMessages(limit = 60) {
    return (this.db.prepare("SELECT * FROM (SELECT * FROM coach_messages ORDER BY id DESC LIMIT ?) ORDER BY id").all(limit) as Row[]).map((row) => ({
      id: Number(row.id),
      createdAt: String(row.created_at),
      role: row.role as "user" | "coach",
      content: String(row.content),
      evidence: JSON.parse(String(row.evidence ?? "null")),
      engine: row.engine as string | null,
      mode: (row.mode as string | null) ?? null,
    }));
  }
  clearCoachMessages() {
    this.db.exec("DELETE FROM coach_messages");
  }
  getCached(kind: string, key: string, inputHash: string): { content: string; engine: string } | null {
    const row = this.db.prepare("SELECT content, engine FROM ai_cache WHERE kind = ? AND key = ? AND input_hash = ?").get(kind, key, inputHash) as Row | undefined;
    return row ? { content: String(row.content), engine: String(row.engine) } : null;
  }
  putCached(kind: string, key: string, inputHash: string, engine: string, content: string) {
    this.db
      .prepare(
        `INSERT INTO ai_cache (kind, key, input_hash, engine, content, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (kind, key) DO UPDATE SET input_hash = excluded.input_hash, engine = excluded.engine, content = excluded.content, created_at = excluded.created_at`,
      )
      .run(kind, key, inputHash, engine, content, now());
  }

  // ── post-processed analyses (derived; safe to delete) ──────────────────
  putAnalysis(kind: string, key: string, version: number, inputHash: string, data: unknown) {
    this.db
      .prepare(
        `INSERT INTO analyses (kind, key, version, input_hash, data, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (kind, key) DO UPDATE SET version = excluded.version, input_hash = excluded.input_hash, data = excluded.data, created_at = excluded.created_at`,
      )
      .run(kind, key, version, inputHash, JSON.stringify(data), now());
  }
  getAnalysis<T>(kind: string, key: string): { data: T; createdAt: string } | null {
    const row = this.db.prepare("SELECT data, created_at FROM analyses WHERE kind = ? AND key = ?").get(kind, key) as Row | undefined;
    return row ? { data: JSON.parse(String(row.data)) as T, createdAt: String(row.created_at) } : null;
  }
  getAnalysisHash(kind: string, key: string): string | null {
    const row = this.db.prepare("SELECT input_hash FROM analyses WHERE kind = ? AND key = ?").get(kind, key) as Row | undefined;
    return row ? String(row.input_hash) : null;
  }
  /** Compact list of every activity report's headline, for tables. */
  listReportSummaries(): { id: string; headline: string; positives: number; negatives: number; hrResidual: number | null }[] {
    return (this.db.prepare("SELECT key, json_extract(data, '$.headline') AS headline, json_extract(data, '$.expectedHr.residual') AS residual, (SELECT COUNT(*) FROM json_each(data, '$.conclusions') WHERE json_extract(value, '$.tone') = 'positive') AS pos, (SELECT COUNT(*) FROM json_each(data, '$.conclusions') WHERE json_extract(value, '$.tone') = 'negative') AS neg FROM analyses WHERE kind = 'activity'").all() as Row[]).map((row) => ({
      id: String(row.key), headline: String(row.headline), positives: Number(row.pos), negatives: Number(row.neg), hrResidual: row.residual === null ? null : Number(row.residual),
    }));
  }

  counts() {
    const one = (sql: string) => this.db.prepare(sql).get() as Row;
    const range = one("SELECT MIN(date) AS first, MAX(date) AS last FROM (SELECT date FROM activities UNION ALL SELECT date FROM daily_metrics)");
    return {
      activities: Number(one("SELECT COUNT(*) AS n FROM activities").n),
      activitiesWithDetail: Number(one("SELECT COUNT(*) AS n FROM activity_details").n),
      days: Number(one("SELECT COUNT(*) AS n FROM daily_metrics").n),
      strengthWorkouts: Number(one("SELECT COUNT(*) AS n FROM strength_workouts").n),
      firstDate: (range.first as string | null) ?? null,
      lastDate: (range.last as string | null) ?? null,
      legacyActivities: Number(one("SELECT COUNT(*) AS n FROM activities WHERE json_extract(data, '$.origin') = 'legacy-snapshot'").n),
    };
  }
}
