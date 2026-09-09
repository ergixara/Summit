import React, { useEffect, useState, useMemo } from 'react';
import type { DailyMetric } from '../data/types';
import type { DataProvider } from '../data/DataProvider';
import { DemoDataProvider } from '../data/DemoDataProvider';

type AggregationMode = 'daily' | 'weekly' | 'monthly';
type TimeRangeDays = 30 | 90 | 180;

type MetricKey =
  | 'restingHeartRate'
  | 'hrv'
  | 'stressScore'
  | 'respirationRate'
  | 'spo2'
  | 'bodyBattery'
  | 'steps'
  | 'totalCalories'
  | 'vo2Max';

interface MetricConfig {
  key: MetricKey;
  label: string;
  unit: string;
  color: string;
  strokeColor: string;
  getValue: (m: DailyMetric) => number;
}

const METRIC_CONFIGS: Record<MetricKey, MetricConfig> = {
  restingHeartRate: {
    key: 'restingHeartRate',
    label: 'Resting Heart Rate',
    unit: 'bpm',
    color: 'text-rose-400',
    strokeColor: '#fb7185',
    getValue: (m) => m.restingHeartRate || 0,
  },
  hrv: {
    key: 'hrv',
    label: 'HRV',
    unit: 'ms',
    color: 'text-purple-400',
    strokeColor: '#c084fc',
    getValue: (m) => m.hrv || 0,
  },
  stressScore: {
    key: 'stressScore',
    label: 'Stress Score',
    unit: '/100',
    color: 'text-amber-400',
    strokeColor: '#fbbf24',
    getValue: (m) => m.stressScore || 0,
  },
  respirationRate: {
    key: 'respirationRate',
    label: 'Respiration Rate',
    unit: 'brpm',
    color: 'text-sky-400',
    strokeColor: '#38bdf8',
    getValue: (m) => m.respirationRate || 0,
  },
  spo2: {
    key: 'spo2',
    label: 'Blood Oxygen (SpO2)',
    unit: '%',
    color: 'text-teal-400',
    strokeColor: '#2dd4bf',
    getValue: (m) => m.spo2 || 0,
  },
  bodyBattery: {
    key: 'bodyBattery',
    label: 'Body Battery (Max)',
    unit: '/100',
    color: 'text-emerald-400',
    strokeColor: '#34d399',
    getValue: (m) => {
      if (typeof m.bodyBattery === 'number') return m.bodyBattery;
      return m.bodyBattery?.max || m.bodyBattery?.endOfDay || 0;
    },
  },
  steps: {
    key: 'steps',
    label: 'Daily Steps',
    unit: 'steps',
    color: 'text-indigo-400',
    strokeColor: '#818cf8',
    getValue: (m) => m.steps || 0,
  },
  totalCalories: {
    key: 'totalCalories',
    label: 'Total Calories',
    unit: 'kcal',
    color: 'text-orange-400',
    strokeColor: '#fb923c',
    getValue: (m) => m.totalCalories || 0,
  },
  vo2Max: {
    key: 'vo2Max',
    label: 'VO2 Max',
    unit: 'ml/kg/min',
    color: 'text-cyan-400',
    strokeColor: '#22d3ee',
    getValue: (m) => m.vo2Max || 0,
  },
};

function getWeekKey(dateStr: string): string {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  const monday = new Date(d.setDate(diff));
  return `${monday.getMonth() + 1}/${monday.getDate()}`;
}

function getMonthKey(dateStr: string): string {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString([], { month: 'short', year: '2-digit' });
}

