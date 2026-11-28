/**
 * Within-activity analysis of second-by-second recordings. Pure and dependency
 * free: the server runs `summarizeStreams` once when a FIT file is parsed and
 * stores the result on the activity, so long-term views never load full streams.
 * All values here are Summit calculations from the watch recording.
 */
import type { HeartRateZones, Streams, StreamKey } from "../data/types.ts";

type Num = number | null;

export interface RunDynamics {
  /** Share of recorded time spent moving (speed above the moving threshold). */
  movingSeconds: number;
  /** Second-half average heart rate vs first half, percent. */
  hrDriftPct: Num;
  /** Friel aerobic decoupling: change in speed-per-heartbeat from first to second half, percent. Positive = efficiency fell. */
  decouplingPct: Num;
  /** Last third slower than first third by this percent (negative = finished faster). */
  paceFadePct: Num;
  /** Coefficient of variation of 30-second smoothed speed, percent. */
  paceVariabilityPct: Num;
  /** Last third vs first third, percent change. */
  cadenceChangePct: Num;
  groundContactChangePct: Num;
  verticalOscillationChangePct: Num;
  strideChangePct: Num;
}

const mean = (values: number[]): Num => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);
const pct = (after: Num, before: Num): Num => (after !== null && before !== null && before !== 0 ? Number((((after - before) / before) * 100).toFixed(2)) : null);

/** Indices of samples where the athlete was moving. Without a speed stream every sample counts. */
export function movingIndices(streams: Streams, minSpeed = 1.2): number[] {
  const indices: number[] = [];
  for (let i = 0; i < streams.t.length; i++) {
    const speed = streams.v?.[i];
    if (!streams.v || (speed != null && speed >= minSpeed)) indices.push(i);
  }
  return indices;
}

function segmentMean(values: Num[] | undefined, indices: number[]): Num {
  if (!values) return null;
  const recorded = indices.map((i) => values[i]).filter((v): v is number => v !== null && v !== undefined);
  // A segment mean needs enough samples to be meaningful.
  return recorded.length >= 30 ? mean(recorded) : null;
}

/** Summary of how pace, heart rate and mechanics changed across one recording. Null fields had too little data. */
export function summarizeStreams(streams: Streams | null): RunDynamics | null {
  if (!streams || streams.t.length < 300) return null;
  const moving = movingIndices(streams);
  if (moving.length < 300) return null;
  const half = Math.floor(moving.length / 2), third = Math.floor(moving.length / 3);
  const firstHalf = moving.slice(0, half), secondHalf = moving.slice(half);
  const firstThird = moving.slice(0, third), lastThird = moving.slice(-third);
  const speed1 = segmentMean(streams.v, firstHalf), speed2 = segmentMean(streams.v, secondHalf);
  const hr1 = segmentMean(streams.hr, firstHalf), hr2 = segmentMean(streams.hr, secondHalf);
  const efficiency1 = speed1 !== null && hr1 ? speed1 / hr1 : null;
  const efficiency2 = speed2 !== null && hr2 ? speed2 / hr2 : null;
  const startSpeed = segmentMean(streams.v, firstThird), endSpeed = segmentMean(streams.v, lastThird);
  let variability: Num = null;
  if (streams.v) {
    const smooth: number[] = [];
    for (let i = 0; i + 30 <= moving.length; i += 30) {
      const window = segmentMean(streams.v, moving.slice(i, i + 30));
      if (window !== null) smooth.push(window);
    }
    const average = mean(smooth);
    if (average && smooth.length >= 6) variability = Number(((Math.sqrt(smooth.reduce((sum, v) => sum + (v - average) ** 2, 0) / smooth.length) / average) * 100).toFixed(2));
  }
  const change = (key: StreamKey) => pct(segmentMean(streams[key], lastThird), segmentMean(streams[key], firstThird));
  return {
    movingSeconds: moving.length > 1 ? Math.round(((streams.t[streams.t.length - 1] - streams.t[0]) * moving.length) / streams.t.length) : 0,
    hrDriftPct: pct(hr2, hr1),
    decouplingPct: efficiency1 !== null && efficiency2 !== null ? Number((((efficiency1 - efficiency2) / efficiency1) * 100).toFixed(2)) : null,
    paceFadePct: startSpeed !== null && endSpeed !== null ? Number((((startSpeed - endSpeed) / startSpeed) * 100).toFixed(2)) : null,
    paceVariabilityPct: variability,
    cadenceChangePct: change("cad"),
    groundContactChangePct: change("gct"),
    verticalOscillationChangePct: change("vo"),
    strideChangePct: change("sl"),
  };
}

