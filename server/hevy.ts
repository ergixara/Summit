/**
 * Hevy strength data, two ways:
 *   - the official public API (https://api.hevyapp.com/docs/, Hevy Pro only, `api-key` header)
 *   - the CSV export from the Hevy app (Profile → Settings → Export & Import Data), for accounts without Pro
 * Both land in the same tables; a workout already imported from the API is not duplicated by a CSV import.
 */
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { SourceStatus } from "../src/data/types.ts";
import { localDate } from "./config.ts";
import type { Store, TemplateInfo, WorkoutInput } from "./db.ts";

type Raw = Record<string, unknown>;
const obj = (value: unknown): Raw => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const str = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

export class HevyError extends Error {
  readonly kind: "auth" | "rate_limit" | "upstream" | "network" | "input";
  constructor(kind: HevyError["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}

export function workoutFromApi(input: unknown, timezone: string): WorkoutInput | null {
  const raw = obj(input);
  const id = str(raw.id);
  const start = str(raw.start_time);
  if (!id || !start || Number.isNaN(Date.parse(start))) return null;
  const end = str(raw.end_time);
  const sets: WorkoutInput["sets"] = [];
  for (const [fallbackIndex, entry] of list(raw.exercises).entries()) {
    const exercise = obj(entry);
    const title = str(exercise.title);
    if (!title) continue;
    for (const [setFallback, item] of list(exercise.sets).entries()) {
      const set = obj(item);
      sets.push({
        exercise: title,
        exerciseIndex: num(exercise.index) ?? fallbackIndex,
        setIndex: num(set.index) ?? setFallback,
        templateId: str(exercise.exercise_template_id),
        setType: str(set.type),
        weightKg: num(set.weight_kg),
        reps: num(set.reps),
        distanceM: num(set.distance_meters),
        durationSeconds: num(set.duration_seconds),
        rpe: num(set.rpe),
      });
    }
  }
  return {
    source: "hevy",
    sourceId: id,
    date: localDate(start, timezone),
    startTime: new Date(start).toISOString(),
    endTime: end && !Number.isNaN(Date.parse(end)) ? new Date(end).toISOString() : null,
    title: str(raw.title) ?? "Workout",
    notes: str(raw.description),
    sets,
  };
}

export function templateFromApi(input: unknown): TemplateInfo | null {
  const raw = obj(input);
  const id = str(raw.id), title = str(raw.title);
  if (!id || !title) return null;
  return {
    id,
    title,
    primaryMuscle: str(raw.primary_muscle_group),
    secondaryMuscles: list(raw.secondary_muscle_groups).filter((m): m is string => typeof m === "string"),
    equipment: str(raw.equipment),
  };
}

/** RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((value) => value !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((value) => value !== "")) rows.push(row);
  return rows;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Hevy exports "25 Mar 2024, 18:35" in the phone's local time; ISO timestamps are also accepted. Returns local wall-clock "YYYY-MM-DDTHH:mm". */
export function parseHevyTime(value: string): string | null {
  const match = /^(\d{1,2}) (\w{3})\w* (\d{4}),? (\d{1,2}):(\d{2})/.exec(value.trim());
  if (match) {
    const month = MONTHS.indexOf(match[2].toLowerCase());
    if (month < 0) return null;
    return `${match[3]}-${String(month + 1).padStart(2, "0")}-${match[1].padStart(2, "0")}T${match[4].padStart(2, "0")}:${match[5]}`;
  }
  const iso = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(value.trim());
  return iso ? `${iso[1]}T${iso[2]}` : null;
}

/** Interprets a local wall-clock time in an IANA zone and returns the UTC instant. */
export function localToUtc(local: string, timezone: string): string {
  const guess = new Date(local + ":00Z");
  const shown = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone || undefined, dateStyle: "short", timeStyle: "medium" }).format(guess).replace(" ", "T");
  const offset = new Date(shown + "Z").getTime() - guess.getTime();
  return new Date(guess.getTime() - offset).toISOString();
}

const LB = 0.45359237, MILE = 1609.344;

/** Hevy CSV export -> workouts. Throws HevyError("input") when the file is not a Hevy export. */
export function workoutsFromCsv(text: string, timezone: string): WorkoutInput[] {
  const rows = parseCsv(text);
  const header = rows.shift()?.map((name) => name.trim().toLowerCase()) ?? [];
  const column = (name: string) => header.indexOf(name);
  const required = ["title", "start_time", "exercise_title", "set_index"];
  if (required.some((name) => column(name) < 0))
    throw new HevyError("input", "This is not a Hevy workout export. Expected columns: title, start_time, exercise_title, set_index, weight_kg, reps.");
  const cell = (row: string[], name: string) => (column(name) < 0 ? "" : (row[column(name)] ?? "").trim());
  const number = (row: string[], name: string, factor = 1) => {
    const value = cell(row, name);
    const parsed = value === "" ? NaN : Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed * factor : null;
  };
  const workouts = new Map<string, WorkoutInput>();
  const orders = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const title = cell(row, "title") || "Workout";
    const startLocal = parseHevyTime(cell(row, "start_time"));
    const exercise = cell(row, "exercise_title");
    if (!startLocal || !exercise) continue;
    const key = `${title}\0${startLocal}`;
    let workout = workouts.get(key);
    if (!workout) {
      const endLocal = parseHevyTime(cell(row, "end_time"));
      workout = {
        source: "hevy-csv",
        sourceId: createHash("sha1").update(key).digest("hex").slice(0, 20),
        date: startLocal.slice(0, 10),
        startTime: localToUtc(startLocal, timezone),
        endTime: endLocal ? localToUtc(endLocal, timezone) : null,
        title,
        notes: cell(row, "description") || null,
        sets: [],
      };
      workouts.set(key, workout);
      orders.set(key, new Map());
    }
    const order = orders.get(key)!;
    if (!order.has(exercise)) order.set(exercise, order.size);
    const exerciseIndex = order.get(exercise)!;
    workout.sets.push({
      exercise,
      exerciseIndex,
      setIndex: workout.sets.filter((set) => set.exerciseIndex === exerciseIndex).length,
      templateId: null,
      setType: cell(row, "set_type") || null,
      weightKg: number(row, "weight_kg") ?? number(row, "weight_lbs", LB),
      reps: number(row, "reps"),
      distanceM: number(row, "distance_km", 1000) ?? number(row, "distance_miles", MILE) ?? number(row, "distance_meters"),
      durationSeconds: number(row, "duration_seconds"),
      rpe: number(row, "rpe"),
    });
  }
  return [...workouts.values()];
}

