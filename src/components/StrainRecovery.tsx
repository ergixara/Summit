import { Link } from "react-router-dom";
import { RECOVERY_FORMULA, type RecoveryConfidence, type StrainDay, type StrainLevel, type StrainRecovery } from "../analytics/strain";
import { METRICS } from "../analytics/definitions";
import { Chart } from "./Chart";
import { Icon } from "./Icon";
import { Section, SourceTag } from "./PageUI";
import { BigNumber } from "./Viz";
import { formatDate } from "../lib/dates";

const CONFIDENCE: Record<RecoveryConfidence, { label: string; tone: string }> = {
  high: { label: "High confidence", tone: "pill-good" },
  medium: { label: "Medium confidence", tone: "pill-warn" },
  low: { label: "Low confidence", tone: "pill-bad" },
  none: { label: "Not enough data", tone: "" },
};
const LEVEL_TONE: Record<StrainLevel, string> = { rest: "", light: "", moderate: "pill-accent", high: "pill-warn", "very high": "pill-bad" };
const scoreTone = (score: number | null) => (score === null ? "" : score >= 60 ? "good" : score < 40 ? "bad" : "");
const h = (v: number | null, digits = 1) => (v === null ? "—" : `${v.toFixed(digits)} h`);
const hm = (hours: number) => `${hours < 0 ? "−" : "+"}${Math.round(Math.abs(hours) * 60)} min`;
const maxSourceText = { "garmin-zones": "Garmin's heart-rate zone setting", "highest-recorded": "the highest heart rate you have recorded (above Garmin's setting)", default: "a default of 190 bpm (no setting or recording)" } as const;
const restSourceText = { "garmin-day": "that morning's Garmin value", "garmin-30-day-median": "30-day median (no value that morning)", "garmin-zones": "Garmin zone setting", default: "default 60 bpm" } as const;

/** The most recent day that has a recovery score, else the most recent day. */
function latestScored(days: StrainDay[]) {
  return [...days].reverse().find((d) => d.recovery.score !== null) ?? days[days.length - 1] ?? null;
}

