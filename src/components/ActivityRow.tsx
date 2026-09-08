import React, { useState } from 'react';
import type { Activity } from '../data/types';

interface ActivityRowProps {
  activity: Activity;
}

export const ActivityRow: React.FC<ActivityRowProps> = ({ activity }) => {
  const [isExpanded, setIsExpanded] = useState(false);

  const formatDuration = (seconds: number) => {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    return hrs > 0 
      ? `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
      : `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const formatPace = (secondsPerKm?: number) => {
    if (!secondsPerKm) return '--:--';
    const mins = Math.floor(secondsPerKm / 60);
    const secs = Math.floor(secondsPerKm % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const getTypeColor = (type: Activity['type']) => {
    switch (type) {
      case 'running': return 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20';
      case 'cycling': return 'bg-blue-500/10 text-blue-500 border-blue-500/20';
      case 'strength': return 'bg-purple-500/10 text-purple-500 border-purple-500/20';
      case 'walking': return 'bg-orange-500/10 text-orange-500 border-orange-500/20';
      default: return 'bg-zinc-500/10 text-zinc-500 border-zinc-500/20';
    }
  };

  const getIntensityColor = (load: number) => {
    if (load > 150) return 'bg-rose-500';
    if (load > 80) return 'bg-orange-500';
    return 'bg-emerald-500';
  };

  return (
    <div className="border-b border-zinc-800 last:border-0">
      <button 
        onClick={() => setIsExpanded(!isExpanded)}
        className="w-full flex items-center gap-4 p-3 hover:bg-zinc-800/30 transition-colors text-left"
      >
        <div className="w-4 flex-shrink-0 text-[8px] text-zinc-600">
          {isExpanded ? '▼' : '▶'}
        </div>

        <div className="w-20 flex-shrink-0">
          <div className="text-[10px] text-zinc-500 font-mono">{activity.date}</div>
        </div>
        
        <div className="w-24 flex-shrink-0">
          <span className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded border ${getTypeColor(activity.type)}`}>
            {activity.type}
          </span>
        </div>

        <div className="flex-grow min-w-0">
          <div className="text-xs font-medium text-zinc-200 truncate">{activity.title}</div>
        </div>

        <div className="w-20 text-right">
          <div className="text-xs font-mono text-zinc-300">{activity.distanceKm.toFixed(2)} <span className="text-[10px] text-zinc-500">KM</span></div>
        </div>

        <div className="w-20 text-right">
          <div className="text-xs font-mono text-zinc-300">{formatDuration(activity.durationSeconds)}</div>
        </div>

        <div className="w-16 text-right">
          <div className="text-xs font-mono text-zinc-300">{formatPace(activity.avgPaceSecondsPerKm)}</div>
        </div>

        <div className="w-16 text-right">
          <div className="text-xs font-mono text-zinc-300">{activity.avgHeartRate} <span className="text-[10px] text-zinc-500">BPM</span></div>
        </div>

        <div className="w-8 flex justify-center">
          <div className={`w-1.5 h-1.5 rounded-full ${getIntensityColor(activity.trainingLoad)}`} title={`Load: ${activity.trainingLoad}`} />
        </div>
      </button>

      {isExpanded && (
        <div className="px-3 pb-4 pt-1 bg-zinc-900/30">
          <div className="pl-12 grid grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <div className="text-[9px] text-zinc-500 font-mono uppercase">Elevation</div>
              <div className="text-xs text-zinc-300 font-mono">{activity.elevationGainMeters ?? 0}m</div>
            </div>
            <div>
              <div className="text-[9px] text-zinc-500 font-mono uppercase">Max HR</div>
              <div className="text-xs text-zinc-300 font-mono">{activity.maxHeartRate} bpm</div>
            </div>
            <div>
              <div className="text-[9px] text-zinc-500 font-mono uppercase">Calories</div>
              <div className="text-xs text-zinc-300 font-mono">{activity.calories} kcal</div>
            </div>
            <div>
              <div className="text-[9px] text-zinc-500 font-mono uppercase">Training Load</div>
              <div className="text-xs text-zinc-300 font-mono">{activity.trainingLoad}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
