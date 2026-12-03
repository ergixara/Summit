/**
 * Summit's local API. Loopback only: every request must come from this machine,
 * address the server by a local host name, and (for browsers) be same-origin.
 * No endpoint ever returns a credential or token.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { brotliCompressSync, constants as zlib, gzipSync } from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { PersonalData, PlanDraft, SummitStatus } from "../src/data/types.ts";
import { API_VERSION, GOAL_DISTANCES, PLAN_STATUSES, WORKOUT_TYPES, type AthleteSettings, type RaceGoal } from "../src/data/types.ts";
import { Auth } from "./auth.ts";
import { Coach } from "./coach.ts";
import { todayIn, type Config } from "./config.ts";
import { openDatabase, Store } from "./db.ts";
import { GarminClient } from "./garmin/client.ts";
import { GarminSync, renormalize, SyncRequestError } from "./garmin/sync.ts";
import { HevyError, HevySync } from "./hevy.ts";
import { importLegacySnapshot } from "./legacy.ts";
import { athleteSettings, coachContext, loadPersonalData, runPostProcessing } from "./analysis/pipeline.ts";

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Summit {
  store: Store;
  garmin: GarminSync;
  hevy: HevySync;
  coach: Coach;
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  /** Starts a sync when the last successful one is older than the configured interval. */
  autoSync: () => void;
  /** Re-runs post-processing over everything stored (only changed inputs are recomputed). */
  analyse: () => void;
  /** Compresses the built app files in the background, so the first phone visit after a restart is not slowed down. */
  warmStatic: () => void;
  close: () => void;
}

const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
const optionalNumber = (value: unknown, min: number, max: number, label: string): number | null => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) throw new HttpError(400, `${label} must be between ${min} and ${max}.`);
  return value;
};

/** Validates a planned workout from the browser; nothing is trusted or coerced silently. */
export function validatePlan(input: unknown): PlanDraft {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (!isDate(body.date)) throw new HttpError(400, "A planned workout needs a valid date.");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) throw new HttpError(400, "A planned workout needs a name of up to 120 characters.");
  if (!WORKOUT_TYPES.includes(body.type as never)) throw new HttpError(400, "Unknown workout type.");
  const status = body.status ?? "planned";
  if (!PLAN_STATUSES.includes(status as never)) throw new HttpError(400, "Unknown completion status.");
  const textField = (value: unknown, label: string) => {
    if (value === undefined || value === null) return "";
    if (typeof value !== "string" || value.length > 2000) throw new HttpError(400, `${label} must be text of up to 2000 characters.`);
    return value.trim();
  };
  const activityId = body.activityId === null || body.activityId === undefined ? null : body.activityId;
  if (activityId !== null && (typeof activityId !== "string" || activityId.length > 80)) throw new HttpError(400, "Invalid activity reference.");
  return {
    date: body.date,
    name,
    type: body.type as PlanDraft["type"],
    targetDistanceKm: optionalNumber(body.targetDistanceKm, 0, 500, "Target distance"),
    targetDurationMin: optionalNumber(body.targetDurationMin, 0, 2000, "Target duration"),
    targetPaceSecondsPerKm: optionalNumber(body.targetPaceSecondsPerKm, 120, 1200, "Target pace"),
    targetHrZone: optionalNumber(body.targetHrZone, 1, 5, "Target heart-rate zone"),
    description: textField(body.description, "Description"),
    objective: textField(body.objective, "Training objective"),
    status: status as PlanDraft["status"],
    activityId,
    origin: body.origin === "suggestion" ? "suggestion" : "manual",
  };
}

