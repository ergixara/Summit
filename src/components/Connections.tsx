import { useEffect, useRef, useState } from "react";
import { Panel } from "./PageUI";
import { StatusPill } from "./StatusPill";
import { refreshData, setDataSource } from "../data";
import { cancelGarminSync, createBackup, getStatus, importHevyCsv, syncGarmin, syncHevy } from "../data/api";
import type { SourceStatus, SummitStatus } from "../data/types";
import { useDataSource } from "../data/useSummitData";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");
const PILL: Record<SourceStatus["state"], string> = { not_configured: "Not configured", idle: "Connected", syncing: "Syncing", error: "Error", auth_error: "Key rejected", rate_limited: "Rate limited" };

function Progress({ status }: { status: SourceStatus }) {
  if (status.state !== "syncing" || !status.progress) return null;
  return (
    <div>
      <progress className="w-full accent-[var(--primary)]" value={status.progress.done} max={Math.max(1, status.progress.total)} aria-label="Sync progress" />
    </div>
  );
}

/** Garmin, Hevy and AI-coach connections. Keys live in .env on the server; this panel only shows status and sends commands. */
export function Connections() {
  const source = useDataSource();
  const [status, setStatus] = useState<SummitStatus | null>(null);
  const [offline, setOffline] = useState(false);
  const [message, setMessage] = useState("");
  const [since, setSince] = useState("");
  const [tick, setTick] = useState(0);
  const seen = useRef<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await getStatus();
        if (cancelled) return;
        setStatus(next);
        setOffline(false);
        // New data arrived: reload it, and on the very first import switch away from demo data.
        const stamp = `${next.garmin.lastSuccess}|${next.hevy.lastSuccess}|${next.counts.activities}|${next.counts.strengthWorkouts}`;
        if (seen.current !== null && seen.current !== stamp) {
          if (source === "demo" && next.counts.activities > 0 && seen.current.split("|")[2] === "0") setDataSource("personal");
          else refreshData();
        }
        seen.current = stamp;
        timer = setTimeout(poll, next.garmin.state === "syncing" || next.hevy.state === "syncing" ? 1500 : 10000);
      } catch {
        if (!cancelled) {
          setOffline(true);
          timer = setTimeout(poll, 10000);
        }
      }
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [tick, source]);

  const run = async (action: () => Promise<unknown>, done?: string) => {
    if (done !== "") setMessage("");
    try {
      await action();
      if (done) setMessage(done);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "The request failed.");
    }
    setTick((t) => t + 1);
  };

  if (offline || !status)
    return (
      <Panel title="Connections">
        <p className="text-sm leading-6 text-muted" role="status">
          {offline ? "Summit's local server is not running, so personal data, Garmin sync and Hevy import are unavailable. Start everything with npm run dev (development) or npm start (production), then retry. Demo data works without the server." : "Checking connections…"}
        </p>
        {offline && <button className="btn mt-3" onClick={() => setTick((t) => t + 1)}>Retry</button>}
      </Panel>
    );
  const { garmin, hevy, coach, counts } = status;
  const busy = garmin.state === "syncing";
  return (
    <>
      <Panel title="Garmin Connect" description="Official Garmin Connect Personal API. Your key stays in .env on this computer and is never sent to the browser.">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <StatusPill status={PILL[garmin.state]} />
            <span className="text-xs text-muted">Last successful sync: {when(garmin.lastSuccess)}</span>
          </div>
          <p className="text-sm leading-6 text-ink-soft" role="status">{garmin.message}</p>
          <Progress status={garmin} />
          {!garmin.configured ? (
            <ol className="setup-steps">
              <li>Sign in to Garmin Connect on the web and open <a href="https://connect.garmin.com/app/settings/personalApiToken" target="_blank" rel="noreferrer">Settings → Personal API Key</a>.</li>
              <li>Choose <strong>Create Key</strong>, accept the terms, pick an expiry (up to one year) and copy the key. Garmin shows it only once.</li>
              <li>In the Summit folder, copy <code>.env.example</code> to <code>.env</code> and set <code>GARMIN_PERSONAL_API_KEY</code> to the key.</li>
              <li>Restart Summit. The first sync starts automatically and imports your full history.</li>
            </ol>
          ) : (
            <>
              <div className="flex flex-wrap items-end gap-2">
                <button className="btn btn-primary" disabled={busy} onClick={() => void run(() => syncGarmin("recent"))}>Sync now</button>
                <button className="btn" disabled={busy} onClick={() => void run(() => syncGarmin("full", since || undefined))}>Import full history</button>
                {busy && <button className="btn" onClick={() => void run(cancelGarminSync)}>Stop</button>}
                <label className="field-label">
                  Health history from (optional)
                  <input type="date" value={since} disabled={busy} onChange={(e) => setSince(e.target.value)} />
                </label>
              </div>
              <p className="text-xs leading-6 text-muted">
                <strong>Sync now</strong> fetches new and recently edited activities and the last few days of health data; it also runs automatically every few hours while Summit is open. <strong>Import full history</strong> fetches every activity and, for daily health, goes back to your first activity or the date you choose. Activities are never duplicated, and an interrupted import continues where it stopped.
              </p>
              <dl className="kv">
                <div><dt>Access token valid until</dt><dd>{garmin.tokenExpiresAt ? when(garmin.tokenExpiresAt) : "requested at next sync"}</dd></div>
                {garmin.retryAfter && <div><dt>Garmin asked Summit to wait until</dt><dd>{when(garmin.retryAfter)}</dd></div>}
                <div><dt>Time zone</dt><dd>{status.timezone}</dd></div>
              </dl>
              {garmin.state === "auth_error" && <p className="form-error">Personal API keys expire (30 days to one year). Create a new key in Garmin Connect, update GARMIN_PERSONAL_API_KEY in .env and restart Summit.</p>}
            </>
          )}
          {garmin.warnings.length > 0 && <p className="text-xs leading-6 text-muted">Last sync notes: {garmin.warnings.join("; ")}.</p>}
          <dl className="kv">
            <div><dt>Activities stored</dt><dd>{counts.activities} ({counts.activitiesWithDetail} with full recordings)</dd></div>
            <div><dt>Days of health data</dt><dd>{counts.days}</dd></div>
            <div><dt>History</dt><dd>{counts.firstDate ? `${counts.firstDate} to ${counts.lastDate}` : "—"}</dd></div>
            {counts.legacyActivities > 0 && <div><dt>From Summit's previous connector</dt><dd>{counts.legacyActivities} activities (summary only; replaced as the official sync reaches them)</dd></div>}
          </dl>
        </div>
      </Panel>
      <Panel title="Hevy strength training" description="Official Hevy API (requires Hevy Pro), or a CSV export from the Hevy app for any account.">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <StatusPill status={hevy.configured ? PILL[hevy.state] : counts.strengthWorkouts ? "CSV import" : "Not configured"} />
            <span className="text-xs text-muted">{counts.strengthWorkouts} workouts stored · last sync: {when(hevy.lastSuccess)}</span>
          </div>
          <p className="text-sm leading-6 text-ink-soft" role="status">{hevy.message}</p>
          <Progress status={hevy} />
          <div className="flex flex-wrap gap-2">
            {hevy.configured && <button className="btn btn-primary" disabled={hevy.state === "syncing"} onClick={() => void run(syncHevy)}>Sync Hevy</button>}
            <button className="btn" onClick={() => file.current?.click()}>Import CSV export…</button>
            <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => {
              const chosen = e.target.files?.[0];
              e.target.value = "";
              if (chosen) void chosen.text().then((text) => run(async () => { const r = await importHevyCsv(text); setMessage(`Imported ${r.imported} workouts${r.skipped ? `; ${r.skipped} were already synced from the Hevy API` : ""}.`); }, ""));
            }} />
          </div>
          <p className="text-xs leading-6 text-muted">
            API: create a key at hevy.com/settings?developer, set <code>HEVY_API_KEY</code> in .env and restart. CSV: in the Hevy app open Profile → Settings → Export &amp; Import Data → Export Workouts, then choose the file here. Importing the same file twice adds nothing.
          </p>
        </div>
      </Panel>
      <Panel title="AI coach and backup">
        <dl className="kv">
          <div><dt>AI coach</dt><dd>{coach.configured ? `Enabled · ${coach.model}` : "Rule-based only. Set ANTHROPIC_API_KEY in .env and restart to enable Claude."}</dd></div>
        </dl>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button className="btn" onClick={() => void run(async () => { const b = await createBackup(); setMessage(`Backup written to ${b.file} (${(b.bytes / 1024 / 1024).toFixed(1)} MB).`); }, "")}>Back up database now</button>
          <span className="text-xs text-muted">A consistent copy of the database is written to .summit/backups. Original FIT files are in .summit/fit.</span>
        </div>
      </Panel>
      {message && <p role="status" className="cal-message">{message}</p>}
    </>
  );
}
