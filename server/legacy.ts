/**
 * One-time import of the snapshot written by Summit's previous connector
 * (.summit/snapshot.json). It holds real Garmin history, so it is kept; records
 * are tagged "legacy-snapshot" and replaced by official API data as it arrives.
 */
import { existsSync, readFileSync } from "node:fs";
import type { Activity, DailyMetric } from "../src/data/types.ts";
import type { Store } from "./db.ts";

const TYPES = ["running", "strength", "cycling", "walking", "other"];
const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

export function importLegacySnapshot(store: Store, file: string): { activities: number; days: number } | null {
  if (store.getMeta("legacy.imported") || !existsSync(file)) return null;
  let snapshot: { activities?: unknown; metrics?: unknown };
  try {
    snapshot = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  let activities = 0, days = 0;
  store.transaction(() => {
    for (const item of Array.isArray(snapshot.activities) ? snapshot.activities : []) {
      const old = item as Partial<Activity>;
      if (typeof old.id !== "string" || !isDate(old.date) || !TYPES.includes(String(old.type))) continue;
      const id = `garmin:${old.id}`;
      if (store.getActivity(id)) continue;
      const onFoot = old.type === "running" || old.type === "walking";
      const pace = old.avgPaceSecondsPerKm ?? null;
      store.upsertActivity("garmin", old.id, {
        ...(old as Activity),
        id,
        // The previous connector divided Garmin's centimetre value by ten; restore it.
        verticalOscillationCm: typeof old.verticalOscillationCm === "number" ? Number((old.verticalOscillationCm * 10).toFixed(2)) : null,
        // It also reported a pace for stationary and very short recordings.
        avgPaceSecondsPerKm: onFoot && (old.distanceKm ?? 0) >= 0.1 ? pace : null,
        origin: "legacy-snapshot",
      });
      activities++;
    }
    for (const item of Array.isArray(snapshot.metrics) ? snapshot.metrics : []) {
      const old = item as Partial<DailyMetric>;
      if (!isDate(old.date) || store.getDay(old.date)) continue;
      // Daily load is recomputed from activities when data is read.
      const day = { ...old };
      delete day.trainingLoad;
      store.putDay(old.date, { ...day, origin: "legacy-snapshot" });
      days++;
    }
    store.setMeta("legacy.imported", { at: new Date().toISOString(), activities, days });
  });
  return { activities, days };
}
