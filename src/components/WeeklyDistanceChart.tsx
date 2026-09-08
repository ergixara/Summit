import React from 'react';

interface WeeklyDistanceChartProps {
  data: { week: string; distance: number }[];
}

export const WeeklyDistanceChart: React.FC<WeeklyDistanceChartProps> = ({ data }) => {
  const height = 60;
  const maxDistance = Math.max(...data.map(d => d.distance), 1);

  return (
    <div className="p-4 rounded border border-zinc-800 bg-zinc-900/50">
      <div className="text-[10px] font-mono text-zinc-500 uppercase tracking-wider mb-4">Weekly Distance (Last 12 Weeks)</div>
      <div className="flex items-end justify-between h-[60px] gap-1">
        {data.map((d, i) => {
          const barHeight = (d.distance / maxDistance) * height;
          return (
            <div key={i} className="flex-1 flex flex-col items-center group relative">
              <div 
                className="w-full bg-emerald-500/40 group-hover:bg-emerald-500/60 transition-colors rounded-t-sm"
                style={{ height: `${barHeight}px` }}
              />
              <div className="absolute -top-6 left-1/2 -translate-x-1/2 bg-zinc-800 text-[8px] text-zinc-300 px-1 py-0.5 rounded opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap pointer-events-none z-10">
                {d.distance.toFixed(1)} km
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex justify-between mt-2">
        <span className="text-[8px] text-zinc-600 font-mono uppercase">12 Weeks Ago</span>
        <span className="text-[8px] text-zinc-600 font-mono uppercase">Current Week</span>
      </div>
    </div>
  );
};