export interface HevyOptions {
  store: Store;
  apiKey: string;
  baseUrl: string;
  timezone: () => string;
  fetch?: typeof fetch;
  pause?: number;
  onSaved?: () => void;
}

export class HevySync {
  private readonly options: HevyOptions;
  private busy = false;
  private state: SourceStatus["state"] = "idle";
  private message = "";
  private progress: SourceStatus["progress"] = null;
  private running: Promise<void> | null = null;

  constructor(options: HevyOptions) {
    this.options = options;
  }
  get configured() {
    return this.options.apiKey.length > 0;
  }

  status(): SourceStatus {
    const store = this.options.store;
    const success = store.lastRun("hevy", "ok");
    return {
      configured: this.configured,
      state: this.busy ? "syncing" : this.configured || success ? this.state : "not_configured",
      message:
        this.message ||
        (this.configured
          ? success ? "Hevy workouts are up to date." : "Ready for the first Hevy sync."
          : "No Hevy API key is configured. Add HEVY_API_KEY to .env (Hevy Pro), or import a CSV export below."),
      lastSuccess: success?.finishedAt ?? null,
      lastAttempt: store.lastRun("hevy")?.startedAt ?? null,
      progress: this.busy ? this.progress : null,
      warnings: [],
    };
  }

  private async get(path: string, params: Record<string, string | number>): Promise<Raw> {
    const url = new URL(this.options.baseUrl + path);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    await sleep(this.options.pause ?? 250);
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(url.href, { headers: { "api-key": this.options.apiKey, Accept: "application/json" }, signal: AbortSignal.timeout(30000) });
    } catch {
      throw new HevyError("network", "Hevy could not be reached. Check the internet connection.");
    }
    if (response.status === 401 || response.status === 403) throw new HevyError("auth", "Hevy rejected the API key. The API needs Hevy Pro; check the key at hevy.com/settings?developer.");
    if (response.status === 429) throw new HevyError("rate_limit", "Hevy's rate limit was reached. Try again in a few minutes.");
    if (!response.ok) throw new HevyError("upstream", `Hevy returned an error (HTTP ${response.status}).`);
    return obj(await response.json().catch(() => null));
  }

  start(): Promise<void> {
    if (!this.configured) throw new HevyError("input", "Add HEVY_API_KEY to .env and restart Summit, or import a CSV export.");
    if (this.busy) throw new HevyError("input", "A Hevy sync is already running.");
    this.busy = true;
    this.state = "syncing";
    this.message = "Starting Hevy sync…";
    this.running = this.run().finally(() => {
      this.busy = false;
      this.running = null;
    });
    return this.running;
  }
  idle() {
    return this.running ?? Promise.resolve();
  }

  private async run() {
    const { store } = this.options;
    const runId = store.startRun("hevy", "api");
    const stats = { templates: 0, workouts: 0, deleted: 0 };
    const startedAt = new Date().toISOString();
    try {
      for (let page = 1, pages = 1; page <= pages; page++) {
        this.progress = { phase: "exercises", done: page - 1, total: pages };
        this.message = "Fetching exercise library…";
        const body = await this.get("/v1/exercise_templates", { page, pageSize: 100 });
        pages = num(body.page_count) ?? 1;
        const templates = list(body.exercise_templates).map(templateFromApi).filter((t): t is TemplateInfo => t !== null);
        store.transaction(() => store.upsertTemplates(templates));
        stats.templates += templates.length;
      }
      const since = store.getMeta<string>("hevy.syncedThrough");
      const save = (raw: unknown) => {
        const workout = workoutFromApi(raw, this.options.timezone());
        if (!workout) return;
        store.putRaw("hevy", "workout", workout.sourceId, raw);
        store.upsertWorkout(workout);
        // The API copy is authoritative; drop a CSV copy of the same session.
        const twin = store.db.prepare("SELECT source_id FROM strength_workouts WHERE source = 'hevy-csv' AND title = ? AND substr(start_time, 1, 16) = ?").get(workout.title, workout.startTime!.slice(0, 16)) as { source_id?: string } | undefined;
        if (twin?.source_id) store.deleteWorkout("hevy-csv", twin.source_id);
        stats.workouts++;
      };
      if (!since) {
        for (let page = 1, pages = 1; page <= pages; page++) {
          this.progress = { phase: "workouts", done: page - 1, total: pages };
          this.message = `Fetching workouts (page ${page} of ${pages})…`;
          const body = await this.get("/v1/workouts", { page, pageSize: 10 });
          pages = num(body.page_count) ?? 1;
          store.transaction(() => list(body.workouts).forEach(save));
        }
      } else {
        // Incremental: only workouts created, edited or deleted since the last successful sync.
        for (let page = 1, pages = 1; page <= pages; page++) {
          this.progress = { phase: "changes", done: page - 1, total: pages };
          this.message = "Fetching workout changes…";
          const body = await this.get("/v1/workouts/events", { page, pageSize: 10, since });
          pages = num(body.page_count) ?? 1;
          store.transaction(() => {
            for (const item of list(body.events)) {
              const event = obj(item);
              if (event.type === "deleted" && str(event.id)) {
                store.deleteWorkout("hevy", str(event.id)!);
                stats.deleted++;
              } else if (event.workout) save(event.workout);
            }
          });
        }
      }
      store.setMeta("hevy.syncedThrough", startedAt);
      this.state = "idle";
      this.message = "Hevy workouts are up to date.";
      store.finishRun(runId, "ok", this.message, stats);
      this.options.onSaved?.();
    } catch (error) {
      this.state = error instanceof HevyError && error.kind === "auth" ? "auth_error" : "error";
      this.message = error instanceof HevyError ? error.message : "Hevy sync stopped because of an unexpected error. Saved workouts have been kept.";
      store.finishRun(runId, "error", this.message, stats);
    }
  }

  /** Imports a Hevy CSV export. Re-importing the same file changes nothing. */
  importCsv(text: string): { imported: number; skipped: number } {
    const { store } = this.options;
    const workouts = workoutsFromCsv(text, this.options.timezone());
    if (!workouts.length) throw new HevyError("input", "No workouts were found in this file.");
    const runId = store.startRun("hevy", "csv");
    let imported = 0, skipped = 0;
    store.transaction(() => {
      for (const workout of workouts) {
        if (store.hasWorkoutAt(workout.title, workout.startTime!, "hevy-csv")) {
          skipped++;
          continue;
        }
        store.upsertWorkout(workout);
        imported++;
      }
    });
    store.finishRun(runId, "ok", `Imported ${imported} workouts from a CSV export.`, { imported, skipped });
    this.options.onSaved?.();
    this.state = "idle";
    this.message = `Imported ${imported} workouts from a CSV export${skipped ? ` (${skipped} already synced from the API)` : ""}.`;
    return { imported, skipped };
  }
}
