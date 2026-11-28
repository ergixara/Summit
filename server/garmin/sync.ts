/**
 * Garmin synchronization. One run at a time, every step idempotent:
 *   1. profile + heart-rate zones
 *   2. activity summaries (paginated; upserted by Garmin activity ID, so re-runs never duplicate)
 *   3. activity detail + original FIT file for activities that do not have one yet
 *   4. daily health in 28-day windows (summaries, sleep, HRV, weight, VO2 max)
 * Progress is committed as it goes, so an interrupted or rate-limited run resumes where it stopped.
 */
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Activity, DailyMetric, HeartRateZones, SummitStatus } from "../../src/data/types.ts";
import { shiftDate, todayIn } from "../config.ts";
import type { Store } from "../db.ts";
import { GarminClient, GarminError } from "./client.ts";
import { extractFit, FIT_PARSER_VERSION, parseFit } from "./fit.ts";
import {
  applyActivityDetail,
  applyFitSession,
  dailyFromHrv,
  dailyFromSleep,
  dailyFromSummary,
  dailyFromVo2,
  dailyFromWeight,
  normalizeActivity,
  normalizeZones,
  NORMALIZER_VERSION,
  type FitSession,
} from "./normalize.ts";

export type SyncMode = "recent" | "full";
type GarminStatus = SummitStatus["garmin"];
const PAGE = 100;
const WINDOW = 28;

export class SyncRequestError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface SyncOptions {
  store: Store;
  client: GarminClient;
  fitDir: string;
  /** IANA zone override; otherwise the zone from the Garmin profile, then the system zone. */
  timezone: string;
  now?: () => Date;
  /** Called after every run that saved data, successful or not (e.g. to post-process it). */
  onSaved?: () => void;
  /** Extra milliseconds before each recording download. */
  downloadPause?: number;
}

export class GarminSync {
  private readonly store: Store;
  private readonly client: GarminClient;
  private readonly fitDir: string;
  private readonly timezoneOverride: string;
  private readonly now: () => Date;
  private busy = false;
  private cancelled = false;
  private state: GarminStatus["state"] = "idle";
  private message = "";
  private progress: GarminStatus["progress"] = null;
  private warnings: string[] = [];
  private retryAfter: number | null = null;
  private running: Promise<void> | null = null;
  private readonly downloadPause: number;
  private readonly onSaved: () => void;

  constructor(options: SyncOptions) {
    this.store = options.store;
    this.client = options.client;
    this.fitDir = options.fitDir;
    this.timezoneOverride = options.timezone;
    this.now = options.now ?? (() => new Date());
    this.downloadPause = options.downloadPause ?? 1200;
    this.onSaved = options.onSaved ?? (() => {});
    const last = this.store.lastRun("garmin");
    if (last?.status === "running") this.message = "The previous sync was interrupted. Sync again to continue.";
    else if (last?.status === "error" && last.message) {
      this.state = "error";
      this.message = last.message;
    }
  }

