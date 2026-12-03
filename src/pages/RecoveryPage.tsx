import { READINESS_RULES, type Signal } from "../analytics/recovery";
import { groupingFor, groupSeries } from "../analytics/summaries";
import { Chart } from "../components/Chart";
import { DataState, RangeControl, Section } from "../components/PageUI";
import { Icon } from "../components/Icon";
import { StrainRecoveryView } from "../components/StrainRecovery";
import { BigNumber, DeltaPill, GoalBar } from "../components/Viz";
import { mean } from "../lib/measurements";
import { earliestDate, inRange, useRange } from "../lib/range";
import { useAnalysis } from "../lib/useAnalysis";
import { localToday } from "../data";

const VERDICT = { ready: "Ready for quality", easy: "Easy only", rest: "Rest / very easy", unknown: "Not enough overnight data" };

function ZBar({ s }: { s: Signal }) {
  if (s.z === null) return <span className="muted small">{s.value === null ? "not recorded" : "no baseline"}</span>;
  const pos = Math.max(0, Math.min(100, 50 + s.z * 16.7));
  return (
    <span className="pbar" title={`${s.z > 0 ? "+" : ""}${s.z} standard deviations from your 60-day baseline (right is better)`}>
      <span className="pbar-track"><span className="pbar-mid" /><span className={`pbar-dot ${s.status === "good" ? "good" : s.status === "low" ? "bad" : ""}`} style={{ left: `${pos}%` }} /></span>
      <span className="num small">{s.z > 0 ? "+" : ""}{s.z.toFixed(1)}</span>
    </span>
  );
}

