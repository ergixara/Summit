/**
 * Analysis of a single run from its recording. Every point is produced only
 * when the data behind it exists; when a recording is missing, the analysis says
 * so instead of guessing.
 */
import type { Activity, ActivityDetail, HeartRateZones, PlannedWorkout } from "../data/types.ts";
import { formatPace, shiftDate } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import type { Evidence } from "./performance.ts";
import { KIND_LABEL, type ClassifiedRun } from "./running.ts";
import { kilometreSplits, summarizeStreams, zoneSecondsFromStream, type RunDynamics, type Split } from "./streams.ts";
import { avg, round, sum, type Num } from "./stats.ts";

export interface Point {
  text: string;
  evidence: Evidence[];
}
export interface ActivityAnalysis {
  kind: string;
  wentWell: Point[];
  improve: Point[];
  intensity: Point | null;
  evolution: Point[];
  mechanics: Point[];
  lessons: string[];
  /** What could not be assessed, and why. */
  limits: string[];
  dynamics: RunDynamics | null;
  splits: Split[];
  zoneSeconds: number[] | null;
  similar: SimilarRun[];
}
export interface SimilarRun {
  id: string;
  date: string;
  title: string;
  distanceKm: number;
  pace: Num;
  heartRate: Num;
  efficiency: Num;
  cadence: Num;
}

/** Earlier runs of the same type within ±20% of the distance, in the previous 180 days, most recent first. */
export function similarRuns(target: ClassifiedRun, runs: ClassifiedRun[], limit = 6): ClassifiedRun[] {
  const distance = target.run.distanceKm ?? 0;
  return runs
    .filter((r) => r.run.id !== target.run.id && r.kind === target.kind && r.run.date <= target.run.date && r.run.date >= shiftDate(target.run.date, -180) && Math.abs((r.run.distanceKm ?? 0) - distance) <= distance * 0.2)
    .sort((a, b) => b.run.date.localeCompare(a.run.date))
    .slice(0, limit);
}

const pace = (seconds: Num) => (seconds === null ? "—" : formatPace(seconds).replace(" /km", "/km"));
const signed = (value: number, digits = 1) => `${value > 0 ? "+" : ""}${value.toFixed(digits)}%`;

