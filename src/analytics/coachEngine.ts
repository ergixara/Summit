/**
 * The coaching conversation engine. For each question it
 *   1. detects the kind of coaching analysis asked for (daily advice, weekly or
 *      monthly review, block evaluation, marathon progression, one activity,
 *      recovery, plateau, mechanics, volume, weaknesses, aerobic fitness),
 *   2. builds an evidence pack with only what that analysis needs,
 *   3. answers in six parts (direct answer, evidence, comparison,
 *      interpretation, recommendation, what to monitor), plus what the data
 *      cannot tell (stale or missing data, low-confidence scores, too few points), and
 *   4. checks every recommendation against coaching memory, so advice already
 *      given, accepted or rejected is not presented again as a new discovery.
 * The same engine runs on the server (personal data) and in the browser (demo).
 * The AI coach, when configured, receives the evidence pack and this structured
 * answer and writes the reply from them; it never computes numbers itself.
 */
import type { Activity, DailyMetric } from "../data/types.ts";
import { formatDuration, formatPace, shiftDate } from "../lib/dates.ts";
import type { Assessment } from "./assessment.ts";
import { comparePeriods } from "./compare.ts";
import type { Report, TrackedInsight } from "./insights.ts";
import type { Analysis, Evidence } from "./performance.ts";
import type { Programme } from "./programme.ts";
import type { ActivityReport } from "./report.ts";
import type { State } from "./state.ts";

export type CoachMode = "daily" | "weekly" | "monthly" | "block" | "marathon" | "activity" | "recovery" | "plateau" | "mechanics" | "volume" | "weakness" | "aerobic" | "general";
export const MODE_LABEL: Record<CoachMode, string> = {
  daily: "Daily advice", weekly: "Weekly review", monthly: "Monthly review", block: "Block evaluation", marathon: "Race and marathon progression", activity: "Activity analysis",
  recovery: "Recovery analysis", plateau: "Plateau investigation", mechanics: "Running mechanics", volume: "Volume decision", weakness: "Limiters", aerobic: "Aerobic fitness", general: "Overview",
};
export interface MemoryItem {
  key: string;
  area: string;
  text: string;
  firstGiven: string;
  lastGiven: string;
  times: number;
  status: "open" | "accepted" | "rejected" | "done";
  statusAt: string | null;
  note: string | null;
}
export interface PastMessage {
  role: "user" | "coach";
  content: string;
  mode: string | null;
  createdAt: string;
}
export interface CoachContext {
  today: string;
  demo: boolean;
  analysis: Analysis;
  state: State;
  assessment: Assessment;
  programme: Programme | null;
  insights: TrackedInsight[];
  reports: Report[];
  activities: Activity[];
  metrics: DailyMetric[];
  /** Post-processed reports of the latest run and the latest long run (and a requested activity). */
  recentReports: ActivityReport[];
  residualOf: (id: string) => number | null;
  memory: MemoryItem[];
  history: PastMessage[];
}
export interface Recommendation {
  key: string;
  area: string;
  text: string;
  /** Insight this recommendation acts on, to judge whether it is still needed. */
  insight?: string;
  status?: "new" | "repeat" | "accepted" | "rejected-alternative";
}
export interface StructuredAnswer {
  mode: CoachMode;
  /** What the data cannot support for this question: stale or missing data, low confidence, too few points. */
  limits: string[];
  direct: string;
  evidence: Evidence[];
  comparison: string[];
  interpretation: string[];
  recommendations: Recommendation[];
  monitor: string[];
  memoryNotes: string[];
}

const PATTERNS: [CoachMode, RegExp][] = [
  ["activity", /last run|latest run|this run|today'?s run|yesterday'?s run|last long run|what did (my|the|that) .*(run|session|workout)|analy[sz]e (my|the|this) (run|activity|session)/],
  ["daily", /\btoday\b|tomorrow|tonight|should i (run|do|rest|go)|easy or interval|intervals or easy|easy run or|rest or run/],
  ["block", /\bblock\b|\bphase\b|ready for (a )?(faster|harder|next|more)|move on to/],
  ["volume", /mileage|more km|more kilomet|increase (my )?(distance|volume|weekly|km)|run more|how much should i run|weekly distance/],
  ["marathon", /marathon|how far am i|race[- ]?ready|potential|half\b|\b10 ?k\b|\b5 ?k\b|race time|predict|personal best|\bpb\b/],
  ["mechanics", /cadence|stride|ground contact|oscillation|\bpower\b|\bform\b|mechanic|vertical ratio|running economy/],
  ["recovery", /recover|tired|fatigue|sleep|\bhrv\b|resting heart|overtrain|sore|stress|body battery|rest day/],
  ["plateau", /plateau|stuck|not improving|isn'?t improving|stopped improving|getting slower|why (is|isn'?t|am i not|do i).*(pace|slow|improv|faster)|not getting faster/],
  ["aerobic", /aerobic|same pace|heart rate.*(improv|lower|better|chang)|efficien|vo2/],
  ["weakness", /weak|limit|holding me back|biggest (problem|issue)|what'?s wrong/],
  ["monthly", /month|last 30|compared (with|to) (last|the)|am i improving|improv|progress|getting better|better runner|fitter/],
  ["weekly", /week|focus|schedule|structure|this plan|my plan/],
];
export function detectMode(question: string): CoachMode {
  const q = question.toLowerCase();
  return PATTERNS.find(([, re]) => re.test(q))?.[0] ?? "general";
}

const pace = (s: number | null | undefined) => (s == null ? "—" : formatPace(s).replace(" /km", "/km"));
const ev = (label: string, value: string, source: Evidence["source"] = "summit", activityId?: string): Evidence => ({ label, value, source, ...(activityId ? { activityId } : {}) });
const item = (a: Assessment, key: string) => a.groups.flatMap((g) => g.items).find((i) => i.key === key);
const insight = (ctx: CoachContext, key: string) => ctx.insights.find((i) => i.key === key && i.resolvedOn === null) ?? null;
const statusWord = (t: TrackedInsight | null) => (!t ? "" : t.status === "new" ? "new" : t.status === "improving" ? "improving" : t.status === "worsening" ? "getting worse" : t.status === "inconclusive" ? "not yet clear" : `unchanged since ${t.firstSeen}`);
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const CONF_WORD = { high: "high", medium: "medium", low: "low", none: "no" } as const;

/** The most recent morning with a recovery score, and the latest day overall. */
function latestStrain(ctx: CoachContext) {
  const s = ctx.state.strain;
  if (!s) return null;
  const scored = [...s.days].reverse().find((d) => d.recovery.score !== null) ?? null;
  const lastTraining = [...s.days].reverse().find((d) => d.strain.trimp > 0) ?? null;
  const week = s.days.slice(-7);
  return { s, today: s.today, scored, lastTraining, weekTrimp: Math.round(week.reduce((t, d) => t + d.strain.trimp, 0)), weekDays: week.filter((d) => d.strain.trimp > 0).length };
}

