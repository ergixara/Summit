import { useMemo } from "react";
import { analyse, type Analysis } from "../analytics/performance.ts";
import { useSummitData } from "../data/useSummitData.ts";
import type { Activity } from "../data/types.ts";

// One analysis per loaded dataset, shared by every page that asks for it.
const cache = new WeakMap<Activity[], Analysis>();

/** Summit's full analysis of the loaded data, or null while loading or when there is nothing to analyse. */
export function useAnalysis() {
  const data = useSummitData();
  const { activities, metrics, hrZones, strength, loading, error } = data;
  const analysis = useMemo(() => {
    if (loading || error || (!activities.length && !metrics.length)) return null;
    let result = cache.get(activities);
    if (!result) {
      result = analyse({ activities, metrics, hrZones, strength });
      cache.set(activities, result);
    }
    return result;
  }, [activities, metrics, hrZones, strength, loading, error]);
  return { data, analysis };
}