  get timezone(): string {
    return this.timezoneOverride || this.store.getMeta<string>("garmin.timezone") || Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  status(): GarminStatus {
    const configured = this.client.configured;
    const expires = this.client.tokenExpiresAt;
    const success = this.store.lastRun("garmin", "ok");
    const attempt = this.store.lastRun("garmin");
    const cooling = this.retryAfter !== null && this.retryAfter > this.now().getTime();
    return {
      configured,
      state: !configured ? "not_configured" : this.busy ? "syncing" : cooling ? "rate_limited" : this.state,
      message: !configured
        ? "No Garmin personal API key is configured. Add GARMIN_PERSONAL_API_KEY to .env and restart Summit."
        : this.message || (success ? "Garmin data is up to date." : "Ready for the first sync."),
      lastSuccess: success?.finishedAt ?? null,
      lastAttempt: attempt?.startedAt ?? null,
      progress: this.busy ? this.progress : null,
      warnings: [...this.warnings],
      tokenExpiresAt: expires ? new Date(expires).toISOString() : null,
      retryAfter: cooling ? new Date(this.retryAfter!).toISOString() : null,
    };
  }

  /** Starts a run in the background. Throws SyncRequestError when one cannot start. */
  start(mode: SyncMode, since?: string): Promise<void> {
    if (!this.client.configured) throw new SyncRequestError("Add GARMIN_PERSONAL_API_KEY to .env and restart Summit first.", 409);
    if (this.busy) throw new SyncRequestError("A Garmin sync is already running.", 409);
    if (this.retryAfter !== null && this.retryAfter > this.now().getTime())
      throw new SyncRequestError(`Garmin asked Summit to slow down. Try again after ${new Date(this.retryAfter).toLocaleTimeString()}.`, 429);
    if (since !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(since) || Number.isNaN(Date.parse(since)) || since > todayIn(this.timezone, this.now())))
      throw new SyncRequestError("Choose a valid start date, no later than today.");
    this.busy = true;
    this.cancelled = false;
    this.state = "syncing";
    this.message = "Starting sync…";
    this.warnings = [];
    this.progress = null;
    this.running = this.run(mode, since).finally(() => {
      this.busy = false;
      this.running = null;
    });
    return this.running;
  }
  cancel() {
    if (this.busy) this.cancelled = true;
  }
  /** Resolves when the current run (if any) has finished. */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private step(phase: string, done: number, total: number, message: string) {
    if (this.cancelled) throw new SyncRequestError("Sync cancelled. Everything fetched so far has been saved.");
    this.progress = { phase, done, total };
    this.message = message;
  }
  private warn(text: string) {
    if (!this.warnings.includes(text)) this.warnings.push(text);
  }
  /** Endpoints that may be unavailable for an account or date range; anything else aborts the run. */
  private async optional<T>(label: string, request: () => Promise<T | null>): Promise<T | null> {
    try {
      return await request();
    } catch (error) {
      if (error instanceof GarminError && ["not_found", "forbidden", "bad_request"].includes(error.kind)) {
        this.warn(`${label} is not available from Garmin for some dates`);
        return null;
      }
      throw error;
    }
  }

  private async run(mode: SyncMode, since?: string) {
    const runId = this.store.startRun("garmin", mode);
    const stats = { activitiesSeen: 0, activitiesAdded: 0, activitiesChanged: 0, detailsFetched: 0, daysUpdated: 0 };
    try {
      await this.syncProfile();
      const today = todayIn(this.timezone, this.now());
      await this.syncActivities(mode, since, today, stats);
      // Daily health first: it is a few dozen requests, and a rate limit during the
      // (many) recording downloads must not leave you without sleep, HRV and resting HR.
      await this.syncHealth(mode, since, today, stats);
      await this.syncDetails(stats);
      this.state = "idle";
      this.message = this.warnings.length ? "Sync finished with some measurements unavailable." : "Garmin data is up to date.";
      this.store.finishRun(runId, "ok", this.message, { ...stats, warnings: this.warnings });
    } catch (error) {
      this.state = "error";
      if (error instanceof GarminError) {
        if (error.kind === "auth" || error.kind === "not_configured") this.state = "auth_error";
        if (error.kind === "rate_limit") {
          // Honour Retry-After when Garmin sends it; otherwise back off for fifteen minutes.
          this.retryAfter = this.now().getTime() + (error.retryAfter ?? 900) * 1000;
          this.message = "Garmin's rate limit was reached. Everything fetched so far is saved; sync again later to continue.";
        } else this.message = error.message + (error.kind === "auth" ? "" : " Saved data has been kept.");
      } else if (error instanceof SyncRequestError) {
        this.state = "idle";
        this.message = error.message;
      } else {
        console.warn("[garmin] sync stopped:", error instanceof Error ? error.stack ?? error.message : error);
        this.message = "Sync stopped because of an unexpected error. Saved data has been kept.";
      }
      if (error instanceof GarminError) console.warn(`[garmin] sync stopped: ${error.kind}${error.status ? ` HTTP ${error.status}` : ""}`);
      this.store.finishRun(runId, "error", this.message, { ...stats, warnings: this.warnings });
    }
    // Post-process whatever was saved, even after a partial (rate-limited) run.
    if (stats.activitiesAdded || stats.activitiesChanged || stats.detailsFetched || stats.daysUpdated) {
      try {
        this.onSaved();
      } catch (error) {
        console.warn("[analysis] post-processing failed:", error instanceof Error ? error.message : error);
      }
    }
  }

