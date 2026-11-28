import { useState } from "react";
import type { Session, WeekPlan } from "../analytics/programme";

const DAY = (date: string) => new Date(date + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export function SessionCard({ s, open, onToggle }: { s: Session; open: boolean; onToggle: () => void }) {
  const st = s.structure;
  return (
    <div className={`session session-${s.type}`}>
      <button className="session-head" onClick={onToggle} aria-expanded={open}>
        <span className="session-day">{DAY(s.date)}</span>
        <span className="session-name"><b>{s.name}</b>{st.distanceKm ? <span className="muted"> · {st.distanceKm} km</span> : st.durationMin ? <span className="muted"> · {st.durationMin} min</span> : null}</span>
        <span className="pill">{st.objective}</span>
      </button>
      {open && (
        <dl className="session-body">
          {st.warmup && <div><dt>Warm-up</dt><dd>{st.warmup}</dd></div>}
          <div><dt>Main</dt><dd>{st.main}</dd></div>
          {st.recoveries && <div><dt>Recoveries</dt><dd>{st.recoveries}</dd></div>}
          {st.cooldown && <div><dt>Cool-down</dt><dd>{st.cooldown}</dd></div>}
          {st.pace && <div><dt>Pace</dt><dd>{st.pace}</dd></div>}
          {st.hr && <div><dt>Heart rate</dt><dd>{st.hr}</dd></div>}
          <div><dt>Develops</dt><dd>{st.develops}</dd></div>
          <div><dt>Why this</dt><dd>{st.why}</dd></div>
        </dl>
      )}
    </div>
  );
}

export function WeekSessions({ week, title }: { week: WeekPlan; title: string }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <b>{title}</b>
        <span className="pills"><span className="pill">{week.targetKm} km target</span><span className="pill">{week.runs} runs</span>{week.deload && <span className="pill pill-accent">easier week</span>}</span>
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>{week.focus}</p>
      <div className="rows">
        {week.sessions.length ? week.sessions.map((s) => <SessionCard key={s.date + s.type} s={s} open={open === s.date + s.type} onToggle={() => setOpen(open === s.date + s.type ? null : s.date + s.type)} />) : <p className="muted small">Nothing left to plan this week.</p>}
      </div>
    </div>
  );
}

