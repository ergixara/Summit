import React from 'react';
import type { Activity } from '../data/types';

interface StrengthFrequencyChartProps {
  activities: Activity[];
}

export const StrengthFrequencyChart: React.FC<StrengthFrequencyChartProps> = ({ activities }) => {
  // Group activities by week
  const activitiesByWeek: Record<string, number> = {};
  activities.forEach((activity) => {
    const date = new Date(activity.date);
    const year = date.getFullYear();
    const month = date.getMonth();
    const day = date.getDate();
    const weekStart = new Date(year, month, day - date.getDay());
    const weekKey = weekStart.toISOString().split('T')[0];

    if (!activitiesByWeek[weekKey]) {
      activitiesByWeek[weekKey] = 0;
    }
    activitiesByWeek[weekKey]++;
  });

  // Sort weeks chronologically
  const sortedWeeks = Object.keys(activitiesByWeek).sort();
  const maxSessions = Math.max(...Object.values(activitiesByWeek), 1);

  // Chart dimensions
  const chartWidth = 600;
  const chartHeight = 140;

  return (
    <div className="relative w-full overflow-x-auto">
      <div className="h-[140px] relative" style={{ minWidth: `${chartWidth}px` }}>
        <svg className="w-full h-full overflow-visible" viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
          {sortedWeeks.map((week, i) => {
            const barHeight = (activitiesByWeek[week] * chartHeight) / maxSessions;
            const x = (i * chartWidth) / (sortedWeeks.length || 1) + 4;
            const y = chartHeight - barHeight;

            return (
              <g key={week}>
                <rect
                  x={x}
                  y={y}
                  width={Math.max(6, Math.floor(chartWidth / sortedWeeks.length) - 4)}
                  height={barHeight}
                  rx={2}
                  className="fill-emerald-500/70 hover:fill-emerald-400 transition-colors cursor-pointer"
                />
                <text
                  x={x + Math.max(6, Math.floor(chartWidth / sortedWeeks.length) - 4) / 2}
                  y={y - 5}
                  textAnchor="middle"
                  className="text-[10px] font-mono text-zinc-400"
                >
                  {activitiesByWeek[week]}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
