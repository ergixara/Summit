/**
 * Fitness assessment: everything the history says about current running fitness,
 * with the confidence of each conclusion, what is missing, and when a benchmark
 * test is needed instead of a guess. It is the starting point of the coaching
 * programme and of the coach's evidence packs.
 */
import type { Activity, DailyMetric, StrengthWorkout } from "../data/types.ts";
import { formatDuration, formatPace, shiftDate } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import { consistentWeeks, enduranceReadiness, longestRun, monthlyDistance, powerEconomy, runsPerWeek, weeklyDistance, weeklyTotals } from "./definitions.ts";
import { criticalSpeed, currentVdot } from "./model.ts";
import type { Analysis } from "./performance.ts";
import type { Source } from "./performance.ts";
import { intensityDistribution, timeForVdot, vo2At, type ClassifiedRun } from "./running.ts";
import type { State } from "./state.ts";
import { avg, median, quantile, regression, round, sum, trendPer30Days, type Num } from "./stats.ts";

export type Certainty = "high" | "medium" | "low" | "none";
export interface AssessmentItem {
  key: string;
  label: string;
  value: string;
  numeric: Num;
  detail: string;
  source: Source;
  certainty: Certainty;
  /** Direction of the last 90 days, judged for this metric (good/bad), or null. */
  trend: { text: string; tone: "good" | "bad" | "neutral" } | null;
}
export interface RacePotential {
  distance: "5K" | "10K" | "Half marathon" | "Marathon";
  metres: number;
  /** Daniels equivalent of current VDOT: what current speed is worth with full distance-specific training. */
  equivalentSeconds: Num;
  /** Equivalent adjusted for current endurance (see METRICS.raceEquivalent). */
  realisticSeconds: Num;
  enduranceReadiness: number | null;
  /** A scenario, clearly labelled: equivalent at VDOT + 3. Not a prediction. */
  scenarioSeconds: Num;
  note: string;
}
export interface Gap {
  item: string;
  why: string;
  fix: string;
}
export interface Benchmark {
  test: string;
  why: string;
  protocol: string[];
  measures: string[];
}
export interface Assessment {
  asOf: string;
  level: { label: string; detail: string };
  groups: { title: string; items: AssessmentItem[] }[];
  zones: { reliable: boolean; source: string; detail: string; maxSeen: Num };
  vdot: { value: number; basis: string; date: string; certainty: Certainty } | null;
  threshold: { paceSeconds: number; efforts: number; certainty: Certainty } | null;
  endurance: { longest8w: number; weekly8w: number; half: number; marathon: number };
  potential: RacePotential[];
  strengths: string[];
  limiters: string[];
  gaps: Gap[];
  benchmark: Benchmark | null;
  /** Numbers the coaching engine needs, in one place. */
  numbers: {
    weekly4w: number; weekly12w: number; weekly8w: number; runsPerWeek4w: number; runsPerWeek12w: number; longest4w: Num; longest8w: number;
    consistency8w: Num; lowSharePct: Num; daysSinceLastRun: Num; easyPace: Num; easyHrCap: Num; preBreakWeekly: Num;
  };
}

const pace = (s: Num) => (s === null ? "—" : formatPace(s).replace(" /km", "/km"));
const EASY = ["easy", "steady", "long", "recovery"];
const HARD = ["tempo", "interval", "race"];

function trendOf(points: { date: string; value: Num }[], better: "higher" | "lower" | null, unit: (v: number) => string): AssessmentItem["trend"] {
  const t = trendPer30Days(points);
  if (!t || t.n < 5) return null;
  if (t.r2 < 0.1) return { text: `no clear trend (${t.n} points)`, tone: "neutral" };
  const up = t.change > 0;
  return { text: `${up ? "+" : ""}${unit(t.change)} per month`, tone: better === null ? "neutral" : (up === (better === "higher")) ? "good" : "bad" };
}
const item = (key: string, label: string, value: string, numeric: Num, detail: string, source: Source, certainty: Certainty, trend: AssessmentItem["trend"] = null): AssessmentItem => ({ key, label, value, numeric, detail, source, certainty, trend });
const certaintyFor = (n: number, medium: number, high: number): Certainty => (n >= high ? "high" : n >= medium ? "medium" : n > 0 ? "low" : "none");

