import { ChevronLeft, ChevronRight, Plus, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { displayStatus, matchCandidates, suggestWeek, WORKOUT_LABEL, type Suggestion } from "../analytics/planning";
import { LOWER_BODY, muscleOf } from "../analytics/strength";
import { DataState, DateLabel, EmptyView, PageHeading, Panel, Tabs } from "../components/PageUI";
import { WeekSessions } from "../components/Sessions";
import { deletePlan, savePlan } from "../data";
import { WORKOUT_TYPES, type Activity, type PlanDraft, type PlannedWorkout, type PlanStatus, type StrengthWorkout } from "../data/types";
import { formatDuration, formatPace, shiftDate, weekStart } from "../lib/dates";
import { displayNumber, isMeasured } from "../lib/measurements";
import { useAnalysis } from "../lib/useAnalysis";

type View = "month" | "week" | "day";
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const localToday = () => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const long = (date: string, options: Intl.DateTimeFormatOptions) => new Date(date + "T00:00:00Z").toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
const summary = (a: Activity) => (isMeasured(a.distanceKm) && a.distanceKm > 0 ? `${a.distanceKm.toFixed(1)} km` : formatDuration(a.durationSeconds));
const parsePace = (text: string): number | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};
const blank = (date: string): PlanDraft => ({ date, name: "", type: "easy", targetDistanceKm: null, targetDurationMin: null, targetPaceSecondsPerKm: null, targetHrZone: null, description: "", objective: "", status: "planned", activityId: null, origin: "manual" });

