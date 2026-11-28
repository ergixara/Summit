/**
 * Insight tracking and automated reports. Every analysis run produces candidate
 * insights with a value; they are compared with the insights kept from earlier
 * runs and labelled new, continuing, improving, worsening, resolved or
 * inconclusive. Reports (daily, weekly, monthly, block) list what changed, not
 * the same statistics again. Pure functions; the server keeps the history.
 */
import type { Activity, DailyMetric } from "../data/types.ts";
import { shiftDate, weekStart } from "../lib/dates.ts";
import { isMeasured } from "../lib/measurements.ts";
import type { Assessment } from "./assessment.ts";
import { isRun, longestRun, weeklyDistance } from "./definitions.ts";
import type { Analysis } from "./performance.ts";
import type { Programme } from "./programme.ts";
import { intensityDistribution, recordTimeline, EFFORTS } from "./running.ts";
import type { State } from "./state.ts";
import { avg, round, sum, type Confidence, type Num } from "./stats.ts";

export type InsightStatus = "new" | "continuing" | "improving" | "worsening" | "resolved" | "inconclusive";
export interface Candidate {
  key: string;
  area: "volume" | "intensity" | "endurance" | "aerobic" | "speed" | "mechanics" | "recovery" | "load" | "strength" | "data";
  title: string;
  detail: string;
  tone: "good" | "bad" | "neutral";
  value: Num;
  unit: string;
  better: "higher" | "lower" | null;
  /** Change smaller than this is "no change". */
  tolerance: number;
  confidence: Confidence;
}
export interface TrackedInsight extends Candidate {
  status: InsightStatus;
  firstSeen: string;
  lastSeen: string;
  /** Value at the last evaluation on an earlier date. */
  previousValue: Num;
  resolvedOn: string | null;
  history: { date: string; value: Num; status: InsightStatus }[];
}

const mean = (xs: (number | null | undefined)[]) => avg(xs);

