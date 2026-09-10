import React from 'react';
import type { Activity } from '../data/types';

interface StrengthSessionListProps {
  activities: Activity[];
  onActivitySelect: (activity: Activity) => void;
}

export const StrengthSessionList: React.FC<StrengthSessionListProps> = ({ activities }) => {
  // Sort activities by date (newest first)
  const sortedActivities = [...activities].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left">
        <thead>
          <tr className="text-xs font-mono text-zinc-400 border-b border-zinc-800">
            <th className="py-2 px-3">Date</th>
            <th className="py-2 px-3">Duration</th>
            <th className="py-2 px-3">Calories</th>
            <th className="py-2 px-3">Training Load</th>
          </tr>
        </thead>
        <tbody>
          {sortedActivities.map((activity) => (
            <tr
              key={activity.id}
              className="text-xs font-mono text-zinc-300 border-b border-zinc-800/50 hover:bg-zinc-800/30 cursor-pointer"
              onClick={() => onActivitySelect(activity)}
            >
              <td className="py-2 px-3">{new Date(activity.date).toLocaleDateString()}</td>
              <td className="py-2 px-3">{Math.floor(activity.durationSeconds / 60)} min</td>
              <td className="py-2 px-3">{Math.round(activity.calories)} kcal</td>
              <td className="py-2 px-3">{activity.trainingLoad ? activity.trainingLoad.toFixed(1) : '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
