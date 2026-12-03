/**
 * Backend tests. Garmin and Hevy are replaced by in-process fakes that follow the
 * published API contracts (Garmin Personal API Swagger, Hevy public API docs);
 * no test contacts a real service or uses real credentials.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import { Encoder, Profile } from "@garmin/fitsdk";
import { compress, createSummit, pickEncoding, validatePlan } from "../server/app.ts";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { Auth, hashPassword, verifyPassword } from "../server/auth.ts";
import { readConfig } from "../server/config.ts";
import { openDatabase, SCHEMA_VERSION, Store } from "../server/db.ts";
import { GarminClient, GarminError, TOKEN_PATH } from "../server/garmin/client.ts";
import { extractFit, parseFit } from "../server/garmin/fit.ts";
import { dailyFromSleep, dailyFromSummary, dailyFromWeight, normalizeActivity, normalizeZones } from "../server/garmin/normalize.ts";
import { localToUtc, parseHevyTime, workoutsFromCsv } from "../server/hevy.ts";

const KEY = "test-personal-api-key";
const jwt = (expiresInSeconds: number) => `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expiresInSeconds })).toString("base64url")}.y`;

function fitFile(): Uint8Array {
  const start = new Date("2026-09-30T05:12:00Z");
  const end = new Date(start.getTime() + 600000);
  const encoder = new Encoder();
  encoder.onMesg(Profile.MesgNum.FILE_ID, { type: "activity", manufacturer: "garmin", product: 1, timeCreated: start, serialNumber: 1 });
  for (let i = 0; i < 600; i++)
    encoder.onMesg(Profile.MesgNum.RECORD, {
      timestamp: new Date(start.getTime() + i * 1000), distance: i * 3.2, enhancedSpeed: 3.2, heartRate: 140 + Math.floor(i / 60),
      cadence: 85, fractionalCadence: 0.5, enhancedAltitude: 120, verticalOscillation: 86, stanceTime: 250, stepLength: 1120,
      positionLat: Math.round(45.07 / (180 / 2 ** 31)), positionLong: Math.round(7.68 / (180 / 2 ** 31)),
    });
  encoder.onMesg(Profile.MesgNum.LAP, { messageIndex: 0, timestamp: end, startTime: start, totalElapsedTime: 600, totalTimerTime: 600, totalDistance: 1920, avgHeartRate: 145, enhancedAvgSpeed: 3.2, avgCadence: 85, lapTrigger: "distance" });
  encoder.onMesg(Profile.MesgNum.TIME_IN_ZONE, { timestamp: end, referenceMesg: "session", referenceIndex: 0, timeInHrZone: [5, 60, 300, 200, 35, 0, 0] });
  encoder.onMesg(Profile.MesgNum.SESSION, { messageIndex: 0, timestamp: end, startTime: start, sport: "running", totalElapsedTime: 600, totalTimerTime: 600, totalDistance: 1920, totalTrainingEffect: 2.6, avgStepLength: 1120, avgTemperature: 14, firstLapIndex: 0, numLaps: 1 });
  encoder.onMesg(Profile.MesgNum.ACTIVITY, { timestamp: end, numSessions: 1 });
  return encoder.close();
}

/** Minimal single-entry ZIP, stored or deflated, as Garmin's download endpoint returns. */
function zip(name: string, data: Uint8Array, deflate: boolean): Uint8Array {
  const body = deflate ? deflateRawSync(data) : Buffer.from(data);
  const file = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(deflate ? 8 : 0, 8);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(file.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(deflate ? 8 : 0, 10);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(file.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + file.length, 12);
  end.writeUInt32LE(30 + file.length + body.length, 16);
  return new Uint8Array(Buffer.concat([local, file, body, central, file, end]));
}

const run = (id: number, date: string, extra: Record<string, unknown> = {}) => ({
  activityId: id, activityName: "Morning Run", startTimeLocal: `${date} 07:12:00`, startTimeGMT: `${date} 05:12:00`,
  activityType: { typeKey: "running" }, distance: 10000, duration: 3000, movingDuration: 2980, elapsedDuration: 3100, averageSpeed: 3.3333,
  maxSpeed: 4.5, averageHR: 148, maxHR: 171, averageRunningCadenceInStepsPerMinute: 170, avgStrideLength: 117.5, avgGroundContactTime: 251,
  avgVerticalOscillation: 8.6, avgVerticalRatio: 7.4, avgPower: 305, elevationGain: 54, calories: 640, activityTrainingLoad: 132.4,
  aerobicTrainingEffect: 3.1, anaerobicTrainingEffect: 0, trainingEffectLabel: "AEROBIC_BASE", vO2MaxValue: 51,
  hrTimeInZone_1: 60, hrTimeInZone_2: 1500, hrTimeInZone_3: 1200, hrTimeInZone_4: 240, hrTimeInZone_5: 0,
  fastestSplit_1000: 265, fastestSplit_5000: 1450, hasPolyline: true, ...extra,
});

interface Fake {
  activities: Record<string, unknown>[];
  calls: string[];
  tokenRequests: number;
  /** Paths that answer with this status once. */
  failOnce: Map<string, number>;
  expireTokens: boolean;
  fetch: typeof fetch;
}
function fakeGarmin(): Fake {
  const fit = fitFile();
  const state: Fake = {
    activities: [run(101, "2026-09-28"), run(102, "2026-09-30"), { ...run(103, "2026-09-29"), activityType: { typeKey: "strength_training" }, distance: 0, averageSpeed: 0, summarizedExerciseSets: [{ category: "SQUAT", reps: 24, sets: 3, volume: 1440000, maxWeight: 60000 }] }],
    calls: [], tokenRequests: 0, failOnce: new Map(), expireTokens: false,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      const reply = (status: number, body: unknown, extra: Record<string, string> = {}) =>
        new Response(status === 204 ? null : body instanceof Uint8Array ? body : typeof body === "string" ? body : JSON.stringify(body), { status, headers: extra });
      if (url.pathname === TOKEN_PATH) {
        state.tokenRequests++;
        return headers.get("authorization") === `ApiKey ${KEY}` ? reply(200, jwt(86400)) : reply(401, "invalid key");
      }
      state.calls.push(url.pathname);
      if (!headers.get("authorization")?.startsWith("Bearer x.")) return reply(401, "no token");
      if (state.expireTokens) return reply(401, "token revoked");
      for (const [prefix, status] of state.failOnce)
        if (url.pathname.startsWith(prefix)) {
          state.failOnce.delete(prefix);
          return reply(status, "upstream said no — SECRET-BODY", status === 429 ? { "retry-after": "120" } : {});
        }
      if (url.pathname.endsWith("/userprofile/settings")) return reply(200, { timeZone: "Europe/Rome" });
      if (url.pathname.endsWith("/heartRateZones/v2")) return reply(200, [{ sport: "DEFAULT", trainingMethod: "HR_MAX", zone1Floor: 96, zone2Floor: 115, zone3Floor: 134, zone4Floor: 153, zone5Floor: 172, maxHeartRateUsed: 191, restingHeartRateUsed: 52 }]);
      if (url.pathname.endsWith("/search/activities")) {
        const start = Number(url.searchParams.get("start")), limit = Number(url.searchParams.get("limit")), from = url.searchParams.get("startDate") ?? "";
        return reply(200, state.activities.filter((a) => String(a.startTimeLocal).slice(0, 10) >= from).slice(start, start + limit));
      }
      const detail = /^\/activity-service\/activity\/(\d+)$/.exec(url.pathname);
      if (detail) return reply(200, { activityId: Number(detail[1]), summaryDTO: { averageTemperature: 14, directWorkoutRpe: 60 } });
      const download = /^\/download-service\/files\/activity\/(\d+)$/.exec(url.pathname);
      if (download) return download[1] === "103" ? reply(404, "") : reply(200, zip(`${download[1]}_ACTIVITY.fit`, fit, download[1] === "102"));
      if (url.pathname.endsWith("/v2/dailysummaries"))
        return reply(200, { data: [{ calendarDate: "2026-09-30", movement: { steps: { value: 12345 } }, calories: { burnedTotal: 2900, burnedActive: 800 }, heartRate: { restingValue: 51, minValue: 47, maxValue: 171 }, stress: { avgLevel: 28 }, bodyBattery: { maxValue: 88, minValue: 21, endOfDayValue: 34 }, respiration: { avgValue: 14 }, pulseOx: { avgValue: 96 } }] });
      if (url.pathname.endsWith("/dailySleepSummariesByDate"))
        return reply(200, [{ calendarDate: "2026-09-30", sleepTimeSeconds: 27000, deepSleepSeconds: 5400, lightSleepSeconds: 14400, remSleepSeconds: 7200, awakeSleepSeconds: 600, sleepScores: { overall: { value: 81 } } }, { calendarDate: "2026-09-29", sleepTimeSeconds: 0 }]);
      if (url.pathname.startsWith("/hrv-service/hrv/daily/")) return reply(200, { hrvSummaries: [{ calendarDate: "2026-09-30", lastNightAvg: 62, weeklyAvg: 58, status: "BALANCED", baseline: { balancedLow: 50, balancedUpper: 66 } }] });
      if (url.pathname.startsWith("/weight-service/weight/range/")) return reply(204, "");
      if (url.pathname.startsWith("/metrics-service/metrics/maxmet/")) return reply(404, "");
      return reply(404, "");
    },
  };
  return state;
}

