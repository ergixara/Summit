import { Link } from "react-router-dom";
import type { AssessmentItem } from "../analytics/assessment";
import { weeklyTotals } from "../analytics/definitions";
import { Chart } from "../components/Chart";
import { Icon } from "../components/Icon";
import { DataState, Section, SourceTag } from "../components/PageUI";
import { RacePlanCard } from "../components/RacePlan";
import { WeekSessions } from "../components/Sessions";
import { BigNumber, GoalBar } from "../components/Viz";
import { formatDuration, formatPace } from "../lib/dates";
import { useAnalysis } from "../lib/useAnalysis";

const CERTAINTY: Record<string, string> = { high: "pill-good", medium: "pill-accent", low: "pill-warn", none: "pill-bad" };

function ItemRow({ i }: { i: AssessmentItem }) {
  return (
    <div className="assess-row">
      <div><b>{i.label}</b> <SourceTag source={i.source} /><div className="small muted">{i.detail}</div></div>
      <div className="assess-value"><span className="num"><b>{i.value}</b></span>
        <span className="pills" style={{ justifyContent: "flex-end" }}>
          <span className={`pill ${CERTAINTY[i.certainty]}`}>{i.certainty === "none" ? "no data" : `${i.certainty} certainty`}</span>
          {i.trend && <span className={`pill ${i.trend.tone === "good" ? "pill-good" : i.trend.tone === "bad" ? "pill-bad" : ""}`}>{i.trend.text}</span>}
        </span>
      </div>
    </div>
  );
}

