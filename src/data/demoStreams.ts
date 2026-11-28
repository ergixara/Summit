/**
 * Synthetic second-by-second recordings for demo activities, so the activity
 * page can be explored without a Garmin connection. They are generated from the
 * demo activity's own summary and are always labelled as demo data in the UI.
 */
import type { Activity, ActivityDetail, Lap, Streams } from "./types";

function generator(text: string) {
  let seed = 2166136261;
  for (let i = 0; i < text.length; i++) seed = Math.imul(seed ^ text.charCodeAt(i), 16777619);
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function demoDetail(activity: Activity): ActivityDetail {
  const duration = activity.durationSeconds ?? 0;
  const distance = (activity.distanceKm ?? 0) * 1000;
  if (activity.type !== "running" || duration < 300 || distance < 500)
    return { activity, laps: [], streams: null, detailSource: "none" };
  const random = generator(activity.id);
  const noise = (scale: number) => (random() - 0.5) * 2 * scale;
  const dynamics = activity.dynamics;
  const samples = Math.floor(duration);
  const base = distance / duration;
  const interval = activity.effectLabel === "VO2MAX" && !activity.title.includes("Race");
  const fade = (dynamics?.paceFadePct ?? 0) / 100;
  const drift = (dynamics?.hrDriftPct ?? 3) / 100;
  const heart = activity.avgHeartRate ?? 145;
  const cadence = activity.cadenceSpm ?? 168;
  const contact = activity.groundContactTimeMs ?? 250;
  const oscillation = activity.verticalOscillationCm ?? 8.5;
  const gain = activity.elevationGainMeters ?? 30;
  const streams: Required<Omit<Streams, "temp">> & { temp: number[] } = {
    t: [], d: [], v: [], hr: [], cad: [], alt: [], pw: [], gct: [], vo: [], sl: [], vr: [], temp: [], lat: [], lon: [],
  };
  // Raw speed shape first, then scaled so the total distance matches the summary.
  const shape: number[] = [];
  for (let i = 0; i < samples; i++) {
    const x = i / samples;
    let factor = 1 + fade * (0.5 - x) * 1.5;
    if (interval && x > 0.18 && x < 0.86) factor *= Math.floor((x - 0.18) / 0.045) % 2 === 0 ? 1.22 : 0.74;
    else if (interval) factor *= 0.86;
    if (x < 0.02) factor *= 0.85 + x * 7.5;
    shape.push(factor * (1 + noise(0.025)));
  }
  const scale = samples / shape.reduce((sum, value) => sum + value, 0);
  let travelled = 0, heartNow = heart - 35, altitude = 180;
  const hills = 2 + Math.floor(random() * 3), phase = random() * 6;
  const amplitude = gain / (hills * 2);
  for (let i = 0; i < samples; i++) {
    const x = i / samples;
    const speed = base * shape[i] * scale;
    travelled += speed;
    const target = heart * (1 + drift * (x - 0.5)) + (speed / base - 1) * 55;
    heartNow += (target - heartNow) * 0.02 + noise(0.25);
    const tired = Math.max(0, (x - 0.33) / 0.67);
    const steps = cadence * (1 + ((dynamics?.cadenceChangePct ?? 0) / 100) * (tired - 0.5)) + (speed / base - 1) * 14 + noise(1.2);
    const nextAltitude = 180 + amplitude * Math.sin(x * hills * 2 * Math.PI + phase) + noise(0.15);
    const angle = x * 2 * Math.PI;
    streams.t.push(i);
    streams.d.push(Number(travelled.toFixed(1)));
    streams.v.push(Number(speed.toFixed(3)));
    streams.hr.push(Math.round(heartNow));
    streams.cad.push(Number(steps.toFixed(1)));
    streams.alt.push(Number(nextAltitude.toFixed(1)));
    streams.pw.push(Math.round((activity.powerW ?? 250) * (speed / base) * (1 + (nextAltitude - altitude) * 0.6) + noise(6)));
    streams.gct.push(Number((contact * (1 + ((dynamics?.groundContactChangePct ?? 0) / 100) * (tired - 0.5)) - (speed / base - 1) * 40 + noise(3)).toFixed(1)));
    streams.vo.push(Number((oscillation * (1 + ((dynamics?.verticalOscillationChangePct ?? 0) / 100) * (tired - 0.5)) + noise(0.15)).toFixed(2)));
    streams.sl.push(Number(((speed * 60) / steps).toFixed(3)));
    streams.vr.push(Number(((streams.vo[i]! / (streams.sl[i]! * 100)) * 100).toFixed(2)));
    streams.temp.push(activity.avgTempC ?? 15);
    // A closed loop sized to the run, around an arbitrary demo coordinate.
    const radius = distance / (2 * Math.PI) / 111320;
    streams.lat.push(Number((45.4642 + radius * Math.sin(angle) * (1 + 0.25 * Math.sin(angle * 3))).toFixed(6)));
    streams.lon.push(Number((9.19 + (radius * Math.cos(angle) * (1 + 0.2 * Math.cos(angle * 2))) / Math.cos(0.793)).toFixed(6)));
    altitude = nextAltitude;
  }
  const laps: Lap[] = [];
  let start = 0;
  for (let i = 1; i <= samples; i++) {
    const end = i === samples;
    if (!end && streams.d[i]! - streams.d[start]! < 1000) continue;
    const last = end ? samples - 1 : i;
    const metres = streams.d[last]! - streams.d[start]!;
    if (metres < 150) break;
    const slice = (values: (number | null)[]) => values.slice(start, last + 1) as number[];
    const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
    const altitudes = slice(streams.alt);
    let ascent = 0, descent = 0;
    for (let k = 1; k < altitudes.length; k++) {
      const step = altitudes[k] - altitudes[k - 1];
      if (step > 0) ascent += step;
      else descent -= step;
    }
    laps.push({
      index: laps.length, startSeconds: start, durationSeconds: last - start, distanceM: Math.round(metres),
      avgHeartRate: Math.round(mean(slice(streams.hr))), maxHeartRate: Math.max(...slice(streams.hr)),
      avgSpeedMps: metres / (last - start), maxSpeedMps: Math.max(...slice(streams.v)),
      cadenceSpm: Number(mean(slice(streams.cad)).toFixed(1)), ascentM: Math.round(ascent * 0.35), descentM: Math.round(descent * 0.35),
      powerW: Math.round(mean(slice(streams.pw))), groundContactTimeMs: Math.round(mean(slice(streams.gct))),
      verticalOscillationCm: Number(mean(slice(streams.vo)).toFixed(2)), strideLengthM: Number(mean(slice(streams.sl)).toFixed(3)),
      intensity: "active", trigger: "distance",
    });
    start = i;
    if (end) break;
  }
  return { activity, laps, streams, detailSource: "demo" };
}