/** Recovery, strain and sleep need: today's numbers, how they were calculated, and how they relate. */
export function StrainRecoveryView({ s, now }: { s: StrainRecovery; now: string }) {
  const today = s.today;
  const staleDays = Math.round((Date.parse(now) - Date.parse(s.asOf)) / 86400000);
  const scored = latestScored(s.days);
  const shown = today?.recovery.score !== null ? today : scored;
  const lastTraining = [...s.days].reverse().find((d) => d.strain.trimp > 0) ?? null;
  const week = s.days.slice(-7);
  const weekTrimp = week.reduce((sum, d) => sum + d.strain.trimp, 0);
  const sleep = today?.sleep ?? null;
  const rec = shown?.recovery ?? null;
  const recent = s.days.slice(-28);
  const chartDays = s.days.slice(-90);
  return (
    <>
      {staleDays >= 2 && <div className="banner banner-warn" role="status"><b>No new watch data since {formatDate(s.asOf)}</b> ({staleDays} days). These numbers are for that day; sync your watch with Garmin Connect, then Summit picks the new days up at its next sync.</div>}
      <div className="cols-hero">
        <section className="sec card-glow" aria-labelledby="rec-title">
          <div className="row"><span className="eyebrow" id="rec-title"><Icon name="heart" />Recovery · {shown ? formatDate(shown.date) : "—"}</span><SourceTag source="summit" /></div>
          <div className={`big ${scoreTone(rec?.score ?? null)}`}>{rec?.score ?? "—"}<span className="unit">/ 100</span></div>
          {rec && <div className="pills" style={{ margin: "6px 0" }}><span className={`pill ${CONFIDENCE[rec.confidence].tone}`}>{CONFIDENCE[rec.confidence].label}</span><span className="pill">50 = your usual</span></div>}
          {today && shown && today.date !== shown.date && <p className="small muted">No score for {formatDate(today.date)}: {today.recovery.notes[0] ?? "not enough overnight data"} Showing the last scored morning.</p>}
          {rec && <ul className="summary">{rec.notes.map((n) => <li key={n} className="s-warn">{n}</li>)}</ul>}
          <div className="strip" aria-label="Recovery, last 28 mornings">{recent.map((d) => <span key={d.date} className={`cell ${d.recovery.score === null ? "" : d.recovery.score >= 60 ? "v-ready" : d.recovery.score < 40 ? "v-rest" : "v-easy"}`} title={`${d.date}: ${d.recovery.score ?? "no score"}${d.recovery.score !== null ? ` (${d.recovery.confidence})` : ""}`} />)}</div>
          <span className="small muted">Last 28 mornings: green 60+, amber 40–59, red under 40, grey no score.</span>
        </section>
        <section className="sec" aria-labelledby="strain-title">
          <div className="row"><span className="eyebrow" id="strain-title"><Icon name="peak" />Strain</span><SourceTag source="summit" /></div>
          <BigNumber value={lastTraining ? Math.round(lastTraining.strain.trimp) : null} digits={0} unit="TRIMP" />
          {lastTraining ? (
            <p className="small muted" style={{ margin: "2px 0 8px" }}>
              {formatDate(lastTraining.date)}{lastTraining.strain.level && <> · <span className={`pill ${LEVEL_TONE[lastTraining.strain.level]}`}>{lastTraining.strain.level}</span></>}
              {lastTraining.strain.withoutHr > 0 && <> · {lastTraining.strain.withoutHr} activity without heart rate not counted</>}
            </p>
          ) : <p className="small muted">No activity with heart rate in the last {s.days.length} days.</p>}
          <div className="kv">
            <div><dt>Last 7 days</dt><dd><b>{Math.round(weekTrimp)}</b> TRIMP, {week.filter((d) => d.strain.trimp > 0).length} training days</dd></div>
            <div><dt>Max heart rate used</dt><dd>{s.maxHr} bpm <span className="muted">({s.maxHrSource === "garmin-zones" ? "Garmin" : s.maxHrSource === "highest-recorded" ? "highest recorded" : "default"})</span></dd></div>
            <div><dt>Coefficients</dt><dd>{s.sex === "female" ? "Female" : "Male"} <span className="muted">({s.sexSource === "setting" ? "your setting" : <>default, <Link to="/settings">set in Settings</Link></>})</span></dd></div>
          </div>
        </section>
        <section className="sec" aria-labelledby="sleep-title">
          <div className="row"><span className="eyebrow" id="sleep-title"><Icon name="moon" />Sleep need · night to {sleep ? formatDate(sleep.date) : "—"}</span><SourceTag source="summit" /></div>
          <BigNumber value={sleep?.needHours ?? null} digits={1} unit="h" />
          {sleep && (
            <div className="kv">
              <div><dt>Usual need</dt><dd>{h(sleep.baseHours, 2)} <span className="muted">({sleep.baseSource === "default" ? "default" : "Garmin, 60-night median"})</span></dd></div>
              <div><dt>After the day's strain</dt><dd>{sleep.strainHours ? hm(sleep.strainHours) : "+0 min"}</dd></div>
              <div><dt>Paying back debt</dt><dd>{hm(sleep.repayHours)}</dd></div>
              <div><dt>7-night debt</dt><dd className={sleep.debtHours >= 5 ? "bad" : ""}><b>{h(sleep.debtHours)}</b> <span className="muted">over {sleep.debtNights} recorded nights</span></dd></div>
              <div><dt>Garmin's own need</dt><dd>{h(sleep.garminNeedHours, 2)} <SourceTag source="garmin" /></dd></div>
            </div>
          )}
        </section>
      </div>

      <div className="cols-2">
        <Section title="How this recovery score was calculated" note={<>Morning of {shown ? formatDate(shown.date) : "—"}. Each signal against your previous 60 days. {s.coverage.scored} of the last {s.coverage.days} mornings could be scored; overnight HRV was recorded on {s.coverage.hrvNights}.</>}>
          {rec ? (
            <div className="table-scroll">
              <table className="t">
                <thead><tr><th>Signal</th><th className="num">Night</th><th className="num">Usual</th><th className="num">z</th><th className="num">Weight</th></tr></thead>
                <tbody>{rec.components.map((c) => (
                  <tr key={c.key}>
                    <td>{c.label} <SourceTag source={c.source} />{c.note && <div className="muted small">{c.note}</div>}</td>
                    <td className="num"><b>{c.value ?? "—"}</b>{c.value !== null && <span className="muted"> {c.unit}</span>}</td>
                    <td className="num muted">{c.baseline ?? "—"}{c.spread !== null && <div className="small">±{c.spread}</div>}</td>
                    <td className={`num ${c.z === null ? "muted" : c.z <= -1 ? "bad" : c.z >= 1 ? "good" : ""}`}>{c.z === null ? "—" : `${c.z > 0 ? "+" : ""}${c.z.toFixed(2)}`}</td>
                    <td className="num muted">{Math.round(c.weight * 100)}%</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p className="muted">No daily data.</p>}
          <p className="note">{RECOVERY_FORMULA}</p>
          <p className="note">Confidence: high with HRV, resting heart rate and sleep; medium when one is missing; no score without HRV and fewer than two other signals. {METRICS.recoveryScore.limitations}</p>
        </Section>
        <Section title="Recovery and strain" note="Bars: daily strain (TRIMP, right scale). Line: morning recovery score (left scale). Last 90 days.">
          <Chart label="Recovery score and daily strain" height={210} yFormat={(v) => v.toFixed(0)} y2Format={(v) => v.toFixed(0)}
            bands={[{ from: 40, to: 60, label: "usual" }]}
            series={[
              { name: "Strain (TRIMP)", type: "bar", axis: "right", color: "var(--series-3)", points: chartDays.map((d) => ({ x: d.date, y: d.strain.trimp || null })) },
              { name: "Recovery", color: "var(--series-1)", points: chartDays.map((d) => ({ x: d.date, y: d.recovery.score, note: d.recovery.score === null ? undefined : `${d.recovery.confidence} confidence` })) },
            ]} />
        </Section>
      </div>

      <div className="cols-2">
        <Section title="Recovery after each level of strain" note={s.strainVsRecovery.verdict}>
          {s.strainVsRecovery.byLevel.length ? (
            <table className="t">
              <thead><tr><th>Day's strain</th><th className="num">Days</th><th className="num">Next-morning recovery</th></tr></thead>
              <tbody>{s.strainVsRecovery.byLevel.map((l) => <tr key={l.level}><td><span className={`pill ${LEVEL_TONE[l.level]}`}>{l.level}</span></td><td className="num">{l.days}</td><td className={`num ${scoreTone(l.meanNextRecovery)}`}><b>{l.meanNextRecovery ?? "—"}</b></td></tr>)}</tbody>
            </table>
          ) : <p className="muted">Not enough scored mornings yet.</p>}
          <p className="note">Your whole history, not only the last 120 days. Levels place each day among your training days of the previous 180 days (light under 25th percentile, high from 75th, very high from 90th). Correlation, not proof of cause.</p>
        </Section>
        <Section title="Sleep and how your runs feel" note={s.sleepVsPerformance.verdict}>
          <div className="kv">
            <div><dt>After nights of 7 h or more</dt><dd>{s.sleepVsPerformance.afterLong.meanResidual === null ? "—" : `${s.sleepVsPerformance.afterLong.meanResidual > 0 ? "+" : ""}${s.sleepVsPerformance.afterLong.meanResidual} bpm`} <span className="muted">({s.sleepVsPerformance.afterLong.runs} runs)</span></dd></div>
            <div><dt>After shorter nights</dt><dd>{s.sleepVsPerformance.afterShort.meanResidual === null ? "—" : `${s.sleepVsPerformance.afterShort.meanResidual > 0 ? "+" : ""}${s.sleepVsPerformance.afterShort.meanResidual} bpm`} <span className="muted">({s.sleepVsPerformance.afterShort.runs} runs)</span></dd></div>
          </div>
          <p className="note">Heart rate on easy runs minus what your recent runs predict for the same pace (negative = the run was easier than usual for its pace), split by the sleep recorded the night before. Each group needs 5 runs; nights under 3 h are left out as incomplete recordings.</p>
        </Section>
      </div>

      <Section title="Strain of recent activities" note={<>Banister TRIMP: {METRICS.trimp.formula}. Maximum heart rate from {maxSourceText[s.maxHrSource]}{s.highestRecordedHr !== null ? `; highest recorded ${s.highestRecordedHr} bpm` : ""}.</>}>
        <div className="table-scroll">
          <table className="t">
            <thead><tr><th>Date</th><th>Activity</th><th className="num">TRIMP</th><th>From</th><th className="num hide-sm">Rest HR</th></tr></thead>
            <tbody>{[...s.activities].sort((x, y) => y.date.localeCompare(x.date)).slice(0, 12).map((a) => (
              <tr key={a.id}>
                <td className="nowrap">{formatDate(a.date)}</td>
                <td><Link to={`/activities/${encodeURIComponent(a.id)}`}>{a.title}</Link></td>
                <td className="num"><b>{a.trimp === null ? "—" : Math.round(a.trimp)}</b></td>
                <td className="small">{a.method === "stream" ? <><SourceTag source="fit" /> {Math.round((a.coverage ?? 0) * 100)}% of {Math.round(a.minutes)} min</> : a.method === "average" ? <>average HR <span className="muted">(lower bound)</span></> : <span className="muted">no heart rate</span>}</td>
                <td className="num hide-sm" title={restSourceText[a.restSource]}>{a.rest}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p className="note">Only recorded activities count: the Garmin Personal API has no all-day heart rate. Resting heart rate is that morning's Garmin value, else the 30-day median.</p>
      </Section>
    </>
  );
}
