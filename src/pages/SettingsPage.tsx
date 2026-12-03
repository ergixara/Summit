import { METRIC_SOURCES } from "../analytics/provenance";
import { AthletePanel } from "../components/AthleteSettings";
import { Connections } from "../components/Connections";
import { DataState, DateLabel, PageHeading, Panel, SourceTag } from "../components/PageUI";
import { setDataSource, sourceLabel } from "../data";
import { useSummitData } from "../data/useSummitData";
import { useAppearance } from "../design/theme";
import { latestDate } from "../lib/dates";

export function SettingsPage() {
  const data = useSummitData();
  const { theme } = useAppearance();
  const end = latestDate(data.metrics, data.activities);
  const groups = [...new Set(METRIC_SOURCES.map((m) => m.group))];
  return (
    <div className="space-y-6">
      <PageHeading title="Settings" subtitle="Connections, data and preferences">
        <DateLabel date={end} />
      </PageHeading>
      <div className="grid gap-6 xl:grid-cols-2">
        <div className="space-y-6">
          <Panel title="Data shown in Summit" description="Demo data is synthetic and exists only to explore the app. Personal data is what Summit imported from your own accounts. The two are never mixed.">
            <div className="range-select" role="group" aria-label="Data source">
              <button className="btn" aria-pressed={data.source === "personal"} onClick={() => setDataSource("personal")}>Personal data</button>
              <button className="btn" aria-pressed={data.source === "demo"} onClick={() => setDataSource("demo")}>Demo data</button>
            </div>
            <DataState {...data} empty={!end} emptyText={data.source === "personal" ? "No personal data imported yet. Connect Garmin below and run a sync." : undefined} />
            {!data.loading && !data.error && end && (
              <dl className="kv mt-4">
                <div><dt>Showing</dt><dd>{sourceLabel(data.source).name}</dd></div>
                <div><dt>Activities</dt><dd>{data.activities.length}</dd></div>
                <div><dt>Daily records</dt><dd>{data.metrics.length}</dd></div>
                <div><dt>Strength workouts</dt><dd>{data.strength.length}</dd></div>
                <div><dt>Latest record</dt><dd>{end}</dd></div>
              </dl>
            )}
          </Panel>
          <AthletePanel />
          <Connections />
        </div>
        <div className="space-y-6">
          <Panel title="Where each metric comes from" description="Checked against Garmin's Personal API documentation. Summit never presents its own calculation as a Garmin measurement, and shows unavailable metrics as unavailable rather than zero.">
            {groups.map((group, index) => (
              <details key={group} className="provenance" open={index === 0}>
                <summary>{group}</summary>
                <ul>
                  {METRIC_SOURCES.filter((m) => m.group === group).map((m) => (
                    <li key={m.metric}>
                      <span>{m.metric}<small>{m.detail}</small></span>
                      <SourceTag source={m.source} />
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </Panel>
          <Panel title="Display">
            <dl className="kv">
              <div><dt>Appearance</dt><dd>Summit {theme}</dd></div>
              <div><dt>Units</dt><dd>Metric · km, kg, min/km</dd></div>
              <div><dt>Date ranges</dt><dd>End at the latest recorded day</dd></div>
            </dl>
          </Panel>
        </div>
      </div>
    </div>
  );
}