function workspace(env: Record<string, string> = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), "summit-test-"));
  return readConfig({ SUMMIT_DATA_DIR: dataDir, SUMMIT_REQUEST_PAUSE_MS: "0", SUMMIT_AUTO_SYNC_HOURS: "0", SUMMIT_TIMEZONE: "Europe/Rome", ...env });
}

test("Garmin normalization converts units once and keeps missing values null", () => {
  const activity = normalizeActivity(run(7, "2026-09-30"));
  assert.equal(activity.id, "garmin:7");
  assert.equal(activity.date, "2026-09-30");
  assert.equal(activity.startTimeUtc, "2026-09-30T05:12:00Z");
  assert.equal(activity.distanceKm, 10);
  assert.equal(Math.round(activity.avgPaceSecondsPerKm!), 300);
  assert.equal(activity.verticalOscillationCm, 8.6, "list endpoint reports centimetres");
  assert.equal(activity.strideLengthM, 1.175);
  assert.deepEqual(activity.hrZoneSeconds, [60, 1500, 1200, 240, 0]);
  assert.deepEqual(activity.bestEfforts, { "1000": 265, "5000": 1450 });
  assert.equal(activity.anaerobicEffect, 0, "a recorded zero stays zero");
  assert.equal(activity.groundContactBalanceLeft, null, "an absent measurement is null, not zero");
  assert.equal(activity.avgTempC, null);
  const stationary = normalizeActivity(run(8, "2026-09-30", { distance: 10, duration: 20, averageSpeed: 0.5 }));
  assert.equal(stationary.avgPaceSecondsPerKm, null, "no pace for a 10 m recording");
  assert.throws(() => normalizeActivity({ activityName: "No ID" }));
  assert.throws(() => normalizeActivity({ activityId: 1 }), "a missing local start time must not fall back to UTC");
  assert.equal(dailyFromWeight({ summaryDate: "2026-09-30", latestWeight: { weight: 71300 } })?.data.weightKg, 71.3);
  assert.equal(dailyFromSleep({ calendarDate: "2026-09-29", sleepTimeSeconds: 0 }), null, "an unmeasured night is not a zero-hour night");
  assert.equal(dailyFromSummary({ calendarDate: "2026-09-30", stress: { avgLevel: -1 } })?.data.stressScore, null, "Garmin's -1 sentinel is absent");
  assert.deepEqual(normalizeZones([{ sport: "DEFAULT", zone1Floor: 96, zone2Floor: 115, zone3Floor: 134, zone4Floor: 153, zone5Floor: 172, maxHeartRateUsed: 191 }])?.floors, [96, 115, 134, 153, 172]);
});