  private async syncProfile() {
    this.step("profile", 0, 1, "Reading Garmin profile…");
    const settings = await this.optional("Profile settings", () => this.client.get<Record<string, unknown>>("/userprofile-service/userprofile/settings"));
    if (settings) {
      this.store.putRaw("garmin", "profile", "settings", settings);
      if (typeof settings.timeZone === "string" && settings.timeZone) this.store.setMeta("garmin.timezone", settings.timeZone);
    }
    const zones = await this.optional("Heart-rate zones", () => this.client.get("/biometric-service/heartRateZones/v2"));
    if (zones) {
      this.store.putRaw("garmin", "hr_zones", "current", zones);
      const normalized = normalizeZones(zones);
      if (normalized) this.store.setMeta("garmin.hrZones", normalized);
    }
  }

  /** Re-applies detail- and FIT-derived fields so a refreshed summary does not lose them. */
  private enrich(activity: Activity): Activity {
    const sourceId = activity.id.slice("garmin:".length);
    const detail = this.store.getRaw("garmin", "activity_detail", sourceId);
    if (detail) applyActivityDetail(activity, detail);
    const row = this.store.db.prepare("SELECT session FROM activity_details WHERE activity_id = ?").get(activity.id) as { session?: string } | undefined;
    if (row?.session) applyFitSession(activity, JSON.parse(row.session) as FitSession);
    return activity;
  }

  private async syncActivities(mode: SyncMode, since: string | undefined, today: string, stats: Record<string, number>) {
    const newest = (this.store.db.prepare("SELECT MAX(date) AS date FROM activities WHERE source = 'garmin'").get() as { date: string | null }).date;
    // A recent sync re-reads the last two weeks so edits and late uploads are picked up.
    const startDate = mode === "full" ? since : newest ? shiftDate(newest, -14) : shiftDate(today, -30);
    for (let start = 0; ; start += PAGE) {
      this.step("activities", stats.activitiesSeen, stats.activitiesSeen + PAGE, `Fetching activities (${stats.activitiesSeen} so far)…`);
      const params: Record<string, string | number> = { start, limit: PAGE };
      if (startDate) params.startDate = startDate;
      const page = await this.client.get<unknown[]>("/activitylist-service/activities/search/activities", params);
      if (page !== null && !Array.isArray(page)) throw new GarminError("schema", "Garmin returned an unexpected activity list.");
      const items = page ?? [];
      this.store.transaction(() => {
        for (const item of items) {
          stats.activitiesSeen++;
          let activity: Activity;
          try {
            activity = normalizeActivity(item);
          } catch {
            this.warn("Some activities had no ID or start time and were skipped");
            continue;
          }
          const sourceId = activity.id.slice("garmin:".length);
          const existed = this.store.getActivity(activity.id) !== null;
          const changed = this.store.putRaw("garmin", "activity", sourceId, item);
          if (existed && !changed) continue;
          this.store.upsertActivity("garmin", sourceId, this.enrich(activity));
          if (existed) stats.activitiesChanged++;
          else stats.activitiesAdded++;
        }
      });
      if (items.length < PAGE) break;
    }
  }

