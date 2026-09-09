import React from 'react';

interface PeriodSelectorProps {
  period: string;
  onPeriodChange: (period: string) => void;
  options: string[];
}

export const PeriodSelector: React.FC<PeriodSelectorProps> = ({ period, onPeriodChange, options }) => {
  return (
    <div className="flex space-x-2">
      {options.map((option) => (
        <button
          key={option}
          onClick={() => onPeriodChange(option)}
          className={`px-3 py-1 text-xs font-mono rounded border ${
            period === option
              ? 'border-emerald-400 text-emerald-400 bg-emerald-400/10'
              : 'border-zinc-800 text-zinc-400 hover:bg-zinc-800/50'
          }`}
        >
          {option}
        </button>
      ))}
    </div>
  );
};
