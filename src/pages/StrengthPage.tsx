import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { exerciseHistory, legSessionsBeforeKeyRuns, muscleDistribution, muscleLabel, muscleOf, RUNNER_EXERCISES, RUNNING_GROUPS, setVolume, strengthRecords, weeklyStrength } from "../analytics/strength";
import { summarizeActivities, weeklyActivitySeries } from "../analytics/summaries";
import { ActivityTable } from "../components/ActivityTable";
import { Chart } from "../components/Chart";
import { CompareStat } from "../components/Compare";
import { DataState, DateLabel, EmptyView, PageHeading, Panel, RangeControl, SourceTag } from "../components/PageUI";
import { formatDuration, shiftDate } from "../lib/dates";
import { earliestDate, inRange, useRange } from "../lib/range";
import { useAnalysis } from "../lib/useAnalysis";

/**
 * The default 90 days can hide every session when strength training paused, so
 * the view opens on all history in that case (decided once the data is loaded).
 */
export function StrengthPage() {
  const { data, analysis } = useAnalysis();
  const end = analysis?.end ?? "";
  const last = [data.strength.map((w) => w.date).sort().pop() ?? "", data.activities.filter((a) => a.type === "strength").map((a) => a.date).sort().pop() ?? ""].sort().pop() ?? "";
  const widened = !!last && !!end && last < shiftDate(end, -89);
  return <StrengthView key={`${data.source}-${end ? "ready" : "loading"}-${widened}`} widened={widened} />;
}
function StrengthView({ widened }: { widened: boolean }) {
  const { data, analysis } = useAnalysis();
  const end = analysis?.end ?? "";
  const { range, state, setState } = useRange(earliestDate(data.activities, data.strength), end, widened ? "all" : "90");
  const [exercise, setExercise] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const workouts = data.strength;
  const garminSessions = useMemo(() => data.activities.filter((a) => a.type === "strength").sort((a, b) => b.date.localeCompare(a.date)), [data.activities]);
  const lastSession = [workouts.map((w) => w.date).sort().pop() ?? "", garminSessions[0]?.date ?? ""].sort().pop() ?? "";
  const daysSinceLast = lastSession && end ? Math.round((Date.parse(end) - Date.parse(lastSession)) / 86400000) : null;
  const exerciseTotals = useMemo(() => {
    const totals = new Map<string, { sessions: number; sets: number; reps: number; maxKg: number; last: string }>();
    for (const a of garminSessions) for (const e of a.exercises ?? []) {
      if (e.category === "unknown" && !e.reps) continue;
      const t = totals.get(e.category) ?? { sessions: 0, sets: 0, reps: 0, maxKg: 0, last: "" };
      t.sessions++;
      t.sets += e.sets ?? 0;
      t.reps += e.reps ?? 0;
      t.maxKg = Math.max(t.maxKg, e.maxWeightKg ?? 0);
      t.last = t.last > a.date ? t.last : a.date;
      totals.set(e.category, t);
    }
    return [...totals].sort((a, b) => b[1].sets - a[1].sets);
  }, [garminSessions]);
  const history = useMemo(() => exerciseHistory(workouts), [workouts]);
  const sessions = inRange(data.activities, range).filter((a) => a.type === "strength");
  const garmin = summarizeActivities(sessions);
  const weeks = Math.min(104, Math.ceil(range.days / 7));
  const inside = inRange(workouts, range), before = inRange(workouts, range.previous);
  const volume = (list: typeof workouts) => list.flatMap((w) => w.sets).reduce((sum, s) => sum + setVolume(s), 0);
  const perWeek = (count: number) => (count / range.days) * 7;
  const exercises = [...history].filter(([, s]) => s.some((x) => x.date >= range.start && x.date <= range.end)).sort((a, b) => b[1].length - a[1].length).map(([name]) => name);
  const selected = exercises.includes(exercise) ? exercise : exercises[0];
  const progress = selected ? history.get(selected)!.filter((s) => s.date >= range.start && s.date <= range.end) : [];
  const weighted = progress.some((s) => s.topWeightKg);
  const distribution = muscleDistribution(workouts, range.start, range.end);
  const records = strengthRecords(history);
  const conflicts = analysis ? legSessionsBeforeKeyRuns(workouts, analysis.runs, range.start) : [];
  const keyRuns = analysis?.runs.filter((r) => r.run.date >= range.start && r.run.date <= range.end && (r.hard || r.kind === "long")).length ?? 0;
  const recentGroups = new Set(workouts.filter((w) => w.date > shiftDate(end, -28) && w.date <= end).flatMap((w) => w.sets).map((s) => muscleOf(s).muscle));
  const missing = workouts.length ? RUNNING_GROUPS.filter((g) => !recentGroups.has(g)) : [];
  const strengthInsights = analysis?.insights.filter((i) => i.area === "strength") ?? [];
  return (
    <div className="space-y-6">
      <PageHeading title="Strength" subtitle="Lifting, progression and how it fits around your running">
        <DateLabel date={end} />
      </PageHeading>
      <DataState {...data} empty={!workouts.length && !data.activities.some((a) => a.type === "strength")} emptyText="No strength training recorded yet. Import Hevy workouts in Settings, or record strength activities on your watch." />
      {!data.loading && !data.error && (workouts.length > 0 || data.activities.some((a) => a.type === "strength")) && (
        <>
          {daysSinceLast !== null && daysSinceLast > 21 && (
            <div className="notice"><strong>Your last strength session was {daysSinceLast} days ago ({lastSession}).</strong> {widened ? "The view was widened to all history so your sessions are visible. " : ""}One or two short strength sessions a week improve running economy and help your legs tolerate more mileage; the Plan schedules them away from key runs.</div>
          )}
          <RangeControl state={state} onChange={setState} range={range} comparable={workouts.length > 0} />
          {!workouts.length ? (
            <>
              <div className="notice">
                <strong>Garmin strength data.</strong> Sessions, duration and heart rate come from your watch, plus the exercise sets and reps logged on it (weights only when entered; Garmin's automatic exercise detection can mislabel moves). <Link to="/settings">Import Hevy workouts</Link> for exact sets, weights, progression and muscle-group analysis.
              </div>
              <div className="stat-grid">
                <CompareStat label="Sessions" current={garmin.count} format={(v) => v.toFixed(0)} source="garmin" />
                <CompareStat label="Sessions per week" current={perWeek(garmin.count)} format={(v) => v.toFixed(1)} source="summit" />
                <CompareStat label="Total time" current={garmin.duration} format={formatDuration} source="garmin" />
                <CompareStat label="Average session" current={garmin.averageDuration} format={formatDuration} source="garmin" />
              </div>
              <Panel title="Exercises logged on your watch" description={`Totals over all ${garminSessions.length} Garmin strength sessions. Unlabelled moves without reps are left out.`}>
                {exerciseTotals.length ? (
                  <div className="scroll">
                    <table className="t">
                      <thead><tr><th>Exercise</th><th className="num">Sessions</th><th className="num hide-sm">Sets</th><th className="num hide-sm">Reps</th><th className="num">Heaviest</th><th className="num hide-sm">Last</th></tr></thead>
                      <tbody>{exerciseTotals.map(([name, t]) => <tr key={name}><td className="capitalize">{name}</td><td className="num">{t.sessions}</td><td className="num hide-sm">{t.sets}</td><td className="num hide-sm">{t.reps || "—"}</td><td className="num">{t.maxKg ? `${t.maxKg.toFixed(0)} kg` : "—"}</td><td className="num muted hide-sm">{t.last}</td></tr>)}</tbody>
                    </table>
                  </div>
                ) : <EmptyView text="No exercise sets were logged in these sessions." />}
              </Panel>
              <Panel title="Sessions" description="Each Garmin strength session in the selected period, with what was logged. Select one for its exercises.">
                <div className="workout-list">
                  {garminSessions.filter((a) => a.date >= range.start && a.date <= range.end).map((a) => (
                    <div key={a.id} className="workout">
                      <button onClick={() => setOpenId(openId === a.id ? null : a.id)} aria-expanded={openId === a.id}>
                        <span>{a.date}</span><strong>{a.title}</strong>
                        <span>{formatDuration(a.durationSeconds)} · {a.avgHeartRate ?? "—"} bpm · {(a.exercises ?? []).reduce((n, e) => n + (e.sets ?? 0), 0)} sets</span>
                        <SourceTag source="garmin" />
                      </button>
                      {openId === a.id && (
                        <table className="t">
                          <thead><tr><th>Exercise</th><th className="num">Sets</th><th className="num">Reps</th><th className="num">Volume</th><th className="num">Heaviest</th></tr></thead>
                          <tbody>{(a.exercises ?? []).map((e, i) => <tr key={i}><td className="capitalize">{e.category}</td><td className="num">{e.sets ?? "—"}</td><td className="num">{e.reps || "—"}</td><td className="num">{e.volumeKg ? `${Math.round(e.volumeKg).toLocaleString()} kg` : "—"}</td><td className="num">{e.maxWeightKg ? `${e.maxWeightKg} kg` : "—"}</td></tr>)}</tbody>
                        </table>
                      )}
                    </div>
                  ))}
                </div>
              </Panel>
              <Panel title="Weekly session frequency" description="Includes weeks with no sessions.">
                <Chart label="Strength sessions per week" zoomable yFormat={(v) => v.toFixed(0)} series={[{ name: "Sessions", type: "bar", points: weeklyActivitySeries(data.activities.filter((a) => a.type === "strength"), end, weeks).map((w) => ({ x: w.date, y: w.sessions })) }]} />
              </Panel>
            </>
          ) : (
            <>
              <div className="stat-grid">
                <CompareStat label="Workouts" current={inside.length} previous={before.length} format={(v) => v.toFixed(0)} compare={state.compare} source="hevy" />
                <CompareStat label="Workouts per week" current={perWeek(inside.length)} previous={perWeek(before.length)} format={(v) => v.toFixed(1)} better="higher" compare={state.compare} source="summit" />
                <CompareStat label="Volume per week" current={perWeek(volume(inside))} previous={perWeek(volume(before))} format={(v) => `${Math.round(v).toLocaleString()} kg`} better="higher" compare={state.compare} source="summit" hint="Weight x reps, working sets" />
                <CompareStat label="Working sets per week" current={perWeek(inside.flatMap((w) => w.sets).filter((s) => s.setType !== "warmup").length)} previous={perWeek(before.flatMap((w) => w.sets).filter((s) => s.setType !== "warmup").length)} format={(v) => v.toFixed(0)} compare={state.compare} source="summit" />
              </div>
              <div className="grid gap-6 xl:grid-cols-2">
                <Panel title="Weekly training volume" description="Total weight x reps of working sets each week; warm-up sets are excluded.">
                  <Chart label="Weekly strength volume" zoomable yFormat={(v) => `${Math.round(v).toLocaleString()} kg`} series={[{ name: "Volume", type: "bar", points: weeklyStrength(workouts, end, weeks).filter((w) => w.start >= shiftDate(range.start, -6)).map((w) => ({ x: w.start, y: w.volumeKg })) }]} />
                </Panel>
                <Panel title="Training frequency" description="Workouts per week, and working sets for the lower body.">
                  <Chart label="Strength workouts and lower-body sets per week" zoomable yFormat={(v) => v.toFixed(0)} y2Format={(v) => `${v.toFixed(0)} sets`} series={[{ name: "Workouts", type: "bar", points: weeklyStrength(workouts, end, weeks).filter((w) => w.start >= shiftDate(range.start, -6)).map((w) => ({ x: w.start, y: w.sessions })) }, { name: "Lower-body sets", axis: "right", points: weeklyStrength(workouts, end, weeks).filter((w) => w.start >= shiftDate(range.start, -6)).map((w) => ({ x: w.start, y: w.lowerBodySets })) }]} />
                </Panel>
              </div>
              <Panel title="Exercise progression" description={weighted ? <>Heaviest working set and estimated one-rep max (Epley formula, an estimate) per workout <SourceTag source="summit" />.</> : "Best reps per workout for this bodyweight exercise."}
                action={<div className="panel-controls"><select aria-label="Exercise" value={selected ?? ""} onChange={(e) => setExercise(e.target.value)}>{exercises.map((name) => <option key={name}>{name}</option>)}</select></div>}>
                {selected ? (
                  <Chart label={`${selected} progression`} zoomable height={240} yFormat={(v) => (weighted ? `${v.toFixed(1)} kg` : `${v.toFixed(0)} reps`)}
                    series={weighted ? [{ name: "Estimated 1RM", trend: true, points: progress.map((s) => ({ x: s.date, y: s.estimatedMaxKg })) }, { name: "Top set weight", points: progress.map((s) => ({ x: s.date, y: s.topWeightKg })) }] : [{ name: "Best reps", trend: true, points: progress.map((s) => ({ x: s.date, y: s.bestReps })) }]} />
                ) : <EmptyView text="No exercises logged in this period." />}
              </Panel>
              <div className="grid gap-6 xl:grid-cols-2">
                <Panel title="Muscle-group distribution" description="Working sets by primary muscle group in this period.">
                  {distribution.length ? (
                    <div className="bar-list">
                      {distribution.map((d) => (
                        <div key={d.muscle}>
                          <span>{muscleLabel(d.muscle)}{d.inferred && <em title="Inferred by Summit from the exercise name; Hevy's CSV export does not include muscle groups."> · inferred</em>}</span>
                          <div className="bar-track"><div style={{ width: `${(d.sets / distribution[0].sets) * 100}%` }} /></div>
                          <strong>{d.sets} sets · {d.share}%</strong>
                        </div>
                      ))}
                    </div>
                  ) : <EmptyView text="No sets logged in this period." />}
                  {missing.length > 0 && (
                    <div className="notice mt-4">
                      <strong>No {missing.map((m) => muscleLabel(m).toLowerCase()).join(", ")} work in the last four weeks.</strong> These groups carry much of the load in running. Exercises runners commonly use for them: {missing.flatMap((m) => RUNNER_EXERCISES[m] ?? []).join("; ")}. These are ideas, not a prescription: Summit does not know your injury history or equipment.
                    </div>
                  )}
                </Panel>
                <Panel title="Personal records" description={<>Best top-set weight, estimated one-rep max, or reps per exercise <SourceTag source="summit" />.</>}>
                  <div className="overflow-x-auto record-scroll">
                    <table className="data-table">
                      <thead><tr><th>Exercise</th><th>Record</th><th>Date</th><th className="hide-sm">Previous</th></tr></thead>
                      <tbody>
                        {records.filter((r) => r.kind !== "estimated max").slice(0, 14).map((r) => (
                          <tr key={r.exercise + r.kind}><td>{r.exercise}</td><td>{r.kind === "reps" ? `${r.value} reps` : `${r.value} kg`}</td><td>{r.date}{r.date > shiftDate(end, -42) && <span className="tag-new">new</span>}</td><td className="hide-sm">{r.previous === null ? "—" : r.kind === "reps" ? `${r.previous} reps` : `${r.previous} kg`}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Panel>
              </div>
              <Panel title="Strength and your running schedule" description="Long and hard runs that came the same day as, or the day after, a session with six or more working lower-body sets. An observation about scheduling, not proof that a run suffered.">
                <div className="stat-grid">
                  <CompareStat label="Key runs after a leg session" current={conflicts.length} format={(v) => `${v.toFixed(0)} of ${keyRuns}`} source="summit" hint="Long, tempo, interval and race runs in this period" />
                </div>
                {conflicts.length > 0 && (
                  <table className="data-table mt-4">
                    <thead><tr><th>Leg session</th><th>Lower-body sets</th><th>Key run that followed</th></tr></thead>
                    <tbody>{conflicts.slice(-8).reverse().map((c) => (<tr key={c.runId}><td>{c.workoutTitle} · {c.workoutDate}</td><td>{c.lowerBodySets}</td><td><Link to={`/activities/${encodeURIComponent(c.runId)}`}>{c.runTitle}</Link> · {c.runDate} · {c.runKind}</td></tr>))}</tbody>
                  </table>
                )}
                {strengthInsights.map((i) => <p key={i.id} className="chart-note"><strong>{i.title}.</strong> {i.detail}</p>)}
              </Panel>
              <Panel title="Workouts" description="Select a workout to see its sets.">
                <div className="workout-list">
                  {inside.slice(0, 40).map((w) => (
                    <div key={w.id} className="workout">
                      <button onClick={() => setOpenId(openId === w.id ? null : w.id)} aria-expanded={openId === w.id}>
                        <span>{w.date}</span><strong>{w.title}</strong>
                        <span>{new Set(w.sets.map((s) => s.exercise)).size} exercises · {w.sets.length} sets · {Math.round(w.sets.reduce((sum, s) => sum + setVolume(s), 0)).toLocaleString()} kg</span>
                        <SourceTag source="hevy" />
                      </button>
                      {openId === w.id && (
                        <table className="data-table">
                          <thead><tr><th>Exercise</th><th>Set</th><th>Weight</th><th>Reps</th><th className="hide-sm">Other</th></tr></thead>
                          <tbody>{w.sets.map((s, i) => (<tr key={i}><td>{s.exercise}</td><td>{s.setIndex + 1}{s.setType && s.setType !== "normal" ? ` · ${s.setType}` : ""}</td><td>{s.weightKg === null ? "—" : `${s.weightKg} kg`}</td><td>{s.reps ?? "—"}</td><td className="hide-sm">{[s.durationSeconds ? formatDuration(s.durationSeconds) : null, s.distanceM ? `${s.distanceM} m` : null, s.rpe ? `RPE ${s.rpe}` : null].filter(Boolean).join(" · ") || "—"}</td></tr>))}</tbody>
                        </table>
                      )}
                    </div>
                  ))}
                  {!inside.length && <EmptyView text="No workouts in this period." />}
                </div>
              </Panel>
            </>
          )}
          {sessions.length > 0 && (
            <Panel title="Strength activities from Garmin" description="As recorded on your watch: time, heart rate and load.">
              <ActivityTable activities={sessions} limit={15} />
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
