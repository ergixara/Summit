import React from 'react';
import type { Activity } from '../data/types';

interface StrengthSessionDetailsProps {
  activity: Activity;
  onClose: () => void;
}

export const StrengthSessionDetails: React.FC<StrengthSessionDetailsProps> = ({ activity, onClose }) => {
  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
      <div className="bg-zinc-900 rounded-lg p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-lg font-bold text-zinc-100">{activity.title}</h2>
          <button
            onClick={onClose}
            className="text-zinc-400 hover:text-zinc-200"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <div className="text-xs font-mono text-zinc-400">Date</div>
            <div className="text-sm font-mono text-zinc-200">{new Date(activity.date).toLocaleDateString()}</div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-mono text-zinc-400">Duration</div>
            <div className="text-sm font-mono text-zinc-200">{Math.floor(activity.durationSeconds / 60)} min</div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-mono text-zinc-400">Calories</div>
            <div className="text-sm font-mono text-zinc-200">{Math.round(activity.calories)} kcal</div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-mono text-zinc-400">Training Load</div>
            <div className="text-sm font-mono text-zinc-200">{activity.trainingLoad ? activity.trainingLoad.toFixed(1) : '-'}</div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-mono text-zinc-400">Average Heart Rate</div>
            <div className="text-sm font-mono text-zinc-200">{activity.avgHeartRate} bpm</div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-mono text-zinc-400">Max Heart Rate</div>
            <div className="text-sm font-mono text-zinc-200">{activity.maxHeartRate} bpm</div>
          </div>
        </div>
      </div>
    </div>
  );
};