export interface AssessmentInput {
  analysis: Analysis;
  activities: Activity[];
  metrics: DailyMetric[];
  state: State;
  strength: StrengthWorkout[];
  today: string;
}

export function assess({ analysis, activities, metrics, state, strength, today }: AssessmentInput): Assessment {
  const { runs, end, zones } = analysis;
  const asOf = today > end ? today : end;
  const all = runs.map((r) => r.run);
  const recent = (days: number, filter: (r: ClassifiedRun) => boolean = () => true) => runs.filter((r) => r.run.date > shiftDate(asOf, -days) && r.run.date <= asOf && filter(r));
  const lastRun = runs[runs.length - 1]?.run ?? null;
  const daysSinceLastRun = lastRun ? Math.round((Date.parse(asOf) - Date.parse(lastRun.date)) / 86400000) : null;

  // ── Volume and frequency ──
  const weekly4w = weeklyDistance(all, asOf, 28), weekly8w = weeklyDistance(all, asOf, 56), weekly12w = weeklyDistance(all, asOf, 84);
  const rpw4 = runsPerWeek(all, asOf, 28), rpw12 = runsPerWeek(all, asOf, 84);
  const longest4w = longestRun(all, asOf, 28), longest8w = longestRun(all, asOf, 56) ?? 0, longest12m = longestRun(all, asOf, 365);
  const cons = consistentWeeks(all, asOf, 8);
  const months = monthlyDistance(all, asOf, 12);
  const weeks = weeklyTotals(all, asOf, 27).filter((w) => !w.partial);
  // The best sustained level before any recent drop: highest 8-week average in the last 6 months.
  const rolling = weeks.map((_, i) => (i >= 7 ? avg(weeks.slice(i - 7, i + 1).map((w) => w.km)) : null));
  const peak8 = Math.max(0, ...rolling.filter((v): v is number => v !== null));
  const preBreakWeekly = peak8 > weekly4w * 1.4 ? round(peak8, 1) : null;

  // ── Pace ──
  const easyRuns = recent(56, (r) => EASY.includes(r.kind) && r.kind !== "long");
  const easyPace = (() => { const km = sum(easyRuns.map((r) => r.run.distanceKm ?? 0)); return km ? sum(easyRuns.map((r) => r.run.durationSeconds ?? 0)) / km : null; })();
  const hard = recent(90, (r) => HARD.includes(r.kind));
  const fastPace = median(hard.map((r) => r.run.avgPaceSecondsPerKm));
  const easyPaceSeries = runs.filter((r) => EASY.includes(r.kind) && r.run.date > shiftDate(asOf, -180)).map((r) => ({ date: r.run.date, value: r.run.avgPaceSecondsPerKm ?? null }));

  // ── Heart rate and zones ──
  const maxSeen = quantile(all.filter((a) => a.date > shiftDate(asOf, -365)).map((a) => a.maxHeartRate), 0.98);
  const zoneMax = zones?.maxHeartRate ?? null;
  const zonesReliable = !!zones && zones.source === "garmin" && (maxSeen === null || zoneMax === null || maxSeen <= zoneMax + 3);
  const zoneDetail = !zones ? "No heart-rate zones: Summit cannot give heart-rate targets." : zones.source === "estimated" ? `Estimated from your highest recorded heart rate (${zoneMax} bpm), not set on your watch.` : maxSeen !== null && zoneMax !== null && maxSeen > zoneMax + 3 ? `Your watch's max heart rate is ${zoneMax} bpm but runs reached ${Math.round(maxSeen)} bpm: zones are set too low.` : `Set on your watch (${zones.method?.toLowerCase().replace("_", " ") ?? "custom"}), max ${zoneMax} bpm${zones.lactateThresholdHeartRate ? `, lactate threshold ${zones.lactateThresholdHeartRate} bpm` : ""}. Your highest heart rates in the last year (${maxSeen === null ? "—" : Math.round(maxSeen)} bpm) are consistent with it.`;
  const easyHrCap = zones ? zones.floors[2] - 1 : null;
  const avgHr = avg(recent(56).map((r) => r.run.avgHeartRate)), easyHr = avg(easyRuns.map((r) => r.run.avgHeartRate));
  const split = intensityDistribution(recent(28));
  const vo2Now = vo2At(metrics, asOf), vo2Then = vo2At(metrics, shiftDate(asOf, -90));
  const vo2Series = metrics.filter((m) => m.date > shiftDate(asOf, -180) && isMeasured(m.vo2Max)).map((m) => ({ date: m.date, value: m.vo2Max }));
  const effSeries = runs.filter((r) => EASY.includes(r.kind) && r.run.date > shiftDate(asOf, -180)).map((r) => ({ date: r.run.date, value: r.efficiency }));
  const fitness = state.model?.effects.find((e) => e.key === "time");

  // ── Mechanics, at comparable speed ──
  const mech = (value: (a: Activity) => Num | undefined) => {
    const pts = recent(180).filter((r) => r.speedMps !== null && isMeasured(value(r.run))).map((r) => ({ x: r.speedMps!, y: value(r.run) as number, date: r.run.date }));
    if (pts.length < 8) return null;
    const fit = regression(pts);
    const now = avg(pts.filter((p) => p.date > shiftDate(asOf, -56)).map((p) => p.y));
    return { fit, now, n: pts.length, residuals: pts.map((p) => ({ date: p.date, value: fit ? p.y - (fit.intercept + fit.slope * p.x) : null })) };
  };
  const cad = mech((a) => a.cadenceSpm), stride = mech((a) => a.strideLengthM), gct = mech((a) => a.groundContactTimeMs), power = mech((a) => a.powerW), econ = mech((a) => powerEconomy(a));
  const mechItem = (key: string, label: string, m: ReturnType<typeof mech>, fmt: (v: number) => string, perKmh: string, better: "higher" | "lower" | null) =>
    m === null ? item(key, label, "not recorded", null, "Needs 8 or more runs with this measurement in 6 months.", "garmin", "none")
      : item(key, label, m.now === null ? "—" : fmt(m.now), m.now, m.fit ? `Changes ${m.fit.slope >= 0 ? "+" : ""}${(m.fit.slope / 3.6).toFixed(key === "stride" ? 3 : 1)} ${perKmh} per 1 km/h faster across ${m.n} runs (r² ${m.fit.r2.toFixed(2)}). Trend is at the same speed.` : "", key === "econ" ? "summit" : "garmin", certaintyFor(m.n, 8, 20), trendOf(m.residuals, better, (v) => fmt(Math.abs(v)).replace(/^/, v < 0 ? "−" : "")));

  // ── Fitness models ──
  const vdot = currentVdot(all, shiftDate(asOf, -120), asOf);
  const vdotOld = vdot ? Math.round((Date.parse(asOf) - Date.parse(vdot.date)) / 86400000) : null;
  const vdotCertainty: Certainty = !vdot ? "none" : vdotOld! <= 60 && /km|mile/.test(vdot.effort) && hard.length >= 2 ? "medium" : "low";
  const cs = criticalSpeed(all, shiftDate(asOf, -90), asOf);
  const csCertainty: Certainty = !cs ? "none" : cs.efforts.length >= 5 && cs.r2 >= 0.995 ? "medium" : "low";

  // ── Load and recovery ──
  const ls = analysis.loadState;
  const readiness = state.readiness;
  const nights = metrics.filter((m) => m.date > shiftDate(asOf, -28) && (isMeasured(m.hrv) || isMeasured(m.sleep.durationHours))).length;
  const hrvSeries = metrics.filter((m) => m.date > shiftDate(asOf, -90)).map((m) => ({ date: m.date, value: m.hrv ?? null }));
  const rhrSeries = metrics.filter((m) => m.date > shiftDate(asOf, -90)).map((m) => ({ date: m.date, value: m.restingHeartRate ?? null }));

  // ── Strength ──
  const garminStrength = activities.filter((a) => a.type === "strength");
  const strengthDates = [...strength.map((w) => w.date), ...garminStrength.map((a) => a.date)].sort();
  const lastStrength = strengthDates[strengthDates.length - 1] ?? null;
  const strength12w = strengthDates.filter((d) => d > shiftDate(asOf, -84)).length;

  // ── Endurance and potential ──
  const half = enduranceReadiness(longest8w, weekly8w, "half"), marathon = enduranceReadiness(longest8w, weekly8w, "marathon");
  const RACES: [RacePotential["distance"], number, number | null, number][] = [["5K", 5000, null, 0], ["10K", 10000, null, 0], ["Half marathon", 21097.5, half, 0.06], ["Marathon", 42195, marathon, 0.15]];
  const potential: RacePotential[] = RACES.map(([distance, metres, readinessShare, k]) => {
    const eq = vdot ? Math.round(timeForVdot(vdot.value, metres)) : null;
    const realistic = eq === null ? null : readinessShare === null ? eq : Math.round(eq * (1 + k * (1 - readinessShare)));
    return {
      distance, metres, equivalentSeconds: eq, realisticSeconds: realistic, enduranceReadiness: readinessShare, scenarioSeconds: vdot ? Math.round(timeForVdot(vdot.value + 3, metres)) : null,
      note: readinessShare === null ? "Speed-limited distance: the equivalent is realistic if the effort was near-maximal." : readinessShare >= 0.95 ? "Your recent long runs and weekly distance support this distance." : `Endurance readiness ${Math.round(readinessShare * 100)}%: current long runs and weekly distance do not yet support the full equivalent.`,
    };
  });

  // ── Strengths, limiters, gaps ──
  const strengths: string[] = [], limiters: string[] = [], gaps: Gap[] = [];
  if (rpw4 < 3) limiters.push(`Frequency: ${rpw4.toFixed(1)} runs a week in the last 4 weeks. Three or more is the base everything else builds on.`);
  if (preBreakWeekly) limiters.push(`Volume dropped: ${weekly4w.toFixed(1)} km/week now against ${preBreakWeekly.toFixed(0)} km/week at your best 8-week stretch this year.`);
  if (split && split.lowPct < 70) limiters.push(`Intensity: only ${split.lowPct}% of running time in zones 1–2 in the last 4 weeks (75–90% is the evidence-based range). Easy days are run too hard.`);
  if (longest8w < 12) limiters.push(`Endurance: longest run in 8 weeks is ${longest8w.toFixed(1)} km.`);
  if (state.drivers.some((d) => /sleep/i.test(d.label) && d.r > 0)) limiters.push("Recovery: your better runs follow longer sleep, and average sleep is below Garmin's sleep need.");
  if (fitness?.clear && fitness.bpm < 0) strengths.push(`Aerobic fitness is improving: ${Math.abs(fitness.bpm).toFixed(1)} bpm lower per month at the same pace, heat and hills.`);
  if (vdot && vdot.value >= 40) strengths.push(`Speed: VDOT ${vdot.value} from ${vdot.effort}.`);
  if (cons !== null && cons >= 75) strengths.push(`Consistency: ${cons}% of the last 8 weeks had 3 or more runs.`);
  if (longest12m && longest12m >= 15) strengths.push(`You have run ${longest12m.toFixed(1)} km in one go in the last year: the endurance base can be rebuilt quickly.`);
  if (weekly12w >= 25) strengths.push(`Volume: ${weekly12w.toFixed(0)} km/week averaged over 12 weeks.`);
  if (nights < 20) gaps.push({ item: "Overnight data", why: `HRV or sleep recorded on ${nights} of the last 28 nights. Readiness and recovery adaptation need it.`, fix: "Wear the watch overnight." });
  if (vdotCertainty !== "medium") gaps.push({ item: "A recent maximal effort", why: vdot ? `Your performance index comes from a training split (${vdot.effort}, ${vdot.date}); training splits understate race ability, so paces may be too slow.` : "No hard effort of a mile or more in 120 days: training paces cannot be set from performance.", fix: "Run the benchmark below." });
  if (csCertainty !== "medium") gaps.push({ item: "Threshold pace", why: cs ? `Fitted from ${cs.efforts.length} best efforts, not all maximal: treat it as a rough estimate.` : "Not enough best efforts at different distances to fit a threshold.", fix: "A 5 km time trial plus your next tempo runs will firm it up." });
  if (!zonesReliable) gaps.push({ item: "Heart-rate zones", why: zoneDetail, fix: "Set your max heart rate on the watch from a recent all-out effort, or use the benchmark below." });
  if (!all.some((a) => isMeasured(a.powerW))) gaps.push({ item: "Running power", why: "Not recorded on your runs.", fix: "Enable running power on the watch if supported." });
  if (!garminStrength.some((a) => a.exercises?.some((e) => e.maxWeightKg)) && !strength.length) gaps.push({ item: "Strength detail", why: "No weights recorded for strength sessions.", fix: "Log weights on the watch or import Hevy." });
  gaps.push({ item: "Respiration and lactate threshold per run", why: "Garmin's Personal API does not return them for your runs.", fix: "Not fixable from Summit; threshold is estimated from your efforts instead." });

  const benchmark: Benchmark | null = vdotCertainty === "medium" && csCertainty === "medium" ? null : {
    test: daysSinceLastRun !== null && daysSinceLastRun > 14 ? "5 km time trial, after 2–3 weeks of easy running" : "5 km time trial",
    why: "Sets training paces, threshold and race potential from a real effort instead of training splits, and checks your maximum heart rate.",
    protocol: ["Flat route or track, a day after an easy day or rest", "15 min easy + 4 × 20 s strides", "5 km at the fastest pace you can hold evenly: start controlled, finish hard", "10 min easy jog"],
    measures: ["Time → performance index (VDOT) and training paces", "Second half vs first half → pacing and endurance", "Peak heart rate → max heart rate check"],
  };

  // ── Level ──
  const v = vdot?.value ?? null;
  const level = v === null
    ? { label: "Not yet measurable", detail: "No hard effort recorded recently; the benchmark will place you." }
    : { label: v < 35 ? "Building runner" : v < 42 ? "Recreational runner" : v < 50 ? "Trained runner" : v < 58 ? "Well-trained runner" : "Competitive runner", detail: `VDOT ${v} (${vdot!.effort}). Daniels equivalents: 5K ${formatDuration(timeForVdot(v, 5000))}, 10K ${formatDuration(timeForVdot(v, 10000))}.` };

  const groups: Assessment["groups"] = [
    { title: "Volume and frequency", items: [
      item("weekly", "Weekly distance", `${weekly4w.toFixed(1)} km`, weekly4w, `Last 4 weeks. 12-week average ${weekly12w.toFixed(1)} km${preBreakWeekly ? `; your best 8-week stretch this year averaged ${preBreakWeekly.toFixed(0)} km` : ""}.`, "summit", "high", trendOf(weeks.map((w) => ({ date: w.start, value: w.km })).slice(-13), "higher", (x) => `${x.toFixed(1)} km`)),
      item("monthly", "Monthly distance", `${months[months.length - 2]?.km.toFixed(0) ?? "—"} km`, months[months.length - 2]?.km ?? null, `Last complete month (${months[months.length - 2]?.month}). Last 12 months: ${months.map((m) => m.km.toFixed(0)).join(" · ")} km.`, "summit", "high"),
      item("frequency", "Runs per week", rpw4.toFixed(1), rpw4, `Last 4 weeks; ${rpw12.toFixed(1)} over 12 weeks.`, "summit", "high"),
      item("consistency", "Consistent weeks", cons === null ? "—" : `${cons}%`, cons, "Share of the last 8 complete weeks with 3 or more runs.", "summit", cons === null ? "none" : "high"),
      item("longest", "Longest run", longest4w === null ? "none in 4 weeks" : `${longest4w.toFixed(1)} km`, longest4w, `8 weeks: ${longest8w.toFixed(1)} km. 12 months: ${longest12m?.toFixed(1) ?? "—"} km.`, "garmin", "high"),
      item("lastRun", "Last run", daysSinceLastRun === null ? "—" : daysSinceLastRun === 0 ? "today" : `${daysSinceLastRun} days ago`, daysSinceLastRun, lastRun ? `${lastRun.title}, ${lastRun.distanceKm?.toFixed(1) ?? "—"} km.` : "", "garmin", "high"),
    ] },
    { title: "Pace", items: [
      item("easyPace", "Easy-run pace", pace(easyPace), easyPace, `Distance-weighted, ${easyRuns.length} easy runs in 8 weeks. Pace alone mixes fitness with heat and hills.`, "garmin", certaintyFor(easyRuns.length, 3, 8), trendOf(easyPaceSeries, "lower", (x) => `${Math.abs(x).toFixed(0)} s/km`)),
      item("fastPace", "Faster running pace", pace(fastPace), fastPace, `Median of ${hard.length} tempo, interval and race runs in 90 days.`, "garmin", certaintyFor(hard.length, 2, 6)),
      item("threshold", "Threshold pace (estimate)", cs ? pace(cs.thresholdPace) : "not enough efforts", cs?.thresholdPace ?? null, cs ? `Critical speed from ${cs.efforts.length} best efforts in 90 days. D′ ${cs.dPrime} m.` : "Needs best efforts at three or more distances between 2 and 40 minutes.", "summit", csCertainty),
      item("vdot", "Performance index (VDOT)", vdot ? String(vdot.value) : "—", vdot?.value ?? null, vdot ? `From ${vdot.effort} on ${vdot.date} (${vdotOld} days ago).` : "No effort of a mile or longer in 120 days.", "summit", vdotCertainty),
    ] },
    { title: "Heart rate and aerobic fitness", items: [
      item("zones", "Heart-rate zones", zonesReliable ? "reliable" : zones ? "uncertain" : "missing", null, zoneDetail, zones?.source === "garmin" ? "garmin" : "summit", zonesReliable ? "high" : zones ? "low" : "none"),
      item("avgHr", "Average heart rate on runs", avgHr === null ? "—" : `${Math.round(avgHr)} bpm`, avgHr, `All runs in 8 weeks; easy runs ${easyHr === null ? "—" : `${Math.round(easyHr)} bpm`}${easyHrCap ? ` (zone 2 ends at ${easyHrCap} bpm)` : ""}. Highest recorded in a year: ${maxSeen === null ? "—" : Math.round(maxSeen)} bpm.`, "garmin", certaintyFor(recent(56).length, 3, 8)),
      item("intensity", "Easy share of running time", split ? `${split.lowPct}%` : "—", split?.lowPct ?? null, split ? `${split.lowPct}% zones 1–2, ${split.moderatePct}% zone 3, ${split.highPct}% zones 4–5 (last 4 weeks${split.method === "sessions" ? ", estimated from run types" : ""}).` : "No runs in 4 weeks.", split?.method === "zones" ? "garmin" : "summit", split ? "high" : "none"),
      item("hrAtPace", "Heart rate at the same pace", fitness ? `${fitness.bpm > 0 ? "+" : ""}${fitness.bpm.toFixed(1)} bpm/month` : "—", fitness?.bpm ?? null, fitness ? `${fitness.meaning} (${state.model!.runs} easy runs, model r² ${state.model!.r2}).` : "Needs 15 or more easy runs with heart rate.", "summit", fitness ? (fitness.clear ? "medium" : "low") : "none"),
      item("efficiency", "Metres per heartbeat (easy)", avg(easyRuns.map((r) => r.efficiency)) === null ? "—" : avg(easyRuns.map((r) => r.efficiency))!.toFixed(2), avg(easyRuns.map((r) => r.efficiency)), "Easy runs, 8 weeks. Read with heart rate at the same pace, which controls for heat and hills.", "summit", certaintyFor(easyRuns.length, 3, 8), trendOf(effSeries, "higher", (x) => x.toFixed(3))),
      item("vo2", "VO2 max (Garmin)", vo2Now === null ? "—" : vo2Now.toFixed(1), vo2Now, vo2Then !== null && vo2Now !== null ? `${vo2Now - vo2Then >= 0 ? "+" : ""}${(vo2Now - vo2Then).toFixed(1)} in 90 days. Garmin's estimate from pace and heart rate.` : "Garmin's estimate.", "garmin", vo2Now === null ? "none" : "medium", trendOf(vo2Series, "higher", (x) => x.toFixed(1))),
    ] },
    { title: "Running mechanics (judged at the same speed)", items: [
      mechItem("cadence", "Cadence", cad, (x) => `${Math.round(x)} spm`, "spm", null),
      mechItem("stride", "Stride length", stride, (x) => `${x.toFixed(2)} m`, "m", null),
      mechItem("gct", "Ground contact time", gct, (x) => `${Math.round(x)} ms`, "ms", "lower"),
      mechItem("power", "Running power", power, (x) => `${Math.round(x)} W`, "W", null),
      mechItem("econ", "Metres per kilojoule", econ, (x) => `${x.toFixed(0)} m/kJ`, "m/kJ", "higher"),
    ] },
    { title: "Load and recovery", items: [
      item("load", "Training load (7 vs 28 days)", ls.day?.ratio == null ? "—" : `${ls.day.ratio.toFixed(2)}×`, ls.day?.ratio ?? null, `Acute ${ls.day?.acute?.toFixed(0) ?? "—"} vs chronic ${ls.day?.chronic?.toFixed(0) ?? "—"} per day; ${ls.status} for you. Monotony ${ls.monotony ?? "—"}.`, "summit", ls.status === "unavailable" ? "none" : "medium"),
      item("readiness", "Readiness", readiness ? readiness.verdict : "—", null, readiness ? readiness.reasons.join(" ") : "No daily data.", "summit", readiness && readiness.verdict !== "unknown" ? "medium" : "none"),
      item("hrv", "Overnight HRV", readiness?.signals.find((s) => s.key === "hrv")?.value == null ? "—" : `${readiness!.signals.find((s) => s.key === "hrv")!.value} ms`, null, `60-day baseline ${readiness?.signals.find((s) => s.key === "hrv")?.baseline ?? "—"} ms; nights recorded in 28 days: ${nights}.`, "garmin", nights >= 20 ? "high" : nights >= 10 ? "medium" : "low", trendOf(hrvSeries, "higher", (x) => `${x.toFixed(1)} ms`)),
      item("rhr", "Resting heart rate", readiness?.signals.find((s) => s.key === "rhr")?.value == null ? "—" : `${readiness!.signals.find((s) => s.key === "rhr")!.value} bpm`, null, `Baseline ${readiness?.signals.find((s) => s.key === "rhr")?.baseline ?? "—"} bpm.`, "garmin", "medium", trendOf(rhrSeries, "lower", (x) => `${x.toFixed(1)} bpm`)),
      item("sleep", "Sleep", state.recovery.sleep28.avgHours === null ? "—" : `${state.recovery.sleep28.avgHours.toFixed(1)} h`, state.recovery.sleep28.avgHours, `Need ${state.recovery.sleep28.needHours?.toFixed(1) ?? "—"} h; ${state.recovery.sleep28.nightsUnder7} of ${state.recovery.sleep28.nights} nights under 7 h.`, "garmin", state.recovery.sleep28.nights >= 15 ? "high" : "low"),
    ] },
    { title: "Strength training", items: [
      item("strength", "Strength sessions", `${strength12w} in 12 weeks`, strength12w, lastStrength ? `Last session ${lastStrength}. ${strength.length ? "Hevy" : "Garmin"} records.` : "None recorded.", strength.length ? "hevy" : "garmin", "high"),
    ] },
  ];

  return {
    asOf, level, groups,
    zones: { reliable: zonesReliable, source: zones?.source ?? "none", detail: zoneDetail, maxSeen: maxSeen === null ? null : Math.round(maxSeen) },
    vdot: vdot ? { value: vdot.value, basis: vdot.effort, date: vdot.date, certainty: vdotCertainty } : null,
    threshold: cs ? { paceSeconds: cs.thresholdPace, efforts: cs.efforts.length, certainty: csCertainty } : null,
    endurance: { longest8w, weekly8w, half, marathon },
    potential, strengths, limiters, gaps, benchmark,
    numbers: { weekly4w, weekly12w, weekly8w, runsPerWeek4w: rpw4, runsPerWeek12w: rpw12, longest4w, longest8w, consistency8w: cons, lowSharePct: split?.lowPct ?? null, daysSinceLastRun, easyPace, easyHrCap, preBreakWeekly },
  };
}