/** Evidence lines for the recovery score, strain and sleep need, each with its date and source. */
function strainEvidence(ctx: CoachContext): Evidence[] {
  const l = latestStrain(ctx);
  if (!l) return [];
  const out: Evidence[] = [];
  if (l.scored) {
    const r = l.scored.recovery;
    out.push(ev(`Recovery score, morning of ${l.scored.date} (${CONF_WORD[r.confidence]} confidence; 50 = your usual)`, `${r.score}/100`));
    for (const c of r.components) if (c.value !== null) out.push(ev(`${c.label}, ${l.scored.date} (60-day mean ${c.baseline ?? "—"})`, `${c.value} ${c.unit}${c.z !== null ? `, z ${c.z > 0 ? "+" : ""}${c.z}` : ""}`, c.source));
  }
  if (l.lastTraining) out.push(ev(`Strain, last training day ${l.lastTraining.date}`, `${Math.round(l.lastTraining.strain.trimp)} TRIMP${l.lastTraining.strain.level ? ` (${l.lastTraining.strain.level} for you)` : ""}`));
  out.push(ev(`Strain, 7 days to ${l.s.asOf}`, `${l.weekTrimp} TRIMP over ${l.weekDays} training day${l.weekDays === 1 ? "" : "s"}`));
  if (l.today) out.push(ev(`Sleep debt, 7 nights to ${l.today.date}`, `${l.today.sleep.debtHours} h over ${l.today.sleep.debtNights} recorded nights; Summit sleep need ${l.today.sleep.needHours} h`));
  return out;
}

/**
 * What the data cannot support for this kind of question. Every answer lists
 * these, so a missing night or a stale sync is never hidden behind a confident sentence.
 */
export function dataLimits(ctx: CoachContext, mode: CoachMode): string[] {
  const out: string[] = [];
  const lastDay = ctx.metrics.map((m) => m.date).filter((d) => d <= ctx.today).sort().pop() ?? null;
  const stale = lastDay ? days(lastDay, ctx.today) : null;
  if (lastDay === null) out.push("No daily health data (HRV, sleep, resting heart rate) has been recorded.");
  else if (stale !== null && stale >= 2) out.push(`No watch data since ${lastDay} (${stale} days): today's recovery and last night's sleep are not known, so advice for today rests on older data.`);
  const l = latestStrain(ctx);
  const recoveryModes: CoachMode[] = ["daily", "recovery", "weekly", "volume", "general", "block"];
  if (recoveryModes.includes(mode)) {
    if (!l) out.push("No recovery score is available yet.");
    else {
      const t = l.today;
      if (t && t.recovery.score === null) out.push(`No recovery score for ${t.date}: ${t.recovery.notes.find((n) => n.startsWith("Not enough")) ?? "not enough overnight data."}${l.scored ? ` The last scored morning was ${l.scored.date}.` : ""}`);
      if (l.scored && l.scored.recovery.confidence !== "high") out.push(`The latest recovery score (${l.scored.date}) has ${CONF_WORD[l.scored.recovery.confidence]} confidence: ${l.scored.recovery.notes[0] ?? "some inputs were missing."}`);
      const recent = l.s.days.slice(-14);
      const hrvNights = recent.filter((d) => d.recovery.components[0]?.value !== null).length;
      if (hrvNights < 10) out.push(`Overnight HRV was recorded on only ${hrvNights} of the last ${recent.length} nights, so recovery trends are less certain.`);
    }
  }
  if (l && (mode === "recovery" || mode === "plateau" || mode === "aerobic")) {
    if (l.s.strainVsRecovery.r === null) out.push(l.s.strainVsRecovery.verdict);
    if (l.s.sleepVsPerformance.r === null) out.push(l.s.sleepVsPerformance.verdict);
  }
  if (l && l.s.sexSource === "default" && (mode === "recovery" || mode === "daily")) out.push("Strain (TRIMP) uses Banister's male coefficients because sex is not set in Settings.");
  const a = ctx.assessment;
  if (["daily", "weekly", "marathon", "block", "general"].includes(mode)) {
    if (!a.vdot) out.push("No hard effort of a mile or more in the last 120 days: training paces are by effort, not measured.");
    else if (a.vdot.certainty !== "high") out.push(`Paces rest on VDOT ${a.vdot.value} from ${a.vdot.basis} (${a.vdot.certainty} certainty); a benchmark run would measure them.`);
  }
  if ((mode === "aerobic" || mode === "monthly" || mode === "plateau") && !ctx.state.model) out.push("Too few easy runs with heart rate to fit the heart-rate-at-pace model, so aerobic change cannot be measured like for like.");
  const race = ctx.programme?.race;
  if (race && ["marathon", "weekly", "block", "general"].includes(mode)) out.push(...race.warnings);
  return [...new Set(out)];
}