function PlanDialog({ initial, id, activities, linked, today, onClose }: { initial: PlanDraft; id?: number; activities: Activity[]; linked: Set<string>; today: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(initial);
  const [paceText, setPaceText] = useState(initial.targetPaceSecondsPerKm ? formatDuration(initial.targetPaceSecondsPerKm) : "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const set = <K extends keyof PlanDraft>(key: K, value: PlanDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const number = (value: string) => (value === "" ? null : Number(value));
  const candidates = draft.date <= today ? matchCandidates({ ...draft, id: id ?? 0 }, activities, linked) : [];
  const linkedActivity = activities.find((a) => a.id === draft.activityId);
  const submit = async (next: PlanDraft = draft) => {
    const pace = paceText.trim() ? parsePace(paceText) : null;
    if (paceText.trim() && pace === null) return setError("Enter the target pace as minutes:seconds, for example 5:20.");
    setSaving(true);
    setError("");
    try {
      await savePlan({ ...next, name: next.name.trim() || WORKOUT_LABEL[next.type], targetPaceSecondsPerKm: pace }, id);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The workout could not be saved.");
      setSaving(false);
    }
  };
  return (
    <dialog ref={dialog} className="dialog" onClose={onClose} onClick={(e) => e.target === dialog.current && onClose()}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2>{id ? (initial.origin === "coach" ? `Coach session: ${initial.name}` : "Edit planned workout") : "Plan a workout"}</h2>
        {initial.structure && (
          <div className="match-box">
            <h3>{initial.structure.objective}</h3>
            <dl className="session-body" style={{ padding: 0 }}>
              {initial.structure.warmup && <div><dt>Warm-up</dt><dd>{initial.structure.warmup}</dd></div>}
              <div><dt>Main</dt><dd>{initial.structure.main}</dd></div>
              {initial.structure.recoveries && <div><dt>Recoveries</dt><dd>{initial.structure.recoveries}</dd></div>}
              {initial.structure.cooldown && <div><dt>Cool-down</dt><dd>{initial.structure.cooldown}</dd></div>}
              {initial.structure.pace && <div><dt>Pace</dt><dd>{initial.structure.pace}</dd></div>}
              {initial.structure.hr && <div><dt>Heart rate</dt><dd>{initial.structure.hr}</dd></div>}
              <div><dt>Develops</dt><dd>{initial.structure.develops}</dd></div>
              <div><dt>Why</dt><dd>{initial.structure.why}</dd></div>
            </dl>
            {initial.origin === "coach" && <p className="small muted" style={{ marginTop: 8 }}>Marking it done or skipped keeps it in the programme. Changing its date or type makes it your own session, and the coach plans around it.</p>}
          </div>
        )}
        <div className="form-grid">
          <label className="field-label">
            Workout type
            <select value={draft.type} onChange={(e) => set("type", e.target.value as PlanDraft["type"])}>
              {WORKOUT_TYPES.map((type) => <option key={type} value={type}>{WORKOUT_LABEL[type]}</option>)}
            </select>
          </label>
          <label className="field-label">
            Date
            <input type="date" required value={draft.date} onChange={(e) => e.target.value && set("date", e.target.value)} />
          </label>
          <label className="field-label form-wide">
            Name
            <input value={draft.name} maxLength={120} placeholder={WORKOUT_LABEL[draft.type]} onChange={(e) => set("name", e.target.value)} />
          </label>
          {draft.type !== "rest" && (
            <>
              <label className="field-label">
                Target distance (km)
                <input type="number" min="0" max="500" step="0.1" value={draft.targetDistanceKm ?? ""} onChange={(e) => set("targetDistanceKm", number(e.target.value))} />
              </label>
              <label className="field-label">
                Target duration (min)
                <input type="number" min="0" max="2000" step="1" value={draft.targetDurationMin ?? ""} onChange={(e) => set("targetDurationMin", number(e.target.value))} />
              </label>
              <label className="field-label">
                Target pace (min:sec per km)
                <input value={paceText} placeholder="5:20" inputMode="numeric" onChange={(e) => setPaceText(e.target.value)} />
              </label>
              <label className="field-label">
                Target heart-rate zone
                <select value={draft.targetHrZone ?? ""} onChange={(e) => set("targetHrZone", number(e.target.value))}>
                  <option value="">None</option>
                  {[1, 2, 3, 4, 5].map((zone) => <option key={zone} value={zone}>Zone {zone}</option>)}
                </select>
              </label>
            </>
          )}
          <label className="field-label form-wide">
            Training objective
            <input value={draft.objective} maxLength={200} placeholder="e.g. Aerobic endurance" onChange={(e) => set("objective", e.target.value)} />
          </label>
          <label className="field-label form-wide">
            Description
            <textarea rows={3} value={draft.description} maxLength={2000} placeholder="Warm-up, main set, cool-down…" onChange={(e) => set("description", e.target.value)} />
          </label>
          <label className="field-label">
            Status
            <select value={draft.status} onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value as PlanStatus, activityId: e.target.value === "completed" ? d.activityId : null }))}>
              <option value="planned">Planned</option>
              <option value="completed">Completed</option>
              <option value="skipped">Skipped</option>
              <option value="missed">Missed</option>
            </select>
          </label>
        </div>
        {id !== undefined && draft.type !== "rest" && draft.date <= today && (
          <div className="match-box">
            <h3>Completed activity</h3>
            {linkedActivity ? (
              <p>
                Linked to <Link to={`/activities/${encodeURIComponent(linkedActivity.id)}`}>{linkedActivity.title}</Link> ({summary(linkedActivity)}).{" "}
                <button type="button" className="link-button" onClick={() => void submit({ ...draft, status: "planned", activityId: null })}>Unlink</button>
              </p>
            ) : candidates.length ? (
              <>
                <p>Summit found {candidates.length === 1 ? "an activity" : `${candidates.length} activities`} on this day that could be this workout. Nothing is linked until you confirm.</p>
                <ul>
                  {candidates.map((c) => (
                    <li key={c.activity.id}>
                      <span>
                        <strong>{c.activity.title}</strong> · {summary(c.activity)} · {formatDuration(c.activity.durationSeconds)}
                        <small>{c.fit === "strong" ? "Likely match" : "Possible match"}: {c.note}</small>
                      </span>
                      <button type="button" className="btn" disabled={saving} onClick={() => void submit({ ...draft, status: "completed", activityId: c.activity.id })}>
                        This is it
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>No recorded activity of a matching type on {draft.date}. If you did the workout, sync Garmin; otherwise set the status to skipped or missed.</p>
            )}
          </div>
        )}
        {error && <p role="alert" className="form-error">{error}</p>}
        <div className="dialog-actions">
          {id !== undefined && (
            <button type="button" className="btn btn-danger" disabled={saving} onClick={() => void deletePlan(id).then(onClose).catch(() => setError("The workout could not be deleted."))}>
              Delete
            </button>
          )}
          <span />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={saving}>{id ? "Save changes" : "Add to calendar"}</button>
        </div>
      </form>
    </dialog>
  );
}

interface DayEntries {
  activities: Activity[];
  plans: PlannedWorkout[];
  /** Hevy workouts on days without a Garmin strength activity. */
  lifts: StrengthWorkout[];
}

export function CalendarPage() {
  const { data, analysis } = useAnalysis();
  const navigate = useNavigate();
  const today = localToday();
  const [view, setView] = useState<View>("month");
  const [cursor, setCursor] = useState(today);
  const [editing, setEditing] = useState<{ draft: PlanDraft; id?: number } | null>(null);
  const [proposal, setProposal] = useState<{ suggestions: Suggestion[]; notes: string[]; from: string } | null>(null);
  const [message, setMessage] = useState("");

  const byDate = useMemo(() => {
    const map = new Map<string, DayEntries>();
    const entry = (date: string) => map.get(date) ?? map.set(date, { activities: [], plans: [], lifts: [] }).get(date)!;
    for (const a of data.activities) entry(a.date).activities.push(a);
    for (const p of data.plans) entry(p.date).plans.push(p);
    for (const w of data.strength) if (!entry(w.date).activities.some((a) => a.type === "strength")) entry(w.date).lifts.push(w);
    return map;
  }, [data.activities, data.plans, data.strength]);
  const linked = useMemo(() => new Set(data.plans.map((p) => p.activityId).filter((id): id is string => !!id)), [data.plans]);
  const entries = (date: string): DayEntries => byDate.get(date) ?? { activities: [], plans: [], lifts: [] };

  const monthStart = cursor.slice(0, 7) + "-01";
  const gridStart = view === "month" ? weekStart(monthStart) : weekStart(cursor);
  const weeks = view === "month" ? 6 : 1;
  const move = (direction: number) => {
    if (view === "month") {
      const date = new Date(monthStart + "T00:00:00Z");
      date.setUTCMonth(date.getUTCMonth() + direction);
      setCursor(date.toISOString().slice(0, 10));
    } else setCursor(shiftDate(cursor, direction * (view === "week" ? 7 : 1)));
  };
  const title = view === "month" ? long(monthStart, { month: "long", year: "numeric" }) : view === "week" ? `${long(gridStart, { day: "numeric", month: "short" })} – ${long(shiftDate(gridStart, 6), { day: "numeric", month: "short", year: "numeric" })}` : long(cursor, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  const weekSummary = (start: string) => {
    const list = Array.from({ length: 7 }, (_, i) => entries(shiftDate(start, i)));
    const all = list.flatMap((d) => d.activities), runs = all.filter((a) => a.type === "running");
    const plans = list.flatMap((d) => d.plans).filter((p) => p.type !== "rest");
    return {
      km: runs.reduce((sum, a) => sum + (a.distanceKm ?? 0), 0),
      runs: runs.length,
      runSeconds: runs.reduce((sum, a) => sum + (a.durationSeconds ?? 0), 0),
      strength: all.filter((a) => a.type === "strength").length + list.reduce((sum, d) => sum + d.lifts.length, 0),
      strengthSeconds: all.filter((a) => a.type === "strength").reduce((sum, a) => sum + (a.durationSeconds ?? 0), 0),
      seconds: all.reduce((sum, a) => sum + (a.durationSeconds ?? 0), 0),
      planned: plans.length,
      done: plans.filter((p) => displayStatus(p, today) === "completed").length,
      missed: plans.filter((p) => displayStatus(p, today) === "missed").length,
      restDays: list.filter((d, i) => shiftDate(start, i) <= today && !d.activities.length && !d.lifts.length).length,
    };
  };
  const suggest = () => {
    if (!analysis) return;
    const from = shiftDate(today, 1);
    const strengthDays = data.strength.length
      ? data.strength.map((w) => ({ date: w.date, lowerBodySets: w.sets.filter((s) => s.setType !== "warmup" && LOWER_BODY.has(muscleOf(s).muscle)).length }))
      : data.activities.filter((a) => a.type === "strength").map((a) => ({ date: a.date, lowerBodySets: null }));
    setProposal({ ...suggestWeek(analysis, data.plans, strengthDays, from), from });
    setMessage("");
  };
  // Turns the recommended next session into a planned workout the athlete can still edit.
  const addNext = async () => {
    const next = data.analysis?.next;
    if (!next) return;
    const type = next.type === "rest" ? "rest" : next.type === "long" ? "long" : next.type === "quality" ? "tempo" : "easy";
    const km = next.details.map((d) => /^(d+(?:.d+)?) km$/.exec(d)).find(Boolean);
    try {
      await savePlan({ ...blank(next.date), type, name: next.title, targetDistanceKm: km ? Number(km[1]) : null, targetHrZone: type === "tempo" ? 4 : type === "rest" ? null : 2, description: next.details.join("; "), objective: next.why[next.why.length - 1] ?? "", origin: "suggestion" });
      setMessage(`Added "${next.title}" on ${next.date}.`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "The workout could not be added.");
    }
  };
  const accept = async (items: Suggestion[]) => {
    try {
      for (const item of items) await savePlan({ ...item.draft, objective: item.draft.objective || item.reason });
      setProposal((p) => (p ? { ...p, suggestions: p.suggestions.filter((s) => !items.includes(s)) } : p));
      setMessage(`${items.length} workout${items.length === 1 ? "" : "s"} added to the calendar.`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "The workouts could not be added.");
    }
  };

  const renderDay = (date: string, detailed: boolean) => {
    const day = entries(date);
    return (
      <>
        {day.activities.map((a) => (
          <button key={a.id} className={`cal-entry cal-done cal-${a.type}`} title={`${a.title} · ${summary(a)}`} onClick={(e) => { e.stopPropagation(); navigate(`/activities/${encodeURIComponent(a.id)}`); }}>
            <span className="cal-dot" />
            <span className="cal-text">
              {detailed ? a.title : summary(a)}
              {detailed && <small>{[summary(a), a.type === "running" && a.avgPaceSecondsPerKm ? formatPace(a.avgPaceSecondsPerKm) : formatDuration(a.durationSeconds), a.avgHeartRate ? `${a.avgHeartRate} bpm` : null].filter(Boolean).join(" · ")}</small>}
            </span>
          </button>
        ))}
        {day.lifts.map((w) => (
          <button key={w.id} className="cal-entry cal-done cal-strength" title={`${w.title} (Hevy)`} onClick={(e) => { e.stopPropagation(); navigate("/strength"); }}>
            <span className="cal-dot" />
            <span className="cal-text">{detailed ? w.title : "Strength"}{detailed && <small>{w.sets.length} sets · Hevy</small>}</span>
          </button>
        ))}
        {day.plans.map((p) => {
          const status = displayStatus(p, today);
          return (
            <button key={p.id} className={`cal-entry cal-plan cal-plan-${status}${p.origin === "coach" ? " cal-coach" : ""}`} title={`${p.name} · ${status}`} onClick={(e) => { e.stopPropagation(); setEditing({ draft: p, id: p.id }); }}>
              <span className="cal-dot" />
              <span className="cal-text">
                {p.name}
                {detailed && <small>{[status, p.targetDistanceKm ? `${p.targetDistanceKm} km` : null, p.targetDurationMin ? `${p.targetDurationMin} min` : null, p.targetPaceSecondsPerKm ? formatPace(p.targetPaceSecondsPerKm) : null, p.targetHrZone ? `zone ${p.targetHrZone}` : null].filter(Boolean).join(" · ")}</small>}
              </span>
            </button>
          );
        })}
      </>
    );
  };
  const visibleWeeks = view === "day" ? [weekStart(cursor)] : Array.from({ length: weeks }, (_, i) => shiftDate(gridStart, i * 7));
  const period = visibleWeeks.map(weekSummary).reduce((total, w) => ({ runs: total.runs + w.runs, runSeconds: total.runSeconds + w.runSeconds, strength: total.strength + w.strength, strengthSeconds: total.strengthSeconds + w.strengthSeconds }), { runs: 0, runSeconds: 0, strength: 0, strengthSeconds: 0 });
  const dayMetric = data.metrics.find((m) => m.date === cursor);

  return (
    <div className="space-y-6">
      <PageHeading title="Plan" subtitle="what you did and the coach's sessions, re-planned after every sync">
        <DateLabel date={analysis?.end ?? ""} />
      </PageHeading>
      <DataState {...data} empty={false} />
      {!data.loading && !data.error && (
        <>
          <div className="cal-toolbar">
            <div className="cal-nav">
              <button className="icon-button" aria-label={`Previous ${view}`} onClick={() => move(-1)}><ChevronLeft /></button>
              <h2>{title}</h2>
              <button className="icon-button" aria-label={`Next ${view}`} onClick={() => move(1)}><ChevronRight /></button>
              <button className="btn" onClick={() => setCursor(today)}>Today</button>
            </div>
            <div className="cal-actions">
              <Tabs tabs={[{ key: "month", label: "Month" }, { key: "week", label: "Week" }, { key: "day", label: "Day" }]} value={view} onChange={setView} label="Calendar view" />
              {!data.coaching && <button className="btn" onClick={suggest} disabled={!analysis}><Sparkles size={15} /> Suggest next 7 days</button>}
              <button className="btn btn-primary" onClick={() => setEditing({ draft: blank(view === "month" ? (cursor.slice(0, 7) === today.slice(0, 7) ? today : monthStart) : cursor) })}><Plus size={15} /> Plan workout</button>
            </div>
          </div>
          {message && <p role="status" className="cal-message">{message}</p>}
          {data.coaching && (
            <Panel title={`Coach's plan · ${data.coaching.programme.block.title} phase, week ${data.coaching.programme.block.week}`} description={<><b>{data.coaching.programme.decision.title}.</b> {data.coaching.programme.decision.reasons.join(" ")} <Link to="/marathon">Full programme →</Link></>}>
              <div className="cols-2">
                <WeekSessions week={data.coaching.programme.weeks[0]} title="This week" />
                <WeekSessions week={data.coaching.programme.weeks[1]} title="Next week" />
              </div>
            </Panel>
          )}
          {!data.coaching && data.analysis?.next && data.analysis.next.type !== "planned" && (
            <Panel title={`Recommended next session · ${data.analysis.next.date}`} description={data.analysis.next.why[data.analysis.next.why.length - 1]}
              action={!data.plans.some((p) => p.date === data.analysis!.next!.date) ? <button className="btn" onClick={() => void addNext()}>Add to calendar</button> : <span className="muted small">A workout is already planned that day</span>}>
              <p><b>{data.analysis.next.title}</b>{data.analysis.next.details.length ? ` · ${data.analysis.next.details.join(" · ")}` : ""}</p>
              {data.analysis.next.instead && <p className="warn small">{data.analysis.next.instead.reason}</p>}
              <Link to="/">All reasons on the Overview →</Link>
            </Panel>
          )}

          {proposal && (
            <Panel title={`Suggested sessions, ${proposal.from} to ${shiftDate(proposal.from, 6)}`} description="Built from your usual training days, recent volume, recovery and current priorities. These are proposals: nothing is added until you choose it, days that already have a plan are left alone, and you can edit anything afterwards." action={<button className="btn" onClick={() => setProposal(null)}>Dismiss</button>}>
              {proposal.suggestions.length ? (
                <>
                  <ul className="suggestion-list">
                    {proposal.suggestions.map((s) => (
                      <li key={s.draft.date + s.draft.type}>
                        <div>
                          <strong>{long(s.draft.date, { weekday: "short", day: "numeric", month: "short" })} · {s.draft.name}</strong>
                          <span>{[s.draft.targetDistanceKm ? `${s.draft.targetDistanceKm} km` : null, s.draft.targetDurationMin ? `${s.draft.targetDurationMin} min` : null, s.draft.targetPaceSecondsPerKm ? `around ${formatPace(s.draft.targetPaceSecondsPerKm)}` : null, s.draft.targetHrZone ? `zone ${s.draft.targetHrZone}` : null].filter(Boolean).join(" · ")}</span>
                          <p>{s.draft.description}</p>
                          <small>Why: {s.reason}</small>
                        </div>
                        <div className="suggestion-actions">
                          <button className="btn" onClick={() => void accept([s])}>Add</button>
                          <button className="btn" onClick={() => setEditing({ draft: { ...s.draft, objective: s.draft.objective || s.reason } })}>Edit first</button>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <button className="btn btn-primary" onClick={() => void accept(proposal.suggestions)}>Add all {proposal.suggestions.length}</button>
                </>
              ) : <EmptyView text="No suggestions to add." />}
              {proposal.notes.map((note) => <p key={note} className="chart-note">{note}</p>)}
            </Panel>
          )}

          <section className={`panel cal cal-${view}`}>
            {view !== "day" && (
              <div className="cal-grid">
                {WEEKDAYS.map((d) => <div key={d} className="cal-weekday">{d}</div>)}
                <div className="cal-weekday cal-summary-head">Week</div>
                {visibleWeeks.map((start) => {
                  const w = weekSummary(start);
                  return [
                    ...Array.from({ length: 7 }, (_, i) => {
                      const date = shiftDate(start, i);
                      return (
                        <div key={date} role="button" tabIndex={0} aria-label={`${long(date, { weekday: "long", day: "numeric", month: "long" })}: ${entries(date).activities.length} activities, ${entries(date).plans.length} planned`}
                          className={`cal-cell ${view === "month" && date.slice(0, 7) !== cursor.slice(0, 7) ? "cal-outside" : ""} ${date === today ? "cal-today" : ""}`}
                          onClick={() => { setCursor(date); setView("day"); }} onKeyDown={(e) => { if (e.key === "Enter") { setCursor(date); setView("day"); } }}>
                          <span className="cal-date">{Number(date.slice(-2))}</span>
                          <div className="cal-entries">{renderDay(date, view === "week")}</div>
                          <button className="cal-add" aria-label={`Plan a workout on ${date}`} onClick={(e) => { e.stopPropagation(); setEditing({ draft: blank(date) }); }}><Plus size={13} /></button>
                        </div>
                      );
                    }),
                    <div key={start + "-summary"} className="cal-week-summary">
                      <strong>{w.km.toFixed(1)} km</strong>
                      <span>{w.runs} run{w.runs === 1 ? "" : "s"} · {w.strength} strength</span>
                      <span>{formatDuration(w.seconds)} total</span>
                      {w.planned > 0 && <span>{w.done}/{w.planned} planned done{w.missed ? ` · ${w.missed} missed` : ""}</span>}
                    </div>,
                  ];
                })}
              </div>
            )}
            {view === "day" && (
              <div className="cal-day-view">
                {dayMetric && (
                  <div className="stat-grid">
                    <div className="stat"><span className="stat-label">Sleep</span><strong>{displayNumber(dayMetric.sleep.durationHours, 1)} h</strong></div>
                    <div className="stat"><span className="stat-label">HRV</span><strong>{displayNumber(dayMetric.hrv)} ms</strong></div>
                    <div className="stat"><span className="stat-label">Resting HR</span><strong>{displayNumber(dayMetric.restingHeartRate)} bpm</strong></div>
                    <div className="stat"><span className="stat-label">Steps</span><strong>{displayNumber(dayMetric.steps)}</strong></div>
                  </div>
                )}
                <div className="cal-entries cal-entries-detailed">{renderDay(cursor, true)}</div>
                {!entries(cursor).activities.length && !entries(cursor).plans.length && !entries(cursor).lifts.length && <EmptyView text={cursor > today ? "Nothing planned for this day." : "No activity recorded and nothing planned: a rest day."} />}
                <button className="btn" onClick={() => setEditing({ draft: blank(cursor) })}><Plus size={15} /> Plan a workout on this day</button>
              </div>
            )}
            <div className="cal-legend">
              <span className="cal-running"><i className="cal-dot" /> Running</span>
              <span className="cal-strength"><i className="cal-dot" /> Strength</span>
              <span className="cal-cycling"><i className="cal-dot" /> Cycling</span>
              <span className="cal-walking"><i className="cal-dot" /> Walking / other</span>
              <span className="cal-plan cal-plan-planned cal-coach"><i className="cal-dot" /> Coach session</span>
              <span className="cal-plan cal-plan-planned"><i className="cal-dot" /> Planned</span>
              <span className="cal-plan cal-plan-completed"><i className="cal-dot" /> Planned · done</span>
              <span className="cal-plan cal-plan-missed"><i className="cal-dot" /> Planned · missed</span>
            </div>
          </section>

          <Panel title={`Running and strength, ${view === "month" ? title : "this week"}`}>
            <div className="stat-grid">
              <div className="stat"><span className="stat-label">Running sessions</span><strong>{period.runs}</strong><small>{formatDuration(period.runSeconds)}</small></div>
              <div className="stat"><span className="stat-label">Strength sessions</span><strong>{period.strength}</strong><small>{period.strengthSeconds ? formatDuration(period.strengthSeconds) : "Duration from Garmin only"}</small></div>
              <div className="stat"><span className="stat-label">Running share of sessions</span><strong>{period.runs + period.strength ? `${Math.round((period.runs / (period.runs + period.strength)) * 100)}%` : "—"}</strong></div>
              <div className="stat"><span className="stat-label">Rest days this week</span><strong>{weekSummary(weekStart(view === "month" ? (cursor.slice(0, 7) === today.slice(0, 7) ? today : monthStart) : cursor)).restDays}</strong><small>Days so far with no activity</small></div>
            </div>
          </Panel>
          {editing && <PlanDialog key={editing.id ?? editing.draft.date + editing.draft.type} initial={editing.draft} id={editing.id} activities={data.activities} linked={linked} today={today} onClose={() => setEditing(null)} />}
        </>
      )}
    </div>
  );
}
