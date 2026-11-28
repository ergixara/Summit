/**
 * Original activity files. Garmin serves the device's FIT file inside a ZIP;
 * Summit keeps the FIT on disk untouched and decodes it with Garmin's FIT SDK
 * into laps and per-record streams. Bump FIT_PARSER_VERSION to re-parse stored
 * files after improving this module (no download needed).
 */
import { inflateRawSync } from "node:zlib";
import { Decoder, Stream } from "@garmin/fitsdk";
import { summarizeStreams } from "../../src/analytics/streams.ts";
import type { Lap, Streams, StreamKey } from "../../src/data/types.ts";
import type { FitSession } from "./normalize.ts";

export const FIT_PARSER_VERSION = 1;
type Num = number | null;
type Mesg = Record<string, unknown>;

/** Extracts the first .fit entry of a ZIP archive (stored or deflated). Returns null if there is none. */
export function extractFit(archive: Uint8Array): Uint8Array | null {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  // A bare FIT file (".FIT" at byte 8) is accepted as-is.
  if (archive.length > 12 && String.fromCharCode(...archive.subarray(8, 12)) === ".FIT") return archive;
  let end = -1;
  for (let i = archive.length - 22; i >= Math.max(0, archive.length - 65558); i--)
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) return null;
  const entries = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  for (let n = 0; n < entries && offset + 46 <= archive.length; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) return null;
    const method = view.getUint16(offset + 10, true);
    const compressed = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(archive.subarray(offset + 46, offset + 46 + nameLength));
    if (name.toLowerCase().endsWith(".fit") && view.getUint32(local, true) === 0x04034b50) {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = archive.subarray(start, start + compressed);
      if (method === 0) return data;
      if (method === 8) return new Uint8Array(inflateRawSync(data));
      return null;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

const n = (value: unknown, scale = 1): Num => (typeof value === "number" && Number.isFinite(value) ? value * scale : null);
const positive = (value: unknown, scale = 1): Num => {
  const result = n(value, scale);
  return result !== null && result > 0 ? result : null;
};
const round = (value: Num, digits: number): Num => (value === null ? null : Number(value.toFixed(digits)));
const SEMICIRCLE = 180 / 2 ** 31;

export interface ParsedFit {
  sport: string | null;
  session: FitSession;
  laps: Lap[];
  streams: Streams;
}

/** Decodes a FIT activity file. Throws when the bytes are not a readable FIT file. */
export function parseFit(bytes: Uint8Array): ParsedFit {
  const decoder = new Decoder(Stream.fromByteArray(bytes));
  if (!decoder.isFIT()) throw new Error("Not a FIT file");
  const { messages } = decoder.read({ convertDateTimesToDates: true, mergeHeartRates: true, expandComponents: true });
  const all = messages as unknown as Record<string, Mesg[] | undefined>;
  const records = all.recordMesgs ?? [];
  const session: Mesg = all.sessionMesgs?.[0] ?? {};
  const sport = typeof session.sport === "string" ? session.sport : null;
  // FIT stores running cadence as strides (one foot) per minute; Garmin displays steps per minute.
  const stepFactor = sport === "running" || sport === "walking" || sport === "hiking" ? 2 : 1;
  const cadence = (whole: unknown, fraction: unknown): Num => {
    const value = positive(whole);
    return value === null ? null : (value + (n(fraction) ?? 0)) * stepFactor;
  };
  const time = (value: unknown): number | null => (value instanceof Date ? value.getTime() / 1000 : null);
  const start = time(session.startTime) ?? time(records[0]?.timestamp) ?? 0;

  const columns: Record<StreamKey, Num[]> = { d: [], v: [], hr: [], cad: [], alt: [], pw: [], gct: [], vo: [], sl: [], vr: [], temp: [], lat: [], lon: [] };
  const t: number[] = [];
  for (const record of records) {
    const at = time(record.timestamp);
    if (at === null) continue;
    t.push(Math.round(at - start));
    columns.d.push(round(n(record.distance), 1));
    columns.v.push(round(n(record.enhancedSpeed) ?? n(record.speed), 3));
    columns.hr.push(positive(record.heartRate));
    columns.cad.push(round(cadence(record.cadence, record.fractionalCadence), 1));
    columns.alt.push(round(n(record.enhancedAltitude) ?? n(record.altitude), 1));
    columns.pw.push(positive(record.power));
    columns.gct.push(round(positive(record.stanceTime), 1));
    columns.vo.push(round(positive(record.verticalOscillation, 0.1), 2));
    columns.sl.push(round(positive(record.stepLength, 0.001), 3));
    columns.vr.push(round(positive(record.verticalRatio), 2));
    columns.temp.push(n(record.temperature));
    columns.lat.push(round(n(record.positionLat, SEMICIRCLE), 6));
    columns.lon.push(round(n(record.positionLong, SEMICIRCLE), 6));
  }
  const streams: Streams = { t };
  for (const key of Object.keys(columns) as StreamKey[]) if (columns[key].some((value) => value !== null)) streams[key] = columns[key];

  const laps: Lap[] = (all.lapMesgs ?? []).map((lap, index) => ({
    index,
    startSeconds: Math.max(0, Math.round((time(lap.startTime) ?? start) - start)),
    durationSeconds: n(lap.totalTimerTime),
    distanceM: n(lap.totalDistance),
    avgHeartRate: positive(lap.avgHeartRate),
    maxHeartRate: positive(lap.maxHeartRate),
    avgSpeedMps: positive(lap.enhancedAvgSpeed) ?? positive(lap.avgSpeed),
    maxSpeedMps: positive(lap.enhancedMaxSpeed) ?? positive(lap.maxSpeed),
    cadenceSpm: round(cadence(lap.avgCadence, lap.avgFractionalCadence), 1),
    ascentM: n(lap.totalAscent),
    descentM: n(lap.totalDescent),
    powerW: positive(lap.avgPower),
    groundContactTimeMs: positive(lap.avgStanceTime),
    verticalOscillationCm: round(positive(lap.avgVerticalOscillation, 0.1), 2),
    strideLengthM: round(positive(lap.avgStepLength, 0.001), 3),
    intensity: typeof lap.intensity === "string" ? lap.intensity : null,
    trigger: typeof lap.lapTrigger === "string" ? lap.lapTrigger : null,
  }));

  // Heart-rate zone time: the session-level timeInZone message, else the session field.
  const zoneMesg = (all.timeInZoneMesgs ?? []).find((m) => m.referenceMesg === "session") ?? all.timeInZoneMesgs?.[0];
  const zoneTimes = (zoneMesg?.timeInHrZone ?? session.timeInHrZone) as unknown;
  let hrZoneSeconds: Num[] | null = null;
  if (Array.isArray(zoneTimes) && zoneTimes.length >= 5) {
    // Devices report zone 0 (below zone 1) first when six or more values are present.
    const values = zoneTimes.length >= 6 ? zoneTimes.slice(1, 6) : zoneTimes.slice(0, 5);
    hrZoneSeconds = values.map((value) => n(value));
    if (hrZoneSeconds.every((value) => value === null)) hrZoneSeconds = null;
  }
  return {
    sport,
    streams,
    laps,
    session: {
      aerobicEffect: n(session.totalTrainingEffect),
      anaerobicEffect: n(session.totalAnaerobicTrainingEffect),
      avgTempC: n(session.avgTemperature),
      hrZoneSeconds,
      strideLengthM: round(positive(session.avgStepLength, 0.001), 3),
      verticalRatio: positive(session.avgVerticalRatio),
      verticalOscillationCm: round(positive(session.avgVerticalOscillation, 0.1), 2),
      groundContactTimeMs: positive(session.avgStanceTime),
      groundContactBalanceLeft: positive(session.avgStanceTimeBalance),
      powerW: positive(session.avgPower),
      normalizedPowerW: positive(session.normalizedPower),
      cadenceSpm: round(cadence(session.avgCadence, session.avgFractionalCadence), 1),
      movingSeconds: positive(session.totalMovingTime),
      rpe: positive(session.workoutRpe, 0.1),
      dynamics: sport === "running" ? summarizeStreams(streams) : null,
    },
  };
}
