import React, { useEffect, useState, useMemo } from 'react';
import type { DailyMetric, Activity } from '../data/types';
import type { DataProvider } from '../data/DataProvider';
import { DemoDataProvider } from '../data/DemoDataProvider';
import { calculateRecoveryTrend, calculateHRVTrend, calculateTrainingLoad } from '../analytics';

export const RecoveryPage: React.FC = () => {
  const [loading, setLoading] = useState<boolean>(true);
  const [metrics, setMetrics] = useState<DailyMetric[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  useEffect(() => {
    const provider: DataProvider = new DemoDataProvider();
    Promise.all([provider.getDailyMetrics(), provider.getActivities()])
      .then(([metricsData, activitiesData]) => {
        setMetrics(metricsData || []);
        setActivities(activitiesData || []);
      })
      .catch((err) => {
        console.error('Failed to load recovery page data:', err);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  const last30Metrics = useMemo(() => metrics.slice(-30), [metrics]);

  const recoveryTrend = useMemo(() => {
    if (metrics.length === 0) return null;
    try {
      return calculateRecoveryTrend(metrics);
    } catch {
      return null;
    }
  }, [metrics]);

  const hrvTrend = useMemo(() => {
    if (metrics.length === 0) return null;
    try {
      return calculateHRVTrend(metrics);
    } catch {
      return null;
    }
  }, [metrics]);

  const trainingLoad = useMemo(() => {
    try {
      return calculateTrainingLoad(activities);
    } catch {
      return null;
    }
  }, [activities]);

  const currentStats = useMemo(() => {
    if (last30Metrics.length === 0) {
      return {
        hrv7DayAvg: 0,
        restingHr7DayAvg: 0,
        bodyBatteryToday: 0,
        sleepScoreLastNight: 0,
        estimatedRecoveryHours: 0,
      };
    }

    const last7 = last30Metrics.slice(-7);
    const avgHrv = Math.round(
      last7.reduce((acc, m) => acc + (m.hrv || 0), 0) / (last7.length || 1)
    );
    const avgRestingHr = Math.round(
      last7.reduce((acc, m) => acc + (m.restingHeartRate || 0), 0) / (last7.length || 1)
    );

    const latest = last30Metrics[last30Metrics.length - 1];

    let bodyBatteryVal = 0;
    if (latest?.bodyBattery) {
      if (typeof latest.bodyBattery === 'number') {
        bodyBatteryVal = latest.bodyBattery;
      } else if (typeof latest.bodyBattery.endOfDay === 'number') {
        bodyBatteryVal = latest.bodyBattery.endOfDay;
      } else if (typeof latest.bodyBattery.max === 'number') {
        bodyBatteryVal = latest.bodyBattery.max;
      }
    }

    let sleepScoreVal = 0;
    if (latest?.sleep) {
      const s = latest.sleep as any;
      sleepScoreVal = s.score ?? s.qualityScore ?? s.sleepScore ?? 80;
    }

    const hours = Math.max(6, Math.min(48, Math.round((100 - bodyBatteryVal) * 0.36)));

    return {
      hrv7DayAvg: avgHrv,
      restingHr7DayAvg: avgRestingHr,
      bodyBatteryToday: bodyBatteryVal,
      sleepScoreLastNight: sleepScoreVal,
      estimatedRecoveryHours: hours,
    };
  }, [last30Metrics]);

  const rollingHrv7Day = useMemo(() => {
    return last30Metrics.map((_, idx) => {
      const window = last30Metrics.slice(Math.max(0, idx - 6), idx + 1);
      const sum = window.reduce((acc, item) => acc + (item.hrv || 0), 0);
      return Math.round(sum / (window.length || 1));
    });
  }, [last30Metrics]);

  const readinessBreakdown = useMemo(() => {
    if (last30Metrics.length === 0) {
      return { readyPct: 0, moderatePct: 0, lowPct: 0, readyDays: 0, modDays: 0, lowDays: 0 };
    }

    let readyDays = 0;
    let modDays = 0;
    let lowDays = 0;

    last30Metrics.forEach((m) => {
      const bb = typeof m.bodyBattery === 'number' ? m.bodyBattery : m.bodyBattery?.max ?? 70;
      const sleepScore = (m.sleep as any)?.score ?? 75;

      if (m.hrv >= 65 || bb >= 75 || sleepScore >= 80) {
        readyDays++;
      } else if (m.hrv <= 45 || bb <= 45 || sleepScore < 60) {
        lowDays++;
      } else {
        modDays++;
      }
    });

    const total = last30Metrics.length;
    return {
      readyDays,
      modDays,
      lowDays,
      readyPct: Math.round((readyDays / total) * 100),
      moderatePct: Math.round((modDays / total) * 100),
      lowPct: Math.round((lowDays / total) * 100),
    };
  }, [last30Metrics]);

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div>
          <div className="h-6 w-36 bg-zinc-800 rounded"></div>
          <div className="h-3 w-52 bg-zinc-800/60 rounded mt-2"></div>
        </div>
        <div className="h-48 bg-zinc-900 border border-zinc-800 rounded-lg"></div>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-20 bg-zinc-900 border border-zinc-800 rounded-lg"></div>
          ))}
        </div>
      </div>
    );
  }

  if (metrics.length === 0) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Recovery</h1>
          <p className="text-xs text-zinc-400 mt-1 font-mono">RECOVERY STATUS & HRV TRENDS</p>
        </div>
        <div className="p-8 rounded border border-zinc-800 bg-zinc-900/50 flex items-center justify-center text-zinc-500 font-mono text-xs">
          No recovery metrics found.
        </div>
      </div>
    );
  }

  const overallStatus = recoveryTrend?.status || 'stable';
  const overallScore = recoveryTrend?.score ?? 78;

  const chartHeight = 180;
  const hrvValues = last30Metrics.map((m) => m.hrv || 0);
  const rhrValues = last30Metrics.map((m) => m.restingHeartRate || 0);

  const minHrv = Math.max(0, Math.min(...hrvValues) - 10);
  const maxHrv = Math.max(...hrvValues) + 10;

  const minRhr = Math.max(0, Math.min(...rhrValues) - 5);
  const maxRhr = Math.max(...rhrValues) + 5;

  const acuteChronicRatio = trainingLoad?.acuteChronicRatio ?? (trainingLoad as any)?.acwr ?? 1.05;

  return (
    <div className="space-y-6 text-zinc-100">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Recovery Status</h1>
          <p className="text-xs text-zinc-400 mt-0.5 font-mono">AUTONOMIC NERVOUS SYSTEM & HRV TRENDS</p>
        </div>
        <div className="text-xs font-mono text-zinc-400 bg-zinc-900 border border-zinc-800 rounded px-2.5 py-1 self-start sm:self-auto">
          Updated Today
        </div>
      </div>

      {/* Recovery Status Hero Card */}
      <div className="p-6 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 border-b border-zinc-800 pb-6">
          <div className="flex items-center gap-5">
            <div
              className={`w-16 h-16 rounded-full flex items-center justify-center border-2 ${
                overallStatus === 'improving'
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-400'
                  : overallStatus === 'declining'
                  ? 'border-rose-500/50 bg-rose-500/10 text-rose-400'
                  : 'border-sky-500/50 bg-sky-500/10 text-sky-400'
              }`}
            >
              <span className="text-2xl font-bold font-mono">{overallScore}</span>
            </div>

            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono uppercase text-zinc-400 tracking-wider">
                  Overall Direction
                </span>
                <span
                  className={`text-xs px-2 py-0.5 rounded font-mono font-semibold capitalize ${
                    overallStatus === 'improving'
                      ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                      : overallStatus === 'declining'
                      ? 'bg-rose-500/10 text-rose-400 border border-rose-500/30'
                      : 'bg-sky-500/10 text-sky-400 border border-sky-500/30'
                  }`}
                >
                  {overallStatus}
                </span>
              </div>
              <h2 className="text-lg font-bold text-zinc-100 mt-1">
                {overallStatus === 'improving'
                  ? 'Recovery Capacity is High'
                  : overallStatus === 'declining'
                  ? 'Accumulated Fatigue Detected'
                  : 'Recovery Baseline is Stable'}
              </h2>
            </div>
          </div>

          <div className="text-left md:text-right font-mono text-xs text-zinc-400">
            <p className="text-zinc-300 font-medium">
              {hrvTrend?.status ? `HRV ${hrvTrend.status}` : 'HRV Baseline Normal'}
            </p>
            <p className="mt-0.5 text-zinc-500">
              Based on 30-day rolling parasympathetic balance
            </p>
          </div>
        </div>

        {/* Contributing Factors Sub-Rows */}
        <div>
          <h3 className="text-xs font-mono uppercase text-zinc-400 tracking-wider mb-3">
            Contributing Factors
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {recoveryTrend?.factors && recoveryTrend.factors.length > 0 ? (
              recoveryTrend.factors.map((factor, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded border border-zinc-800 bg-zinc-950/40 flex items-center justify-between"
                >
                  <div>
                    <span className="text-xs font-medium text-zinc-300 block">{factor.name}</span>
                    <span className="text-sm font-mono font-bold text-zinc-100">{factor.value}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`text-xs font-mono font-semibold ${
                        factor.status === 'improving'
                          ? 'text-emerald-400'
                          : factor.status === 'declining'
                          ? 'text-rose-400'
                          : 'text-zinc-400'
                      }`}
                    >
                      {factor.status === 'improving' ? '↑' : factor.status === 'declining' ? '↓' : '→'}
                    </span>
                  </div>
                </div>
              ))
            ) : (
              <>
                <div className="p-3 rounded border border-zinc-800 bg-zinc-950/40 flex items-center justify-between">
                  <div>
                    <span className="text-xs font-medium text-zinc-300 block">HRV Status</span>
                    <span className="text-sm font-mono font-bold text-zinc-100">
                      {currentStats.hrv7DayAvg} ms
                    </span>
                  </div>
                  <span className="text-xs font-mono text-emerald-400 font-semibold">↑</span>
                </div>

                <div className="p-3 rounded border border-zinc-800 bg-zinc-950/40 flex items-center justify-between">
                  <div>
                    <span className="text-xs font-medium text-zinc-300 block">Resting HR</span>
                    <span className="text-sm font-mono font-bold text-zinc-100">
                      {currentStats.restingHr7DayAvg} bpm
                    </span>
                  </div>
                  <span className="text-xs font-mono text-emerald-400 font-semibold">↓</span>
                </div>

                <div className="p-3 rounded border border-zinc-800 bg-zinc-950/40 flex items-center justify-between">
                  <div>
                    <span className="text-xs font-medium text-zinc-300 block">Sleep Quality</span>
                    <span className="text-sm font-mono font-bold text-zinc-100">
                      {currentStats.sleepScoreLastNight}/100
                    </span>
                  </div>
                  <span className="text-xs font-mono text-sky-400 font-semibold">→</span>
                </div>

                <div className="p-3 rounded border border-zinc-800 bg-zinc-950/40 flex items-center justify-between">
                  <div>
                    <span className="text-xs font-medium text-zinc-300 block">Body Battery</span>
                    <span className="text-sm font-mono font-bold text-zinc-100">
                      {currentStats.bodyBatteryToday}/100
                    </span>
                  </div>
                  <span className="text-xs font-mono text-emerald-400 font-semibold">↑</span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
            Current HRV
          </span>
          <div className="text-xl font-bold font-mono text-purple-400">
            {currentStats.hrv7DayAvg} <span className="text-xs text-zinc-500 font-normal">ms</span>
          </div>
          <span className="text-[10px] font-mono text-zinc-500 mt-1 block">7-day avg</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
            Resting HR
          </span>
          <div className="text-xl font-bold font-mono text-rose-400">
            {currentStats.restingHr7DayAvg}{' '}
            <span className="text-xs text-zinc-500 font-normal">bpm</span>
          </div>
          <span className="text-[10px] font-mono text-zinc-500 mt-1 block">7-day avg</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
            Body Battery
          </span>
          <div className="text-xl font-bold font-mono text-cyan-400">
            {currentStats.bodyBatteryToday}
            <span className="text-xs text-zinc-500 font-normal">/100</span>
          </div>
          <span className="text-[10px] font-mono text-zinc-500 mt-1 block">Today</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
            Sleep Score
          </span>
          <div className="text-xl font-bold font-mono text-emerald-400">
            {currentStats.sleepScoreLastNight}
            <span className="text-xs text-zinc-500 font-normal">/100</span>
          </div>
          <span className="text-[10px] font-mono text-zinc-500 mt-1 block">Last night</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
            A:C Load Ratio
          </span>
          <div className="text-xl font-bold font-mono text-amber-400">
            {typeof acuteChronicRatio === 'number' ? acuteChronicRatio.toFixed(2) : acuteChronicRatio}
          </div>
          <span className="text-[10px] font-mono text-zinc-500 mt-1 block">Optimal 0.8 - 1.3</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
            Est. Recovery
          </span>
          <div className="text-xl font-bold font-mono text-indigo-400">
            {currentStats.estimatedRecoveryHours}{' '}
            <span className="text-xs text-zinc-500 font-normal">hrs</span>
          </div>
          <span className="text-[10px] font-mono text-zinc-500 mt-1 block">Until full capacity</span>
        </div>
      </div>

      {/* 30-Day Dual Line SVG Chart */}
      <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">30-Day HRV & Resting HR Trend</h2>
            <p className="text-xs text-zinc-400 font-mono mt-0.5">
              HRV ms (left axis) vs Resting Heart Rate bpm (right axis) with 7-day HRV avg
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs font-mono">
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-purple-400 rounded"></span>
              <span className="text-zinc-400">HRV (ms)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-cyan-400 rounded"></span>
              <span className="text-zinc-400">7-Day HRV Avg</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-rose-400 rounded"></span>
              <span className="text-zinc-400">Resting HR (bpm)</span>
            </div>
          </div>
        </div>

        <div className="relative w-full overflow-x-auto">
          <div className="min-w-[600px] h-[220px] relative">
            <svg
              className="w-full h-full overflow-visible"
              viewBox={`0 0 ${last30Metrics.length * 20} ${chartHeight}`}
            >
              {[0, 0.25, 0.5, 0.75, 1].map((pct, i) => {
                const y = chartHeight * pct;
                return (
                  <line
                    key={i}
                    x1="0"
                    y1={y}
                    x2={last30Metrics.length * 20}
                    y2={y}
                    stroke="#27272a"
                    strokeDasharray="3 3"
                  />
                );
              })}

              {last30Metrics.length > 1 && (
                <path
                  d={last30Metrics
                    .map((m, i) => {
                      const x = i * 20 + 10;
                      const val = m.hrv || minHrv;
                      const y =
                        chartHeight - ((val - minHrv) * chartHeight) / (maxHrv - minHrv || 1);
                      return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                    })
                    .join(' ')}
                  fill="none"
                  stroke="#c084fc"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              )}

              {rollingHrv7Day.length > 1 && (
                <path
                  d={rollingHrv7Day
                    .map((avgVal, i) => {
                      const x = i * 20 + 10;
                      const y =
                        chartHeight - ((avgVal - minHrv) * chartHeight) / (maxHrv - minHrv || 1);
                      return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                    })
                    .join(' ')}
                  fill="none"
                  stroke="#22d3ee"
                  strokeWidth="2"
                  strokeDasharray="4 2"
                  strokeLinecap="round"
                />
              )}

              {last30Metrics.length > 1 && (
                <path
                  d={last30Metrics
                    .map((m, i) => {
                      const x = i * 20 + 10;
                      const val = m.restingHeartRate || minRhr;
                      const y =
                        chartHeight - ((val - minRhr) * chartHeight) / (maxRhr - minRhr || 1);
                      return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                    })
                    .join(' ')}
                  fill="none"
                  stroke="#fb7185"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              )}

              {last30Metrics.map((_, i) => {
                const x = i * 20 + 10;
                return (
                  <rect
                    key={i}
                    x={x - 10}
                    y="0"
                    width="20"
                    height={chartHeight}
                    fill="transparent"
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredIdx(i)}
                    onMouseLeave={() => setHoveredIdx(null)}
                  />
                );
              })}
            </svg>

            {hoveredIdx !== null && last30Metrics[hoveredIdx] && (
              <div
                className="absolute z-20 bg-zinc-950 border border-zinc-700 rounded-md p-2.5 shadow-xl text-xs font-mono pointer-events-none transform -translate-x-1/2 -translate-y-full mb-2"
                style={{
                  left: `${(hoveredIdx * 20 + 10) * (100 / (last30Metrics.length * 20))}%`,
                  top: `${
                    chartHeight -
                    (((last30Metrics[hoveredIdx].hrv || minHrv) - minHrv) * chartHeight) /
                      (maxHrv - minHrv || 1)
                  }px`,
                }}
              >
                <div className="font-semibold text-zinc-100">{last30Metrics[hoveredIdx].date}</div>
                <div className="text-purple-400">HRV: {last30Metrics[hoveredIdx].hrv} ms</div>
                <div className="text-cyan-400">7-Day Avg: {rollingHrv7Day[hoveredIdx]} ms</div>
                <div className="text-rose-400">
                  Resting HR: {last30Metrics[hoveredIdx].restingHeartRate} bpm
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-between text-[11px] font-mono text-zinc-500 pt-1">
          <span>{last30Metrics[0]?.date}</span>
          <span>{last30Metrics[Math.floor(last30Metrics.length / 2)]?.date}</span>
          <span>{last30Metrics[last30Metrics.length - 1]?.date}</span>
        </div>
      </div>

      {/* Readiness Breakdown Section */}
      <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">30-Day Readiness Breakdown</h2>
            <p className="text-xs text-zinc-400 font-mono mt-0.5">
              Proportion of days categorized by autonomic readiness state
            </p>
          </div>
          <div className="text-xs font-mono text-zinc-400">
            Total {last30Metrics.length} Days Evaluated
          </div>
        </div>

        <div>
          <div className="h-4 w-full rounded-md overflow-hidden flex bg-zinc-800">
            <div
              style={{ width: `${readinessBreakdown.readyPct}%` }}
              className="bg-emerald-500 h-full transition-all duration-300"
              title={`Ready: ${readinessBreakdown.readyDays} days`}
            />
            <div
              style={{ width: `${readinessBreakdown.moderatePct}%` }}
              className="bg-amber-500 h-full transition-all duration-300"
              title={`Moderate: ${readinessBreakdown.modDays} days`}
            />
            <div
              style={{ width: `${readinessBreakdown.lowPct}%` }}
              className="bg-rose-500 h-full transition-all duration-300"
              title={`Low: ${readinessBreakdown.lowDays} days`}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-4">
            <div className="p-3 rounded border border-zinc-800/80 bg-zinc-950/40 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-emerald-500"></span>
                <div>
                  <span className="text-xs font-medium text-zinc-200 block">Optimal Ready</span>
                  <span className="text-[10px] text-zinc-500 font-mono">High HRV / Rested</span>
                </div>
              </div>
              <div className="text-right font-mono">
                <span className="text-sm font-bold text-zinc-100">
                  {readinessBreakdown.readyPct}%
                </span>
                <span className="text-[10px] text-zinc-500 block">
                  {readinessBreakdown.readyDays} days
                </span>
              </div>
            </div>

            <div className="p-3 rounded border border-zinc-800/80 bg-zinc-950/40 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-amber-500"></span>
                <div>
                  <span className="text-xs font-medium text-zinc-200 block">Moderate</span>
                  <span className="text-[10px] text-zinc-500 font-mono">Baseline Range</span>
                </div>
              </div>
              <div className="text-right font-mono">
                <span className="text-sm font-bold text-zinc-100">
                  {readinessBreakdown.moderatePct}%
                </span>
                <span className="text-[10px] text-zinc-500 block">
                  {readinessBreakdown.modDays} days
                </span>
              </div>
            </div>

            <div className="p-3 rounded border border-zinc-800/80 bg-zinc-950/40 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-rose-500"></span>
                <div>
                  <span className="text-xs font-medium text-zinc-200 block">Low Recovery</span>
                  <span className="text-[10px] text-zinc-500 font-mono">Rest Recommended</span>
                </div>
              </div>
              <div className="text-right font-mono">
                <span className="text-sm font-bold text-zinc-100">
                  {readinessBreakdown.lowPct}%
                </span>
                <span className="text-[10px] text-zinc-500 block">
                  {readinessBreakdown.lowDays} days
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