/** Candidate insights from the current analysis, each tied to a number that can be tracked. */
export function candidateInsights(analysis: Analysis, state: State, a: Assessment, metrics: DailyMetric[], activities: Activity[], today: string): Candidate[] {
  const n = a.numbers;
  const out: Candidate[] = [];
  const add = (c: Candidate) => out.push(c);
  if (n.runsPerWeek4w < 3) add({ key: "frequency", area: "volume", title: "Running frequency below 3 a week", detail: `${n.runsPerWeek4w.toFixed(1)} runs a week over 4 weeks.`, tone: "bad", value: n.runsPerWeek4w, unit: "runs/week", better: "higher", tolerance: 0.3, confidence: "high" });
  else add({ key: "frequency", area: "volume", title: "Running 3+ times a week", detail: `${n.runsPerWeek4w.toFixed(1)} runs a week over 4 weeks.`, tone: "good", value: n.runsPerWeek4w, unit: "runs/week", better: "higher", tolerance: 0.3, confidence: "high" });
  if (n.preBreakWeekly) add({ key: "volume-drop", area: "volume", title: "Weekly distance below your earlier level", detail: `${n.weekly4w.toFixed(1)} km/week vs ${n.preBreakWeekly.toFixed(0)} km at your best 8 weeks this year.`, tone: "bad", value: n.weekly4w, unit: "km/week", better: "higher", tolerance: 1.5, confidence: "high" });
  if (n.lowSharePct !== null) add(n.lowSharePct < 70
    ? { key: "intensity", area: "intensity", title: "Easy days run too hard", detail: `${n.lowSharePct}% of running time in zones 1–2 (target 75–90%).`, tone: "bad", value: n.lowSharePct, unit: "%", better: "higher", tolerance: 5, confidence: "high" }
    : { key: "intensity", area: "intensity", title: "Intensity balance on target", detail: `${n.lowSharePct}% of running time easy.`, tone: "good", value: n.lowSharePct, unit: "%", better: "higher", tolerance: 5, confidence: "high" });
  if (n.longest8w < 12) add({ key: "long-run", area: "endurance", title: "Long run short", detail: `Longest run in 8 weeks: ${n.longest8w.toFixed(1)} km.`, tone: "bad", value: n.longest8w, unit: "km", better: "higher", tolerance: 1, confidence: "high" });
  const time = state.model?.effects.find((e) => e.key === "time");
  if (time) add({ key: "aerobic-trend", area: "aerobic", title: time.clear ? (time.bpm < 0 ? "Aerobic fitness improving" : "Aerobic fitness slipping") : "No clear change in aerobic fitness", detail: time.meaning, tone: time.clear ? (time.bpm < 0 ? "good" : "bad") : "neutral", value: time.bpm, unit: "bpm/month at same pace", better: "lower", tolerance: 0.3, confidence: time.clear ? "medium" : "low" });
  const heat = state.model?.effects.find((e) => e.key === "temperature");
  if (heat?.clear) add({ key: "heat", area: "aerobic", title: "Heat raises your heart rate", detail: heat.meaning, tone: "neutral", value: heat.bpm, unit: "bpm per 5 °C", better: null, tolerance: 0.5, confidence: "medium" });
  for (const d of state.drivers.slice(0, 3)) add({ key: `driver:${d.label}`, area: "recovery", title: d.label, detail: `${d.meaning} (r ${d.r.toFixed(2)}, ${d.n} runs; correlation, not proof).`, tone: "neutral", value: d.r, unit: "r", better: null, tolerance: 0.08, confidence: d.n >= 30 ? "medium" : "low" });
  const vo2 = a.groups.flatMap((g) => g.items).find((i) => i.key === "vo2");
  if (vo2?.numeric != null && /in 90 days/.test(vo2.detail)) {
    const change = Number(vo2.detail.match(/^([+-]?\d+(\.\d+)?)/)?.[1] ?? 0);
    if (Math.abs(change) >= 1) add({ key: "vo2", area: "aerobic", title: change > 0 ? "VO2 max rising" : "VO2 max falling", detail: `Garmin VO2 max ${vo2.numeric.toFixed(1)}, ${change > 0 ? "+" : ""}${change.toFixed(1)} in 90 days.`, tone: change > 0 ? "good" : "bad", value: vo2.numeric, unit: "", better: "higher", tolerance: 0.5, confidence: "medium" });
  }
  const r = state.readiness;
  const hrv = r?.signals.find((s) => s.key === "hrv"), rhr = r?.signals.find((s) => s.key === "rhr");
  const last7 = metrics.filter((m) => m.date > shiftDate(today, -7) && m.date <= today);
  const hrv7 = mean(last7.map((m) => m.hrv)), rhr7 = mean(last7.map((m) => m.restingHeartRate));
  if (hrv7 !== null && hrv?.baseline != null && hrv7 < hrv.baseline * 0.92) add({ key: "hrv-low", area: "recovery", title: "HRV below your baseline", detail: `7-day average ${hrv7.toFixed(0)} ms vs baseline ${hrv.baseline} ms.`, tone: "bad", value: round(hrv7, 1), unit: "ms", better: "higher", tolerance: 2, confidence: last7.filter((m) => isMeasured(m.hrv)).length >= 4 ? "medium" : "low" });
  if (rhr7 !== null && rhr?.baseline != null && rhr7 >= rhr.baseline + 3) add({ key: "rhr-high", area: "recovery", title: "Resting heart rate above baseline", detail: `7-day average ${rhr7.toFixed(0)} bpm vs baseline ${rhr.baseline} bpm.`, tone: "bad", value: round(rhr7, 1), unit: "bpm", better: "lower", tolerance: 1, confidence: "medium" });
  const sleep = state.recovery.sleep28;
  if (sleep.avgHours !== null && sleep.needHours !== null && sleep.avgHours < sleep.needHours - 0.5) add({ key: "sleep", area: "recovery", title: "Sleep below your need", detail: `${sleep.avgHours.toFixed(1)} h a night vs ${sleep.needHours.toFixed(1)} h need; ${sleep.nightsUnder7} nights under 7 h.`, tone: "bad", value: sleep.avgHours, unit: "h", better: "higher", tolerance: 0.2, confidence: sleep.nights >= 14 ? "high" : "low" });
  const nights = metrics.filter((m) => m.date > shiftDate(today, -28) && (isMeasured(m.hrv) || isMeasured(m.sleep.durationHours))).length;
  if (nights < 20) add({ key: "wear", area: "data", title: "Watch often not worn overnight", detail: `${nights} of 28 nights recorded: recovery conclusions are weaker.`, tone: "bad", value: nights, unit: "nights", better: "higher", tolerance: 2, confidence: "high" });
  for (const i of a.groups.flatMap((g) => g.items).filter((x) => ["cadence", "stride", "gct", "power", "econ", "efficiency", "easyPace"].includes(x.key) && x.trend && x.trend.tone !== "neutral"))
    add({ key: `trend:${i.key}`, area: i.key === "efficiency" || i.key === "easyPace" ? "aerobic" : "mechanics", title: `${i.label} ${i.trend!.tone === "good" ? "improving" : "worsening"}`, detail: `${i.trend!.text} (${i.detail.split(".")[0]}).`, tone: i.trend!.tone, value: i.numeric, unit: "", better: i.trend!.tone === "good" ? "higher" : "lower", tolerance: Math.abs(i.numeric ?? 1) * 0.02, confidence: i.certainty === "high" ? "medium" : "low" });
  if (analysis.loadState.status === "well above usual") add({ key: "load-high", area: "load", title: "Load well above your usual", detail: `7-day vs 28-day load ${analysis.loadState.day?.ratio ?? "—"}.`, tone: "bad", value: analysis.loadState.day?.ratio ?? null, unit: "×", better: "lower", tolerance: 0.1, confidence: "medium" });
  const records = recordTimeline(activities.filter(isRun)).filter((x) => x.date > shiftDate(today, -14));
  for (const rec of records) add({ key: `pr:${rec.metres}`, area: "speed", title: `New best ${EFFORTS.find((e) => e.metres === rec.metres)?.label ?? `${rec.metres} m`}`, detail: `${Math.floor(rec.seconds / 60)}:${String(Math.round(rec.seconds % 60)).padStart(2, "0")} on ${rec.date}.`, tone: "good", value: rec.seconds, unit: "s", better: "lower", tolerance: 1, confidence: "high" });
  const strength = a.groups.find((g) => g.title === "Strength training")?.items[0];
  if (strength && (strength.numeric ?? 0) === 0) add({ key: "strength", area: "strength", title: "No strength training in 12 weeks", detail: strength.detail, tone: "bad", value: 0, unit: "sessions", better: "higher", tolerance: 0.5, confidence: "high" });
  return out;
}

