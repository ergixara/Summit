import { Link } from "react-router-dom";
import type { Programme } from "../analytics/programme";
import { formatDate, formatDuration, formatPace } from "../lib/dates";
import { Icon } from "./Icon";
import { SourceTag } from "./PageUI";

/** Sunday of a phase's last week. */
const formatEnd = (monday: string) => new Date(Date.parse(monday) + 6 * 86400000).toISOString().slice(0, 10);
const VERDICT_TONE: Record<string, string> = { "within current fitness": "pill-good", realistic: "pill-good", ambitious: "pill-warn", "unlikely by this date": "pill-bad" };
const STATUS_TEXT = { "before-plan": "Race plan not started yet", "in-plan": "In the race plan", "race-week": "Race week", "after-race": "Race done" } as const;

/** The goal race: countdown, phase calendar, race pace from current fitness, target verdict and warnings. */
export function RacePlanCard({ race, today, block }: { race: NonNullable<Programme["race"]>; today: string; block: Programme["block"] }) {
  const days = Math.round((Date.parse(race.goal.date) - Date.parse(today)) / 86400000);
  const total = race.phases.reduce((s, p) => s + p.weeks, 0) || 1;
  return (
    <section className="sec card-glow race-card" aria-labelledby="race-title">
      <div className="row">
        <span className="eyebrow" id="race-title"><Icon name="target" />Goal race · {STATUS_TEXT[race.status]}</span>
        <Link className="small" to="/settings">Change</Link>
      </div>
      <div className="race-head">
        <div>
          <div className="next-title">{race.goal.name || race.label}</div>
          <p className="small muted" style={{ margin: 0 }}>{race.label} · {formatDate(race.goal.date)} · {race.goal.runsPerWeek} runs a week</p>
        </div>
        <div className="race-count"><b>{days >= 0 ? days : "—"}</b><span className="small muted">{days === 1 ? "day" : "days"} to go</span></div>
      </div>
      <div className="phasebar" role="img" aria-label={`Race plan, ${race.planWeeks} weeks: ${race.phases.map((p) => `${race.phaseTitles[p.phase]} ${p.weeks} weeks`).join(", ")}`}>
        {race.phases.map((p) => {
          const current = race.weekOfPlan !== null && today >= p.start && today <= formatEnd(p.end);
          const done = formatEnd(p.end) < today;
          return <span key={p.phase} className={`phase ${current ? "is-current" : done ? "is-done" : ""}`} style={{ flexGrow: p.weeks / total }} title={`${race.phaseTitles[p.phase]}: ${p.weeks} weeks from ${p.start}`}><i>{race.phaseTitles[p.phase]}</i><small>{p.weeks} wk</small></span>;
        })}
      </div>
      {race.status !== "after-race" && block.phase === "rebuild" && <p className="small" style={{ margin: "8px 0 0" }}><span className="pill pill-warn">Now: rebuild</span> Regular running comes first; the race plan's phases continue once three runs a week are back.</p>}
      <p className="small muted" style={{ margin: "6px 0 10px" }}>{race.weekOfPlan ? `Week ${race.weekOfPlan} of ${race.planWeeks}.` : race.status === "before-plan" ? `The ${race.planWeeks}-week plan starts on ${formatDate(race.planStart)}.` : ""} Phases follow Daniels' structure: base, quality work moving from general to race-specific, then a taper.</p>
      <dl className="kv">
        <div><dt>Race pace from current fitness <SourceTag source="summit" /></dt><dd>{race.pace ? <><b>{formatPace(race.pace.paceSeconds)}</b> <span className="muted">VDOT {race.pace.vdot}, {race.pace.certainty} certainty</span></> : "not measured yet"}</dd></div>
        {race.pace && <div><dt>Equivalent time today</dt><dd>{formatDuration(race.pace.equivalentSeconds)}{race.pace.realisticSeconds !== race.pace.equivalentSeconds && <span className="muted"> · {formatDuration(race.pace.realisticSeconds)} with your current endurance</span>}</dd></div>}
        {race.target && <div><dt>Your target</dt><dd><b>{formatDuration(race.target.seconds)}</b> ({formatPace(race.target.paceSeconds)}) {race.target.verdict && <span className={`pill ${VERDICT_TONE[race.target.verdict]}`}>{race.target.verdict}</span>}</dd></div>}
      </dl>
      {race.target && <p className="note">{race.target.note}</p>}
      {race.warnings.length > 0 && <ul className="summary">{race.warnings.map((w) => <li key={w} className="s-warn">{w}</li>)}</ul>}
      <p className="note">Equivalent times are what your current VDOT corresponds to (Daniels' tables), not a prediction. For the half and marathon the second time adds a stated Summit adjustment for missing long-run endurance.</p>
    </section>
  );
}