test("FIT files are read from stored and deflated archives", () => {
  const fit = fitFile();
  for (const deflate of [false, true]) {
    const parsed = parseFit(extractFit(zip("1_ACTIVITY.fit", fit, deflate))!);
    assert.equal(parsed.streams.t.length, 600);
    assert.equal(parsed.streams.cad![10], 171, "strides per minute are doubled to steps per minute");
    assert.equal(parsed.streams.vo![10], 8.6, "millimetres become centimetres");
    assert.equal(parsed.streams.sl![10], 1.12);
    assert.equal(parsed.streams.pw, undefined, "streams the watch did not record are absent");
    assert.equal(parsed.laps.length, 1);
    assert.deepEqual(parsed.session.hrZoneSeconds, [60, 300, 200, 35, 0]);
  }
  assert.equal(extractFit(new Uint8Array([1, 2, 3])), null);
  assert.throws(() => parseFit(new Uint8Array(64)));
});

test("Garmin client exchanges the key for a token, caches it and never leaks secrets", async () => {
  const fake = fakeGarmin();
  const config = workspace();
  const tokenFile = path.join(config.dataDir, "garmin-token.json");
  const make = (apiKey = KEY) => new GarminClient({ apiKey, baseUrl: "https://garmin.test", tokenFile, pause: 0, fetch: fake.fetch });
  const client = make();
  await client.get("/userprofile-service/userprofile/settings");
  await client.get("/biometric-service/heartRateZones/v2");
  assert.equal(fake.tokenRequests, 1, "one token serves many requests");
  assert.equal(await client.get("/weight-service/weight/range/2026-09-01/2026-09-30"), null, "204 means no data");
  await make().get("/userprofile-service/userprofile/settings");
  assert.equal(fake.tokenRequests, 1, "the cached token survives a restart");
  writeFileSync(tokenFile, JSON.stringify({ ...JSON.parse(readFileSync(tokenFile, "utf8")), expiresAt: Date.now() + 10 * 60 * 1000 }));
  await make().get("/userprofile-service/userprofile/settings");
  assert.equal(fake.tokenRequests, 2, "a token within an hour of expiry is replaced");

  fake.failOnce.set("/userprofile-service", 429);
  const limited = await client.get("/userprofile-service/userprofile/settings").catch((error) => error);
  assert.ok(limited instanceof GarminError && limited.kind === "rate_limit" && limited.retryAfter === 120);
  assert.ok(!limited.message.includes("SECRET-BODY"), "upstream bodies never reach error messages");

  fake.expireTokens = true;
  const before = fake.tokenRequests;
  const revoked = await client.get("/userprofile-service/userprofile/settings").catch((error) => error);
  assert.ok(revoked instanceof GarminError && revoked.kind === "auth");
  assert.equal(fake.tokenRequests, before + 1, "a 401 triggers exactly one token refresh");
  fake.expireTokens = false;

  const wrong = await make("wrong-key").get("/userprofile-service/userprofile/settings").catch((error) => error);
  assert.ok(wrong instanceof GarminError && wrong.kind === "auth" && !wrong.message.includes("wrong-key"));
  const none = await make("").get("/x").catch((error) => error);
  assert.ok(none instanceof GarminError && none.kind === "not_configured");
});