export function MarathonPage() {
  const { data, analysis } = useAnalysis();
  const c = data.coaching;
  if (data.loading || data.error || !analysis || !c)
    return (
      <div className="page">
        <h1>Programme</h1>
        <DataState {...data} empty={!analysis} emptyText="No runs to assess yet." />
        {analysis && !c && <div className="sec"><p className="muted" style={{ margin: 0 }}>{data.analysisError ?? "Building your assessment and programme…"}</p></div>}
      </div>
    );
  const { assessment: a, programme: p } = c;
  const weeks = weeklyTotals(data.activities, c.asOf, 26);
  const targets = new Map(p.history.blocks.flatMap((b) => b.targets).map((t) => [t.week, t.km]));
  const nextPhase = p.roadmap.find((r) => r.status === "next");
  return (
    <div className="page">
      <div className="page-heading">
        <h1>Programme <small>{p.goal}. Assessment and plan recomputed after every sync ({c.asOf}).</small></h1>
      </div>
      {p.race ? <RacePlanCard race={p.race} today={c.asOf} block={p.block} /> : <div className="banner" role="note"><b>No goal race set.</b> The programme builds towards a marathon with no fixed date. <Link to="/settings">Set a goal race</Link> (5K to marathon, date, runs per week) and the plan counts back from race day.</div>}

      <div className="cols-hero">
        <section className="sec card-glow">
          <div className="eyebrow"><Icon name="target" />Current phase · week {p.block.week} of {p.block.weeks[0]}–{p.block.weeks[1]}</div>
          <div className="next-title">{p.block.title}</div>
          <p style={{ color: "var(--soft)", margin: 0 }}>{p.block.objective}</p>
          <GoalBar value={p.block.readinessPct} goal={100} max={100} left={`${p.block.readinessPct}% of exit criteria met`} right={nextPhase ? `then ${nextPhase.title.toLowerCase()}` : "last phase"} />
        </section>
        <section className="sec">
          <div className="eyebrow"><Icon name="bolt" />Next milestone</div>
          <div className="mid" style={{ margin: "6px 0" }}>{p.milestone?.title ?? "—"}</div>
          <p className="small muted">{p.milestone?.detail}</p>
          <div className="eyebrow" style={{ marginTop: 12 }}>Level</div>
          <p style={{ margin: "4px 0 0" }}><b>{a.level.label}</b> <span className="small muted">{a.level.detail}</span></p>
        </section>
        <section className="sec">
          <div className="eyebrow"><Icon name="peak" />{p.race && p.race.status !== "after-race" ? "Time to race day" : "Distance to the marathon start line"}</div>
          {p.race && p.race.status !== "after-race" ? <BigNumber value={p.race.weeksToRace} digits={0} unit={p.race.weeksToRace === 1 ? "week" : "weeks"} className="mid" /> : <BigNumber value={`${p.horizon.minMonths}–${p.horizon.maxMonths}`} unit="months" className="mid" />}
          <p className="small muted">{p.horizon.note}</p>
          <GoalBar value={Math.round(a.endurance.marathon * 100)} goal={100} max={100} left={`Marathon endurance readiness ${Math.round(a.endurance.marathon * 100)}%`} right={`half ${Math.round(a.endurance.half * 100)}%`} />
        </section>
      </div>

      <Section title={`Plan decision · ${p.decision.date}: ${p.decision.title}`} note="Re-evaluated after every sync from completed and missed sessions, readiness, HRV, load, long-run drift and mechanics.">
        <ul className="summary">{p.decision.reasons.map((r) => <li key={r} className={/not|low|over|drop|reduc|missed|longer than|hard session/i.test(r) ? "s-warn" : ""}>{r}</li>)}</ul>
        {p.decision.changes.length > 0 && <div className="pills mt">{p.decision.changes.map((x) => <span key={x} className="pill pill-accent">{x}</span>)}</div>}
        <div className="pills mt">{p.decision.signals.map((s) => <span key={s.label} className={`pill ${s.status === "good" ? "pill-good" : s.status === "bad" ? "pill-bad" : ""}`}>{s.label}: {s.value}</span>)}</div>
      </Section>

      <div className="cols-2">
        <Section title="This week" note={`Week of ${p.weeks[0].start}. ${p.thisWeek.doneKm} of ${p.thisWeek.targetKm} km done, ${p.thisWeek.doneRuns} runs. Sessions are in the Plan calendar; select one for its structure.`}>
          <WeekSessions week={p.weeks[0]} title={`Week ${p.weeks[0].blockWeek} of ${p.block.title.toLowerCase()}`} />
        </Section>
        <Section title="Next week" note="Recomputed after each sync: it changes when you miss sessions, recover poorly or progress faster.">
          <WeekSessions week={p.weeks[1]} title={`Week ${p.weeks[1].blockWeek}`} />
        </Section>
      </div>

      <Section title={p.race && p.race.status !== "after-race" ? `The road to ${p.race.goal.name || `your ${p.race.label.toLowerCase()}`}` : "The road to the marathon"} note={p.approach.title}>
        <ol className="roadmap">
          {p.roadmap.filter((r) => r.status !== "skipped").map((r, i) => (
            <li key={r.key + i} className={`road-${r.status}`}>
              <span className="road-dot" />
              <div><b>{r.title}</b> <span className="small muted">{r.weeks[0] === r.weeks[1] ? r.weeks[0] : `${r.weeks[0]}–${r.weeks[1]}`} weeks{r.started ? ` · ${r.status === "current" || r.status === "done" ? "since" : "from"} ${r.started}` : ""}{r.ended ? ` to ${r.ended}` : ""}</span><div className="small" style={{ color: "var(--soft)" }}>{r.objective}</div>{r.why && r.status !== "current" && <div className="small muted">{r.why}</div>}</div>
            </li>
          ))}
        </ol>
        <h3 className="sub">Why this order</h3>
        <ul className="small" style={{ color: "var(--soft)" }}>{p.approach.why.map((w) => <li key={w}>{w}</li>)}</ul>
        {p.roadmap.some((r) => r.status === "skipped") && <p className="small muted">Skipped: {p.roadmap.filter((r) => r.status === "skipped").map((r) => `${r.title} (${r.why})`).join(" ")}</p>}
      </Section>

      <div className="cols-wide">
        <Section title={`${p.block.title} phase: how it works`}>
          <div className="cols-2">
            <div><h3 className="sub" style={{ marginTop: 0 }}>Weekly structure</h3><ul className="small">{p.block.structure.map((x) => <li key={x}>{x}</li>)}</ul>
              <h3 className="sub">Key workouts</h3><ul className="small">{p.block.keyWorkouts.map((x) => <li key={x}>{x}</li>)}</ul></div>
            <div><h3 className="sub" style={{ marginTop: 0 }}>Expected adaptations</h3><ul className="small">{p.block.adaptations.map((x) => <li key={x}>{x}</li>)}</ul>
              <h3 className="sub">Recovery</h3><p className="small">{p.block.recovery}</p></div>
          </div>
        </Section>
        <Section title="Exit criteria" note="The phase ends when these are met (and its minimum length has passed), not after a fixed number of weeks.">
          <div className="rows">{p.block.criteria.map((x) => (
            <div className="rowcard" key={x.label} style={{ gridTemplateColumns: "auto 1fr auto" }}>
              <span className={`dot ${x.met ? "dot-good" : "dot-bad"}`} />
              <div><div className="title" style={{ fontWeight: 500 }}>{x.label}</div><div className="desc">target {x.target}</div></div>
              <span className={`pill ${x.met ? "pill-good" : "pill-bad"}`}>{x.current}</span>
            </div>
          ))}</div>
        </Section>
      </div>

      <Section title="Race potential" note="Equivalent: what your current speed (VDOT) is worth with full distance-specific training. Realistic now: adjusted for your current endurance (a Summit heuristic). Scenario: VDOT +3, an aspiration, not a prediction.">
        <div className="scroll">
          <table className="t">
            <thead><tr><th>Distance</th><th className="num">Equivalent</th><th className="num">Realistic now</th><th className="num hide-sm">Endurance readiness</th><th className="num hide-sm">Scenario</th><th className="hide-sm">Note</th></tr></thead>
            <tbody>{a.potential.map((x) => (
              <tr key={x.distance}><td><b>{x.distance}</b></td><td className="num">{x.equivalentSeconds ? formatDuration(x.equivalentSeconds) : "—"}</td><td className="num"><b>{x.realisticSeconds ? formatDuration(x.realisticSeconds) : "—"}</b><div className="small muted">{x.realisticSeconds ? formatPace(x.realisticSeconds / (x.metres / 1000)) : ""}</div></td><td className="num hide-sm">{x.enduranceReadiness === null ? "—" : `${Math.round(x.enduranceReadiness * 100)}%`}</td><td className="num muted hide-sm">{x.scenarioSeconds ? formatDuration(x.scenarioSeconds) : "—"}</td><td className="small muted wrap hide-sm">{x.note}</td></tr>
            ))}</tbody>
          </table>
        </div>
        {a.vdot && <p className="small muted mt">Based on VDOT {a.vdot.value} from {a.vdot.basis} ({a.vdot.date}), {a.vdot.certainty} certainty.</p>}
      </Section>

      <div className="cols-2">
        <Section title="Weekly distance" note="Complete weeks against the programme's targets (dashed).">
          <Chart label="Weekly distance and targets" height={200} yFormat={(v) => `${v.toFixed(0)} km`} series={[{ name: "Ran", type: "bar", color: "var(--series-1)", points: weeks.map((w) => ({ x: w.start, y: w.km, note: `${w.runs} runs` })) }, { name: "Target", dashed: true, color: "var(--series-5)", points: weeks.map((w) => ({ x: w.start, y: targets.get(w.start) ?? null })) }]} />
        </Section>
        <Section title="Long-run progression" note="Longest run each week. Marathon builds reach 30+ km; the programme extends it about 1–1.5 km a week when heart-rate drift stays under 5%.">
          <Chart label="Longest run per week" height={200} yFormat={(v) => `${v.toFixed(0)} km`} series={[{ name: "Longest run", color: "var(--series-3)", points: weeks.map((w) => ({ x: w.start, y: w.longest || null })) }]} />
        </Section>
      </div>

      <div className="cols-wide">
        <Section title="Fitness assessment" note="Everything your history says about current fitness, with how certain each conclusion is. Mechanics trends are judged at the same speed.">
          {a.groups.map((g) => (
            <details key={g.title} className="assess-group" open={g.title.startsWith("Volume") || g.title.startsWith("Heart")}>
              <summary>{g.title}</summary>
              {g.items.map((i) => <ItemRow key={i.key} i={i} />)}
            </details>
          ))}
        </Section>
        <div className="page" style={{ gap: 16 }}>
          <Section title="Main limiters">
            <ul className="summary">{a.limiters.map((x) => <li key={x} className="s-bad">{x}</li>)}</ul>
            {a.strengths.length > 0 && <><h3 className="sub">Strengths</h3><ul className="summary">{a.strengths.map((x) => <li key={x} className="s-good">{x}</li>)}</ul></>}
          </Section>
          <Section title="Missing information and uncertainty">
            <div className="rows">{a.gaps.map((g) => <div key={g.item} className="effect"><header><b>{g.item}</b></header><p>{g.why}</p><p className="muted">{g.fix}</p></div>)}</div>
          </Section>
          {a.benchmark && (
            <Section title={`Recommended benchmark: ${a.benchmark.test}`} note={a.benchmark.why}>
              <ol className="small">{a.benchmark.protocol.map((x) => <li key={x}>{x}</li>)}</ol>
              <p className="small muted">Measures: {a.benchmark.measures.join("; ")}.</p>
            </Section>
          )}
        </div>
      </div>

      {p.history.evaluations.length > 1 && (
        <Section title="Plan history" note="Every evaluation that changed something.">
          <div className="scroll">
            <table className="t"><tbody>{[...p.history.evaluations].reverse().slice(0, 20).map((e, i) => <tr key={i}><td className="nowrap">{e.date}</td><td><b>{e.title}</b><div className="small muted">{e.reasons[0]}</div></td></tr>)}</tbody></table>
          </div>
        </Section>
      )}
      <p className="small muted">Sessions live in the <Link to="/plan">Plan</Link> calendar. Move or edit one and it becomes your own: the coach plans around it.</p>
    </div>
  );
}