const HOLD_RESOLVED_DAYS = 56;
/** Compares candidates with the previously tracked insights. */
export function trackInsights(candidates: Candidate[], previous: TrackedInsight[], today: string): TrackedInsight[] {
  const out: TrackedInsight[] = [];
  for (const c of candidates) {
    const prev = previous.find((p) => p.key === c.key && p.resolvedOn === null) ?? null;
    const sameDay = prev?.lastSeen === today;
    const before = prev ? (sameDay ? prev.previousValue : prev.value) : null;
    let status: InsightStatus;
    if (!prev || (sameDay && prev.firstSeen === today)) status = c.confidence === "low" ? "inconclusive" : "new";
    else if (c.tone !== prev.tone && prev.tone !== "neutral" && c.tone !== "neutral") status = c.tone === "good" ? "improving" : "worsening";
    else if (c.value === null || before === null || c.better === null) status = c.confidence === "low" ? "inconclusive" : "continuing";
    else {
      const delta = c.value - before;
      status = Math.abs(delta) <= c.tolerance ? "continuing" : (delta > 0) === (c.better === "higher") ? "improving" : "worsening";
    }
    const history = [...(prev?.history ?? [])].filter((h) => h.date !== today);
    history.push({ date: today, value: c.value, status });
    out.push({ ...c, status, firstSeen: prev?.firstSeen ?? today, lastSeen: today, previousValue: before, resolvedOn: null, history: history.slice(-40) });
  }
  for (const p of previous) {
    if (out.some((o) => o.key === p.key)) continue;
    if (p.resolvedOn === null) out.push({ ...p, status: "resolved", resolvedOn: today, history: [...p.history, { date: today, value: null, status: "resolved" as const }].slice(-40) });
    else if (p.resolvedOn > shiftDate(today, -HOLD_RESOLVED_DAYS)) out.push(p);
  }
  return out;
}

// ── Reports ───────────────────────────────────────────────────────────────

