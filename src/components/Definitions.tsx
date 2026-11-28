import { METRICS } from "../analytics/definitions";
import type { QualityReport } from "../analytics/quality";
import { Section, SourceTag } from "./PageUI";

const GROUPS = [...new Set(Object.values(METRICS).map((m) => m.group))];

/** Every calculated metric with its definition, formula, inputs, quality rules and limits. */
export function Definitions() {
  return (
    <Section title="Metric definitions" note="Every metric has one authoritative calculation, used on every page, in the plan and by the coach.">
      {GROUPS.map((g) => (
        <details key={g} className="assess-group" open={g === "Volume"}>
          <summary>{g}</summary>
          {Object.values(METRICS).filter((m) => m.group === g).map((m) => (
            <div key={m.id} className="assess-row" style={{ gridTemplateColumns: "1fr" }}>
              <div><b>{m.label}</b> <span className="small muted">{m.unit}</span> <SourceTag source={m.source} /></div>
              <dl className="explain-list" style={{ marginTop: 4 }}>
                <div><dt>Definition</dt><dd>{m.definition}</dd></div>
                <div><dt>Formula</dt><dd><code>{m.formula}</code></dd></div>
                <div><dt>Inputs</dt><dd>{m.inputs.join("; ")}</dd></div>
                <div><dt>Method</dt><dd>{m.method}</dd></div>
                <div><dt>Data quality</dt><dd>{m.quality}</dd></div>
                <div><dt>Limitations</dt><dd>{m.limitations}</dd></div>
              </dl>
            </div>
          ))}
        </details>
      ))}
    </Section>
  );
}

/** What the validation step found in the imported data, and how complete each field is. */
export function DataQuality({ quality }: { quality: QualityReport }) {
  const kinds = Object.entries(quality.counts).filter(([, n]) => n > 0);
  const bar = (present: number, total: number) => (
    <span className="pbar"><span className="bar-track" style={{ width: 90, display: "inline-block" }}><span style={{ display: "block", height: "100%", width: `${total ? (present / total) * 100 : 0}%`, background: present / Math.max(1, total) > 0.8 ? "var(--good)" : present ? "var(--warn)" : "var(--bad)" }} /></span><span className="num small">{present}/{total}</span></span>
  );
  return (
    <>
      <Section title="Data quality" note={`Checked ${quality.checkedAt.slice(0, 16).replace("T", " ")}: ${quality.activities} activities (${quality.runs} runs used), ${quality.days} days. Stored records are never changed; impossible values are only ignored in analysis.`}>
        <div className="pills">{kinds.length ? kinds.map(([k, n]) => <span key={k} className="pill pill-warn">{n} {k}</span>) : <span className="pill pill-good">No issues</span>}{quality.excluded > 0 && <span className="pill pill-bad">{quality.excluded} excluded from analysis</span>}</div>
        {quality.issues.length > 0 && (
          <div className="scroll mt">
            <table className="t"><thead><tr><th>Date</th><th>Field</th><th>Issue</th><th>Handling</th></tr></thead>
              <tbody>{quality.issues.slice(0, 40).map((i, n) => <tr key={n}><td className="nowrap">{i.date}</td><td>{i.field}</td><td className="wrap">{i.message}</td><td className="small muted">{i.action}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </Section>
      <div className="cols-2">
        <Section title="Available on your runs" note="Share of runs where each field was recorded. Missing fields are never filled with zeros.">
          <table className="t"><tbody>{quality.runCoverage.map((c) => <tr key={c.field}><td>{c.label}</td><td className="right">{bar(c.present, c.total)}</td></tr>)}</tbody></table>
        </Section>
        <Section title="Available per day" note="Share of days with each daily measurement.">
          <table className="t"><tbody>{quality.dayCoverage.map((c) => <tr key={c.field}><td>{c.label}</td><td className="right">{bar(c.present, c.total)}</td></tr>)}</tbody></table>
        </Section>
      </div>
    </>
  );
}
