import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { READINESS_RULES } from "../analytics/recovery";
import { powerEconomy, weeklyTotals } from "../analytics/definitions";
import type { FocusItem, NextSession, State } from "../analytics/state";
import type { TrackedInsight } from "../analytics/insights";
import { ExplainPanel, type Explanation } from "../components/Explain";
import { Icon } from "../components/Icon";
import { DataState, Section } from "../components/PageUI";
import { SessionCard } from "../components/Sessions";
import { Sparkline } from "../components/Sparkline";
import { TrendPanel } from "../components/TrendPanel";
import { judgeTrend } from "../lib/trend";
import { BigNumber, DeltaPill, DotGrid, GoalBar } from "../components/Viz";
import { formatDuration, formatPace, shiftDate, weekStart } from "../lib/dates";
import { isMeasured } from "../lib/measurements";
import { useAnalysis } from "../lib/useAnalysis";

const VERDICT = { ready: "Ready for quality", easy: "Easy only", rest: "Rest / very easy", unknown: "Not enough overnight data" };
const EASY = ["easy", "recovery", "steady"];
const paceText = (s: number) => formatPace(s).replace(" /km", "");
const nextExplanation = (next: NextSession, state: State): Explanation => ({
  title: `Next session: ${next.title}`,
  now: state.readiness ? [
    ...state.readiness.signals.filter((s) => s.value !== null).map((s) => ({ label: `${s.label} (60-day baseline ${s.baseline ?? "—"})`, value: `${s.value}${s.unit ? " " + s.unit : ""} · ${s.status}` })),
    { label: "Days since last hard session", value: state.readiness.load.daysSinceHard === null ? "—" : String(state.readiness.load.daysSinceHard) },
    { label: "7-day load vs 28-day", value: state.readiness.load.ratio === null ? "—" : `${state.readiness.load.ratio}x` },
  ] : [],
  instead: <>{next.title}{next.details.length ? <ul>{next.details.map((d) => <li key={d}>{d}</li>)}</ul> : null}{next.instead && <p className="warn">Instead of your planned {next.instead.planned}: {next.instead.reason}</p>}</>,
  why: <ul>{next.why.map((w) => <li key={w}>{w}</li>)}</ul>,
  rule: READINESS_RULES,
});
const focusExplanation = (f: FocusItem): Explanation => ({ title: `Priority ${f.rank}: ${f.title}`, now: f.now, instead: <>{f.instead}<p className="muted">{f.howOften}</p></>, why: f.why, evidence: f.evidence, expected: f.expected, measure: f.measure });
/** Most important insight: new or worsening problems first, then continuing problems, then good news. */
const rank = (t: TrackedInsight) => (t.tone === "bad" ? (t.status === "new" || t.status === "worsening" ? 0 : 1) : t.tone === "good" && t.status === "improving" ? 2 : 3) * 10 + (t.confidence === "high" ? 0 : t.confidence === "medium" ? 1 : 2);
const STATUS_PILL: Record<string, string> = { new: "pill-accent", worsening: "pill-bad", improving: "pill-good", resolved: "pill-good", continuing: "", inconclusive: "" };