test("sync imports history, deduplicates, keeps raw data and resumes after a rate limit", async () => {
  const fake = fakeGarmin();
  const config = workspace({ GARMIN_PERSONAL_API_KEY: KEY });
  // A legacy snapshot with the old connector's unit bug, overlapping one API activity.
  writeFileSync(path.join(config.dataDir, "snapshot.json"), JSON.stringify({
    activities: [
      { id: "101", date: "2026-09-28", type: "running", title: "Old copy", distanceKm: 10, durationSeconds: 3000, avgHeartRate: 148, maxHeartRate: 171, verticalOscillationCm: 0.86, calories: 640, trainingLoad: 130 },
      { id: "55", date: "2026-01-05", type: "running", title: "Only in snapshot", distanceKm: 0.01, durationSeconds: 30, avgPaceSecondsPerKm: 3000, avgHeartRate: null, maxHeartRate: null, verticalOscillationCm: 0.9, calories: 2, trainingLoad: 0 },
    ],
    metrics: [{ date: "2026-01-05", restingHeartRate: 55, hrv: null, steps: 4000, sleep: { durationHours: 7 }, bodyBattery: { max: 80 }, trainingLoad: 0 }],
    lastSync: "2026-10-03T09:00:00Z",
  }));
  const summit = createSummit(config, { downloadPause: 0, fetch: fake.fetch, now: () => new Date("2026-09-30T18:00:00Z") });
  assert.equal(summit.store.getActivity("garmin:55")?.verticalOscillationCm, 9, "legacy centimetres are restored");
  assert.equal(summit.store.getActivity("garmin:55")?.avgPaceSecondsPerKm, null);
  assert.equal(summit.store.counts().legacyActivities, 2);

  fake.failOnce.set("/download-service/files/activity/101", 429);
  await summit.garmin.start("full");
  let status = summit.garmin.status();
  assert.equal(status.state, "rate_limited");
  assert.ok(status.retryAfter && status.message.includes("saved"));
  assert.equal(summit.store.counts().activities, 4, "activities fetched before the limit are kept");
  assert.throws(() => summit.garmin.start("recent"), /slow down/);

  // After the cooldown the run resumes; nothing is duplicated.
  const later = createSummit(config, { downloadPause: 0, fetch: fake.fetch, now: () => new Date("2026-09-30T19:00:00Z") });
  summit.close();
  await later.garmin.start("full");
  status = later.garmin.status();
  assert.equal(status.state, "idle", status.message);
  assert.ok(status.lastSuccess);
  assert.ok(status.warnings.some((w) => w.includes("Daily VO2 max")), "an unavailable endpoint is a warning, not a failure");
  const counts = later.store.counts();
  assert.equal(counts.activities, 4);
  assert.equal(counts.legacyActivities, 1, "the API copy replaced the overlapping legacy record");
  assert.equal(counts.activitiesWithDetail, 3, "recordings are fetched for snapshot-only activities too");
  assert.deepEqual(readdirSync(config.fitDir).sort(), ["101.fit", "102.fit", "55.fit"], "original FIT files are kept on disk");

  const stored = later.store.listActivities().find((a) => a.id === "garmin:102")!;
  assert.equal(stored.origin, "garmin-api");
  assert.equal(stored.hasDetail, true);
  assert.equal(stored.avgTempC, 14, "filled from the FIT session");
  assert.equal(stored.verticalOscillationCm, 8.6, "an API measurement is never overwritten by the FIT value");
  assert.ok(stored.fitFields?.includes("aerobicEffect") === false && stored.aerobicEffect === 3.1);
  assert.equal(later.store.getDetail("garmin:102")?.streams.t.length, 600);
  assert.ok(stored.dynamics && stored.dynamics.hrDriftPct! > 0 && stored.fitFields?.includes("dynamics"), "within-run dynamics are computed from the recording");
  assert.equal(later.store.listActivities().find((a) => a.id === "garmin:103")?.exercises?.[0].maxWeightKg, 60);
  assert.ok(later.store.getRaw("garmin", "activity", "102"), "the raw payload is retained");

  const day = later.store.getDay("2026-09-30")!;
  assert.equal(day.steps, 12345);
  assert.equal(day.sleep?.score, 81);
  assert.equal(day.hrv, 62);
  assert.equal(day.hrvStatus, "BALANCED");
  assert.equal(later.store.getDay("2026-09-29")?.sleep, undefined, "no sleep record for an unmeasured night");
  assert.equal(later.garmin.timezone, "Europe/Rome");

  const callsBefore = fake.calls.length;
  await later.garmin.start("recent");
  assert.equal(later.store.counts().activities, 4, "a repeat sync adds no duplicates");
  assert.ok(!fake.calls.slice(callsBefore).some((call) => call.startsWith("/download-service")), "recordings are downloaded once");

  // An edit in Garmin Connect updates the same row and keeps FIT-derived detail.
  fake.activities[1] = run(102, "2026-09-30", { activityName: "Renamed tempo" });
  await later.garmin.start("recent");
  const renamed = later.store.listActivities().find((a) => a.id === "garmin:102")!;
  assert.equal(renamed.title, "Renamed tempo");
  assert.equal(renamed.avgTempC, 14, "FIT-derived values survive a renamed activity");
  assert.equal(later.store.counts().activities, 4);

  fake.expireTokens = true;
  await later.garmin.start("recent");
  assert.equal(later.garmin.status().state, "auth_error");
  assert.equal(later.store.counts().activities, 4, "a failed sync keeps saved data");
  later.close();
});