export function analyseActivity(detail: ActivityDetail, runs: ClassifiedRun[], zones: HeartRateZones | null, plan: PlannedWorkout | null = null): ActivityAnalysis | null {
  const run = detail.activity;
  const classified = runs.find((r) => r.run.id === run.id);
  if (run.type !== "running" || !classified) return null;
  const dynamics = summarizeStreams(detail.streams) ?? run.dynamics ?? null;
  const splits = kilometreSplits(detail.streams);
  const zoneSeconds = run.hrZoneSeconds?.every(isMeasured) ? (run.hrZoneSeconds as number[]) : zoneSecondsFromStream(detail.streams, zones);
  const peers = similarRuns(classified, runs);
  const result: ActivityAnalysis = {
    kind: KIND_LABEL[classified.kind], wentWell: [], improve: [], intensity: null, evolution: [], mechanics: [], lessons: [], limits: [], dynamics, splits, zoneSeconds,
    similar: peers.map((p) => ({ id: p.run.id, date: p.run.date, title: p.run.title, distanceKm: p.run.distanceKm ?? 0, pace: p.run.avgPaceSecondsPerKm ?? null, heartRate: p.run.avgHeartRate, efficiency: p.efficiency, cadence: p.run.cadenceSpm ?? null })),
  };
  const fit = (label: string, value: string): Evidence => ({ label, value, source: "fit" });
  const steady = dynamics?.paceVariabilityPct != null && dynamics.paceVariabilityPct < 10;
  const intended = plan?.type ?? classified.kind;
  const easyIntent = ["easy", "recovery", "long"].includes(intended);

  if (!detail.streams) result.limits.push("No second-by-second recording is stored for this run, so pacing, heart-rate drift and form changes within the run could not be analysed.");
  else if (!dynamics) result.limits.push("The recording is too short to compare the start and end of the run.");

  // Pacing
  if (dynamics?.paceFadePct != null && splits.length >= 3) {
    const first = splits.slice(0, Math.ceil(splits.length / 3)), last = splits.slice(-Math.ceil(splits.length / 3));
    const evidence = [fit("Pace, first third vs last third", `${pace(avg(first.map((s) => s.paceSecondsPerKm)))} vs ${pace(avg(last.map((s) => s.paceSecondsPerKm)))}`), fit("Change in speed", signed(-dynamics.paceFadePct))];
    if (classified.kind !== "interval") {
      if (dynamics.paceFadePct >= 3) {
        result.improve.push({ text: `You slowed by ${dynamics.paceFadePct.toFixed(1)}% in the final third.`, evidence });
        result.lessons.push(easyIntent ? "Start the next run of this kind a few seconds per kilometre slower so the last third matches the first." : "Open the hard section slightly more conservatively so you can hold the pace to the end.");
      } else if (dynamics.paceFadePct <= -2) result.wentWell.push({ text: `You finished faster than you started (${Math.abs(dynamics.paceFadePct).toFixed(1)}% quicker in the final third).`, evidence });
      else result.wentWell.push({ text: "Pace was even from start to finish.", evidence });
    }
    result.evolution.push({ text: classified.kind === "interval" ? `Pace varied by ${dynamics.paceVariabilityPct?.toFixed(0) ?? "—"}% across the session, as expected for intervals.` : `Pace changed by ${signed(-dynamics.paceFadePct)} from the first to the last third.`, evidence });
  }
  // Heart rate
  if (dynamics?.hrDriftPct != null) {
    const evidence = [fit("Heart rate, second half vs first half", signed(dynamics.hrDriftPct)), ...(dynamics.decouplingPct != null ? [fit("Speed per heartbeat, second half vs first", signed(-dynamics.decouplingPct))] : [])];
    result.evolution.push({ text: `Heart rate ${dynamics.hrDriftPct >= 0 ? "rose" : "fell"} ${Math.abs(dynamics.hrDriftPct).toFixed(1)}% from the first half to the second.`, evidence });
    if (steady && dynamics.decouplingPct != null) {
      if (dynamics.decouplingPct > 5) {
        result.improve.push({ text: `Heart rate drifted: you got ${dynamics.decouplingPct.toFixed(1)}% less speed per heartbeat in the second half. Above about 5% suggests the effort or distance outran your current aerobic endurance, though heat and dehydration have the same effect${isMeasured(run.avgTempC) ? ` (it was ${run.avgTempC.toFixed(0)}°C)` : ""}.`, evidence });
        result.lessons.push("If this drift repeats on similar runs in cool conditions, hold this distance and ease the pace before extending it.");
      } else if (dynamics.decouplingPct < 3.5) result.wentWell.push({ text: `Pace and heart rate stayed coupled (only ${Math.max(0, dynamics.decouplingPct).toFixed(1)}% drift), a sign the effort was well within your aerobic endurance.`, evidence });
    }
  }
  // Intensity against intent
  const zoneTotal = zoneSeconds ? sum(zoneSeconds) : 0;
  if (zoneSeconds && zoneTotal > 300) {
    const share = (from: number, to: number) => Math.round((sum(zoneSeconds.slice(from, to)) / zoneTotal) * 100);
    const low = share(0, 2), moderate = share(2, 3), high = share(3, 5);
    const evidence: Evidence[] = [{ label: "Time in zones 1–2 / zone 3 / zones 4–5", value: `${low}% / ${moderate}% / ${high}%`, source: run.hrZoneSeconds ? "garmin" : "fit" }];
    const target = plan ? `the planned ${plan.name.toLowerCase()}` : `${KIND_LABEL[classified.kind].toLowerCase()} (classified by ${classified.basis})`;
    if (plan?.targetHrZone) evidence.push({ label: "Planned heart-rate zone", value: `Zone ${plan.targetHrZone}`, source: "summit" });
    if (easyIntent) {
      result.intensity = low >= 75 ? { text: `Intensity matched ${target}: ${low}% of the time was in zones 1–2.`, evidence } : { text: `This was harder than ${target} calls for: only ${low}% of the time was in zones 1–2, with ${moderate + high}% in zone 3 or above.`, evidence };
      if (low < 75) result.lessons.push("On easy days, let heart rate set the pace rather than the other way round.");
    } else if (intended === "tempo") result.intensity = high >= 30 ? { text: `Intensity matched ${target}: ${high}% of the time was in zones 4–5.`, evidence } : { text: `For ${target}, relatively little time (${high}%) was at threshold intensity or above.`, evidence };
    else if (intended === "interval" || intended === "race" || intended === "hill") result.intensity = { text: `${high}% of the time was in zones 4–5, with ${low}% easy (warm-up, recoveries and cool-down).`, evidence };
    else result.intensity = { text: `Time split: ${low}% easy, ${moderate}% moderate, ${high}% hard.`, evidence };
  } else result.limits.push(zones ? "No heart-rate zone time was recorded, so intensity could not be compared with the intended session." : "Heart-rate zones are not available, so intensity could not be compared with the intended session.");
  if (plan && isMeasured(plan.targetDistanceKm) && isMeasured(run.distanceKm)) {
    const off = ((run.distanceKm - plan.targetDistanceKm) / plan.targetDistanceKm) * 100;
    const evidence: Evidence[] = [{ label: "Planned vs completed distance", value: `${plan.targetDistanceKm.toFixed(1)} vs ${run.distanceKm.toFixed(1)} km`, source: "summit" }];
    (Math.abs(off) <= 10 ? result.wentWell : result.improve).push({ text: Math.abs(off) <= 10 ? "You covered the planned distance." : `You ran ${Math.abs(off).toFixed(0)}% ${off > 0 ? "further" : "less"} than planned.`, evidence });
  }
  // Against comparable runs
  if (peers.length >= 2) {
    const peerEfficiency = avg(peers.map((p) => p.efficiency)), peerPace = avg(peers.map((p) => p.run.avgPaceSecondsPerKm)), peerHr = avg(peers.map((p) => p.run.avgHeartRate));
    const evidence: Evidence[] = [
      { label: `Pace vs ${peers.length} similar runs`, value: `${pace(run.avgPaceSecondsPerKm ?? null)} vs ${pace(peerPace)}`, source: "garmin" },
      { label: "Heart rate vs similar runs", value: `${run.avgHeartRate ?? "—"} vs ${round(peerHr, 0) ?? "—"} bpm`, source: "garmin" },
    ];
    if (classified.efficiency !== null && peerEfficiency) {
      const change = ((classified.efficiency - peerEfficiency) / peerEfficiency) * 100;
      evidence.push({ label: "Distance per heartbeat vs similar runs", value: signed(change), source: "summit" });
      if (change >= 2) result.wentWell.push({ text: `More efficient than your recent comparable runs: ${change.toFixed(1)}% more distance per heartbeat.`, evidence });
      else if (change <= -2) result.improve.push({ text: `Less efficient than your recent comparable runs: ${Math.abs(change).toFixed(1)}% less distance per heartbeat. One run proves little; conditions, terrain and fatigue all move this.`, evidence });
      else result.evolution.push({ text: "Pace and heart rate were in line with your recent comparable runs.", evidence });
    }
  } else result.limits.push("Fewer than two comparable earlier runs (same type, similar distance, last six months), so no comparison was made.");
  // Mechanics
  if (dynamics) {
    const changes: [string, Num, number, boolean][] = [["Cadence", dynamics.cadenceChangePct, 1.5, false], ["Ground contact time", dynamics.groundContactChangePct, 2.5, true], ["Vertical oscillation", dynamics.verticalOscillationChangePct, 3, true], ["Stride length", dynamics.strideChangePct, 2, false]];
    const recordedChanges = changes.filter(([, value]) => value !== null);
    if (!recordedChanges.length) result.limits.push("The watch did not record running dynamics for this run, so form changes could not be assessed.");
    else if (classified.kind !== "interval") {
      const evidence = recordedChanges.map(([label, value]) => fit(`${label}, last third vs first third`, signed(value!)));
      const shifted = recordedChanges.filter(([, value, threshold, rising]) => (rising ? value! >= threshold : value! <= -threshold));
      if (shifted.length) {
        result.mechanics.push({ text: `Your form changed as the run went on: ${shifted.map(([label, value]) => `${label.toLowerCase()} ${signed(value!)}`).join(", ")}. This is a common fatigue pattern and describes this run only.`, evidence });
        result.lessons.push("In the last third of similar runs, check in on quick, light steps; short strides after easy runs help make that automatic.");
      } else result.mechanics.push({ text: "Running mechanics stayed stable from the first third to the last.", evidence });
    }
    const peerCadence = avg(peers.map((p) => p.run.cadenceSpm));
    if (peers.length >= 2 && isMeasured(run.cadenceSpm) && peerCadence) result.mechanics.push({ text: `Average cadence was ${run.cadenceSpm.toFixed(0)} spm against ${peerCadence.toFixed(0)} spm on comparable runs.`, evidence: [{ label: "Cadence vs similar runs", value: `${run.cadenceSpm.toFixed(0)} vs ${peerCadence.toFixed(0)} spm`, source: "garmin" }] });
  }
  if (!result.lessons.length && (result.wentWell.length || result.intensity)) result.lessons.push("Nothing in this run calls for a change: repeat the approach.");
  return result;
}