export interface ReportStat {
  label: string;
  value: string;
  previous: string | null;
  tone: "good" | "bad" | "neutral";
}
export interface Report {
  kind: "daily" | "weekly" | "monthly" | "block";
  key: string;
  title: string;
  period: { start: string; end: string };
  headline: string;
  stats: ReportStat[];
  changes: string[];
  insights: { title: string; status: InsightStatus; detail: string; tone: Candidate["tone"] }[];
  createdAt: string;
}

const kmOf = (list: Activity[]) => round(sum(list.map((a) => a.distanceKm ?? 0)), 1)!;
const pctText = (now: number, before: number) => (before ? `${now >= before ? "+" : ""}${Math.round(((now - before) / before) * 100)}%` : "");

export function buildReports(input: { analysis: Analysis; state: State; assessment: Assessment; programme: Programme | null; tracked: TrackedInsight[]; metrics: DailyMetric[]; activities: Activity[]; today: string }): Report[] {
  const { analysis, state, programme, tracked, metrics, activities, today } = input;
  const createdAt = new Date().toISOString();
  const runs = analysis.runs;
  const runsIn = (from: string, to: string) => activities.filter((a) => isRun(a) && a.date >= from && a.date <= to);
  const classified = (from: string, to: string) => runs.filter((r) => r.run.date >= from && r.run.date <= to);
  const changed = tracked.filter((t) => t.lastSeen === today || t.resolvedOn === today);
  const notable = (since: string) => tracked.filter((t) => (t.firstSeen >= since && t.status !== "resolved") || (t.resolvedOn !== null && t.resolvedOn >= since) || t.history.some((h) => h.date >= since && (h.status === "improving" || h.status === "worsening")));
  const insightList = (list: TrackedInsight[]) => list.map((t) => ({ title: t.title, status: t.resolvedOn ? ("resolved" as const) : t.status, detail: t.detail, tone: t.tone }));
  const reports: Report[] = [];

  // Daily
  const todayRuns = classified(today, today);
  const r = state.readiness;
  reports.push({
    kind: "daily", key: today, title: `Daily update · ${today}`, period: { start: today, end: today },
    headline: todayRuns.length ? `${todayRuns.map((x) => `${x.run.title}: ${x.run.distanceKm?.toFixed(1) ?? "—"} km ${x.kind}`).join("; ")}.` : r ? `No run today. Readiness: ${r.verdict}.` : "No run today.",
    stats: [
      { label: "Readiness", value: r?.verdict ?? "—", previous: null, tone: r?.verdict === "ready" ? "good" : r?.verdict === "rest" ? "bad" : "neutral" },
      ...(programme ? [{ label: "This week", value: `${programme.thisWeek.doneKm} of ${programme.thisWeek.targetKm} km`, previous: null, tone: "neutral" as const }] : []),
      ...(programme?.weeks[0]?.sessions.find((s) => s.date > today) ? [{ label: "Next session", value: (() => { const s = programme.weeks.flatMap((w) => w.sessions).find((x) => x.date > today && x.type !== "strength")!; return `${s.date}: ${s.name}`; })(), previous: null, tone: "neutral" as const }] : []),
    ],
    changes: [...(programme && programme.decision.date === today && programme.decision.decision !== "keep" ? [`${programme.decision.title}: ${programme.decision.reasons[0] ?? ""}`] : []), ...changed.filter((t) => t.status === "new" || t.status === "resolved" || t.resolvedOn === today).map((t) => `${t.resolvedOn === today ? "Resolved" : "New"}: ${t.title}.`)],
    insights: insightList(changed.filter((t) => t.status !== "continuing")), createdAt,
  });

  // Weekly: last complete week vs the one before
  const ws = shiftDate(weekStart(today), -7), we = shiftDate(ws, 6), ps = shiftDate(ws, -7), pe = shiftDate(ws, -1);
  const wk = runsIn(ws, we), pw = runsIn(ps, pe);
  const split = intensityDistribution(classified(ws, we)), pSplit = intensityDistribution(classified(ps, pe));
  const days = (from: string, to: string) => metrics.filter((m) => m.date >= from && m.date <= to);
  const hrvW = avg(days(ws, we).map((m) => m.hrv)), hrvP = avg(days(ps, pe).map((m) => m.hrv));
  const sleepW = avg(days(ws, we).map((m) => m.sleep.durationHours)), sleepP = avg(days(ps, pe).map((m) => m.sleep.durationHours));
  const planned = programme?.history.blocks.flatMap((b) => b.targets).find((t) => t.week === ws) ?? null;
  const weekChanges: string[] = [];
  if (kmOf(pw) && Math.abs(kmOf(wk) - kmOf(pw)) / kmOf(pw) >= 0.15) weekChanges.push(`Distance ${kmOf(wk) > kmOf(pw) ? "up" : "down"} ${Math.abs(Math.round(((kmOf(wk) - kmOf(pw)) / kmOf(pw)) * 100))}%: ${kmOf(wk)} km vs ${kmOf(pw)} km.`);
  if (planned) weekChanges.push(`Planned ${planned.km} km, ran ${kmOf(wk)} km (${Math.round((kmOf(wk) / planned.km) * 100)}%).`);
  if (split && pSplit && Math.abs(split.lowPct - pSplit.lowPct) >= 10) weekChanges.push(`Easy share ${split.lowPct}% (was ${pSplit.lowPct}%).`);
  if (hrvW !== null && hrvP !== null && Math.abs(hrvW - hrvP) >= 3) weekChanges.push(`HRV average ${hrvW.toFixed(0)} ms (was ${hrvP.toFixed(0)}).`);
  for (const t of notable(ws)) weekChanges.push(`${t.resolvedOn ? "Resolved" : t.firstSeen >= ws ? "New" : t.status === "improving" ? "Improving" : "Worsening"}: ${t.title}.`);
  reports.push({
    kind: "weekly", key: ws, title: `Week of ${ws}`, period: { start: ws, end: we },
    headline: wk.length ? `${wk.length} runs, ${kmOf(wk)} km${planned ? ` of ${planned.km} km planned` : ""}${split ? `, ${split.lowPct}% easy` : ""}.` : "No runs this week.",
    stats: [
      { label: "Distance", value: `${kmOf(wk)} km`, previous: `${kmOf(pw)} km`, tone: kmOf(wk) >= kmOf(pw) ? "good" : "neutral" },
      { label: "Runs", value: String(wk.length), previous: String(pw.length), tone: wk.length >= 3 ? "good" : "bad" },
      { label: "Longest", value: `${(longestRun(wk, we, 7) ?? 0).toFixed(1)} km`, previous: `${(longestRun(pw, pe, 7) ?? 0).toFixed(1)} km`, tone: "neutral" },
      { label: "Easy share", value: split ? `${split.lowPct}%` : "—", previous: pSplit ? `${pSplit.lowPct}%` : null, tone: split ? (split.lowPct >= 75 ? "good" : "bad") : "neutral" },
      { label: "HRV (avg)", value: hrvW === null ? "—" : `${hrvW.toFixed(0)} ms`, previous: hrvP === null ? null : `${hrvP.toFixed(0)} ms`, tone: "neutral" },
      { label: "Sleep (avg)", value: sleepW === null ? "—" : `${sleepW.toFixed(1)} h`, previous: sleepP === null ? null : `${sleepP.toFixed(1)} h`, tone: "neutral" },
    ],
    changes: weekChanges.length ? weekChanges : ["No meaningful change from the week before."], insights: insightList(notable(ws)), createdAt,
  });

  // Monthly: last complete month vs the month before
  const [y, m] = today.slice(0, 7).split("-").map(Number);
  const mStart = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10), mEnd = shiftDate(new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10), -1);
  const pmStart = new Date(Date.UTC(y, m - 3, 1)).toISOString().slice(0, 10), pmEnd = shiftDate(mStart, -1);
  const mo = runsIn(mStart, mEnd), pm = runsIn(pmStart, pmEnd);
  const easyHr = (from: string, to: string) => avg(classified(from, to).filter((x) => ["easy", "recovery", "steady"].includes(x.kind)).map((x) => x.run.avgHeartRate));
  const easyPace = (from: string, to: string) => { const e = classified(from, to).filter((x) => ["easy", "recovery", "steady", "long"].includes(x.kind)); const k = sum(e.map((x) => x.run.distanceKm ?? 0)); return k ? sum(e.map((x) => x.run.durationSeconds ?? 0)) / k : null; };
  const vo2 = (date: string) => [...metrics].reverse().find((x) => x.date <= date && isMeasured(x.vo2Max))?.vo2Max ?? null;
  const monthChanges: string[] = [];
  if (kmOf(pm)) monthChanges.push(`Distance ${kmOf(mo)} km (${pctText(kmOf(mo), kmOf(pm))} vs ${kmOf(pm)} km).`);
  const ehr = easyHr(mStart, mEnd), pehr = easyHr(pmStart, pmEnd);
  if (ehr !== null && pehr !== null && Math.abs(ehr - pehr) >= 2) monthChanges.push(`Easy-run heart rate ${ehr.toFixed(0)} bpm (was ${pehr.toFixed(0)}).`);
  const v1 = vo2(mEnd), v0 = vo2(pmEnd);
  if (v1 !== null && v0 !== null && Math.abs(v1 - v0) >= 0.5) monthChanges.push(`VO2 max ${v1.toFixed(1)} (was ${v0.toFixed(1)}).`);
  for (const t of notable(mStart)) monthChanges.push(`${t.resolvedOn ? "Resolved" : t.firstSeen >= mStart ? "New" : t.status === "improving" ? "Improving" : "Worsening"}: ${t.title}.`);
  const ep = easyPace(mStart, mEnd), pep = easyPace(pmStart, pmEnd);
  reports.push({
    kind: "monthly", key: mStart.slice(0, 7), title: `Month ${mStart.slice(0, 7)}`, period: { start: mStart, end: mEnd },
    headline: `${mo.length} runs, ${kmOf(mo)} km${kmOf(pm) ? ` (${pctText(kmOf(mo), kmOf(pm))} vs the month before)` : ""}.`,
    stats: [
      { label: "Distance", value: `${kmOf(mo)} km`, previous: `${kmOf(pm)} km`, tone: kmOf(mo) >= kmOf(pm) ? "good" : "bad" },
      { label: "Runs", value: String(mo.length), previous: String(pm.length), tone: "neutral" },
      { label: "Weekly average", value: `${weeklyDistance(activities, mEnd, 28).toFixed(1)} km`, previous: `${weeklyDistance(activities, pmEnd, 28).toFixed(1)} km`, tone: "neutral" },
      { label: "Easy pace", value: ep ? `${Math.floor(ep / 60)}:${String(Math.round(ep % 60)).padStart(2, "0")}/km` : "—", previous: pep ? `${Math.floor(pep / 60)}:${String(Math.round(pep % 60)).padStart(2, "0")}/km` : null, tone: ep && pep ? (ep < pep ? "good" : "neutral") : "neutral" },
      { label: "Easy heart rate", value: ehr === null ? "—" : `${ehr.toFixed(0)} bpm`, previous: pehr === null ? null : `${pehr.toFixed(0)} bpm`, tone: "neutral" },
      { label: "VO2 max", value: v1 === null ? "—" : v1.toFixed(1), previous: v0 === null ? null : v0.toFixed(1), tone: v1 !== null && v0 !== null ? (v1 >= v0 ? "good" : "bad") : "neutral" },
    ],
    changes: monthChanges.length ? monthChanges : ["No meaningful change from the month before."], insights: insightList(notable(mStart)), createdAt,
  });

  // Block evaluation
  if (programme) {
    const b = programme.block;
    const inBlock = runsIn(b.start, today);
    reports.push({
      kind: "block", key: `${b.start}:${b.phase}`, title: `${b.title} phase · week ${b.week}`, period: { start: b.start, end: today },
      headline: `${b.readinessPct}% of exit criteria met after ${b.week} week${b.week === 1 ? "" : "s"} (planned ${b.weeks[0]}–${b.weeks[1]}).`,
      stats: [...b.criteria.map((c) => ({ label: c.label, value: c.current, previous: `target ${c.target}`, tone: (c.met ? "good" : "bad") as ReportStat["tone"] })), { label: "Runs in this phase", value: String(inBlock.length), previous: null, tone: "neutral" }, { label: "Distance in this phase", value: `${kmOf(inBlock)} km`, previous: null, tone: "neutral" }],
      changes: [programme.decision.title + ": " + (programme.decision.reasons[0] ?? ""), ...programme.decision.changes],
      insights: insightList(notable(b.start)), createdAt,
    });
  }
  return reports;
}