const MAX_PLAN_DAYS = 2 * 366;
/** Validates athlete settings from the browser. A goal race must be in the future and within two years. */
export function validateSettings(input: unknown, today: string): AthleteSettings {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (body.sex !== null && body.sex !== "male" && body.sex !== "female") throw new HttpError(400, "Sex must be male, female or not set.");
  let goal: RaceGoal | null = null;
  if (body.goal !== null && body.goal !== undefined) {
    const g = (typeof body.goal === "object" ? body.goal : {}) as Record<string, unknown>;
    if (!GOAL_DISTANCES.includes(g.distance as never)) throw new HttpError(400, "Choose a race distance: 5K, 10K, half marathon or marathon.");
    if (!isDate(g.date)) throw new HttpError(400, "The race needs a valid date.");
    const days = (Date.parse(g.date) - Date.parse(today)) / 86400000;
    if (days < 7 || days > MAX_PLAN_DAYS) throw new HttpError(400, "The race date must be between one week and two years from today.");
    const runs = g.runsPerWeek;
    if (typeof runs !== "number" || !Number.isInteger(runs) || runs < 3 || runs > 6) throw new HttpError(400, "Runs per week must be a whole number from 3 to 6.");
    const weeks = g.planWeeks ?? null;
    if (weeks !== null && (typeof weeks !== "number" || !Number.isInteger(weeks) || weeks < 6 || weeks > 24)) throw new HttpError(400, "Plan length must be 6 to 24 weeks, or left open.");
    const target = g.targetSeconds ?? null;
    if (target !== null && (typeof target !== "number" || !Number.isFinite(target) || target < 600 || target > 8 * 3600)) throw new HttpError(400, "The target time must be between 10 minutes and 8 hours.");
    const name = typeof g.name === "string" ? g.name.trim().slice(0, 80) : "";
    goal = { distance: g.distance as RaceGoal["distance"], date: g.date, name, runsPerWeek: runs, planWeeks: weeks as number | null, targetSeconds: target as number | null, setOn: today };
  }
  return { sex: (body.sex as AthleteSettings["sex"]) ?? null, goal };
}

/**
 * Response compression. Phones reach Summit through Tailscale, where the JSON
 * data and the app bundle are most of the wait; brotli shrinks both several-fold.
 */
export type Encoding = "br" | "gzip" | null;
export function pickEncoding(accept: string | string[] | undefined): Encoding {
  const value = (Array.isArray(accept) ? accept.join(",") : accept ?? "").toLowerCase();
  const allowed = (name: string) => value.split(",").some((part) => { const [token, ...params] = part.trim().split(";"); return token.trim() === name && !params.some((x) => /^\s*q=0(\.0*)?\s*$/.test(x)); });
  return allowed("br") ? "br" : allowed("gzip") ? "gzip" : null;
}
export function compress(body: Buffer, encoding: Encoding, level: "fast" | "max" = "fast"): Buffer {
  if (encoding === "br") return brotliCompressSync(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: level === "max" ? 11 : 5, [zlib.BROTLI_PARAM_SIZE_HINT]: body.length } });
  if (encoding === "gzip") return gzipSync(body, { level: level === "max" ? 9 : 6 });
  return body;
}
/** Bodies smaller than this are sent as they are: compressing them saves nothing. */
const COMPRESS_MIN = 1024;
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".json", ".svg", ".txt", ".map"]);

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2",
  ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".map": "application/json; charset=utf-8",
};