  private async syncDetails(stats: Record<string, number>) {
    const pending = this.store.activitiesNeedingDetail(FIT_PARSER_VERSION);
    for (const [index, { id, sourceId }] of pending.entries()) {
      this.step("details", index, pending.length, `Fetching activity recordings (${index + 1} of ${pending.length})…`);
      const file = path.join(this.fitDir, `${sourceId}.fit`);
      try {
        let fit: Uint8Array | null = existsSync(file) ? new Uint8Array(readFileSync(file)) : null;
        if (!fit) {
          // One request per activity: the FIT file carries everything the separate detail
          // endpoint adds (temperature, perceived effort), so that call is not needed.
          // Recordings are paced more slowly than other requests to stay under Garmin's limit.
          await sleep(this.downloadPause);
          fit = extractFit(await this.client.download(sourceId));
          if (fit) {
            // Written once and never modified: this is the original recording.
            writeFileSync(file + ".tmp", fit, { mode: 0o600 });
            renameSync(file + ".tmp", file);
          }
        }
        const activity = this.store.getActivity(id);
        if (!fit || !activity) {
          if (activity) this.store.upsertActivity("garmin", sourceId, this.enrich(activity));
          this.store.setFitStatus(id, "none", "Garmin has no FIT recording for this activity.");
          continue;
        }
        const parsed = parseFit(fit);
        this.store.transaction(() => {
          this.store.putDetail(id, {
            laps: parsed.laps,
            streams: parsed.streams,
            session: parsed.session,
            fitFile: path.basename(file),
            fitSha256: createHash("sha256").update(fit).digest("hex"),
            parserVersion: FIT_PARSER_VERSION,
          });
          this.store.upsertActivity("garmin", sourceId, this.enrich(activity));
          this.store.setFitStatus(id, "ok", null);
        });
        stats.detailsFetched++;
      } catch (error) {
        if (error instanceof GarminError && ["not_found", "forbidden", "bad_request"].includes(error.kind)) {
          // Manually entered activities and some imports have no original file.
          this.store.setFitStatus(id, "none", "Garmin has no original file for this activity.");
          continue;
        }
        if (error instanceof GarminError || error instanceof SyncRequestError) throw error;
        this.store.setFitStatus(id, "error", "The recording could not be read.");
        this.warn("Some activity recordings could not be read");
      }
    }
  }

  private mergeDay(kind: string, entry: { date: string; data: Partial<DailyMetric> } | null, raw: unknown, stats: Record<string, number>) {
    if (!entry) return;
    if (!this.store.putRaw("garmin", kind, entry.date, raw) && this.store.getDay(entry.date)?.origin === "garmin-api") return;
    this.store.putDay(entry.date, { ...this.store.getDay(entry.date), ...entry.data, origin: "garmin-api" });
    stats.daysUpdated++;
  }

