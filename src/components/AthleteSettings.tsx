import { useState, type ReactNode } from "react";
import { GOAL_DISTANCES, GOAL_LABEL, type AthleteSettings, type RaceGoal } from "../data/types";
import { localToday } from "../data";
import { useAthleteSettings } from "../lib/useAthleteSettings";
import { Panel } from "./PageUI";

export function AthletePanel({ children }: { children?: ReactNode }) {
  const { settings, error, saving, save } = useAthleteSettings();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <Panel title="Athlete" description="Used by Summit's own calculations. Garmin's Personal API does not report these, so they are set here.">
      {settings && (
        <div className="field">
          <span className="field-label">Sex, for TRIMP coefficients</span>
          <div className="range-select" role="group" aria-label="Sex for TRIMP">
            {([["male", "Male"], ["female", "Female"], [null, "Not set"]] as const).map(([value, label]) => (
              <button key={label} className="btn" disabled={saving} aria-pressed={settings.sex === value} onClick={() => void save({ ...settings, sex: value })}>{label}</button>
            ))}
          </div>
          <small className="muted">Banister's TRIMP weights heart rate differently for men (0.64·e^1.92x) and women (0.86·e^1.67x). When not set, the male form is used and labelled as a default.</small>
        </div>
      )}
      {settings && <GoalForm key={JSON.stringify(settings.goal)} settings={settings} saving={saving} save={save} setMessage={setMessage} />}
      {message && <p className="small" role="status">{message}</p>}
      {saving && <p className="small muted">Saving and recalculating…</p>}
      {error && <p className="small bad" role="alert">{error}</p>}
      {children}
    </Panel>
  );
}

const parseTime = (text: string): number | null => {
  const parts = text.trim().split(":").map(Number);
  if (!text.trim() || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.reduce((total, n) => total * 60 + n, 0);
};
const timeText = (s: number | null) => (s === null ? "" : `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ""}${String(Math.floor((s % 3600) / 60)).padStart(Math.floor(s / 3600) ? 2 : 1, "0")}:${String(Math.round(s % 60)).padStart(2, "0")}`);

/** Goal race: the programme counts back from race day when one is set. */
function GoalForm({ settings, saving, save, setMessage }: { settings: AthleteSettings; saving: boolean; save: (s: AthleteSettings) => Promise<boolean>; setMessage: (m: string | null) => void }) {
  const g = settings.goal;
  const [distance, setDistance] = useState<RaceGoal["distance"]>(g?.distance ?? "10k");
  const [date, setDate] = useState(g?.date ?? "");
  const [name, setName] = useState(g?.name ?? "");
  const [runs, setRuns] = useState(g?.runsPerWeek ?? 4);
  const [weeks, setWeeks] = useState<number | null>(g?.planWeeks ?? null);
  const [target, setTarget] = useState(timeText(g?.targetSeconds ?? null));
  const targetSeconds = parseTime(target);
  const submit = async () => {
    setMessage(null);
    if (target.trim() && targetSeconds === null) return setMessage("Write the target time as h:mm:ss or mm:ss.");
    const ok = await save({ ...settings, goal: { distance, date, name, runsPerWeek: runs, planWeeks: weeks, targetSeconds, setOn: g?.setOn ?? null } });
    if (ok) setMessage("Saved. The programme now plans towards this race.");
  };
  return (
    <div className="field">
      <span className="field-label">Goal race</span>
      <form className="goal-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field-label">Distance<select value={distance} onChange={(e) => setDistance(e.target.value as RaceGoal["distance"])}>{GOAL_DISTANCES.map((d) => <option key={d} value={d}>{GOAL_LABEL[d]}</option>)}</select></label>
        <label className="field-label">Race date<input type="date" required min={localToday()} value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label className="field-label">Name (optional)<input type="text" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. City 10K" /></label>
        <label className="field-label">Runs per week<select value={runs} onChange={(e) => setRuns(Number(e.target.value))}>{[3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        <label className="field-label">Plan length<select value={weeks ?? ""} onChange={(e) => setWeeks(e.target.value ? Number(e.target.value) : null)}><option value="">From now to race day</option>{Array.from({ length: 19 }, (_, i) => i + 6).map((n) => <option key={n} value={n}>{n} weeks</option>)}</select></label>
        <label className="field-label">Target time (optional)<input type="text" inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="h:mm:ss" /></label>
        <div className="row" style={{ gridColumn: "1 / -1", justifyContent: "flex-start" }}>
          <button className="btn btn-primary" type="submit" disabled={saving || !date}>{g ? "Update goal" : "Set goal race"}</button>
          {g && <button className="btn" type="button" disabled={saving} onClick={() => void save({ ...settings, goal: null }).then((ok) => ok && setMessage("Goal removed: back to the open-ended programme."))}>Remove goal</button>}
        </div>
      </form>
      <small className="muted">Paces come from your current fitness (best recent efforts), not from the target time; the plan tells you whether the target fits. The plan length is fixed from the day you set the goal.</small>
    </div>
  );
}
