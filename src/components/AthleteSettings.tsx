import type { ReactNode } from "react";
import { useAthleteSettings } from "../lib/useAthleteSettings";
import { Panel } from "./PageUI";

export function AthletePanel({ children }: { children?: ReactNode }) {
  const { settings, error, saving, save } = useAthleteSettings();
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
      {saving && <p className="small muted">Saving and recalculating…</p>}
      {error && <p className="small bad" role="alert">{error}</p>}
      {children}
    </Panel>
  );
}