  private async syncHealth(mode: SyncMode, since: string | undefined, today: string, stats: Record<string, number>) {
    const row = this.store.db
      .prepare("SELECT (SELECT MIN(date) FROM activities) AS firstActivity, (SELECT MAX(date) FROM daily_metrics WHERE json_extract(data, '$.origin') = 'garmin-api') AS lastDay")
      .get() as { firstActivity: string | null; lastDay: string | null };
    // Full: back to the chosen date or the first activity. Recent: from three days before the last synced day.
    const covered = this.store.getMeta<string>("garmin.healthFrom");
    let from: string;
    if (mode === "full") from = since ?? row.firstActivity ?? shiftDate(today, -30);
    else from = row.lastDay ? shiftDate(row.lastDay, -3) : shiftDate(today, -30);
    const windows: [string, string][] = [];
    for (let end = today; end >= from; end = shiftDate(end, -WINDOW)) {
      const start = shiftDate(end, 1 - WINDOW) < from ? from : shiftDate(end, 1 - WINDOW);
      // A full import skips windows a previous full import already completed, except the most recent one.
      if (mode === "full" && covered && start >= covered && end < shiftDate(today, -3) && windows.length > 0) continue;
      windows.push([start, end]);
    }
    for (const [index, [start, end]] of windows.entries()) {
      this.step("health", index, windows.length, `Fetching daily health ${start} to ${end} (${index + 1} of ${windows.length})…`);
      const range = { startDate: start, endDate: end };
      const summaries = await this.optional("Daily summary", () => this.client.get<{ data?: unknown[] }>("/usersummary-service/v2/dailysummaries", range));
      const sleep = await this.optional("Sleep", () => this.client.get<unknown[]>("/sleep-service/sleep/dailySleepSummariesByDate", range));
      const hrv = await this.optional("HRV", () => this.client.get<{ hrvSummaries?: unknown[] }>(`/hrv-service/hrv/daily/${start}/${end}`));
      const weight = await this.optional("Weight", () => this.client.get<{ dailyWeightSummaries?: unknown[] }>(`/weight-service/weight/range/${start}/${end}`));
      const vo2 = await this.optional("Daily VO2 max", () => this.client.get<unknown[]>(`/metrics-service/metrics/maxmet/daily/${start}/${end}`));
      this.store.transaction(() => {
        for (const item of Array.isArray(summaries?.data) ? summaries.data : []) this.mergeDay("daily_summary", dailyFromSummary(item), item, stats);
        for (const item of Array.isArray(sleep) ? sleep : []) this.mergeDay("sleep", dailyFromSleep(item), item, stats);
        for (const item of Array.isArray(hrv?.hrvSummaries) ? hrv.hrvSummaries : []) this.mergeDay("hrv", dailyFromHrv(item), item, stats);
        for (const item of Array.isArray(weight?.dailyWeightSummaries) ? weight.dailyWeightSummaries : []) this.mergeDay("weight", dailyFromWeight(item), item, stats);
        for (const item of Array.isArray(vo2) ? vo2 : []) this.mergeDay("vo2max", dailyFromVo2(item), item, stats);
        if (mode === "full" && (!covered || start < covered) && start <= (this.store.getMeta<string>("garmin.healthFrom") ?? "9999")) this.store.setMeta("garmin.healthFrom", start);
      });
    }
  }
}

/** Rebuilds normalized records from stored raw payloads after a normalizer change. No network access. */
export function renormalize(store: Store) {
  if (store.getMeta<number>("normalizerVersion") === NORMALIZER_VERSION) return;
  store.transaction(() => {
    for (const { key, payload } of store.allRaw("garmin", "activity")) {
      try {
        const activity = normalizeActivity(payload);
        const detail = store.getRaw("garmin", "activity_detail", key);
        if (detail) applyActivityDetail(activity, detail);
        const row = store.db.prepare("SELECT session FROM activity_details WHERE activity_id = ?").get(activity.id) as { session?: string } | undefined;
        if (row?.session) applyFitSession(activity, JSON.parse(row.session) as FitSession);
        store.upsertActivity("garmin", key, activity);
      } catch {
        /* A payload that no longer normalizes keeps its previous record. */
      }
    }
    const kinds = [["daily_summary", dailyFromSummary], ["sleep", dailyFromSleep], ["hrv", dailyFromHrv], ["weight", dailyFromWeight], ["vo2max", dailyFromVo2]] as const;
    for (const [kind, normalize] of kinds)
      for (const { payload } of store.allRaw("garmin", kind)) {
        const entry = normalize(payload);
        if (entry) store.putDay(entry.date, { ...store.getDay(entry.date), ...entry.data, origin: "garmin-api" });
      }
    const zones = store.getRaw("garmin", "hr_zones", "current");
    const normalized: HeartRateZones | null = zones ? normalizeZones(zones) : null;
    if (normalized) store.setMeta("garmin.hrZones", normalized);
    store.setMeta("normalizerVersion", NORMALIZER_VERSION);
  });
}