export const HealthPage: React.FC = () => {
  const [loading, setLoading] = useState<boolean>(true);
  const [metrics, setMetrics] = useState<DailyMetric[]>([]);
  const [aggregation, setAggregation] = useState<AggregationMode>('daily');
  const [timeRange, setTimeRange] = useState<TimeRangeDays>(90);
  const [selectedMetric, setSelectedMetric] = useState<MetricKey>('restingHeartRate');
  const [hoveredChartPoint, setHoveredChartPoint] = useState<{
    label: string;
    value: number;
    xPct: number;
    yPct: number;
  } | null>(null);

  useEffect(() => {
    const provider: DataProvider = new DemoDataProvider();
    provider
      .getDailyMetrics()
      .then((data) => {
        setMetrics(data || []);
      })
      .catch((err) => {
        console.error('Failed to load health metrics:', err);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  // Filter metrics by selected time range (last N days)
  const filteredMetrics = useMemo(() => {
    if (metrics.length === 0) return [];
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - timeRange);
    const cutoffStr = cutoff.toISOString().split('T')[0];
    return metrics.filter((m) => m.date >= cutoffStr);
  }, [metrics, timeRange]);

  // Compute 30-day Summary Cards statistics based on metrics that exist in DailyMetric type
  const summaryStats = useMemo(() => {
    if (metrics.length === 0) return null;
    const last30 = metrics.slice(-30);
    const count = last30.length || 1;

    const avg = (fn: (m: DailyMetric) => number) =>
      Math.round(last30.reduce((acc, m) => acc + (fn(m) || 0), 0) / count);

    const latestMetric = metrics[metrics.length - 1];
    const weightCurrent = latestMetric?.weightKg || 0;

    const earliestWeight = metrics.find((m) => m.weightKg > 0)?.weightKg || weightCurrent;
    const weightChange = weightCurrent > 0 ? Math.round((weightCurrent - earliestWeight) * 10) / 10 : 0;

    return {
      avgRhr: avg((m) => m.restingHeartRate),
      avgHrv: avg((m) => m.hrv),
      avgStress: avg((m) => m.stressScore),
      avgRespiration: avg((m) => m.respirationRate),
      avgSpo2: avg((m) => m.spo2),
      avgBodyBattery: avg((m) => (typeof m.bodyBattery === 'number' ? m.bodyBattery : m.bodyBattery?.max || 0)),
      avgSteps: avg((m) => m.steps),
      avgCalories: avg((m) => m.totalCalories),
      latestWeight: weightCurrent,
      weightChange,
      latestVo2Max: latestMetric?.vo2Max || 0,
    };
  }, [metrics]);

  // Aggregate selected metric for trend chart
  const chartData = useMemo(() => {
    if (filteredMetrics.length === 0) return [];

    const getValue = METRIC_CONFIGS[selectedMetric].getValue;

    if (aggregation === 'daily') {
      return filteredMetrics.map((m) => ({
        label: m.date.slice(5), // MM-DD
        value: getValue(m),
      }));
    }

    const groups: Record<string, number[]> = {};

    filteredMetrics.forEach((m) => {
      const key = aggregation === 'weekly' ? getWeekKey(m.date) : getMonthKey(m.date);
      if (!groups[key]) groups[key] = [];
      const val = getValue(m);
      if (val > 0) groups[key].push(val);
    });

    return Object.entries(groups).map(([label, vals]) => {
      const mean = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
      return {
        label,
        value: Math.round(mean * 10) / 10,
      };
    });
  }, [filteredMetrics, aggregation, selectedMetric]);

  // 6-Month Weight Trend Data
  const weightTrendData = useMemo(() => {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 180);
    const cutoffStr = cutoff.toISOString().split('T')[0];
    const recent6Months = metrics.filter((m) => m.date >= cutoffStr && m.weightKg > 0);

    if (recent6Months.length === 0) return [];

    return recent6Months.map((m) => ({
      date: m.date,
      weight: m.weightKg,
    }));
  }, [metrics]);

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div>
          <div className="h-6 w-36 bg-zinc-800 rounded"></div>
          <div className="h-3 w-52 bg-zinc-800/60 rounded mt-2"></div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {[...Array(10)].map((_, i) => (
            <div key={i} className="h-20 bg-zinc-900 border border-zinc-800 rounded-lg"></div>
          ))}
        </div>
        <div className="h-64 bg-zinc-900 border border-zinc-800 rounded-lg"></div>
      </div>
    );
  }

  if (metrics.length === 0) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Health</h1>
          <p className="text-xs text-zinc-400 mt-1 font-mono">BIOMETRICS & VITAL SIGNS</p>
        </div>
        <div className="p-8 rounded border border-zinc-800 bg-zinc-900/50 flex items-center justify-center text-zinc-500 font-mono text-xs">
          No health metric records available.
        </div>
      </div>
    );
  }

  const activeConfig = METRIC_CONFIGS[selectedMetric];

  // SVG dimensions for main trend chart
  const chartHeight = 200;
  const chartWidth = Math.max(600, chartData.length * 16);
  const values = chartData.map((d) => d.value);
  const minVal = Math.max(0, Math.min(...values) * 0.9);
  const maxVal = Math.max(10, Math.max(...values) * 1.05);

  // Weight chart dimensions
  const weightValues = weightTrendData.map((d) => d.weight);
  const minWeight = Math.floor((Math.min(...(weightValues.length ? weightValues : [70])) - 1) * 10) / 10;
  const maxWeight = Math.ceil((Math.max(...(weightValues.length ? weightValues : [80])) + 1) * 10) / 10;

  return (
    <div className="space-y-6 text-zinc-100">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Biometrics & Health</h1>
          <p className="text-xs text-zinc-400 mt-0.5 font-mono">PHYSIOLOGICAL VITAL SIGNS & TRENDS</p>
        </div>
        <div className="text-xs font-mono text-zinc-400 bg-zinc-900 border border-zinc-800 rounded px-2.5 py-1 self-start sm:self-auto">
          30-Day Averages
        </div>
      </div>

      {/* Row 1: Summary Cards for existing DailyMetric fields */}
      {summaryStats && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
            <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
              Resting HR
            </span>
            <div className="text-xl font-bold font-mono text-rose-400">
              {summaryStats.avgRhr} <span className="text-xs font-normal text-zinc-500">bpm</span>
            </div>
            <span className="text-[10px] font-mono text-zinc-500 mt-0.5 block">30D average</span>
          </div>

          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
            <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
              Avg HRV
            </span>
            <div className="text-xl font-bold font-mono text-purple-400">
              {summaryStats.avgHrv} <span className="text-xs font-normal text-zinc-500">ms</span>
            </div>
            <span className="text-[10px] font-mono text-zinc-500 mt-0.5 block">Parasympathetic</span>
          </div>

          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
            <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
              Stress Score
            </span>
            <div className="text-xl font-bold font-mono text-amber-400">
              {summaryStats.avgStress} <span className="text-xs font-normal text-zinc-500">/100</span>
            </div>
            <span className="text-[10px] font-mono text-zinc-500 mt-0.5 block">Autonomic load</span>
          </div>

          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
            <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
              Respiration
            </span>
            <div className="text-xl font-bold font-mono text-sky-400">
              {summaryStats.avgRespiration} <span className="text-xs font-normal text-zinc-500">brpm</span>
            </div>
            <span className="text-[10px] font-mono text-zinc-500 mt-0.5 block">Breaths / min</span>
          </div>

          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
            <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
              Blood Oxygen
            </span>
            <div className="text-xl font-bold font-mono text-teal-400">
              {summaryStats.avgSpo2}%
            </div>
            <span className="text-[10px] font-mono text-zinc-500 mt-0.5 block">SpO2 average</span>
          </div>

          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
            <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
              Body Battery
            </span>
            <div className="text-xl font-bold font-mono text-emerald-400">
              {summaryStats.avgBodyBattery} <span className="text-xs font-normal text-zinc-500">/100</span>
            </div>
            <span className="text-[10px] font-mono text-zinc-500 mt-0.5 block">Peak battery avg</span>
          </div>

          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
            <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
              Daily Steps
            </span>
            <div className="text-xl font-bold font-mono text-indigo-400">
              {summaryStats.avgSteps.toLocaleString()}
            </div>
            <span className="text-[10px] font-mono text-zinc-500 mt-0.5 block">Steps / day</span>
          </div>

          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
            <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
              Total Calories
            </span>
            <div className="text-xl font-bold font-mono text-orange-400">
              {summaryStats.avgCalories.toLocaleString()} <span className="text-xs font-normal text-zinc-500">kcal</span>
            </div>
            <span className="text-[10px] font-mono text-zinc-500 mt-0.5 block">Energy expenditure</span>
          </div>

          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
            <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
              Latest Weight
            </span>
            <div className="text-xl font-bold font-mono text-zinc-100">
              {summaryStats.latestWeight} <span className="text-xs font-normal text-zinc-500">kg</span>
            </div>
            <span className="text-[10px] font-mono text-zinc-500 mt-0.5 block">
              {summaryStats.weightChange >= 0 ? `+${summaryStats.weightChange} kg` : `${summaryStats.weightChange} kg`} vs initial
            </span>
          </div>

          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
            <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
              VO2 Max
            </span>
            <div className="text-xl font-bold font-mono text-cyan-400">
              {summaryStats.latestVo2Max} <span className="text-xs font-normal text-zinc-500">ml/kg</span>
            </div>
            <span className="text-[10px] font-mono text-zinc-500 mt-0.5 block">Aerobic capacity</span>
          </div>
        </div>
      )}

      {/* Row 2: Controls (Metric Selection, Time Range & Aggregation Toggles) */}
      <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">Biometric Trend Explorer</h2>
            <p className="text-xs text-zinc-400 font-mono mt-0.5">
              Select metric, time range, and aggregation frequency
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
            {/* Aggregation Mode Button Group */}
            <div className="bg-zinc-950 border border-zinc-800 rounded p-1 flex items-center gap-1">
              {(['daily', 'weekly', 'monthly'] as AggregationMode[]).map((mode) => (
                <button
                  key={mode}
                  onClick={() => setAggregation(mode)}
                  className={`px-2.5 py-1 rounded capitalize transition-colors ${
                    aggregation === mode
                      ? 'bg-zinc-800 text-zinc-100 font-semibold shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>

            {/* Time Range Button Group */}
            <div className="bg-zinc-950 border border-zinc-800 rounded p-1 flex items-center gap-1">
              {([30, 90, 180] as TimeRangeDays[]).map((days) => (
                <button
                  key={days}
                  onClick={() => setTimeRange(days)}
                  className={`px-2.5 py-1 rounded transition-colors ${
                    timeRange === days
                      ? 'bg-zinc-800 text-zinc-100 font-semibold shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {days}D
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Metric Picker Tabs */}
        <div className="flex flex-wrap gap-1.5 pt-2 border-t border-zinc-800">
          {(Object.keys(METRIC_CONFIGS) as MetricKey[]).map((key) => {
            const cfg = METRIC_CONFIGS[key];
            const isSelected = selectedMetric === key;
            return (
              <button
                key={key}
                onClick={() => {
                  setSelectedMetric(key);
                  setHoveredChartPoint(null);
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-mono transition-all flex items-center gap-1.5 border ${
                  isSelected
                    ? 'border-zinc-700 bg-zinc-800 text-zinc-100 font-medium'
                    : 'border-transparent bg-zinc-950/40 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50'
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: cfg.strokeColor }}
                ></span>
                {cfg.label}
              </button>
            );
          })}
        </div>

        {/* Multi-Metric SVG Chart */}
        <div className="relative w-full overflow-x-auto pt-4">
          <div className="h-[220px] relative" style={{ minWidth: `${chartWidth}px` }}>
            <svg
              className="w-full h-full overflow-visible"
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            >
              {/* Horizontal Grid lines */}
              {[0, 0.25, 0.5, 0.75, 1].map((pct, i) => {
                const y = chartHeight * pct;
                const gridVal = Math.round(maxVal - pct * (maxVal - minVal));
                return (
                  <g key={i}>
                    <line
                      x1="0"
                      y1={y}
                      x2={chartWidth}
                      y2={y}
                      stroke="#27272a"
                      strokeDasharray="3 3"
                    />
                    <text x="2" y={y - 4} fill="#71717a" fontSize="8" fontFamily="monospace">
                      {gridVal} {activeConfig.unit}
                    </text>
                  </g>
                );
              })}

              {/* Trend Area Path */}
              {chartData.length > 1 && (
                <path
                  d={`${chartData
                    .map((d, i) => {
                      const x = (i * chartWidth) / (chartData.length - 1 || 1);
                      const y =
                        chartHeight - ((d.value - minVal) * chartHeight) / (maxVal - minVal || 1);
                      return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                    })
                    .join(' ')} L ${chartWidth} ${chartHeight} L 0 ${chartHeight} Z`}
                  fill={`${activeConfig.strokeColor}15`}
                />
              )}

              {/* Trend Line Path */}
              {chartData.length > 1 && (
                <path
                  d={chartData
                    .map((d, i) => {
                      const x = (i * chartWidth) / (chartData.length - 1 || 1);
                      const y =
                        chartHeight - ((d.value - minVal) * chartHeight) / (maxVal - minVal || 1);
                      return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                    })
                    .join(' ')}
                  fill="none"
                  stroke={activeConfig.strokeColor}
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Data Points / Hover Targets */}
              {chartData.map((d, i) => {
                const x = (i * chartWidth) / (chartData.length - 1 || 1);
                const y = chartHeight - ((d.value - minVal) * chartHeight) / (maxVal - minVal || 1);

                return (
                  <g key={i}>
                    <circle
                      cx={x}
                      cy={y}
                      r="3.5"
                      fill={activeConfig.strokeColor}
                      className="transition-transform hover:scale-150"
                    />
                    <rect
                      x={Math.max(0, x - 10)}
                      y="0"
                      width="20"
                      height={chartHeight}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() =>
                        setHoveredChartPoint({
                          label: d.label,
                          value: d.value,
                          xPct: (x / chartWidth) * 100,
                          yPct: (y / chartHeight) * 100,
                        })
                      }
                      onMouseLeave={() => setHoveredChartPoint(null)}
                    />
                  </g>
                );
              })}
            </svg>

            {/* Hover Tooltip */}
            {hoveredChartPoint && (
              <div
                className="absolute z-20 bg-zinc-950 border border-zinc-700 rounded-md p-2 shadow-xl text-xs font-mono pointer-events-none transform -translate-x-1/2 -translate-y-full mb-2"
                style={{
                  left: `${hoveredChartPoint.xPct}%`,
                  top: `${(hoveredChartPoint.yPct * chartHeight) / 100}px`,
                }}
              >
                <div className="font-semibold text-zinc-100">{hoveredChartPoint.label}</div>
                <div className={activeConfig.color}>
                  {activeConfig.label}: {hoveredChartPoint.value} {activeConfig.unit}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* X-axis date bounds */}
        <div className="flex justify-between text-[11px] font-mono text-zinc-500 pt-1">
          <span>{chartData[0]?.label}</span>
          <span>{chartData[Math.floor(chartData.length / 2)]?.label}</span>
          <span>{chartData[chartData.length - 1]?.label}</span>
        </div>
      </div>

      {/* Row 3: Dedicated 6-Month Weight Trend Chart */}
      {weightTrendData.length > 0 && (
        <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-zinc-100">6-Month Body Weight Trend</h2>
              <p className="text-xs text-zinc-400 font-mono mt-0.5">
                Gradual body weight trajectory recorded over last 180 days
              </p>
            </div>
            <div className="text-xs font-mono text-zinc-300">
              Range: {minWeight} kg &ndash; {maxWeight} kg
            </div>
          </div>

          <div className="relative w-full overflow-x-auto">
            <div className="min-w-[600px] h-[160px] relative">
              <svg className="w-full h-full overflow-visible" viewBox={`0 0 600 140`}>
                {/* Horizontal Grid lines */}
                {[0, 0.5, 1].map((pct, i) => {
                  const y = 140 * pct;
                  const val = (maxWeight - pct * (maxWeight - minWeight)).toFixed(1);
                  return (
                    <g key={i}>
                      <line x1="0" y1={y} x2="600" y2={y} stroke="#27272a" strokeDasharray="3 3" />
                      <text x="2" y={y - 4} fill="#71717a" fontSize="8" fontFamily="monospace">
                        {val} kg
                      </text>
                    </g>
                  );
                })}

                {/* Weight Trend Line */}
                <path
                  d={weightTrendData
                    .map((d, i) => {
                      const x = (i * 600) / (weightTrendData.length - 1 || 1);
                      const y = 140 - ((d.weight - minWeight) * 140) / (maxWeight - minWeight || 1);
                      return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                    })
                    .join(' ')}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              </svg>
            </div>
          </div>

          <div className="flex justify-between text-[11px] font-mono text-zinc-500 pt-1">
            <span>{weightTrendData[0]?.date}</span>
            <span>{weightTrendData[Math.floor(weightTrendData.length / 2)]?.date}</span>
            <span>{weightTrendData[weightTrendData.length - 1]?.date}</span>
          </div>
        </div>
      )}
    </div>
  );
};