test("HTTP API is local-only, validates input and never returns credentials", async () => {
  const fake = fakeGarmin();
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise((resolve) => probe.close(resolve));
  const config = workspace({ GARMIN_PERSONAL_API_KEY: KEY, HEVY_API_KEY: "hevy-secret", ANTHROPIC_API_KEY: "", SUMMIT_PORT: String(port) });
  const summit = createSummit(config, { downloadPause: 0, fetch: fake.fetch });
  const server = createServer((req, res) => void summit.handle(req, res));
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(base + route, { method, headers: { ...(body !== undefined && typeof body !== "string" ? { "Content-Type": "application/json" } : {}), ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  try {
    await summit.garmin.start("full");
    const status = await call("GET", "/api/status");
    assert.equal(status.status, 200);
    const text = JSON.stringify(status.body) + JSON.stringify((await call("GET", "/api/data")).body);
    for (const secret of [KEY, "hevy-secret", "x."]) assert.ok(!text.includes(secret), "no credential or token in API responses");
    assert.equal(status.body.garmin.configured, true);
    assert.equal(status.body.coach.configured, false);

    assert.equal((await call("GET", "/api/status", undefined, { Origin: "https://evil.example" })).status, 403);
    assert.equal((await call("GET", "/api/status", undefined, { "Sec-Fetch-Site": "cross-site" })).status, 403);
    assert.equal((await call("POST", "/api/plans", "date=2026-10-01", { "Content-Type": "application/x-www-form-urlencoded" })).status, 415, "form posts are refused");

    const data = (await call("GET", "/api/data?from=2026-09-30&to=2026-09-30")).body;
    assert.equal(data.activities.length, 1);
    assert.equal(data.metrics[0].trainingLoad, 132.4, "daily load is the sum of that day's activity loads");
    assert.equal(data.metrics[0].vo2Max, 51, "falls back to the run's VO2 max estimate");
    assert.equal(data.metrics[0].weightKg, null);
    assert.equal(data.hrZones.maxHeartRate, 191);
    const detail = (await call("GET", "/api/activities/garmin%3A102")).body;
    assert.equal(detail.detailSource, "fit");
    assert.equal(detail.laps.length, 1);
    assert.equal((await call("GET", "/api/activities/garmin%3A999")).status, 404);

    const plan = { date: "2026-10-02", name: "Tempo 6 km", type: "tempo", targetDistanceKm: 8, targetPaceSecondsPerKm: 285 };
    const created = await call("POST", "/api/plans", plan);
    assert.equal(created.status, 201);
    assert.equal(created.body.status, "planned");
    assert.equal((await call("POST", "/api/plans", { ...plan, type: "sprint" })).status, 400);
    assert.equal((await call("POST", "/api/plans", { ...plan, targetDistanceKm: -1 })).status, 400);
    assert.equal((await call("PUT", `/api/plans/${created.body.id}`, { ...plan, status: "completed", activityId: "garmin:nope" })).status, 400, "a plan cannot link to a missing activity");
    const linked = await call("PUT", `/api/plans/${created.body.id}`, { ...plan, status: "completed", activityId: "garmin:102" });
    assert.equal(linked.body.activityId, "garmin:102");
    assert.equal((await call("DELETE", `/api/plans/${created.body.id}`)).status, 200);
    assert.equal((await call("GET", "/api/plans")).body.plans.filter((p: { origin: string }) => p.origin !== "coach").length, 0, "only the coaching programme's own sessions remain");
    assert.throws(() => validatePlan({ date: "2026-02-31x", name: "x", type: "easy" }));

    const csv = 'title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_index,set_type,weight_kg,reps,distance_km,duration_seconds,rpe\n"Legs, heavy","25 Sep 2026, 18:35","25 Sep 2026, 19:30","","Squat (Barbell)",,,0,normal,80,5,,,8\n"Legs, heavy","25 Sep 2026, 18:35","25 Sep 2026, 19:30","","Squat (Barbell)",,,1,normal,85,5,,,\n"Legs, heavy","25 Sep 2026, 18:35","25 Sep 2026, 19:30","","Plank",,,0,normal,,,,60,\n';
    const imported = await call("POST", "/api/hevy/import", csv, { "Content-Type": "text/csv" });
    assert.deepEqual(imported.body, { imported: 1, skipped: 0 });
    await call("POST", "/api/hevy/import", csv, { "Content-Type": "text/csv" });
    const strength = (await call("GET", "/api/strength")).body.workouts;
    assert.equal(strength.length, 1, "re-importing the same export adds nothing");
    assert.equal(strength[0].sets.length, 3);
    assert.equal(strength[0].date, "2026-09-25");
    assert.equal((await call("POST", "/api/hevy/import", "a,b\n1,2\n", { "Content-Type": "text/csv" })).status, 400);

    await call("POST", "/api/recommendations", { entries: [{ week: "2026-09-28", area: "endurance", title: "Extend the long run", metric: "longRunKm", baseline: 14, direction: "up" }] });
    await call("POST", "/api/recommendations", { entries: [{ week: "2026-09-28", area: "endurance", title: "Changed wording", metric: "longRunKm", baseline: 20, direction: "up" }] });
    const logged = (await call("GET", "/api/recommendations")).body.recommendations;
    assert.equal(logged.length, 1);
    assert.equal(logged[0].baseline, 14, "the first recommendation of a week is the record");

    const answer = await call("POST", "/api/coach/ask", { question: "Am I improving?", context: {}, fallback: "Rule-based answer.", persist: true });
    assert.deepEqual([answer.body.engine, answer.body.answer], ["rules", "Rule-based answer."]);
    assert.equal((await call("GET", "/api/coach/history")).body.messages.length, 2);

    // Athlete settings: validated, stored, used by the analysis, and a goal's plan start stays fixed.
    assert.deepEqual((await call("GET", "/api/settings")).body, { sex: null, goal: null });
    const today = new Date().toISOString().slice(0, 10);
    const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const goal = { distance: "10k", date: inDays(70), name: "City 10K", runsPerWeek: 4, planWeeks: null, targetSeconds: 2700 };
    for (const bad of [{ sex: "x", goal: null }, { sex: null, goal: { ...goal, date: inDays(3) } }, { sex: null, goal: { ...goal, distance: "ultra" } }, { sex: null, goal: { ...goal, runsPerWeek: 7 } }, { sex: null, goal: { ...goal, planWeeks: 30 } }, { sex: null, goal: { ...goal, targetSeconds: 60 } }])
      assert.equal((await call("PUT", "/api/settings", bad)).status, 400, JSON.stringify(bad));
    const saved = await call("PUT", "/api/settings", { sex: "female", goal });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.goal.setOn.length, 10, "the server records when the goal was set");
    const state = (await call("GET", "/api/analysis/state")).body;
    assert.equal(state.strain.sex, "female");
    assert.equal(state.strain.sexSource, "setting");
    const coaching = (await call("GET", "/api/coaching")).body;
    assert.equal(coaching.programme.race.goal.name, "City 10K");
    // Changing only the name keeps the anchor; changing the date resets it.
    const renamed = await call("PUT", "/api/settings", { sex: "female", goal: { ...goal, name: "Renamed", setOn: "2000-01-01" } });
    assert.equal(renamed.body.goal.setOn, saved.body.goal.setOn, "a client cannot move the anchor, and a rename keeps it");
    assert.ok(renamed.body.goal.setOn <= today);
    assert.deepEqual((await call("PUT", "/api/settings", { sex: null, goal: null })).body, { sex: null, goal: null });

    // Responses are compressed when the client accepts it, and decode to the same data.
    for (const encoding of ["br", "gzip"]) {
      const response = await fetch(base + "/api/data", { headers: { "Accept-Encoding": encoding } });
      assert.equal(response.headers.get("content-encoding"), encoding);
      assert.equal(response.headers.get("vary"), "Accept-Encoding");
      assert.ok(Array.isArray((await response.json()).activities));
    }
    const small = await fetch(base + "/api/session", { headers: { "Accept-Encoding": "br" } });
    assert.equal(small.headers.get("content-encoding"), null, "tiny responses are sent as they are");

    const backup = await call("POST", "/api/backup", {});
    assert.ok(backup.body.bytes > 0 && String(backup.body.file).endsWith(".db"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    summit.close();
  }
});

test("database migrations are versioned and newer databases are refused", () => {
  const config = workspace();
  const db = openDatabase(config.dbFile);
  assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, SCHEMA_VERSION);
  const store = new Store(db);
  store.upsertActivity("garmin", "1", { id: "garmin:1", date: "2026-01-01", type: "running", title: "a", distanceKm: 1, durationSeconds: 1, avgHeartRate: null, maxHeartRate: null, calories: null, trainingLoad: null });
  store.upsertActivity("garmin", "1", { id: "garmin:1", date: "2026-01-01", type: "running", title: "b", distanceKm: 1, durationSeconds: 1, avgHeartRate: null, maxHeartRate: null, calories: null, trainingLoad: null });
  assert.equal(store.listActivities().length, 1);
  assert.equal(store.listActivities()[0].title, "b");
  db.close();
  const reopened = openDatabase(config.dbFile);
  assert.equal(new Store(reopened).listActivities().length, 1, "data survives reopening");
  reopened.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  reopened.close();
  assert.throws(() => openDatabase(config.dbFile), /newer/);
});

test("Hevy CSV parsing handles quoting, units and local time", () => {
  assert.equal(parseHevyTime("5 Mar 2024, 6:05"), "2024-03-05T06:05");
  assert.equal(parseHevyTime("nonsense"), null);
  assert.equal(localToUtc("2026-07-01T18:35", "Europe/Rome"), "2026-07-01T16:35:00.000Z");
  assert.equal(localToUtc("2026-01-10T18:35", "Europe/Rome"), "2026-01-10T17:35:00.000Z");
  const workouts = workoutsFromCsv('title,start_time,exercise_title,set_index,weight_lbs,reps,distance_miles\n"Push ""A""","1 Feb 2026, 07:00",Bench Press,0,220.462,5,\n"Push ""A""","1 Feb 2026, 07:00",Treadmill,0,,,1\n', "Europe/Rome");
  assert.equal(workouts.length, 1);
  assert.equal(workouts[0].title, 'Push "A"');
  assert.equal(Math.round(workouts[0].sets[0].weightKg!), 100);
  assert.equal(Math.round(workouts[0].sets[1].distanceM!), 1609);
  assert.equal(workouts[0].sets[0].reps, 5);
  assert.equal(workouts[0].sets[1].reps, null, "blank cells are not zero");
});

test("the Garmin client keeps its default fetch when the option is passed as undefined", async () => {
  const config = workspace();
  const original = globalThis.fetch;
  let called = 0;
  globalThis.fetch = (async () => {
    called++;
    return new Response(jwt(86400), { status: 200 });
  }) as typeof fetch;
  try {
    const client = new GarminClient({ apiKey: KEY, baseUrl: "https://garmin.test", tokenFile: path.join(config.dataDir, "t.json"), pause: 0, fetch: undefined });
    assert.ok((await client.accessToken()).startsWith("x."));
    assert.equal(called, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test("other devices reach Summit only through an allowed host, with a password", async () => {
  const hash = hashPassword("correct horse battery");
  assert.ok(verifyPassword("correct horse battery", hash) && !verifyPassword("wrong", hash));
  assert.throws(() => new Auth({ allowedHosts: ["laptop.tail1.ts.net"], passwordHash: "", dataDir: mkdtempSync(path.join(tmpdir(), "summit-auth-")) }), /password/, "no remote access without a password");

  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise((resolve) => probe.close(resolve));
  const start = async (env: Record<string, string>) => {
    const summit = createSummit(workspace({ SUMMIT_PORT: String(port), ...env }), { analyseOnStart: false });
    const server = createServer((req, res) => void summit.handle(req, res));
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    // node:http, because fetch does not let a caller set the Host header.
    const call = (method: string, route: string, headers: Record<string, string> = {}, body?: unknown) =>
      new Promise<{ status: number; cookie: string | null; body: unknown }>((resolve, reject) => {
        const data = body ? JSON.stringify(body) : undefined;
        const req = request({ host: "127.0.0.1", port, path: route, method, agent: false, headers: { Host: `127.0.0.1:${port}`, ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
          let text = "";
          res.on("data", (c) => (text += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, cookie: (res.headers["set-cookie"] ?? [])[0] ?? null, body: text.startsWith("{") ? JSON.parse(text) : text }));
        });
        req.on("error", reject);
        req.end(data);
      });
    return { call, close: async () => { await new Promise((r) => server.close(r)); summit.close(); } };
  };
  const TS = "laptop.tail1.ts.net";
  const local = { Host: `localhost:${port}` };

  // Remote access not set up: proxied or foreign-host requests are refused.
  const off = await start({});
  try {
    assert.equal((await off.call("GET", "/api/status", local)).status, 200);
    assert.equal((await off.call("GET", "/api/status", { Host: TS })).status, 403);
    assert.equal((await off.call("GET", "/api/status", { ...local, "X-Forwarded-For": "100.64.0.2" })).status, 403);
  } finally {
    await off.close();
  }

  const on = await start({ SUMMIT_ALLOWED_HOSTS: TS, SUMMIT_PASSWORD_HASH: hash });
  try {
    assert.equal((await on.call("GET", "/api/status", local)).status, 200, "this computer needs no login");
    assert.equal((await on.call("GET", "/api/status", { Host: TS })).status, 401);
    assert.deepEqual((await on.call("GET", "/api/session", { Host: TS })).body, { loginRequired: true, authenticated: false });
    // Whatever Host the proxy sends, a forwarded request needs a login.
    assert.equal((await on.call("GET", "/api/data", { Host: `127.0.0.1:${port}` })).status, 401, "127.0.0.1 is the proxy target");
    assert.equal((await on.call("GET", "/api/data", { ...local, "Tailscale-User-Login": "me@example.com" })).status, 401);
    assert.equal((await on.call("GET", "/api/status", { Host: TS, Origin: "https://evil.example" })).status, 403);
    // Opening the app from a link in another app is a cross-site navigation: the page loads, the API stays closed.
    const nav = { Host: TS, "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate" };
    assert.notEqual((await on.call("GET", "/", nav)).status, 403, "opening the app from a link elsewhere works");
    assert.equal((await on.call("GET", "/api/status", nav)).status, 403, "but never the API");
    assert.equal((await on.call("POST", "/api/login", { Host: TS }, { password: "wrong" })).status, 401);
    const ok = await on.call("POST", "/api/login", { Host: TS, Origin: `https://${TS}` }, { password: "correct horse battery" });
    assert.equal(ok.status, 200);
    assert.match(ok.cookie ?? "", /HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
    const cookie = ok.cookie!.split(";")[0];
    assert.equal((await on.call("GET", "/api/status", { Host: TS, Cookie: cookie })).status, 200);
    assert.equal((await on.call("GET", "/api/status", { Host: `127.0.0.1:${port}`, "X-Forwarded-Host": TS, Cookie: cookie })).status, 200);
    assert.equal((await on.call("GET", "/api/status", { Host: TS, Cookie: cookie.replace(/.$/, "0") })).status, 401, "a tampered cookie is rejected");
    for (let i = 0; i < 10; i++) await on.call("POST", "/api/login", { Host: TS }, { password: "nope" });
    assert.equal((await on.call("POST", "/api/login", { Host: TS }, { password: "correct horse battery" })).status, 429, "guessing is rate limited");
  } finally {
    await on.close();
  }
});

test("compression picks the best accepted encoding and round-trips", () => {
  assert.equal(pickEncoding("gzip, deflate, br, zstd"), "br");
  assert.equal(pickEncoding("gzip, deflate"), "gzip");
  assert.equal(pickEncoding("br;q=0, gzip"), "gzip", "an encoding refused with q=0 is not used");
  assert.equal(pickEncoding(undefined), null);
  assert.equal(pickEncoding("identity"), null);
  const body = Buffer.from(JSON.stringify({ rows: Array.from({ length: 500 }, (_, i) => ({ i, text: "Summit" })) }));
  const br = compress(body, "br"), gz = compress(body, "gzip", "max");
  assert.ok(br.length < body.length / 5 && gz.length < body.length / 4);
  assert.deepEqual(brotliDecompressSync(br), body);
  assert.deepEqual(gunzipSync(gz), body);
  assert.equal(compress(body, null), body);
});