/** Recommendations the data supports right now, most important first. */
function standingRecommendations(ctx: CoachContext): Recommendation[] {
  const a = ctx.assessment, n = a.numbers;
  const p = ctx.programme;
  const out: Recommendation[] = [];
  if (n.runsPerWeek4w < 3) {
    const runs = p?.weeks[1]?.runs ?? 3;
    const days = [...new Set(p?.weeks[1]?.sessions.filter((s) => s.type !== "strength" && s.type !== "rest").map((s) => new Date(s.date + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" })) ?? [])];
    out.push({ key: "frequency", area: "volume", insight: "frequency", text: `Run ${runs} times a week on fixed, evenly spread days${days.length >= runs ? ` (the plan uses ${days.join(", ")})` : ""}. Short runs count: regularity matters more than distance right now.` });
  }
  if (n.lowSharePct !== null && n.lowSharePct < 70) out.push({ key: "intensity", area: "intensity", insight: "intensity", text: `Keep easy runs under ${n.easyHrCap ?? "your zone-2 ceiling"}${n.easyHrCap ? " bpm" : ""}, even if that means running ${ctx.programme?.paces ? `at ${pace(ctx.programme.paces.zones[0].fast).replace("/km", "")}–${pace(ctx.programme.paces.zones[0].slow)}` : "much slower"} or walking hills.` });
  if (n.preBreakWeekly) out.push({ key: "rebuild-volume", area: "volume", insight: "volume-drop", text: `Rebuild weekly distance gradually towards ${n.preBreakWeekly.toFixed(0)} km: this week ${p?.weeks[0]?.targetKm ?? "—"} km, next week ${p?.weeks[1]?.targetKm ?? "—"} km.` });
  if (a.benchmark) out.push({ key: "benchmark", area: "speed", text: `Run the 5 km benchmark when the plan schedules it (${p?.weeks.flatMap((w) => w.sessions).find((s) => s.structure.kind === "benchmark")?.date ?? "after 2–3 weeks of regular easy running"}): it replaces estimates from training splits.` });
  const sleep = insight(ctx, "sleep");
  if (sleep) out.push({ key: "sleep", area: "recovery", insight: "sleep", text: `Move bedtime earlier to get closer to your ${ctx.state.recovery.sleep28.needHours?.toFixed(1) ?? "8"} h sleep need; your better runs follow longer nights.` });
  if (insight(ctx, "wear")) out.push({ key: "wear", area: "data", insight: "wear", text: "Wear the watch overnight so HRV and sleep can steer the plan." });
  if (insight(ctx, "strength")) out.push({ key: "strength", area: "strength", insight: "strength", text: "Add the plan's 30-minute strength session once or twice a week, away from the day before key runs." });
  if (n.longest8w < 12 && !n.preBreakWeekly) out.push({ key: "long-run", area: "endurance", insight: "long-run", text: "Extend the weekly long run by about 1–1.5 km a week, all easy." });
  return out;
}

/** Applies coaching memory: no repeated "discoveries", respect rejected advice, follow up on accepted advice. */
function applyMemory(recs: Recommendation[], ctx: CoachContext, notes: string[]): Recommendation[] {
  const out: Recommendation[] = [];
  for (const r of recs) {
    const m = ctx.memory.find((x) => x.key === r.key);
    const t = r.insight ? insight(ctx, r.insight) : null;
    if (!m) { out.push({ ...r, status: "new" }); continue; }
    if (m.status === "rejected") {
      if (t && t.status === "worsening") out.push({ ...r, status: "rejected-alternative", text: `You declined this on ${m.statusAt?.slice(0, 10) ?? m.lastGiven}${m.note ? ` (${m.note})` : ""}, but it is getting worse (${t.detail}). Worth reconsidering: ${r.text}` });
      else notes.push(`Not repeating "${m.text}": you declined it on ${m.statusAt?.slice(0, 10) ?? m.lastGiven}${m.note ? ` (${m.note})` : ""}.`);
      continue;
    }
    if (m.status === "done" && (!t || t.status !== "worsening")) { notes.push(`"${m.text}" is marked done.`); continue; }
    if (m.status === "accepted") {
      out.push({ ...r, status: "accepted", text: `You accepted this on ${m.statusAt?.slice(0, 10) ?? m.lastGiven}. ${t ? `Since then it is ${statusWord(t)} (${t.detail})` : "Keep it up"}. ${r.text}` });
      continue;
    }
    out.push({ ...r, status: "repeat", text: `Still the same advice as on ${m.firstGiven}${m.times > 1 ? ` (given ${m.times} times)` : ""}, because ${t ? `the issue is ${statusWord(t)}: ${t.detail.replace(/[.\s]+$/, "")}` : "nothing in the data has changed it"}. ${r.text}` });
  }
  return out;
}

function sessionLine(s: { date: string; name: string; structure: { main: string; pace: string | null; hr: string | null } }) {
  return `${s.date}: ${s.name}. ${s.structure.main}${s.structure.pace ? `; pace ${s.structure.pace}` : ""}${s.structure.hr ? `; heart rate ${s.structure.hr}` : ""}.`;
}

export function answerQuestion(question: string, ctx: CoachContext, forced?: CoachMode, activityId?: string): StructuredAnswer {
  const mode = forced ?? (activityId ? "activity" : detectMode(question));
  const a = ctx.assessment, n = a.numbers, p = ctx.programme, s = ctx.state, r = s.readiness;
  const notes: string[] = [];
  const lastSame = [...ctx.history].reverse().find((m) => m.role === "coach" && m.mode === mode);
  const lastActivity = ctx.activities.filter((x) => x.type === "running").map((x) => x.date).sort().pop() ?? "";
  if (lastSame && lastSame.createdAt.slice(0, 10) >= lastActivity && days(lastSame.createdAt.slice(0, 10), ctx.today) <= 3) notes.push(`I answered a ${MODE_LABEL[mode].toLowerCase()} question on ${lastSame.createdAt.slice(0, 10)} and no run has been recorded since, so the analysis below is the same; only what changed is new.`);
  const out: StructuredAnswer = { mode, limits: dataLimits(ctx, mode), direct: "", evidence: [], comparison: [], interpretation: [], recommendations: [], monitor: [], memoryNotes: notes };
  const st = latestStrain(ctx);
  const recScore = st?.scored && st.scored.date >= shiftDate(ctx.today, -2) && st.scored.recovery.confidence !== "low" ? st.scored : null;
  const recs = standingRecommendations(ctx);
  const pick = (...keys: string[]) => recs.filter((x) => keys.includes(x.key));
  const next = p?.weeks.flatMap((w) => w.sessions).find((x) => x.date >= ctx.today && x.type !== "strength") ?? null;
  const weekly = ctx.reports.find((x) => x.kind === "weekly"), monthly = ctx.reports.find((x) => x.kind === "monthly");
  const fitness = s.model?.effects.find((e) => e.key === "time");

  switch (mode) {
    case "daily": {
      const verdict = r?.verdict ?? "unknown";
      const lastHard = [...ctx.analysis.runs].reverse().find((x) => x.hard);
      const sinceHard = lastHard ? days(lastHard.run.date, ctx.today) : null;
      const lowScore = recScore && recScore.recovery.score! < 40;
      out.direct = next ? `${next.date === ctx.today ? "Today" : next.date}: ${next.name}${verdict === "rest" ? ", but your recovery signals say rest or a very easy 20–30 minutes instead" : lowScore && ["tempo", "interval", "race"].includes(next.type) ? `, but your recovery score is ${recScore.recovery.score}/100 (${recScore.date}; your usual is 50), so make it easy and move the key session later` : ""}.` : "No session is scheduled; an easy run fits.";
      if (/interval|hard|tempo|speed/.test(question.toLowerCase()) && next && !["tempo", "interval", "race"].includes(next.type)) out.direct += ` Not intervals: ${p?.block.phase === "rebuild" ? "you are in the rebuild phase, where every run stays easy until running is regular again" : "your plan places the key session on another day"}.`;
      out.evidence.push(ev("Readiness this morning", verdict === "unknown" ? "not enough overnight data" : verdict), ...(r?.signals.filter((x) => x.value !== null).map((x) => ev(`${x.label} (baseline ${x.baseline ?? "—"})`, `${x.value}${x.unit ? " " + x.unit : ""}`, "garmin")) ?? []));
      if (lastHard) out.evidence.push(ev("Last hard session", `${lastHard.run.title}, ${lastHard.run.date} (${sinceHard} days ago)`, "garmin", lastHard.run.id));
      const se = strainEvidence(ctx);
      out.evidence.push(...se.filter((e) => e.label.startsWith("Recovery score") || e.label.startsWith("Strain") || e.label.startsWith("Sleep debt")));
      if (p) out.evidence.push(ev("This week so far", `${p.thisWeek.doneRuns} runs, ${p.thisWeek.doneKm} of ${p.thisWeek.targetKm} km`));
      if (p) out.comparison.push(`Phase: ${p.block.title} week ${p.block.week}. Last decision: ${p.decision.title.toLowerCase()}${p.decision.reasons[0] ? ` (${p.decision.reasons[0]})` : ""}`);
      out.interpretation.push(verdict === "unknown" ? "Without last night's HRV and sleep, the advice rests on your training pattern and load, not on recovery signals." : r!.reasons.join(" "));
      if (next) out.recommendations.push({ key: `session:${next.date}`, area: "session", text: sessionLine(next) });
      out.recommendations.push(...pick("intensity"));
      out.monitor.push(next?.structure.hr ? `Heart rate: ${next.structure.hr}.` : "How the first 10 minutes feel: if heavy, keep it short and easy.", "Tomorrow morning's HRV and resting heart rate.");
      break;
    }
    case "weekly": {
      const w0 = p?.weeks[0], w1 = p?.weeks[1];
      const upcoming = (w0?.sessions.filter((x) => x.date >= ctx.today) ?? []).concat(w0 && w0.sessions.filter((x) => x.date >= ctx.today).length < 2 ? w1?.sessions ?? [] : []);
      out.direct = p ? `Focus: ${p.weeks[0].deload ? "an easier week to absorb training" : p.block.objective} Target ${w0!.targetKm} km over ${w0!.runs} runs this week${w1 ? `, ${w1.targetKm} km next week` : ""}.` : "Not enough data to plan a week yet.";
      if (weekly) { out.evidence.push(...weekly.stats.map((x) => ev(`Week of ${weekly.period.start}: ${x.label}${x.previous ? ` (week before ${x.previous})` : ""}`, x.value))); out.comparison.push(...weekly.changes); }
      if (p) out.interpretation.push(`${p.decision.title}: ${p.decision.reasons.join(" ")}`);
      out.evidence.push(...strainEvidence(ctx).slice(0, 1));
      for (const x of upcoming.filter((x) => x.type !== "rest").slice(0, 7)) out.recommendations.push({ key: `session:${x.date}:${x.type}`, area: "session", text: sessionLine(x) });
      out.monitor.push("Sessions completed vs planned: the plan only progresses after a completed week.", "Easy-run heart rate staying under the zone-2 ceiling.");
      break;
    }
    case "monthly": {
      const improving = ctx.insights.filter((t) => t.status === "improving" || (t.tone === "good" && t.resolvedOn === null)), worsening = ctx.insights.filter((t) => t.status === "worsening" || (t.tone === "bad" && t.resolvedOn === null && t.status !== "improving"));
      const fitClear = fitness?.clear;
      out.direct = fitClear ? (fitness!.bpm < 0 ? "Yes: aerobically you are improving, measured as lower heart rate at the same pace, heat and hills." : "No: at the same pace, heat and hills your heart rate has been rising, so aerobic fitness is slipping.") : `Not measurably. Your heart rate at the same pace, heat and hills is flat within the noise (${fitness ? `${fitness.bpm > 0 ? "+" : ""}${fitness.bpm.toFixed(1)} bpm/month` : "model not available"}), and ${monthly ? monthly.headline.toLowerCase() : "volume is low"}`;
      if (monthly) out.evidence.push(...monthly.stats.map((x) => ev(`${monthly.period.start.slice(0, 7)}: ${x.label}${x.previous ? ` (month before ${x.previous})` : ""}`, x.value)));
      if (fitness) out.evidence.push(ev("Heart rate at the same pace (model)", `${fitness.bpm > 0 ? "+" : ""}${fitness.bpm.toFixed(1)} bpm/month, ${fitness.clear ? "clear" : "not clear"}`));
      out.comparison.push(...(monthly?.changes ?? []));
      if (improving.length) out.interpretation.push(`Going well: ${improving.map((t) => t.title.toLowerCase()).join("; ")}.`);
      if (worsening.length) out.interpretation.push(`Holding you back: ${worsening.map((t) => t.title.toLowerCase()).join("; ")}.`);
      out.interpretation.push("Fitness gains need weeks of regular running; a month with few runs cannot show much improvement, whatever the pace of individual runs.");
      out.recommendations.push(...recs.slice(0, 3));
      out.monitor.push("Heart rate at the same pace (Performance → Fitness model) over the next 4–6 weeks.", "Runs per week staying at 3 or more.");
      break;
    }
    case "block": {
      if (!p) { out.direct = "No programme yet."; break; }
      const unmet = p.block.criteria.filter((c) => !c.met);
      out.direct = unmet.length ? `Not yet. You are in week ${p.block.week} of ${p.block.title.toLowerCase()} and ${unmet.length} of ${p.block.criteria.length} exit criteria are not met: ${unmet.map((c) => `${c.label.toLowerCase()} (${c.current}, target ${c.target})`).join("; ")}.` : `Yes: every exit criterion of ${p.block.title.toLowerCase()} is met${p.block.week < p.block.weeks[0] ? `, and the phase moves on after its minimum ${p.block.weeks[0]} weeks` : ""}.`;
      out.evidence.push(...p.block.criteria.map((c) => ev(c.label, `${c.current} (target ${c.target})`)));
      const nextPhase = p.roadmap.find((x) => x.status === "next");
      out.comparison.push(`Block started ${p.block.start}; planned length ${p.block.weeks[0]}–${p.block.weeks[1]} weeks.`, ...p.decision.changes);
      out.interpretation.push(`A faster block before ${unmet.map((c) => c.label.toLowerCase()).join(" and ") || "the base"} is in place adds intensity on top of irregular training, which mostly adds fatigue and injury risk without the aerobic base that makes speed work pay off.`);
      if (nextPhase) out.interpretation.push(`Next: ${nextPhase.title} — ${nextPhase.objective}`);
      out.recommendations.push(...pick("frequency", "intensity", "rebuild-volume"));
      out.monitor.push(`Phase readiness on the Marathon page (${p.block.readinessPct}% now).`);
      break;
    }
    case "marathon": {
      const race = p?.race;
      if (race && race.status !== "after-race") {
        out.direct = `${race.label}${race.goal.name ? ` (${race.goal.name})` : ""} on ${race.goal.date}: ${race.weeksToRace} weeks to go, ${race.weekOfPlan ? `week ${race.weekOfPlan} of your ${race.planWeeks}-week plan, now in ${p!.block.title.toLowerCase()}` : `the plan starts on ${race.planStart}`}.${race.target?.verdict ? ` Your target of ${formatDuration(race.target.seconds)} is ${race.target.verdict}.` : ""}`;
        if (race.pace) out.evidence.push(ev(`${race.label} pace from current fitness`, `${pace(race.pace.paceSeconds)} (VDOT ${race.pace.vdot}, ${race.pace.certainty} certainty)`), ev(`${race.label} equivalent today`, `${formatDuration(race.pace.equivalentSeconds)}${race.pace.realisticSeconds !== race.pace.equivalentSeconds ? `; ${formatDuration(race.pace.realisticSeconds)} with current endurance` : ""}`));
        if (race.target) out.evidence.push(ev("Target", `${formatDuration(race.target.seconds)}: needs VDOT ${race.target.requiredVdot}`));
        out.evidence.push(ev("Weekly distance, last 4 weeks", `${n.weekly4w.toFixed(1)} km`), ev("Longest run, 8 weeks", `${n.longest8w.toFixed(1)} km`, "garmin"));
        out.comparison.push(`Plan: ${race.phases.map((x) => `${race.phaseTitles[x.phase]} ${x.weeks} wk`).join(" → ")}.`);
        if (race.target) out.interpretation.push(race.target.note);
        out.interpretation.push(...p!.approach.why.slice(0, 2));
        out.recommendations.push(...pick("frequency", "rebuild-volume", "benchmark"));
        out.monitor.push("Weekly distance against the plan's targets.", "Race pace: it updates when a harder effort or the benchmark is recorded.");
        break;
      }
      const m = a.potential.find((x) => x.distance === "Marathon")!, half = a.potential.find((x) => x.distance === "Half marathon")!;
      out.direct = p ? `About ${p.horizon.minMonths}–${p.horizon.maxMonths} months of consistent training from a marathon start line, if each phase's criteria are met on time. Endurance readiness for the marathon is ${Math.round(a.endurance.marathon * 100)}% today.` : "Not enough data yet.";
      out.evidence.push(ev("Weekly distance, last 8 weeks", `${a.endurance.weekly8w.toFixed(1)} km (marathon builds typically need 55+ km)`), ev("Longest run, 8 weeks", `${a.endurance.longest8w.toFixed(1)} km (marathon long runs reach 30+ km)`));
      for (const x of a.potential) out.evidence.push(ev(`${x.distance}: speed equivalent / realistic now`, `${x.equivalentSeconds ? formatDuration(x.equivalentSeconds) : "—"} / ${x.realisticSeconds ? formatDuration(x.realisticSeconds) : "—"}`));
      if (a.vdot) out.evidence.push(ev("Performance index", `VDOT ${a.vdot.value} from ${a.vdot.basis} (${a.vdot.certainty} certainty)`));
      out.comparison.push(`Half marathon: equivalent ${half.equivalentSeconds ? formatDuration(half.equivalentSeconds) : "—"}, realistic ${half.realisticSeconds ? formatDuration(half.realisticSeconds) : "—"} (endurance readiness ${Math.round(a.endurance.half * 100)}%).`);
      out.interpretation.push(`The marathon equivalent of ${m.equivalentSeconds ? formatDuration(m.equivalentSeconds) : "—"} is what your current speed would be worth with full marathon training; your current endurance supports nearer ${m.realisticSeconds ? formatDuration(m.realisticSeconds) : "—"} (a Summit heuristic, not a prediction). The scenario of VDOT +3 (${m.scenarioSeconds ? formatDuration(m.scenarioSeconds) : "—"}) is an aspiration, not an estimate.`, ...(p?.approach.why.slice(0, 2) ?? []));
      out.recommendations.push(...pick("frequency", "rebuild-volume", "benchmark"));
      out.monitor.push("Weekly distance and longest run trend (Marathon page).", "Benchmark 5K result: it resets every estimate.");
      break;
    }
    case "activity": {
      const target = activityId ? ctx.recentReports.find((x) => x.activityId === activityId) : /long/.test(question.toLowerCase()) ? ctx.recentReports.find((x) => /long/i.test(x.kind)) ?? ctx.recentReports[0] : ctx.recentReports[0];
      if (!target) { out.direct = "No post-processed run to analyse yet."; break; }
      const act = ctx.activities.find((x) => x.id === target.activityId);
      out.direct = target.headline;
      for (const c of target.conclusions) out.evidence.push(...c.evidence.slice(0, 2));
      out.comparison.push(`Compared with ${target.peerCount} comparable earlier runs (${target.peerDefinition.toLowerCase()}).`, ...target.comparisons.filter((c) => c.verdict !== "typical").slice(0, 5).map((c) => `${c.label}: ${c.display} vs your median ${c.peerDisplay} (${c.verdict}).`));
      out.interpretation.push(...target.conclusions.map((c) => `${c.tone === "positive" ? "+" : c.tone === "negative" ? "−" : "·"} ${c.text}`));
      if (target.expectedHr) out.interpretation.push(`Heart rate ${target.expectedHr.residual > 0 ? "+" : ""}${target.expectedHr.residual} bpm vs what your model expects for that pace and conditions.`);
      out.recommendations.push(...target.focusNext.map((f, i) => ({ key: `activity:${target.activityId}:${i}`, area: "session", text: f.title })));
      out.monitor.push(act?.type === "running" ? "The same metrics on your next comparable run." : "");
      break;
    }
    case "recovery": {
      const sl = s.recovery.sleep28;
      out.direct = r ? (r.verdict === "unknown" ? "I can't judge this morning: neither HRV nor sleep was recorded last night." : r.verdict === "ready" ? "You are recovered: overnight signals are at or above your baseline." : r.verdict === "easy" ? "Partly recovered: easy training only today." : "Not recovered: rest or very easy today.") : "No daily data.";
      if (st?.scored) out.direct += ` Recovery score ${st.scored.recovery.score}/100 on ${st.scored.date} (${CONF_WORD[st.scored.recovery.confidence]} confidence; 50 is your usual).`;
      if (st?.today && st.today.sleep.debtHours >= 5) out.direct += ` You are carrying ${st.today.sleep.debtHours} h of sleep debt over the last week.`;
      out.evidence.push(...strainEvidence(ctx));
      out.evidence.push(...(r?.signals.map((x) => ev(`${x.label} (60-day baseline ${x.baseline ?? "—"})`, x.value === null ? "not recorded" : `${x.value}${x.unit ? " " + x.unit : ""} · ${x.status}`, "garmin")) ?? []));
      out.evidence.push(ev("Sleep, last 28 nights", `${sl.avgHours?.toFixed(1) ?? "—"} h vs need ${sl.needHours?.toFixed(1) ?? "—"} h; ${sl.nightsUnder7} of ${sl.nights} nights under 7 h`, "garmin"));
      out.comparison.push(`Previous 28 nights: ${s.recovery.sleepPrev28.avgHours?.toFixed(1) ?? "—"} h a night.`, ...s.recovery.response.map((x) => `After ${x.kind} sessions your HRV moves ${x.hrvNextDayZ ?? "—"} SD the next morning; back to baseline in ${x.daysToBaseline ?? "—"} days (${x.sessions} sessions).`));
      out.interpretation.push(...s.drivers.map((d) => `${d.label}: ${d.meaning} (r ${d.r.toFixed(2)}, ${d.n} runs; correlation, not proof).`), ...s.recovery.correlations.slice(0, 2).map((c) => c.meaning));
      if (st && st.s.strainVsRecovery.r !== null) out.interpretation.push(`${st.s.strainVsRecovery.verdict} Average next-morning recovery by strain level: ${st.s.strainVsRecovery.byLevel.filter((x) => x.meanNextRecovery !== null).map((x) => `${x.level} ${x.meanNextRecovery}`).join(", ")}.`);
      out.interpretation.push("These are Garmin measurements compared with your own baseline, and Summit scores built from them; not a medical assessment.");
      out.recommendations.push(...pick("sleep", "wear"));
      out.monitor.push("7-day HRV average against baseline.", "Resting heart rate: 3+ bpm above baseline for several days is a signal to ease off.");
      break;
    }
    case "plateau": {
      const easyTrend = item(a, "easyPace")?.trend;
      const causes: string[] = [];
      if (n.runsPerWeek4w < 3) causes.push(`You run ${n.runsPerWeek4w.toFixed(1)} times a week (12 weeks: ${n.runsPerWeek12w.toFixed(1)}): with gaps of several days, each run mostly restores what the gap lost.`);
      if (n.preBreakWeekly) causes.push(`Volume fell from ${n.preBreakWeekly.toFixed(0)} to ${n.weekly4w.toFixed(1)} km a week.`);
      if (n.lowSharePct !== null && n.lowSharePct < 70) causes.push(`${n.lowSharePct}% of your running is easy: most runs are moderately hard, which is tiring but a weak stimulus for both base and speed.`);
      if (insight(ctx, "sleep")) causes.push(`Sleep averages ${s.recovery.sleep28.avgHours?.toFixed(1)} h against a need of ${s.recovery.sleep28.needHours?.toFixed(1)} h, and your better runs follow longer sleep.`);
      if (fitness?.clear && fitness.bpm < 0) out.direct = "Your premise doesn't match the data: at the same pace, heat and hills your heart rate is falling, so you are getting fitter even if raw pace looks flat. Raw pace is confounded by heat, hills and how hard each run was.";
      else out.direct = causes.length ? `The data points to ${causes.length === 1 ? "one main reason" : `${causes.length} reasons`}, most important first.` : "Nothing in your training pattern explains a stall; a new stimulus (more volume or a different quality session) is the next lever.";
      out.evidence.push(ev("Runs per week (4 / 12 weeks)", `${n.runsPerWeek4w.toFixed(1)} / ${n.runsPerWeek12w.toFixed(1)}`), ev("Weekly distance (4 / 12 weeks)", `${n.weekly4w} / ${n.weekly12w} km`), ev("Easy share", n.lowSharePct === null ? "—" : `${n.lowSharePct}%`, "garmin"));
      if (fitness) out.evidence.push(ev("Heart rate at same pace", `${fitness.bpm > 0 ? "+" : ""}${fitness.bpm.toFixed(1)} bpm/month (${fitness.clear ? "clear" : "within noise"})`));
      if (easyTrend) out.comparison.push(`Easy pace over 6 months: ${easyTrend.text}.`);
      out.interpretation.push(...causes);
      out.recommendations.push(...pick("frequency", "intensity", "rebuild-volume", "sleep"));
      out.monitor.push("Heart rate at the same pace over 6 weeks of regular easy running.", "Benchmark 5K before and after the base phase.");
      break;
    }
    case "mechanics": {
      const keys = ["cadence", "stride", "gct", "power", "econ"];
      const items = keys.map((k) => item(a, k)).filter((x): x is NonNullable<typeof x> => !!x && x.numeric !== null);
      const q = question.toLowerCase();
      const focus = items.find((x) => q.includes(x.label.toLowerCase().split(" ")[0])) ?? items[0];
      out.direct = focus ? `${focus.label}: ${focus.value} on recent runs; ${focus.trend ? `at the same speed the trend is ${focus.trend.text}` : "no trend at the same speed"}.` : "No running dynamics recorded.";
      out.evidence.push(...items.map((x) => ev(x.label, `${x.value}${x.trend ? ` (${x.trend.text})` : ""}`, x.source)));
      const longs = ctx.analysis.runs.filter((x) => x.kind === "long" && x.run.dynamics).slice(-5);
      for (const l of longs) out.comparison.push(`${l.run.date} long run: cadence ${l.run.dynamics!.cadenceChangePct ?? "—"}%, ground contact ${l.run.dynamics!.groundContactChangePct ?? "—"}%, stride ${l.run.dynamics!.strideChangePct ?? "—"}% from first to last third.`);
      out.interpretation.push(...items.map((x) => x.detail), "Higher cadence or longer stride is not better in itself; changes only mean something at the same speed, which is how Summit compares them.");
      if (longs.some((l) => (l.run.dynamics!.cadenceChangePct ?? 0) <= -4)) out.recommendations.push({ key: "late-form", area: "mechanics", text: "Your cadence drops late in long runs: keep strides and strength sessions in the plan, and practise holding cadence over the last 2 km." });
      else out.recommendations.push({ key: "mechanics-none", area: "mechanics", text: "No mechanics change is needed; consistency and volume will improve economy more than technique cues." });
      out.monitor.push("The same metrics at the same pace (Performance → Mechanics).");
      break;
    }
    case "volume": {
      const ok = r?.verdict !== "rest" && (p ? !["recovery", "reduce"].includes(p.decision.decision) : true);
      out.direct = p ? `${ok ? "Yes, gradually" : "Not this week"}: ${p.weeks[0].targetKm} km this week and ${p.weeks[1].targetKm} km next week, against ${n.weekly4w.toFixed(1)} km a week over the last 4 weeks${p.weeks[1].targetKm > n.weekly4w ? "" : " (held while your frequency catches up)"}.` : `Your last 4 weeks average ${n.weekly4w} km.`;
      out.evidence.push(ev("Weekly distance (4 / 12 weeks)", `${n.weekly4w} / ${n.weekly12w} km`), ev("Runs per week", n.runsPerWeek4w.toFixed(1)), ev("7-day load vs your usual", ctx.analysis.loadState.status));
      if (n.preBreakWeekly) out.comparison.push(`Your best 8 weeks this year averaged ${n.preBreakWeekly.toFixed(0)} km a week.`);
      out.interpretation.push("Volume grows about 5–10% a week (faster when rebuilding to a level you held before), with an easier week every 4th week, because tendons and bones adapt more slowly than heart and lungs.", ...(p ? [p.decision.reasons[0] ?? ""] : []));
      out.recommendations.push(...pick("frequency", "rebuild-volume"));
      out.monitor.push("Completed sessions each week: the target only rises after a completed week.", "Resting heart rate and HRV after the bigger weeks.");
      break;
    }
    case "weakness": {
      out.direct = a.limiters[0] ?? "No single area stands out as clearly below your own norm.";
      out.evidence.push(...a.limiters.slice(1).map((x, i) => ev(`Limiter ${i + 2}`, x)));
      out.comparison.push(...a.strengths.map((x) => `Strength: ${x}`));
      out.interpretation.push(p ? `The plan is built around this: ${p.approach.why[0]}` : "");
      out.recommendations.push(...recs.slice(0, 3));
      out.monitor.push(...ctx.insights.filter((t) => t.tone === "bad" && t.resolvedOn === null).slice(0, 3).map((t) => `${t.title} (${statusWord(t)}).`));
      break;
    }
    case "aerobic": {
      out.direct = fitness ? (fitness.clear ? (fitness.bpm < 0 ? `Yes: about ${Math.abs(fitness.bpm).toFixed(1)} bpm lower per month at the same pace, heat and hills.` : `No: about ${fitness.bpm.toFixed(1)} bpm higher per month at the same pace, heat and hills.`) : `Not measurably: ${fitness.meaning}`) : "Not enough easy runs with heart rate to judge.";
      if (s.model) out.evidence.push(...s.model.effects.map((e) => ev(e.label, `${e.bpm > 0 ? "+" : ""}${e.bpm.toFixed(1)} bpm ${e.unit} (${e.clear ? "clear" : "not clear"})`)), ev("Model fit", `${s.model.runs} runs, r² ${s.model.r2}`));
      const vo2 = item(a, "vo2"), eff = item(a, "efficiency");
      if (vo2) out.evidence.push(ev("VO2 max (Garmin)", `${vo2.value}; ${vo2.detail.split(".")[0]}`, "garmin"));
      if (eff) out.comparison.push(`Metres per heartbeat on easy runs: ${eff.value}${eff.trend ? `, ${eff.trend.text}` : ""}.`);
      out.interpretation.push("Heart rate at the same pace is the fairest aerobic measure because it controls for heat, hills and date. VO2 max and raw pace move with conditions.", ...(n.lowSharePct !== null && n.lowSharePct < 70 ? [`Only ${n.lowSharePct}% of your running is easy, and the model is fitted on few easy runs: more easy running gives both a stronger stimulus and a clearer measurement.`] : []));
      out.recommendations.push(...pick("intensity", "frequency"));
      out.monitor.push("Heart-rate-at-fixed-speed chart (Performance → Fitness model) every 2 weeks.");
      break;
    }
    default: {
      out.direct = p ? `You are in week ${p.block.week} of the ${p.block.title.toLowerCase()} phase. ${a.limiters[0] ?? ""}` : a.level.detail;
      out.evidence.push(ev("Level", `${a.level.label}: ${a.level.detail}`), ev("Weekly distance (4 weeks)", `${n.weekly4w} km`), ev("Runs per week", n.runsPerWeek4w.toFixed(1)));
      out.interpretation.push(...ctx.insights.filter((t) => t.resolvedOn === null && t.tone !== "neutral").slice(0, 4).map((t) => `${t.title} (${statusWord(t)}).`));
      out.recommendations.push(...recs.slice(0, 3));
      if (next) out.monitor.push(`Next session: ${sessionLine(next)}`);
    }
  }
  out.recommendations = applyMemory(out.recommendations.filter((x) => x.text), ctx, out.memoryNotes);
  out.monitor = out.monitor.filter(Boolean);
  out.interpretation = out.interpretation.filter(Boolean);
  return out;
}

const SOURCE_NAME: Record<Evidence["source"], string> = { garmin: "Garmin", fit: "FIT file", hevy: "Hevy", summit: "Summit calculation" };
/** Plain-text rendering in the six-part structure. */
export function renderAnswer(x: StructuredAnswer): string {
  const parts: string[] = [`**${x.direct}**`];
  if (x.memoryNotes.length) parts.push(x.memoryNotes.map((m) => `• ${m}`).join("\n"));
  if (x.evidence.length) parts.push(`**Evidence**\n${x.evidence.slice(0, 12).map((e) => `• ${e.label}: ${e.value} (${SOURCE_NAME[e.source]})`).join("\n")}`);
  if (x.comparison.length) parts.push(`**Compared with before**\n${x.comparison.slice(0, 6).map((c) => `• ${c}`).join("\n")}`);
  if (x.interpretation.length) parts.push(`**What it means**\n${x.interpretation.slice(0, 6).map((c) => `• ${c}`).join("\n")}`);
  if (x.recommendations.length) parts.push(`**What to do**\n${x.recommendations.slice(0, 7).map((c, i) => `${i + 1}. ${c.text}`).join("\n")}`);
  if (x.monitor.length) parts.push(`**What to watch next**\n${x.monitor.map((c) => `• ${c}`).join("\n")}`);
  if (x.limits.length) parts.push(`**What the data can't tell**\n${x.limits.map((c) => `• ${c}`).join("\n")}`);
  return parts.join("\n\n");
}

/** Recovery score, strain and sleep need for the AI coach: the last 14 days, each value with its source. */
function scoresFor(ctx: CoachContext) {
  const s = ctx.state.strain;
  if (!s) return null;
  return {
    note: "Summit calculations from Garmin data: recovery 0–100 where 50 is the athlete's usual; strain is Banister TRIMP of recorded activities only (no all-day heart rate in the API).",
    sex: `${s.sex} (${s.sexSource})`, maxHr: `${s.maxHr} bpm (${s.maxHrSource})`, coverage: s.coverage,
    days: s.days.slice(-14).map((d) => ({
      date: d.date,
      recovery: d.recovery.score === null ? { score: null, why: d.recovery.notes[0] ?? null } : { score: d.recovery.score, confidence: d.recovery.confidence, inputs: Object.fromEntries(d.recovery.components.filter((c) => c.value !== null).map((c) => [c.key, { value: c.value, usual: c.baseline, z: c.z, source: c.source }])) },
      strainTrimp: d.strain.trimp, strainLevel: d.strain.level,
      sleep: { hours: d.sleep.actualHours, needSummit: d.sleep.needHours, needGarmin: d.sleep.garminNeedHours, debt7Nights: d.sleep.debtHours, partialRecording: d.sleep.partial || undefined },
    })),
    strainVsRecovery: s.strainVsRecovery, sleepVsPerformance: s.sleepVsPerformance,
  };
}

/** The last 14 days of Garmin daily data and the last 6 runs, as recorded (null = not recorded). */
function recentData(ctx: CoachContext) {
  const trimp = new Map((ctx.state.strain?.activities ?? []).map((t) => [t.id, t.trimp]));
  return {
    source: "garmin (daily) / garmin + FIT (runs); TRIMP is a Summit calculation",
    days: ctx.metrics.filter((m) => m.date <= ctx.today).slice(-14).map((m) => ({ date: m.date, hrv: m.hrv, restingHr: m.restingHeartRate, sleepHours: m.sleep.durationHours === null ? null : Math.round(m.sleep.durationHours * 100) / 100, sleepScore: m.sleep.score, respiration: m.sleep.respirationRate ?? null, stress: m.stressScore })),
    runs: ctx.activities.filter((x) => x.type === "running" && x.date <= ctx.today).sort((x, y) => y.date.localeCompare(x.date)).slice(0, 6).map((x) => ({ date: x.date, title: x.title, km: x.distanceKm === null ? null : Math.round(x.distanceKm * 10) / 10, pace: pace(x.avgPaceSecondsPerKm ?? null), avgHr: x.avgHeartRate, trimp: trimp.has(x.id) ? Math.round(trimp.get(x.id) ?? 0) : null, garminLoad: x.trainingLoad === null ? null : Math.round(x.trainingLoad) })),
  };
}

/** Only what the mode needs, for the AI coach. */
export function evidencePack(x: StructuredAnswer, ctx: CoachContext) {
  const a = ctx.assessment, p = ctx.programme;
  const base = {
    asOf: ctx.today, mode: x.mode, demo: ctx.demo || undefined,
    athlete: { level: a.level, numbers: a.numbers, limiters: a.limiters, strengths: a.strengths, gaps: a.gaps.map((g) => `${g.item}: ${g.why}`) },
    programme: p ? { goal: p.goal, approach: p.approach.title, phase: p.block.title, week: p.block.week, criteria: p.block.criteria, decision: p.decision, thisWeek: p.thisWeek, nextSessions: p.weeks.flatMap((w) => w.sessions).filter((s) => s.date >= ctx.today).slice(0, 6).map((s) => ({ date: s.date, name: s.name, main: s.structure.main, pace: s.structure.pace, hr: s.structure.hr })) } : null,
    insights: ctx.insights.filter((t) => t.resolvedOn === null || t.resolvedOn > shiftDate(ctx.today, -14)).map((t) => ({ title: t.title, status: t.resolvedOn ? "resolved" : t.status, since: t.firstSeen, detail: t.detail, tone: t.tone })),
    dataLimits: x.limits,
    scores: scoresFor(ctx),
    racePlan: p?.race ? { goal: p.race.goal, label: p.race.label, status: p.race.status, weeksToRace: p.race.weeksToRace, weekOfPlan: p.race.weekOfPlan, planWeeks: p.race.planWeeks, planStart: p.race.planStart, phases: p.race.phases.map((ph) => ({ phase: p.race!.phaseTitles[ph.phase], start: ph.start, weeks: ph.weeks })), pace: p.race.pace, target: p.race.target, warnings: p.race.warnings, source: "summit" } : null,
    recentData: recentData(ctx),
    summitAnalysis: { direct: x.direct, evidence: x.evidence.map(({ label, value, source }) => ({ label, value, source })), comparison: x.comparison, interpretation: x.interpretation, recommendations: x.recommendations, monitor: x.monitor },
    coachingMemory: { notes: x.memoryNotes, recommendations: ctx.memory.slice(0, 20).map((m) => ({ text: m.text, status: m.status, firstGiven: m.firstGiven, lastGiven: m.lastGiven, times: m.times, note: m.note ?? undefined })) },
  };
  const extra: Record<string, unknown> = {};
  if (x.mode === "monthly" || x.mode === "plateau" || x.mode === "aerobic") {
    const end = ctx.today, mid = shiftDate(end, -30), start = shiftDate(end, -60);
    extra.last30vsPrevious30 = comparePeriods(ctx.analysis.runs, ctx.metrics, { start: shiftDate(mid, 1), end, label: "last 30 days" }, { start, end: mid, label: "previous 30 days" }, ctx.residualOf);
    extra.model = ctx.state.model ? { runs: ctx.state.model.runs, r2: ctx.state.model.r2, effects: ctx.state.model.effects } : null;
  }
  if (x.mode === "marathon" || x.mode === "block") {
    extra.potential = a.potential;
    extra.roadmap = p?.roadmap.map((r) => ({ phase: r.title, status: r.status, weeks: r.weeks }));
    extra.horizon = p?.horizon;
  }
  if (x.mode === "recovery" || x.mode === "daily") extra.recovery = { readiness: ctx.state.readiness, sleep28: ctx.state.recovery.sleep28, response: ctx.state.recovery.response, drivers: ctx.state.drivers };
  if (x.mode === "mechanics") extra.mechanics = a.groups.find((g) => g.title.startsWith("Running mechanics"));
  if (x.mode === "activity") extra.activity = ctx.recentReports[0] ? { headline: ctx.recentReports[0].headline, conclusions: ctx.recentReports[0].conclusions.map((c) => ({ tone: c.tone, text: c.text })), comparisons: ctx.recentReports[0].comparisons.map((c) => ({ label: c.label, value: c.display, median: c.peerDisplay, verdict: c.verdict })), expectedHr: ctx.recentReports[0].expectedHr } : null;
  if (x.mode === "weekly") extra.weeklyReport = ctx.reports.find((r) => r.kind === "weekly");
  if (x.mode === "monthly") extra.monthlyReport = ctx.reports.find((r) => r.kind === "monthly");
  return { ...base, ...extra, units: "km, min/km, bpm" };
}

export const SUGGESTED_QUESTIONS = [
  "Should I run easy or do intervals tomorrow?",
  "What should I focus on this week?",
  "Am I improving compared with last month?",
  "Why is my pace not improving?",
  "Is my heart rate improving at the same pace?",
  "What is my biggest weakness right now?",
  "Should I increase my weekly mileage?",
  "How has my cadence changed?",
  "What did my last long run tell us?",
  "Am I ready for a faster training block?",
  "How far am I from being marathon-ready?",
  "Am I recovering properly?",
];