/** Compact evidence for the AI narrative: only computed facts, nothing raw. */
export function activityEvidence(activity: Activity, analysis: ActivityAnalysis, plan: PlannedWorkout | null) {
  return {
    run: {
      date: activity.date, title: activity.title, type: analysis.kind, distanceKm: activity.distanceKm, durationSeconds: activity.durationSeconds,
      avgPaceSecondsPerKm: activity.avgPaceSecondsPerKm, avgHeartRate: activity.avgHeartRate, maxHeartRate: activity.maxHeartRate, cadenceSpm: activity.cadenceSpm,
      elevationGainMeters: activity.elevationGainMeters, avgTempC: activity.avgTempC, garminAerobicEffect: activity.aerobicEffect, garminAnaerobicEffect: activity.anaerobicEffect,
      garminEffectLabel: activity.effectLabel, garminLoad: activity.trainingLoad,
    },
    planned: plan ? { name: plan.name, type: plan.type, targetDistanceKm: plan.targetDistanceKm, targetPaceSecondsPerKm: plan.targetPaceSecondsPerKm, targetHrZone: plan.targetHrZone, objective: plan.objective } : undefined,
    splits: analysis.splits.map((s) => ({ km: s.km, paceSecondsPerKm: Math.round(s.paceSecondsPerKm), heartRate: round(s.heartRate, 0), cadence: round(s.cadence, 0), elevationChangeM: round(s.elevationChangeM, 0) })),
    withinRun: analysis.dynamics ?? undefined,
    zoneSeconds: analysis.zoneSeconds ?? undefined,
    comparableRuns: analysis.similar.length ? analysis.similar : undefined,
    summitFindings: { wentWell: analysis.wentWell, improve: analysis.improve, intensity: analysis.intensity, evolution: analysis.evolution, mechanics: analysis.mechanics },
    notRecorded: analysis.limits,
  };
}