export function createSummit(config: Config, overrides: { fetch?: typeof fetch; now?: () => Date; downloadPause?: number; analyseOnStart?: boolean } = {}): Summit {
  const store = new Store(openDatabase(config.dbFile));
  importLegacySnapshot(store, path.join(config.dataDir, "snapshot.json"));
  renormalize(store);
  const client = new GarminClient({
    apiKey: config.garminApiKey,
    baseUrl: config.garminBaseUrl,
    tokenFile: path.join(config.dataDir, "garmin-token.json"),
    pause: config.requestPause,
    fetch: overrides.fetch,
  });
  // Post-processing runs after every sync, import and plan change; it only recomputes what changed.
  let timezone = () => config.timezone;
  const analyseAll = (force = false) => {
    const result = runPostProcessing(store, { force, timezone: timezone() });
    if (result.analysed) console.log(`[analysis] ${result.analysed} activities post-processed (${result.skipped} unchanged) in ${result.ms} ms`);
    return result;
  };
  const garmin = new GarminSync({ store, client, fitDir: config.fitDir, timezone: config.timezone, now: overrides.now, downloadPause: overrides.downloadPause, onSaved: () => analyseAll() });
  timezone = () => garmin.timezone;
  const hevy = new HevySync({ store, apiKey: config.hevyApiKey, baseUrl: config.hevyBaseUrl, timezone: () => garmin.timezone, fetch: overrides.fetch, onSaved: () => analyseAll() });
  const analyse = () => {
    try {
      analyseAll();
    } catch (error) {
      console.warn("[analysis] post-processing failed:", error instanceof Error ? error.message : error);
    }
  };
  // The server entry point listens first and analyses afterwards (see main.ts), so the API is reachable immediately.
  if (overrides.analyseOnStart !== false) analyse();
  const coach = new Coach(store, config.anthropicApiKey, config.coachModel);
  const auth = new Auth({ allowedHosts: config.allowedHosts, passwordHash: config.passwordHash, dataDir: config.dataDir });
  const dist = path.join(config.root, "dist");
  const allowedPorts = new Set([String(config.port), "5173", "4173"]);

  const status = (): SummitStatus => ({
    garmin: garmin.status(),
    hevy: hevy.status(),
    coach: { configured: coach.configured, model: coach.configured ? coach.model : null },
    counts: store.counts(),
    timezone: garmin.timezone,
    apiVersion: API_VERSION,
  });

  const personalData = (from?: string, to?: string): PersonalData => loadPersonalData(store, from, to);

  /**
   * Requests must arrive on loopback: from this computer, or forwarded by
   * `tailscale serve` for a host listed in SUMMIT_ALLOWED_HOSTS. Returns whether
   * the request came through such a remote host (which then needs a login).
   */
  function guard(req: IncomingMessage): { remote: boolean } {
    const peer = req.socket.remoteAddress ?? "";
    const [host, port = "80"] = (req.headers.host ?? "").toLowerCase().split(":");
    const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer);
    // A reverse proxy (tailscale serve) may keep the tailnet Host or rewrite it to 127.0.0.1:<port>;
    // either way it is treated as remote. Tailscale strips spoofed copies of its identity headers.
    const forwardedHost = String(req.headers["x-forwarded-host"] ?? "").split(",")[0].trim().toLowerCase().split(":")[0];
    const proxied = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "tailscale-user-login", "tailscale-user-name"].some((h) => req.headers[h] !== undefined);
    // With remote access on, only http://localhost counts as this computer: 127.0.0.1 is where the proxy forwards to.
    const localHost = allowedPorts.has(port) && (host === "localhost" || (host === "127.0.0.1" && !auth.remoteMode)) && !proxied;
    const remote = auth.isRemoteHost(host) || (!!forwardedHost && auth.isRemoteHost(forwardedHost)) || proxied || (auth.remoteMode && host === "127.0.0.1" && allowedPorts.has(port));
    if (remote && !auth.remoteMode) throw new HttpError(403, "Remote access is not set up. Run deploy/setup-endeavouros.sh or npm run set-password.");
    const origin = req.headers.origin;
    let sameOrigin = true;
    if (origin) {
      try {
        const url = new URL(origin);
        sameOrigin = (auth.isRemoteHost(url.hostname) && url.protocol === "https:") || (["127.0.0.1", "localhost"].includes(url.hostname) && allowedPorts.has(url.port || "80"));
      } catch {
        sameOrigin = false;
      }
    }
    // Opening the app from a link in another app or site is a cross-site navigation: allow it for pages
    // (they hold no data, and the SameSite=Strict session cookie is not sent), never for the API.
    const pageNavigation = req.method === "GET" && req.headers["sec-fetch-mode"] === "navigate" && !(req.url ?? "/").startsWith("/api");
    const crossSite = req.headers["sec-fetch-site"] === "cross-site" && !pageNavigation;
    if (!loopback || !(localHost || remote) || !sameOrigin || crossSite) throw new HttpError(403, "Summit's data is available only on this computer and your own devices.");
    return { remote };
  }

  async function readBody(req: IncomingMessage, limit: number): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > limit) throw new HttpError(413, "The request is too large.");
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  async function json(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
    if ((req.headers["content-type"] ?? "").split(";")[0].trim() !== "application/json") throw new HttpError(415, "Send JSON.");
    const text = await readBody(req, limit);
    try {
      const value: unknown = text ? JSON.parse(text) : {};
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      return value as Record<string, unknown>;
    } catch {
      throw new HttpError(400, "Invalid JSON request.");
    }
  }

  async function api(req: IncomingMessage, url: URL): Promise<{ status: number; body: unknown }> {
    const route = `${req.method} ${url.pathname.replace(/\/+$/, "")}`;
    const ok = (body: unknown, code = 200) => ({ status: code, body });
    const idMatch = /^(GET|PUT|DELETE) \/api\/(activities|plans)\/(.+)$/.exec(route);
    const range = () => {
      const from = url.searchParams.get("from") ?? undefined, to = url.searchParams.get("to") ?? undefined;
      if ((from && !isDate(from)) || (to && !isDate(to))) throw new HttpError(400, "Dates must be YYYY-MM-DD.");
      return [from, to] as const;
    };

    if (route === "GET /api/status") return ok(status());
    if (route === "GET /api/analysis/state") {
      let state = store.getAnalysis("state", "current");
      if (!state && store.counts().activities) {
        analyseAll();
        state = store.getAnalysis("state", "current");
      }
      return ok(state ? { ...state.data as object, computedAt: state.createdAt } : null);
    }
    if (route === "GET /api/analysis/summaries") return ok({ summaries: store.listReportSummaries() });
    if (route === "POST /api/analysis/run") {
      await json(req);
      return ok(analyseAll(true));
    }
    const reportMatch = /^GET \/api\/analysis\/activity\/(.+)$/.exec(route);
    if (reportMatch) {
      const id = decodeURIComponent(reportMatch[1]);
      let report = store.getAnalysis("activity", id);
      if (!report && store.getActivity(id)) {
        analyseAll();
        report = store.getAnalysis("activity", id);
      }
      return ok(report ? report.data : null);
    }
    if (route === "GET /api/data") return ok(personalData(...range()));
    if (idMatch?.[2] === "activities" && idMatch[1] === "GET") {
      const id = decodeURIComponent(idMatch[3]);
      const activity = store.listActivities().find((a) => a.id === id);
      if (!activity) throw new HttpError(404, "Activity not found.");
      const detail = store.getDetail(id);
      return ok({ activity, laps: detail?.laps ?? [], streams: detail?.streams ?? null, detailSource: detail ? "fit" : "none" });
    }
    if (route === "POST /api/garmin/sync") {
      const body = await json(req);
      if (body.mode !== "recent" && body.mode !== "full") throw new HttpError(400, "Choose a recent or full sync.");
      void garmin.start(body.mode, typeof body.since === "string" && body.since ? body.since : undefined);
      return ok(status(), 202);
    }
    if (route === "POST /api/garmin/cancel") {
      garmin.cancel();
      return ok(status(), 202);
    }
    if (route === "GET /api/strength") return ok({ workouts: store.listWorkouts() });
    if (route === "POST /api/hevy/sync") {
      await json(req);
      void hevy.start();
      return ok(status(), 202);
    }
    if (route === "POST /api/hevy/import") {
      if (!["text/csv", "text/plain"].includes((req.headers["content-type"] ?? "").split(";")[0].trim())) throw new HttpError(415, "Send the CSV export as text/csv.");
      return ok(hevy.importCsv(await readBody(req, 30 * 1024 * 1024)));
    }
    if (route === "GET /api/settings") return ok(athleteSettings(store));
    if (route === "PUT /api/settings") {
      const settings = validateSettings(await json(req), todayIn(garmin.timezone));
      // Keep the plan anchored where it started when only details (name, runs, target) change.
      const previous = athleteSettings(store).goal;
      if (settings.goal && previous && previous.distance === settings.goal.distance && previous.date === settings.goal.date && previous.planWeeks === settings.goal.planWeeks && previous.setOn) settings.goal.setOn = previous.setOn;
      store.setMeta("settings.athlete", settings);
      analyseAll(true);
      return ok(settings);
    }
    if (route === "GET /api/plans") return ok({ plans: store.listPlans() });
    if (route === "POST /api/plans") {
      const created = store.createPlan(validatePlan(await json(req)));
      analyseAll();
      return ok(created, 201);
    }
    if (idMatch?.[2] === "plans") {
      const id = Number(idMatch[3]);
      if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Invalid plan ID.");
      if (idMatch[1] === "DELETE") {
        if (!store.deletePlan(id)) throw new HttpError(404, "Planned workout not found.");
        analyseAll();
        return ok({ deleted: id });
      }
      if (idMatch[1] === "PUT") {
        const draft = validatePlan(await json(req));
        if (draft.activityId && !store.getActivity(draft.activityId)) throw new HttpError(400, "The linked activity does not exist.");
        // A coach session marked done/skipped stays the coach's; one moved or changed becomes the athlete's own, which the coach plans around.
        const existing = store.getPlan(id);
        if (existing?.origin === "coach") {
          draft.structure = existing.structure ?? null;
          if (existing.date === draft.date && existing.type === draft.type) draft.origin = "coach";
        }
        const updated = store.updatePlan(id, draft);
        analyseAll();
        if (!updated) throw new HttpError(404, "Planned workout not found.");
        return ok(updated);
      }
    }
    if (route === "GET /api/recommendations") return ok({ recommendations: store.listRecommendations() });
    if (route === "POST /api/recommendations") {
      const body = await json(req);
      const entries = Array.isArray(body.entries) ? body.entries.slice(0, 5) : [];
      for (const item of entries) {
        const entry = item as Record<string, unknown>;
        if (!isDate(entry.week) || typeof entry.area !== "string" || typeof entry.title !== "string") throw new HttpError(400, "Invalid recommendation entry.");
        store.logRecommendation({
          week: entry.week,
          area: entry.area.slice(0, 60),
          title: entry.title.slice(0, 200),
          metric: typeof entry.metric === "string" ? entry.metric.slice(0, 120) : null,
          baseline: typeof entry.baseline === "number" && Number.isFinite(entry.baseline) ? entry.baseline : null,
          direction: entry.direction === "up" || entry.direction === "down" ? entry.direction : null,
        });
      }
      return ok({ recommendations: store.listRecommendations() });
    }
    if (route === "GET /api/coach/history") return ok({ messages: store.listCoachMessages() });
    if (route === "GET /api/coach/memory") return ok({ memory: store.listMemory() });
    if (route === "POST /api/coach/feedback") {
      const body = await json(req);
      const status = body.status;
      if (typeof body.key !== "string" || !["open", "accepted", "rejected", "done"].includes(status as string)) throw new HttpError(400, "Feedback needs a recommendation key and a status.");
      const note = typeof body.note === "string" ? body.note.slice(0, 300) : null;
      if (!store.setRecommendationStatus(body.key, status as "open", note)) throw new HttpError(404, "Unknown recommendation.");
      return ok({ memory: store.listMemory() });
    }
    if (route === "GET /api/coaching") {
      const coaching = store.getAnalysis("coaching", "current");
      if (!coaching) {
        analyseAll();
        return ok(store.getAnalysis("coaching", "current")?.data ?? null);
      }
      return ok(coaching.data);
    }
    if (route === "GET /api/reports") {
      const rows = store.db.prepare("SELECT data FROM analyses WHERE kind = 'report' ORDER BY json_extract(data, '$.period.start') DESC LIMIT 60").all() as { data: string }[];
      return ok({ reports: rows.map((r) => JSON.parse(r.data)) });
    }
    if (route === "DELETE /api/coach/history") {
      store.clearCoachMessages();
      return ok({ messages: [] });
    }
    if (route === "POST /api/coach/ask") {
      const body = await json(req, 600 * 1024);
      const question = typeof body.question === "string" ? body.question.trim() : "";
      if (!question || question.length > 2000) throw new HttpError(400, "Ask a question of up to 2000 characters.");
      if (typeof body.fallback !== "string" || !body.fallback) {
        // Personal data: the server builds the evidence and the answer.
        const ctx = coachContext(store, todayIn(garmin.timezone), typeof body.activityId === "string" ? body.activityId : undefined);
        if (!ctx) throw new HttpError(409, "The analysis is not ready yet. Sync Garmin first.");
        return ok(await coach.askPersonal(question, ctx, typeof body.activityId === "string" ? body.activityId : undefined));
      }
      return ok(await coach.ask({ question, context: body.context ?? {}, fallback: body.fallback, evidence: body.evidence ?? null, persist: body.persist === true }));
    }
    if (route === "POST /api/coach/activity") {
      const body = await json(req, 600 * 1024);
      if (typeof body.activityId !== "string" || !body.context) throw new HttpError(400, "Missing activity evidence.");
      return ok((await coach.analyseActivity(body.activityId, body.context, body.persist === true)) ?? { notice: null });
    }
    if (route === "POST /api/backup") {
      await json(req);
      const folder = path.join(config.dataDir, "backups");
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const file = path.join(folder, `summit-${new Date().toISOString().replace(/[:.]/g, "-")}.db`);
      // VACUUM INTO writes a consistent, compacted copy even while the app is in use.
      store.db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
      return ok({ file: path.relative(config.root, file).replaceAll("\\", "/"), bytes: statSync(file).size });
    }
    throw new HttpError(404, "Unknown endpoint.");
  }

  // Compressed copies of built files, made once per file version.
  const staticCache = new Map<string, { mtime: number; bodies: Partial<Record<"br" | "gzip" | "identity", Buffer>> }>();
  function warmStatic() {
    const dir = path.join(dist, "assets");
    if (!existsSync(dir)) return;
    const files = [path.join(dist, "index.html"), ...readdirSync(dir).map((f) => path.join(dir, f))].filter((f) => COMPRESSIBLE.has(path.extname(f)));
    const next = () => {
      const file = files.shift();
      if (!file) return;
      try {
        const mtime = statSync(file).mtimeMs, raw = readFileSync(file);
        if (raw.length >= COMPRESS_MIN) staticCache.set(file, { mtime, bodies: { identity: raw, br: compress(raw, "br", "max"), gzip: compress(raw, "gzip", "max") } });
      } catch {
        /* A file that cannot be read is served uncompressed on request. */
      }
      setImmediate(next);
    };
    setImmediate(next);
  }
  function serveStatic(url: URL, req: IncomingMessage, res: ServerResponse): boolean {
    if (!existsSync(dist)) return false;
    let relative: string;
    try {
      relative = decodeURIComponent(url.pathname);
    } catch {
      return false;
    }
    let file = path.join(dist, relative);
    // Never serve anything outside the build output.
    if (!file.startsWith(dist + path.sep) && file !== dist) return false;
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (path.extname(relative)) return false;
      file = path.join(dist, "index.html"); // Client-side routes.
    }
    const mtime = statSync(file).mtimeMs;
    let entry = staticCache.get(file);
    if (!entry || entry.mtime !== mtime) staticCache.set(file, (entry = { mtime, bodies: { identity: readFileSync(file) } }));
    const raw = entry.bodies.identity!;
    const encoding = COMPRESSIBLE.has(path.extname(file)) && raw.length >= COMPRESS_MIN ? pickEncoding(req.headers["accept-encoding"]) : null;
    const body = encoding ? (entry.bodies[encoding] ??= compress(raw, encoding, "max")) : raw;
    res.writeHead(200, {
      "Content-Type": CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream",
      "Cache-Control": file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Vary": "Accept-Encoding",
      "Content-Length": body.length,
      ...(encoding ? { "Content-Encoding": encoding } : {}),
    });
    res.end(req.method === "HEAD" ? undefined : body);
    return true;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (code: number, body: unknown) => {
      const raw = Buffer.from(JSON.stringify(body));
      const encoding = raw.length >= COMPRESS_MIN ? pickEncoding(req.headers["accept-encoding"]) : null;
      const out = compress(raw, encoding);
      res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Vary": "Accept-Encoding", "Content-Length": out.length, ...(encoding ? { "Content-Encoding": encoding } : {}) });
      res.end(out);
    };
    try {
      const { remote } = guard(req);
      const route = `${req.method} ${url.pathname.replace(/\/+$/, "")}`;
      if (route === "GET /api/session") return send(200, { loginRequired: remote, authenticated: !remote || auth.authenticated(req) });
      if (route === "POST /api/login") {
        const body = await json(req);
        const result = auth.login(body.password, remote);
        if (!result.ok) return send(result.status, { error: result.status === 429 ? "Too many attempts. Wait 15 minutes." : "Wrong password." });
        res.setHeader("Set-Cookie", result.cookie);
        return send(200, { authenticated: true });
      }
      if (route === "POST /api/logout") {
        res.setHeader("Set-Cookie", auth.logoutCookie(remote));
        return send(200, { authenticated: false });
      }
      if (remote && url.pathname.startsWith("/api/") && !auth.authenticated(req)) return send(401, { error: "Log in to Summit." });
      if (url.pathname.startsWith("/api/")) {
        const result = await api(req, url);
        send(result.status, result.body);
      } else if ((req.method !== "GET" && req.method !== "HEAD") || !serveStatic(url, req, res)) send(404, { error: "Not found." });
    } catch (error) {
      if (error instanceof HttpError || error instanceof SyncRequestError) send(error.status, { error: error.message });
      else if (error instanceof HevyError) send(error.kind === "input" ? 400 : 502, { error: error.message });
      // Unexpected errors are reported without detail: messages may quote upstream data.
      else send(500, { error: "Summit hit an unexpected error handling this request." });
    }
  }

  function autoSync() {
    if (config.autoSyncHours <= 0) return;
    const stale = (last: string | null) => !last || Date.now() - Date.parse(last) > config.autoSyncHours * 3600 * 1000;
    const g = garmin.status();
    if (g.configured && g.state !== "syncing" && g.state !== "rate_limited" && g.state !== "auth_error" && stale(g.lastSuccess)) {
      try {
        void garmin.start(g.lastSuccess ? "recent" : "full");
      } catch {
        /* Another run started first. */
      }
    }
    const h = hevy.status();
    if (hevy.configured && h.state !== "syncing" && h.state !== "auth_error" && stale(h.lastSuccess)) {
      try {
        void hevy.start();
      } catch {
        /* Another run started first. */
      }
    }
  }

  return { store, garmin, hevy, coach, handle, autoSync, analyse, warmStatic, close: () => store.db.close() };
}