export function RecoveryPage() {
  const { data, analysis } = useAnalysis();
  const state = data.analysis;
  const end = data.metrics[data.metrics.length - 1]?.date ?? "";
  const { range, state: rangeState, setState } = useRange(earliestDate(data.metrics), end, "90");
  const days = inRange(data.metrics, range);
  const grouping = groupingFor(range.days);
  const g = (value: (m: (typeof days)[number]) => number | null | undefined) => groupSeries(days.map((m) => ({ date: m.date, value: value(m) ?? null })), grouping).map((p) => ({ x: p.date, y: p.value }));
  const r = state?.readiness ?? null;
  const s28 = state?.recovery.sleep28, sPrev = state?.recovery.sleepPrev28;
  const stages = [["Deep", (m: (typeof days)[number]) => m.sleep.deepMinutes], ["REM", (m: (typeof days)[number]) => m.sleep.remMinutes], ["Light", (m: (typeof days)[number]) => m.sleep.lightMinutes], ["Awake", (m: (typeof days)[number]) => m.sleep.awakeMinutes]] as const;
  return (
    <div className="page">
      <div className="page-heading"><h1>Recovery <small>Recovery score, strain, sleep need and readiness against your own baseline</small></h1></div>
      <DataState {...data} empty={!data.metrics.length} emptyText="No daily health data yet." />
      {analysis && state && (
        <>
          {state.strain && <StrainRecoveryView s={state.strain} now={localToday()} />}
          <h2 className="section-title">Readiness for training</h2>
          <div className="cols-hero">
            <section className="sec card-glow">
              <div className="next">
                <div className="row"><span className="eyebrow"><Icon name="heart" />Readiness · {r?.date ?? "—"}</span>{r?.garminHrvStatus && <span className="pill">Garmin HRV: {r.garminHrvStatus.toLowerCase()}</span>}</div>
                <div className="next-title">{r ? VERDICT[r.verdict] : "No data"}</div>
                {r && <ul className="summary">{r.reasons.map((x) => <li key={x} className={r.verdict === "ready" ? "s-good" : r.verdict === "unknown" ? "" : "s-warn"}>{x}</li>)}</ul>}
                <div className="strip" style={{ margin: "4px 0 0" }} aria-label="Readiness, last 6 weeks">{state.readinessHistory.map((d) => <span key={d.date} className={`cell v-${d.verdict}`} title={`${d.date}: ${VERDICT[d.verdict]}${d.low ? ` (${d.low} low)` : ""}`} />)}</div>
                <span className="small muted">Last 6 weeks: green ready, amber easy only, red rest, grey not enough data.</span>
              </div>
            </section>
            <section className="sec">
              <div className="eyebrow"><Icon name="moon" />Sleep, last 28 nights</div>
              <BigNumber value={s28?.avgHours ?? null} digits={2} unit="h / night" />
              {s28?.avgHours != null && sPrev?.avgHours != null && <DeltaPill text={`${s28.avgHours - sPrev.avgHours >= 0 ? "+" : ""}${Math.round((s28.avgHours - sPrev.avgHours) * 60)} min`} good={s28.avgHours >= sPrev.avgHours} />}
              {s28?.avgHours != null && <GoalBar value={s28.avgHours} goal={s28.needHours ?? 8} max={10} left={`${s28.nightsUnder7} of ${s28.nights} nights under 7 h`} right={`need ${(s28.needHours ?? 8).toFixed(1)} h`} />}
            </section>
            <section className="sec">
              <div className="eyebrow"><Icon name="chart" />Overnight HRV</div>
              {(() => { const hrv = r?.signals.find((x) => x.key === "hrv"); const rhr = r?.signals.find((x) => x.key === "rhr"); return (
                <>
                  <BigNumber value={hrv?.value ?? null} digits={0} unit="ms" />
                  <p className="small muted" style={{ margin: "2px 0 10px" }}>60-day baseline {hrv?.baseline ?? "—"} ms</p>
                  <div className="kv"><div><dt>Resting heart rate</dt><dd><b>{rhr?.value ?? "—"}</b> bpm <span className="muted">/ {rhr?.baseline ?? "—"}</span></dd></div>
                  <div><dt>7-day load vs 28-day</dt><dd>{r?.load.ratio == null ? "—" : `${r.load.ratio}x`}</dd></div>
                  <div><dt>Days since hard session</dt><dd>{r?.load.daysSinceHard ?? "—"}</dd></div></div>
                </>
              ); })()}
            </section>
          </div>
          <div className="cols-2">
            <Section title="Overnight signals vs baseline" note="Each overnight signal against your previous 60 days, in standard deviations. A Summit calculation, not Garmin's Training Readiness.">
              {r ? (
                <>
                                    <table className="t">
                    <thead><tr><th>Signal</th><th className="num">Value</th><th className="num">Baseline</th><th>vs baseline</th></tr></thead>
                    <tbody>{r.signals.map((s) => <tr key={s.key}><td>{s.label}</td><td className="num"><b>{s.value ?? "—"}</b>{s.value !== null && s.unit ? ` ${s.unit}` : ""}</td><td className="num muted">{s.baseline ?? "—"}</td><td><ZBar s={s} /></td></tr>)}</tbody>
                  </table>
                                    <p className="note">{READINESS_RULES}</p>
                </>
              ) : <p className="muted">No daily data.</p>}
            </Section>
            <Section title="How your body responds to each session" note="Measured from your history: next-morning HRV and resting heart rate (in standard deviations, negative is worse), and days until both were back near baseline. Sessions followed by another hard or long run within 3 days are excluded.">
              {state.recovery.response.length ? (
                <table className="t">
                  <thead><tr><th>Session</th><th className="num">n</th><th className="num">HRV next day</th><th className="num hide-sm">RHR next day</th><th className="num">Days back</th><th className="num hide-sm">≤2 d</th></tr></thead>
                  <tbody>{state.recovery.response.map((x) => <tr key={x.kind}><td>{x.kind}</td><td className="num">{x.sessions}</td><td className={`num ${(x.hrvNextDayZ ?? 0) <= -0.5 ? "bad" : ""}`}>{x.hrvNextDayZ ?? "—"}</td><td className={`num hide-sm ${(x.rhrNextDayZ ?? 0) <= -0.5 ? "bad" : ""}`}>{x.rhrNextDayZ ?? "—"}</td><td className="num"><b>{x.daysToBaseline ?? "—"}</b></td><td className="num hide-sm">{x.within2DaysPct ?? "—"}%</td></tr>)}</tbody>
                </table>
              ) : <p className="muted">Needs at least 3 isolated sessions of a kind with overnight data around them.</p>}
              <h3 className="sub">Relationships in your data</h3>
              {state.recovery.correlations.length ? (
                <table className="t"><tbody>{state.recovery.correlations.map((c) => <tr key={c.label}><td>{c.label}<div className="muted small">{c.meaning}</div></td><td className="num">r = {c.r}</td><td className="num muted">n = {c.n}</td></tr>)}</tbody></table>
              ) : <p className="muted small">No relationship between sleep, stress, load and next-day recovery is strong enough to report (needs 20+ days and |r| ≥ 0.25).</p>}
              <p className="note">Correlation, not proof of cause.</p>
            </Section>
          </div>

          <div className="filters"><RangeControl state={rangeState} onChange={setState} range={range} /></div>
          <div className="cols-2">
            <Section title="Overnight HRV" note="Daily value, with Garmin's balanced range (baseline) where your watch reports it.">
              <Chart label="HRV over time" zoomable height={190} yFormat={(v) => `${v.toFixed(0)} ms`} series={[{ name: "HRV", color: "var(--series-1)", points: g((m) => m.hrv) }, { name: "Baseline low", color: "var(--muted)", dashed: true, points: g((m) => m.hrvBaselineLow) }, { name: "Baseline high", color: "var(--muted)", dashed: true, points: g((m) => m.hrvBaselineHigh) }]} />
            </Section>
            <Section title="Resting heart rate" note="Lower is generally better recovered.">
              <Chart label="Resting heart rate over time" zoomable height={190} yFormat={(v) => `${v.toFixed(0)} bpm`} series={[{ name: "Resting HR", color: "var(--series-3)", trend: true, points: g((m) => m.restingHeartRate) }]} />
            </Section>
            <Section title="Sleep duration" note={s28?.needHours ? `Dashed: Garmin's nightly sleep need (avg ${s28.needHours.toFixed(1)} h over 28 days).` : undefined}>
              <Chart label="Sleep duration over time" zoomable height={190} yFormat={(v) => `${v.toFixed(1)} h`} series={[{ name: "Sleep", type: "bar", color: "var(--series-2)", points: g((m) => m.sleep.durationHours) }, { name: "Need", color: "var(--series-1)", dashed: true, points: g((m) => (m.sleep.needMinutes ?? null) === null ? null : m.sleep.needMinutes! / 60) }]} />
            </Section>
            <Section title="Body Battery and stress">
              <Chart label="Body Battery peak and stress" zoomable height={190} yFormat={(v) => v.toFixed(0)} series={[{ name: "Body Battery peak", color: "var(--series-1)", points: g((m) => m.bodyBattery.max) }, { name: "Average stress", color: "var(--series-3)", points: g((m) => m.stressScore) }]} />
            </Section>
          </div>

          <div className="cols-2">
            <Section title="Sleep: last 28 nights vs the 28 before">
              {s28 && sPrev && (
                <table className="t">
                  <thead><tr><th /><th className="num">Last 28</th><th className="num">Before</th></tr></thead>
                  <tbody>
                    <tr><td>Average sleep</td><td className="num"><b>{s28.avgHours?.toFixed(2) ?? "—"} h</b></td><td className="num muted">{sPrev.avgHours?.toFixed(2) ?? "—"} h</td></tr>
                    <tr><td>Sleep need (Garmin)</td><td className="num">{s28.needHours?.toFixed(2) ?? "—"} h</td><td className="num muted">{sPrev.needHours?.toFixed(2) ?? "—"} h</td></tr>
                    <tr><td>Sleep debt, total</td><td className={`num ${(s28.debtHours ?? 0) > 10 ? "bad" : ""}`}>{s28.debtHours ?? "—"} h</td><td className="num muted">{sPrev.debtHours ?? "—"} h</td></tr>
                    <tr><td>Nights under 7 h</td><td className="num">{s28.nightsUnder7} of {s28.nights}</td><td className="num muted">{sPrev.nightsUnder7} of {sPrev.nights}</td></tr>
                    <tr><td>Sleep score</td><td className="num">{s28.avgScore ?? "—"}</td><td className="num muted">{sPrev.avgScore ?? "—"}</td></tr>
                    <tr><td>Bedtime variation (SD)</td><td className="num">{s28.bedtimeSpreadMin === null ? "—" : `±${s28.bedtimeSpreadMin} min`}</td><td className="num muted">{sPrev.bedtimeSpreadMin === null ? "—" : `±${sPrev.bedtimeSpreadMin} min`}</td></tr>
                  </tbody>
                </table>
              )}
            </Section>
            <Section title="Sleep stages" note={`Average minutes per night, ${range.label}.`}>
              <table className="t">
                <tbody>
                  {stages.map(([label, value]) => {
                    const v = mean(days.map(value));
                    // Shares of the average night: the four stage averages together.
                    const total = stages.reduce((sum, [, f]) => sum + (mean(days.map(f)) ?? 0), 0) || 1;
                    return <tr key={label}><td>{label}</td><td className="barcell"><span className="z z2" style={{ width: `${((v ?? 0) / total) * 100}%` }} /></td><td className="num">{v === null ? "—" : `${Math.round(v)} min`}</td><td className="num muted">{v === null ? "" : `${Math.round((v / total) * 100)}%`}</td></tr>;
                  })}
                </tbody>
              </table>
            </Section>
          </div>
        </>
      )}
      {analysis && !state && <div className="sec"><p className="muted" style={{ margin: 0 }}>{data.analysisError ? `The analysis could not be loaded: ${data.analysisError}` : "Loading the analysis…"}</p></div>}
    </div>
  );
}
