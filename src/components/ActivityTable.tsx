import { Link } from "react-router-dom";
import { displayNumber } from "../lib/measurements";
import type { Activity } from "../data/types";
import { formatDuration, formatPace } from "../lib/dates";
import { EmptyView } from "./PageUI";

/** Activity list; each row opens the activity's detail page. */
export function ActivityTable({ activities, limit }: { activities: Activity[]; limit?: number }) {
  if (!activities.length) return <EmptyView text="No activities in this period." />;
  const shown = limit ? activities.slice(0, limit) : activities;
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Activity</th>
            <th>Distance</th>
            <th>Duration</th>
            <th>Pace</th>
            <th>Avg HR</th>
            <th>Load</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((a) => (
            <tr key={a.id}>
              <td className="whitespace-nowrap">{a.date}</td>
              <td>
                <Link to={`/activities/${encodeURIComponent(a.id)}`} className="text-ink">
                  {a.title}
                </Link>
                <span className="activity-type">{a.sport ?? a.type}</span>
              </td>
              <td>{a.distanceKm ? `${displayNumber(a.distanceKm, 1)} km` : "—"}</td>
              <td>{formatDuration(a.durationSeconds)}</td>
              <td className="whitespace-nowrap">{formatPace(a.avgPaceSecondsPerKm)}</td>
              <td>{a.avgHeartRate ? `${displayNumber(a.avgHeartRate)} bpm` : "—"}</td>
              <td>{displayNumber(a.trainingLoad, 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {limit && activities.length > limit && <p className="chart-note">Showing the latest {limit} of {activities.length}.</p>}
    </div>
  );
}