export interface Split {
  km: number;
  /** Seconds for this kilometre (partial final split is scaled to a full km pace in `paceSecondsPerKm`). */
  seconds: number;
  distanceM: number;
  paceSecondsPerKm: number;
  heartRate: Num;
  cadence: Num;
  elevationChangeM: Num;
  power: Num;
  groundContactMs: Num;
  strideM: Num;
}

/** Per-kilometre splits from the distance stream. A final partial split shorter than 200 m is dropped. */
export function kilometreSplits(streams: Streams | null): Split[] {
  if (!streams?.d) return [];
  const splits: Split[] = [];
  let startIndex = streams.d.findIndex((d) => d !== null);
  if (startIndex < 0) return [];
  let startDistance = streams.d[startIndex] as number;
  const push = (endIndex: number, distance: number) => {
    const indices: number[] = [];
    for (let i = startIndex; i <= endIndex; i++) indices.push(i);
    const seconds = streams.t[endIndex] - streams.t[startIndex];
    if (seconds <= 0 || distance <= 0) return;
    const values = (key: StreamKey) => indices.map((i) => streams[key]?.[i]).filter((v): v is number => v != null);
    const altitude = values("alt");
    splits.push({
      km: splits.length + 1,
      seconds,
      distanceM: Math.round(distance),
      paceSecondsPerKm: (seconds / distance) * 1000,
      heartRate: mean(values("hr")),
      cadence: mean(values("cad").filter((c) => c > 0)),
      elevationChangeM: altitude.length > 1 ? altitude[altitude.length - 1] - altitude[0] : null,
      power: mean(values("pw")),
      groundContactMs: mean(values("gct")),
      strideM: mean(values("sl")),
    });
  };
  for (let i = startIndex + 1; i < streams.d.length; i++) {
    const distance = streams.d[i];
    if (distance === null || distance === undefined) continue;
    if (distance - startDistance >= 1000) {
      push(i, distance - startDistance);
      startIndex = i;
      startDistance = distance;
    }
  }
  const last = streams.d.length - 1;
  const lastDistance = [...streams.d].reverse().find((d) => d !== null);
  if (lastDistance != null && lastDistance - startDistance >= 200) push(last, lastDistance - startDistance);
  return splits;
}

/** Seconds in each of the five heart-rate zones, from the stream and the athlete's zone floors. */
export function zoneSecondsFromStream(streams: Streams | null, zones: HeartRateZones | null): number[] | null {
  if (!streams?.hr || !zones) return null;
  const seconds = [0, 0, 0, 0, 0];
  let counted = 0;
  for (let i = 1; i < streams.t.length; i++) {
    const hr = streams.hr[i];
    const step = streams.t[i] - streams.t[i - 1];
    if (hr == null || step <= 0 || step > 30) continue;
    let zone = -1;
    for (let z = 0; z < 5; z++) if (hr >= zones.floors[z]) zone = z;
    if (zone >= 0) {
      seconds[zone] += step;
      counted += step;
    }
  }
  return counted ? seconds : null;
}

/** Evenly thins parallel arrays to at most `limit` points by averaging buckets, for charting. */
export function downsample(streams: Streams, limit = 400): Streams {
  const length = streams.t.length;
  if (length <= limit) return streams;
  const bucket = Math.ceil(length / limit);
  const result: Streams = { t: [] };
  const keys = (Object.keys(streams) as (keyof Streams)[]).filter((key) => key !== "t") as StreamKey[];
  for (const key of keys) result[key] = [];
  for (let start = 0; start < length; start += bucket) {
    const end = Math.min(length, start + bucket);
    result.t.push(streams.t[start]);
    for (const key of keys) {
      const source = streams[key]!;
      // Position is sampled, not averaged, so the route keeps its shape.
      if (key === "lat" || key === "lon" || key === "d") {
        result[key]!.push(source[start] ?? null);
        continue;
      }
      let sum = 0, count = 0;
      for (let i = start; i < end; i++) {
        const value = source[i];
        if (value != null) {
          sum += value;
          count++;
        }
      }
      result[key]!.push(count ? sum / count : null);
    }
  }
  return result;
}