export function OverviewPage() {
  const { data, analysis } = useAnalysis();
  const navigate = useNavigate();
  const [explain, setExplain] = useState<Explanation | null>(null);
  const [openNext, setOpenNext] = useState(true);
  const state = data.analysis, c = data.coaching;
  if (data.loading || data.error || !analysis)
    return (
      <div className="page">
        <h1>Overview</h1>
        <DataState {...data} empty={!analysis} emptyText={data.source === "personal" ? "No personal data yet. Add your Garmin key in Settings and sync." : undefined} />
      </div>
    );
  const today = c?.asOf ?? analysis.end;
  const weeks = weeklyTotals(data.activities, today, 27).filter((w) => !w.partial);
  const kmNow = c?.assessment.numbers.weekly4w ?? null;
  const kmBefore = weeks.length >= 8 ? weeks.slice(-8, -4).reduce((s, w) => s + w.km, 0) / 4 : null;
  const item = (key: string) => c?.assessment.groups.flatMap((g) => g.items).find((i) => i.key === key);
  const vo2 = item("vo2"), easyPace = item("easyPace");
  const hrv = state?.readiness?.signals.find((s) => s.key === "hrv");
  const fitness = state?.model?.effects.find((e) => e.key === "time");
  const p = c?.programme;
  // The next session in the calendar, yours or the coach's.
  const ranToday = data.activities.some((a) => a.type === "running" && a.date === today);
  const nextPlan = data.plans.filter((x) => x.status === "planned" && x.type !== "strength" && x.type !== "rest" && (ranToday ? x.date > today : x.date >= today)).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;
  const next = nextPlan?.structure ? { date: nextPlan.date, type: nextPlan.type, name: nextPlan.name, structure: nextPlan.structure } : null;
  const topInsight = c ? [...c.insights].filter((t) => t.resolvedOn === null && t.tone !== "neutral").sort((a, b) => rank(a) - rank(b))[0] : undefined;
  const recent = analysis.runs.filter((r) => r.run.date > shiftDate(today, -180));
  const easyRuns = recent.filter((r) => EASY.includes(r.kind));
  const run = (r: (typeof recent)[number], y: number | null | undefined) => ({ x: r.run.date, y: y ?? null, id: r.run.id, note: `${r.run.title} · ${(r.run.distanceKm ?? 0).toFixed(1)} km · ${r.kind}` });
  const thisWeek = weekStart(today);
  const weekDays = Array.from({ length: 7 }, (_, i) => shiftDate(thisWeek, i));
  const open = (id: string) => navigate(`/activities/${encodeURIComponent(id)}`);
  const hrvDays = data.metrics.filter((m) => m.date > shiftDate(today, -180));

  return (
    <div className="page">
      <div className="page-heading">
        <h1>Overview <small>As of {today}. Everything is recomputed after every sync.</small></h1>
        <Link className="btn" to="/coach"><Icon name="spark" />Ask the coach</Link>
      </div>
      {!state && <div className="sec"><p className="muted" style={{ margin: 0 }}>{data.analysisError ? `The analysis could not be loaded: ${data.analysisError}` : "Loading the analysis…"}</p></div>}

      <h2 className="section-title">How you are performing</h2>
      <div className="stat-grid">
        <div className="stat">
          <span className="stat-label">Current running fitness</span>
          <strong>{c?.assessment.vdot ? `VDOT ${c.assessment.vdot.value}` : "—"}</strong>
          <small>{c?.assessment.vdot ? `5K ≈ ${formatDuration(c.assessment.potential[0].equivalentSeconds)} · ${c.assessment.vdot.certainty} certainty` : "Needs a hard effort"}</small>
        </div>
        <div className="stat">
          <span className="stat-label">Weekly distance (4 weeks)</span>
          <div className="row" style={{ alignItems: "baseline" }}><strong>{kmNow === null ? "—" : `${kmNow.toFixed(1)} km`}</strong>{kmNow !== null && kmBefore ? <DeltaPill text={`${kmNow >= kmBefore ? "+" : ""}${Math.round(((kmNow - kmBefore) / kmBefore) * 100)}%`} good={kmNow >= kmBefore} /> : null}</div>
          <Sparkline data={weeks.slice(-26).map((w) => w.km)} width={180} height={24} color="var(--accent)" />
        </div>
        <div className="stat">
          <span className="stat-label">Pace progression (easy runs)</span>
          <strong>{easyPace?.value ?? "—"}</strong>
          <small>{easyPace?.trend ? easyPace.trend.text : "no clear trend"}; heart rate at same pace {fitness ? `${fitness.bpm > 0 ? "+" : ""}${fitness.bpm.toFixed(1)} bpm/month${fitness.clear ? "" : " (not clear)"}` : "—"}</small>
        </div>
        <div className="stat">
          <span className="stat-label">VO2 max (Garmin)</span>
          <strong>{vo2?.value ?? "—"}</strong>
          <small>{vo2?.detail.split(".")[0] ?? ""}</small>
        </div>
        <div className="stat">
          <span className="stat-label">Longest recent run</span>
          <strong>{c ? `${c.assessment.numbers.longest8w.toFixed(1)} km` : "—"}</strong>
          <small>last 8 weeks{c?.assessment.numbers.longest4w != null ? ` · ${c.assessment.numbers.longest4w} km in 4 weeks` : ""}</small>
        </div>
        <div className="stat">
          <span className="stat-label">Recovery</span>
          <strong><span className={`verdict v-${state?.readiness?.verdict ?? "unknown"}`}>{VERDICT[state?.readiness?.verdict ?? "unknown"]}</span></strong>
          <small>HRV {hrv?.value ?? "—"} ms vs {hrv?.baseline ?? "—"} baseline · <Link to="/recovery">details</Link></small>
        </div>
      </div>

      <h2 className="section-title">Coaching</h2>
      {p ? (
        <div className="cols-hero">
          <section className="sec card-glow">
            <div className="next">
              <div className="row"><span className="eyebrow"><Icon name="peak" />Phase · week {p.block.week}</span><Link to="/marathon" className="small">Marathon plan →</Link></div>
              <div className="next-title">{p.block.title}</div>
              <p className="small" style={{ color: "var(--soft)", margin: 0 }}>{p.block.objective}</p>
              <GoalBar value={p.block.readinessPct} goal={100} max={100} left={`${p.block.readinessPct}% ready for the next phase`} right={p.milestone ? `next: ${p.milestone.title.toLowerCase()}` : ""} />
              <div className="small"><b>{p.decision.title}.</b> <span className="muted">{p.decision.reasons[0]}</span></div>
            </div>
          </section>
          <section className="sec">
            <div className="eyebrow"><Icon name="target" />Next workout</div>
            {next ? <div style={{ marginTop: 8 }}><SessionCard s={next} open={openNext} onToggle={() => setOpenNext(!openNext)} /></div> : nextPlan ? (
              <div className="effect" style={{ marginTop: 8 }}><header><b>{nextPlan.name}</b><span className="pill">your plan · {nextPlan.date}</span></header><p>{[nextPlan.targetDistanceKm ? `${nextPlan.targetDistanceKm} km` : "", nextPlan.description].filter(Boolean).join(" · ") || "Planned by you."}</p>{p.decision.reasons.find((x) => x.includes(nextPlan.date)) && <p className="warn">{p.decision.reasons.find((x) => x.includes(nextPlan.date))}</p>}</div>
            ) : <p className="muted">Nothing scheduled.</p>}
            {state?.next && <button className="link small mt" onClick={() => setExplain(nextExplanation(state.next!, state))}>Why, given today's readiness?</button>}
          </section>
          <section className="sec">
            <div className="eyebrow"><Icon name="calendar" />This week</div>
            <BigNumber value={p.thisWeek.doneKm} unit={` of ${p.thisWeek.targetKm} km`} className="mid" />
            <div className="weekbar">
              {weekDays.map((d) => {
                const ran = data.activities.some((a) => a.type === "running" && a.date === d);
                const plan = data.plans.find((x) => x.date === d && x.type !== "strength" && x.type !== "rest");
                const cls = ran ? "done" : plan && d < today ? "missed" : "";
                return <span key={d} className={`${cls} ${d === today ? "today" : ""}`} title={plan ? plan.name : ran ? "Run" : "No session"}><b>{new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "narrow", timeZone: "UTC" })}</b>{ran ? "✓" : plan ? plan.type.slice(0, 4) : "·"}</span>;
              })}
            </div>
            <p className="small muted mt" style={{ marginBottom: 0 }}>{p.thisWeek.doneRuns} of {p.thisWeek.plannedRuns} runs. <Link to="/plan">Calendar →</Link></p>
          </section>
        </div>
      ) : <div className="sec"><p className="muted" style={{ margin: 0 }}>Building your programme…</p></div>}

      <div className="cols-wide">
        <Section title="Your three priorities" note="Ranked by impact on your running; recomputed after every sync. Select one for the reasoning.">
          {state?.focus.length ? (
            <div className="rows">
              {state.focus.map((f) => (
                <div className="rowcard" key={f.id}>
                  <span className="rank">{f.rank}</span>
                  <div><div className="title">{f.title}</div><div className="desc">{f.instead}</div><div className="now">{f.now.map((n) => <span key={n.label}>{n.label}: <b className="num">{n.value}</b></span>)}</div></div>
                  <button className="btn" onClick={() => setExplain(focusExplanation(f))}>Why?</button>
                </div>
              ))}
            </div>
          ) : <p className="muted">Nothing in your data calls for a change right now.</p>}
        </Section>
        <Section title="Coach's most important insight" note="Tracked across syncs: new, continuing, improving, worsening or resolved.">
          {topInsight ? (
            <div className="effect">
              <header><b>{topInsight.title}</b><span className={`pill ${STATUS_PILL[topInsight.status]}`}>{topInsight.status === "continuing" ? `since ${topInsight.firstSeen}` : topInsight.status}</span></header>
              <p>{topInsight.detail}</p>
            </div>
          ) : <p className="muted">No insight yet.</p>}
          {c && (
            <ul className="summary mt">
              {c.insights.filter((t) => t !== topInsight && t.tone !== "neutral" && (t.resolvedOn === null || t.resolvedOn > shiftDate(today, -14))).sort((a, b) => rank(a) - rank(b)).slice(0, 5).map((t) => (
                <li key={t.key} className={t.resolvedOn ? "s-good" : t.tone === "bad" ? "s-bad" : "s-good"}>{t.title} <span className={`pill ${STATUS_PILL[t.resolvedOn ? "resolved" : t.status]}`}>{t.resolvedOn ? "resolved" : t.status === "continuing" ? `since ${t.firstSeen}` : t.status}</span></li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <div className="row"><h2 className="section-title">Detailed analytics · last 6 months</h2><Link to="/performance" className="small">Full Performance Analytics →</Link></div>
      <div className="trend-grid">
        <TrendPanel title="Easy-run pace" what="Average pace of each easy, recovery and steady run. Lower is faster."
          why="At the same effort a faster easy pace means better aerobic fitness, but heat, hills and how hard you ran all move it; heart rate at the same pace is the fairer test."
          series={[{ name: "Easy-run pace", type: "scatter", trend: true, color: "var(--series-1)", points: easyRuns.map((r) => run(r, r.run.avgPaceSecondsPerKm)) }]} invertY yFormat={(v) => paceText(v)} onSelect={open}
          verdict={judgeTrend(easyRuns.map((r) => ({ date: r.run.date, value: r.run.avgPaceSecondsPerKm ?? null })), "lower", (v) => `${v.toFixed(0)} s/km`, 3)}
          action="Run easy runs by heart rate (under the zone-2 ceiling), not by pace; pace improves on its own as the base builds." />
        {state?.model && (
          <TrendPanel title="Heart rate at the same pace" what={`Your heart-rate model's prediction at ${state.model.timeline.speedKmh.toFixed(1)} km/h, average temperature and climb, refitted every two weeks.`}
            why="The cleanest aerobic-fitness measure available: it controls for speed, heat, hills and date. Falling means fitter."
            series={[{ name: "Heart rate at fixed speed", color: "var(--series-3)", trend: true, points: state.model.timeline.points.map((x) => ({ x: x.date, y: x.hr })) }]} yFormat={(v) => `${v.toFixed(0)} bpm`}
            verdict={judgeTrend(state.model.timeline.points.map((x) => ({ date: x.date, value: x.hr })), "lower", (v) => `${v.toFixed(1)} bpm`, 0.3)}
            action={`More regular easy running is what moves it. The model is fitted on ${state.model.runs} easy runs; more easy runs also make it more precise.`} />
        )}
        <TrendPanel title="Cadence" what="Average steps per minute of each run: easy runs and harder runs separately."
          why="Cadence rises with speed, so it only means something at comparable pace. A falling cadence at the same pace, or late in long runs, can indicate fatigue."
          series={[{ name: "Easy", type: "scatter", color: "var(--series-1)", points: easyRuns.map((r) => run(r, r.run.cadenceSpm)) }, { name: "Other", type: "scatter", color: "var(--series-3)", points: recent.filter((r) => !EASY.includes(r.kind)).map((r) => run(r, r.run.cadenceSpm)) }]} yFormat={(v) => `${v.toFixed(0)} spm`} onSelect={open}
          verdict={judgeTrend(easyRuns.map((r) => ({ date: r.run.date, value: r.run.cadenceSpm ?? null })), null, (v) => `${v.toFixed(1)} spm`, 1)}
          action={item("cadence")?.detail ?? "No change needed unless cadence drops late in runs."} />
        <TrendPanel title="Stride length" what="Average stride length of each run."
          why="Speed is cadence × stride length. Stride lengthens as you get fitter and stronger at the same effort; compare at similar pace."
          series={[{ name: "Stride length", type: "scatter", trend: true, color: "var(--series-2)", points: recent.map((r) => run(r, r.run.strideLengthM)) }]} yFormat={(v) => `${v.toFixed(2)} m`} onSelect={open}
          verdict={judgeTrend(easyRuns.map((r) => ({ date: r.run.date, value: r.run.strideLengthM ?? null })), null, (v) => `${v.toFixed(3)} m`, 0.01)}
          action="Strength work and hill sprints in the plan develop stride power; don't lengthen your stride on purpose." />
        {recent.some((r) => isMeasured(r.run.powerW)) && (
          <TrendPanel title="Running economy (metres per kilojoule)" what="Distance covered per kilojoule of Garmin running power on easy runs."
            why="More metres for the same energy means better economy. Garmin power is a model, so trends matter more than single values."
            series={[{ name: "m/kJ", type: "scatter", trend: true, color: "var(--series-4)", points: easyRuns.map((r) => run(r, powerEconomy(r.run))) }]} yFormat={(v) => `${v.toFixed(1)} m/kJ`} onSelect={open}
            verdict={judgeTrend(easyRuns.map((r) => ({ date: r.run.date, value: powerEconomy(r.run) })), "higher", (v) => `${v.toFixed(2)} m/kJ`, 0.05)}
            action="Economy improves with volume, strides and strength work over months." />
        )}
        <TrendPanel title="Endurance: longest run each week" what="Longest single run of each complete week."
          why="The long run builds the endurance a marathon needs; it should grow gradually and regularly."
          series={[{ name: "Longest run", type: "bar", color: "var(--series-3)", points: weeks.slice(-26).map((w) => ({ x: w.start, y: w.longest || null })) }]} yFormat={(v) => `${v.toFixed(0)} km`}
          verdict={judgeTrend(weeks.slice(-26).map((w) => ({ date: w.start, value: w.longest })), "higher", (v) => `${v.toFixed(1)} km`, 0.3)}
          action={p ? `The plan sets next week's long run at ${p.weeks[1].sessions.find((s) => s.type === "long")?.structure.distanceKm ?? "—"} km and extends it when heart-rate drift stays under 5%.` : "Extend the long run by 1–1.5 km a week."} />
        <TrendPanel title="Training load per week" what="Sum of Garmin's training load for each complete week's runs."
          why="Load should rise gradually with easier weeks in between; spikes after quiet weeks are when injuries and fatigue happen."
          series={[{ name: "Load", type: "bar", color: "var(--series-5)", points: analysis.weeks.filter((w) => !w.partial).slice(-26).map((w) => ({ x: w.start, y: w.load })) }]} yFormat={(v) => v.toFixed(0)}
          verdict={judgeTrend(analysis.weeks.filter((w) => !w.partial).slice(-26).map((w) => ({ date: w.start, value: w.load })), "higher", (v) => v.toFixed(0), 5)}
          action={`Now ${analysis.loadState.status} for you (7 vs 28 days). The programme raises volume about 5–10% a week with an easier 4th week.`} />
        <TrendPanel title="Recovery: overnight HRV" what="Garmin's nightly HRV (rMSSD)."
          why="HRV falls when the body is under strain (training, poor sleep, illness, alcohol). Trends against your own baseline matter, single nights don't."
          series={[{ name: "HRV", color: "var(--series-1)", trend: true, points: hrvDays.map((m) => ({ x: m.date, y: m.hrv ?? null })) }]} yFormat={(v) => `${v.toFixed(0)} ms`}
          verdict={judgeTrend(hrvDays.map((m) => ({ date: m.date, value: m.hrv ?? null })), "higher", (v) => `${v.toFixed(1)} ms`, 0.5)}
          action={c?.insights.some((t) => t.key === "wear" && t.resolvedOn === null) ? "Wear the watch overnight: missing nights leave gaps here and in readiness." : "Keep sleep regular; the plan eases off automatically when HRV drops."} />
      </div>

      {state && (
        <Section title="Last 26 weeks, day by day" note="One column per week (Monday at the top). Dot size is distance; the ring is that morning's recovery verdict.">
          <DotGrid days={state.days} />
        </Section>
      )}
      <ExplainPanel explanation={explain} onClose={() => setExplain(null)} />
    </div>
  );
}
