import React from 'react';
import { Sparkline } from './Sparkline';

interface MetricCardProps {
  title: string;
  value: string | number;
  unit?: string;
  trend?: 'up' | 'down' | 'flat';
  trendValue?: string;
  sparklineData?: number[];
  description?: string;
}

export const MetricCard: React.FC<MetricCardProps> = ({
  title,
  value,
  unit,
  trend,
  trendValue,
  sparklineData,
  description
}) => {
  const trendColor = trend === 'up' ? 'text-emerald-500' : trend === 'down' ? 'text-rose-500' : 'text-zinc-500';

  return (
    <div className="p-3 rounded border border-zinc-800 bg-zinc-900/50 flex flex-col justify-between">
      <div className="flex justify-between items-start mb-1">
        <span className="text-[10px] font-mono text-zinc-500 uppercase tracking-wider">{title}</span>
        {trend && (
          <span className={`text-[10px] font-mono ${trendColor}`}>
            {trend === 'up' ? '↑' : trend === 'down' ? '↓' : '→'} {trendValue}
          </span>
        )}
      </div>
      <div className="flex items-baseline gap-1">
        <span className="text-lg font-bold text-zinc-100">{value}</span>
        {unit && <span className="text-[10px] text-zinc-500 font-mono">{unit}</span>}
      </div>
      {sparklineData && (
        <div className="mt-2 h-8 flex items-end">
          <Sparkline data={sparklineData} width={120} height={24} color={trend === 'down' ? '#f43f5e' : '#10b981'} />
        </div>
      )}
      {description && <p className="mt-1 text-[9px] text-zinc-600 font-mono uppercase">{description}</p>}
    </div>
  );
};
