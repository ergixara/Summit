import React, { useEffect, useState, useMemo } from 'react';
import type { Activity } from '../data/types';
import type { DataProvider } from '../data/DataProvider';
import { DemoDataProvider } from '../data/DemoDataProvider';
import { calculateWeeklyMileage, calculateTrainingDistribution } from '../analytics';

type PeriodOption = '7D' | '30D' | '90D' | '6M' | '1Y' | 'ALL';

function formatPace(secondsPerKm?: number): string {
  if (!secondsPerKm || isNaN(secondsPerKm) || secondsPerKm <= 0) return '--:-- /km';
  const mins = Math.floor(secondsPerKm / 60);
  const secs = Math.round(secondsPerKm % 60);
  const sStr = secs < 10 ? `0${secs}` : `${secs}`;
  return `${mins}:${sStr} /km`;
}

function getPeriodDays(period: PeriodOption): number {
  switch (period) {
    case '7D':
      return 7;
    case '30D':
      return 30;
    case '90D':
      return 90;
    case '6M':
      return 180;
    case '1Y':
      return 365;
    case 'ALL':
      return 3650;
  }
}

export const RunningPage: React.FC = () => {
  const [loading, setLoading] = useState<boolean>(true);
  const [runningActivities, setRunningActivities] = useState<Activity[]>([]);
  const [period, setPeriod] = useState<PeriodOption>('30D');

  // Chart hover tooltips
  const [hoveredDist, setHoveredDist] = useState<number | null>(null);
  const [hoveredPace, setHoveredPace] = useState<number | null>(null);
  const [hoveredHr, setHoveredHr] = useState<number | null>(null);
  const [hoveredCadence, setHoveredCadence] = useState<number | null>(null);

  useEffect(() => {
    const provider: DataProvider = new DemoDataProvider();
    provider
      .getActivities(undefined, undefined, 'running')
      .then((data) => {
        const sorted = (data || []).sort((a, b) => a.date.localeCompare(b.date));
        setRunningActivities(sorted);
      })
      .catch((err) => {
        console.error('Failed to load running activities:', err);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  // Summary Metrics calculations
  const summary = useMemo(() => {
    if (runningActivities.length === 0) {
      return {
        weeklyKm: 0,
        monthlyKm: 0,
        longestRunKm: 0,
        avgPaceSecs: 0,
        bestPaceSecs: 0,
        avgHr: 0,
        avgCadence: 0,
        elevation30D: 0,
      };
    }

    const now = new Date();
    const date7Ago = new Date(now);
    date7Ago.setDate(date7Ago.getDate() - 7);
    const date7Str = date7Ago.toISOString().split('T')[0];

    const date30Ago = new Date(now);
    date30Ago.setDate(date30Ago.getDate() - 30);
    const date30Str = date30Ago.toISOString().split('T')[0];

    const date90Ago = new Date(now);
    date90Ago.setDate(date90Ago.getDate() - 90);
    const date90Str = date90Ago.toISOString().split('T')[0];

    let weeklyKm = 0;
    let monthlyKm = 0;
    let elevation30D = 0;
    let longestRunKm = 0;

    let totalDurationSecs = 0;
    let totalDistKm = 0;

    let validPaces: number[] = [];
    let validHrs: number[] = [];
    let validCadences: number[] = [];

    runningActivities.forEach((act) => {
      if (act.date >= date7Str) {
        weeklyKm += act.distanceKm || 0;
      }

      if (act.date >= date30Str) {
        monthlyKm += act.distanceKm || 0;
        elevation30D += act.elevationGainMeters || 0;
      }

      if (act.date >= date90Str) {
        if (act.distanceKm > longestRunKm) {
          longestRunKm = act.distanceKm;
        }
      }

      if (act.distanceKm > 0) {
        totalDistKm += act.distanceKm;
        totalDurationSecs += act.durationSeconds;
      }

      if (act.avgPaceSecondsPerKm && act.avgPaceSecondsPerKm > 0) {
        validPaces.push(act.avgPaceSecondsPerKm);
      } else if (act.distanceKm > 0 && act.durationSeconds > 0) {
        validPaces.push(act.durationSeconds / act.distanceKm);
      }

      if (act.avgHeartRate && act.avgHeartRate > 0) {
        validHrs.push(act.avgHeartRate);
      }

      if (act.cadenceSpm && act.cadenceSpm > 0) {
        validCadences.push(act.cadenceSpm);
      }
    });

    const avgPaceSecs = totalDistKm > 0 ? totalDurationSecs / totalDistKm : 0;
    const bestPaceSecs = validPaces.length > 0 ? Math.min(...validPaces) : 0;
    const avgHr = validHrs.length > 0 ? Math.round(validHrs.reduce((a, b) => a + b, 0) / validHrs.length) : 0;
    const avgCadence = validCadences.length > 0 ? Math.round(validCadences.reduce((a, b) => a + b, 0) / validCadences.length) : 0;

    return {
      weeklyKm: Math.round(weeklyKm * 10) / 10,
      monthlyKm: Math.round(monthlyKm * 10) / 10,
      longestRunKm: Math.round(longestRunKm * 10) / 10,
      avgPaceSecs,
      bestPaceSecs,
      avgHr,
      avgCadence,
      elevation30D: Math.round(elevation30D),
    };
  }, [runningActivities]);

  // Filter activities by Period Selector for time charts
  const periodActivities = useMemo(() => {
    if (runningActivities.length === 0) return [];
    const days = getPeriodDays(period);
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    const cutoffStr = cutoff.toISOString().split('T')[0];

    return runningActivities.filter((a) => a.date >= cutoffStr);
  }, [runningActivities, period]);

  // 12-Week Weekly Mileage
  const weeklyMileageData = useMemo(() => {
    const weeks: { weekLabel: string; distanceKm: number }[] = [];
    const now = new Date();

    for (let i = 11; i >= 0; i--) {
      const endOfWeek = new Date(now);
      endOfWeek.setDate(endOfWeek.getDate() - i * 7);

      const startOfWeek = new Date(endOfWeek);
      startOfWeek.setDate(startOfWeek.getDate() - 6);

      const startStr = startOfWeek.toISOString().split('T')[0];
      const endStr = endOfWeek.toISOString().split('T')[0];

      const weekActs = runningActivities.filter((a) => a.date >= startStr && a.date <= endStr);

      let dist = 0;
      try {
        const res = calculateWeeklyMileage(weekActs);
        dist = typeof res === 'number' ? res : (res as any)?.totalDistanceKm ?? (res as any)?.distanceKm ?? 0;
      } catch {
        dist = weekActs.reduce((acc, a) => acc + (a.distanceKm || 0), 0);
      }

      if (dist === 0 && weekActs.length > 0) {
        dist = weekActs.reduce((acc, a) => acc + (a.distanceKm || 0), 0);
      }

      const label = `${startOfWeek.getMonth() + 1}/${startOfWeek.getDate()}`;
      weeks.push({ weekLabel: label, distanceKm: Math.round(dist * 10) / 10 });
    }

    return weeks;
  }, [runningActivities]);

  // HR Zone Distribution for Running
  const trainingDistribution = useMemo(() => {
    if (runningActivities.length === 0) return null;
    try {
      return calculateTrainingDistribution(runningActivities);
    } catch {
      return null;
    }
  }, [runningActivities]);

  const zonesList = useMemo(() => {
    const dist = trainingDistribution || {};
    const easy = (dist as any).easy ?? (dist as any).easyPercent ?? (dist as any).zone1 ?? 60;
    const moderate = (dist as any).moderate ?? (dist as any).moderatePercent ?? (dist as any).zone2 ?? 20;
    const threshold = (dist as any).threshold ?? (dist as any).thresholdPercent ?? (dist as any).zone3 ?? 10;
    const vo2 = (dist as any).vo2Max ?? (dist as any).vo2MaxPercent ?? (dist as any).zone4 ?? 6;
    const anaerobic = (dist as any).anaerobic ?? (dist as any).anaerobicPercent ?? (dist as any).zone5 ?? 4;

    const total = easy + moderate + threshold + vo2 + anaerobic || 100;

    return [
      { name: 'Easy / Recovery', pct: Math.round((easy / total) * 100), color: 'bg-emerald-500', text: 'text-emerald-400' },
      { name: 'Aerobic / Moderate', pct: Math.round((moderate / total) * 100), color: 'bg-sky-400', text: 'text-sky-400' },
      { name: 'Threshold / Tempo', pct: Math.round((threshold / total) * 100), color: 'bg-amber-400', text: 'text-amber-400' },
      { name: 'VO2 Max / Intervals', pct: Math.round((vo2 / total) * 100), color: 'bg-rose-500', text: 'text-rose-400' },
      { name: 'Anaerobic / Sprint', pct: Math.round((anaerobic / total) * 100), color: 'bg-purple-500', text: 'text-purple-400' },
    ];
  }, [trainingDistribution]);

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div>
          <div className="h-6 w-36 bg-zinc-800 rounded"></div>
          <div className="h-3 w-52 bg-zinc-800/60 rounded mt-2"></div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3">
          {[...Array(8)].map((_, i) => (
            <div key={i} className="h-20 bg-zinc-900 border border-zinc-800 rounded-lg"></div>
          ))}
        </div>
        <div className="h-64 bg-zinc-900 border border-zinc-800 rounded-lg"></div>
      </div>
    );
  }

  if (runningActivities.length === 0) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Running</h1>
          <p className="text-xs text-zinc-400 mt-1 font-mono">RUNNING MECHANICS & PACE METRICS</p>
        </div>
        <div className="p-8 rounded border border-zinc-800 bg-zinc-900/50 flex items-center justify-center text-zinc-500 font-mono text-xs">
          No running activities recorded.
        </div>
      </div>
    );
  }

  const chartHeight = 160;
  const chartWidth = Math.max(500, periodActivities.length * 24);

  const maxWeeklyKm = Math.max(30, ...weeklyMileageData.map((w) => w.distanceKm));

  return (
    <div className="space-y-6 text-zinc-100">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Running Analytics</h1>
          <p className="text-xs text-zinc-400 mt-0.5 font-mono">PACE, DISTANCE, CADENCE & ELEVATION PROFILE</p>
        </div>
        <div className="text-xs font-mono text-zinc-400 bg-zinc-900 border border-zinc-800 rounded px-2.5 py-1 self-start sm:self-auto">
          {runningActivities.length} Running Sessions Total
        </div>
      </div>

      {/* Row 1: Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[10px] font-mono uppercase text-zinc-400 block mb-1">Weekly Miles</span>
          <div className="text-lg font-bold font-mono text-emerald-400">
            {summary.weeklyKm} <span className="text-xs font-normal text-zinc-500">km</span>
          </div>
          <span className="text-[9px] font-mono text-zinc-500 block mt-0.5">Last 7 days</span>
        </div>

        <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[10px] font-mono uppercase text-zinc-400 block mb-1">Monthly Miles</span>
          <div className="text-lg font-bold font-mono text-cyan-400">
            {summary.monthlyKm} <span className="text-xs font-normal text-zinc-500">km</span>
          </div>
          <span className="text-[9px] font-mono text-zinc-500 block mt-0.5">Last 30 days</span>
        </div>

        <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[10px] font-mono uppercase text-zinc-400 block mb-1">Longest Run</span>
          <div className="text-lg font-bold font-mono text-indigo-400">
            {summary.longestRunKm} <span className="text-xs font-normal text-zinc-500">km</span>
          </div>
          <span className="text-[9px] font-mono text-zinc-500 block mt-0.5">Last 90 days</span>
        </div>

        <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[10px] font-mono uppercase text-zinc-400 block mb-1">Avg Pace</span>
          <div className="text-lg font-bold font-mono text-amber-400">
            {formatPace(summary.avgPaceSecs).replace(' /km', '')}
          </div>
          <span className="text-[9px] font-mono text-zinc-500 block mt-0.5">/km overall</span>
        </div>

        <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[10px] font-mono uppercase text-zinc-400 block mb-1">Best Pace</span>
          <div className="text-lg font-bold font-mono text-teal-400">
            {formatPace(summary.bestPaceSecs).replace(' /km', '')}
          </div>
          <span className="text-[9px] font-mono text-zinc-500 block mt-0.5">Best session</span>
        </div>

        <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[10px] font-mono uppercase text-zinc-400 block mb-1">Avg Heart Rate</span>
          <div className="text-lg font-bold font-mono text-rose-400">
            {summary.avgHr} <span className="text-xs font-normal text-zinc-500">bpm</span>
          </div>
          <span className="text-[9px] font-mono text-zinc-500 block mt-0.5">Avg intensity</span>
        </div>

        <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[10px] font-mono uppercase text-zinc-400 block mb-1">Avg Cadence</span>
          <div className="text-lg font-bold font-mono text-purple-400">
            {summary.avgCadence > 0 ? summary.avgCadence : 'N/A'}{' '}
            <span className="text-xs font-normal text-zinc-500">spm</span>
          </div>
          <span className="text-[9px] font-mono text-zinc-500 block mt-0.5">Steps / min</span>
        </div>

        <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[10px] font-mono uppercase text-zinc-400 block mb-1">Elevation (30D)</span>
          <div className="text-lg font-bold font-mono text-zinc-100">
            +{summary.elevation30D} <span className="text-xs font-normal text-zinc-500">m</span>
          </div>
          <span className="text-[9px] font-mono text-zinc-500 block mt-0.5">Total gain</span>
        </div>
      </div>

      {/* Row 2: Period Selector & Multi-Chart Section */}
      <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">Running Performance Over Time</h2>
            <p className="text-xs text-zinc-400 font-mono mt-0.5">
              Distance, Pace, Heart Rate, and Cadence filtered by time range
            </p>
          </div>

          {/* Period Selector Buttons */}
          <div className="bg-zinc-950 border border-zinc-800 rounded p-1 flex items-center gap-1 font-mono text-xs self-start sm:self-auto">
            {(['7D', '30D', '90D', '6M', '1Y', 'ALL'] as PeriodOption[]).map((p) => (
              <button
                key={p}
                onClick={() => setPeriod(p)}
                className={`px-2.5 py-1 rounded transition-colors ${
                  period === p
                    ? 'bg-zinc-800 text-zinc-100 font-semibold shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        </div>

        {periodActivities.length === 0 ? (
          <div className="p-8 text-center text-xs font-mono text-zinc-500 bg-zinc-950/40 rounded border border-zinc-800">
            No running activities found for the selected period ({period}).
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Chart 1: Distance Over Time */}
            <div className="p-4 rounded-lg border border-zinc-800/80 bg-zinc-950/40 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-semibold text-emerald-400">
                  Distance (km)
                </span>
                <span className="text-[10px] font-mono text-zinc-500">
                  {periodActivities.length} runs
                </span>
              </div>

              <div className="relative w-full overflow-x-auto">
                <div className="h-[140px] relative" style={{ minWidth: `${chartWidth}px` }}>
                  <svg className="w-full h-full overflow-visible" viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
                    {periodActivities.map((act, i) => {
                      const maxDist = Math.max(15, ...periodActivities.map((a) => a.distanceKm || 0));
                      const barHeight = ((act.distanceKm || 0) * chartHeight) / maxDist;
                      const x = (i * chartWidth) / (periodActivities.length || 1) + 4;
                      const y = chartHeight - barHeight;

                      return (
                        <g key={act.id || i} onMouseEnter={() => setHoveredDist(i)} onMouseLeave={() => setHoveredDist(null)}>
                          <rect
                            x={x}
                            y={y}
                            width={Math.max(6, Math.floor(chartWidth / periodActivities.length) - 4)}
                            height={barHeight}
                            rx={2}
                            className={`transition-colors cursor-pointer ${
                              hoveredDist === i ? 'fill-emerald-400' : 'fill-emerald-500/70 hover:fill-emerald-400'
                            }`}
                          />
                        </g>
                      );
                    })}
                  </svg>

                  {hoveredDist !== null && periodActivities[hoveredDist] && (
                    <div
                      className="absolute z-20 bg-zinc-950 border border-zinc-700 rounded-md p-2 shadow-xl text-xs font-mono pointer-events-none transform -translate-x-1/2 -translate-y-full mb-2"
                      style={{
                        left: `${((hoveredDist * chartWidth) / (periodActivities.length || 1) / chartWidth) * 100}%`,
                        top: '40px',
                      }}
                    >
                      <div className="font-semibold text-zinc-100">{periodActivities[hoveredDist].date}</div>
                      <div className="text-emerald-400">{periodActivities[hoveredDist].distanceKm} km</div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Chart 2: Pace Over Time */}
            <div className="p-4 rounded-lg border border-zinc-800/80 bg-zinc-950/40 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-semibold text-amber-400">
                  Pace (/km)
                </span>
                <span className="text-[10px] font-mono text-zinc-500">Lower = Faster</span>
              </div>

              <div className="relative w-full overflow-x-auto">
                <div className="h-[140px] relative" style={{ minWidth: `${chartWidth}px` }}>
                  <svg className="w-full h-full overflow-visible" viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
                    {periodActivities.length > 1 && (
                      <path
                        d={periodActivities
                          .map((act, i) => {
                            const pace = act.avgPaceSecondsPerKm || (act.distanceKm > 0 ? act.durationSeconds / act.distanceKm : 300);
                            const minPace = Math.min(...periodActivities.map((a) => a.avgPaceSecondsPerKm || 300)) * 0.9;
                            const maxPace = Math.max(...periodActivities.map((a) => a.avgPaceSecondsPerKm || 300)) * 1.1;

                            const x = (i * chartWidth) / (periodActivities.length - 1 || 1);
                            const y = chartHeight - ((pace - minPace) * chartHeight) / (maxPace - minPace || 1);
                            return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                          })
                          .join(' ')}
                        fill="none"
                        stroke="#fbbf24"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                      />
                    )}

                    {periodActivities.map((act, i) => {
                      const pace = act.avgPaceSecondsPerKm || (act.distanceKm > 0 ? act.durationSeconds / act.distanceKm : 300);
                      const minPace = Math.min(...periodActivities.map((a) => a.avgPaceSecondsPerKm || 300)) * 0.9;
                      const maxPace = Math.max(...periodActivities.map((a) => a.avgPaceSecondsPerKm || 300)) * 1.1;

                      const x = (i * chartWidth) / (periodActivities.length - 1 || 1);
                      const y = chartHeight - ((pace - minPace) * chartHeight) / (maxPace - minPace || 1);

                      return (
                        <circle
                          key={i}
                          cx={x}
                          cy={y}
                          r="3"
                          fill="#fbbf24"
                          className="cursor-pointer"
                          onMouseEnter={() => setHoveredPace(i)}
                          onMouseLeave={() => setHoveredPace(null)}
                        />
                      );
                    })}
                  </svg>

                  {hoveredPace !== null && periodActivities[hoveredPace] && (
                    <div
                      className="absolute z-20 bg-zinc-950 border border-zinc-700 rounded-md p-2 shadow-xl text-xs font-mono pointer-events-none transform -translate-x-1/2 -translate-y-full mb-2"
                      style={{
                        left: `${(hoveredPace / (periodActivities.length - 1 || 1)) * 100}%`,
                        top: '40px',
                      }}
                    >
                      <div className="font-semibold text-zinc-100">{periodActivities[hoveredPace].date}</div>
                      <div className="text-amber-400">
                        {formatPace(periodActivities[hoveredPace].avgPaceSecondsPerKm)}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Chart 3: Heart Rate Over Time */}
            <div className="p-4 rounded-lg border border-zinc-800/80 bg-zinc-950/40 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-semibold text-rose-400">
                  Average Heart Rate (bpm)
                </span>
                <span className="text-[10px] font-mono text-zinc-500">Intensity Trend</span>
              </div>

              <div className="relative w-full overflow-x-auto">
                <div className="h-[140px] relative" style={{ minWidth: `${chartWidth}px` }}>
                  <svg className="w-full h-full overflow-visible" viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
                    {periodActivities.length > 1 && (
                      <path
                        d={periodActivities
                          .map((act, i) => {
                            const hr = act.avgHeartRate || 140;
                            const minHr = Math.min(...periodActivities.map((a) => a.avgHeartRate || 120)) - 10;
                            const maxHr = Math.max(...periodActivities.map((a) => a.avgHeartRate || 180)) + 10;

                            const x = (i * chartWidth) / (periodActivities.length - 1 || 1);
                            const y = chartHeight - ((hr - minHr) * chartHeight) / (maxHr - minHr || 1);
                            return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                          })
                          .join(' ')}
                        fill="none"
                        stroke="#fb7185"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                      />
                    )}

                    {periodActivities.map((act, i) => {
                      const hr = act.avgHeartRate || 140;
                      const minHr = Math.min(...periodActivities.map((a) => a.avgHeartRate || 120)) - 10;
                      const maxHr = Math.max(...periodActivities.map((a) => a.avgHeartRate || 180)) + 10;

                      const x = (i * chartWidth) / (periodActivities.length - 1 || 1);
                      const y = chartHeight - ((hr - minHr) * chartHeight) / (maxHr - minHr || 1);

                      return (
                        <circle
                          key={i}
                          cx={x}
                          cy={y}
                          r="3"
                          fill="#fb7185"
                          className="cursor-pointer"
                          onMouseEnter={() => setHoveredHr(i)}
                          onMouseLeave={() => setHoveredHr(null)}
                        />
                      );
                    })}
                  </svg>

                  {hoveredHr !== null && periodActivities[hoveredHr] && (
                    <div
                      className="absolute z-20 bg-zinc-950 border border-zinc-700 rounded-md p-2 shadow-xl text-xs font-mono pointer-events-none transform -translate-x-1/2 -translate-y-full mb-2"
                      style={{
                        left: `${(hoveredHr / (periodActivities.length - 1 || 1)) * 100}%`,
                        top: '40px',
                      }}
                    >
                      <div className="font-semibold text-zinc-100">{periodActivities[hoveredHr].date}</div>
                      <div className="text-rose-400">{periodActivities[hoveredHr].avgHeartRate} bpm</div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Chart 4: Cadence Over Time */}
            <div className="p-4 rounded-lg border border-zinc-800/80 bg-zinc-950/40 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-semibold text-purple-400">
                  Cadence (spm)
                </span>
                <span className="text-[10px] font-mono text-zinc-500">Running turnover</span>
              </div>

              <div className="relative w-full overflow-x-auto">
                <div className="h-[140px] relative" style={{ minWidth: `${chartWidth}px` }}>
                  <svg className="w-full h-full overflow-visible" viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
                    {periodActivities.length > 1 && (
                      <path
                        d={periodActivities
                          .map((act, i) => {
                            const cad = act.cadenceSpm || 165;
                            const minCad = Math.min(...periodActivities.map((a) => a.cadenceSpm || 150)) - 10;
                            const maxCad = Math.max(...periodActivities.map((a) => a.cadenceSpm || 185)) + 10;

                            const x = (i * chartWidth) / (periodActivities.length - 1 || 1);
                            const y = chartHeight - ((cad - minCad) * chartHeight) / (maxCad - minCad || 1);
                            return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                          })
                          .join(' ')}
                        fill="none"
                        stroke="#c084fc"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                      />
                    )}

                    {periodActivities.map((act, i) => {
                      const cad = act.cadenceSpm || 165;
                      const minCad = Math.min(...periodActivities.map((a) => a.cadenceSpm || 150)) - 10;
                      const maxCad = Math.max(...periodActivities.map((a) => a.cadenceSpm || 185)) + 10;

                      const x = (i * chartWidth) / (periodActivities.length - 1 || 1);
                      const y = chartHeight - ((cad - minCad) * chartHeight) / (maxCad - minCad || 1);

                      return (
                        <circle
                          key={i}
                          cx={x}
                          cy={y}
                          r="3"
                          fill="#c084fc"
                          className="cursor-pointer"
                          onMouseEnter={() => setHoveredCadence(i)}
                          onMouseLeave={() => setHoveredCadence(null)}
                        />
                      );
                    })}
                  </svg>

                  {hoveredCadence !== null && periodActivities[hoveredCadence] && (
                    <div
                      className="absolute z-20 bg-zinc-950 border border-zinc-700 rounded-md p-2 shadow-xl text-xs font-mono pointer-events-none transform -translate-x-1/2 -translate-y-full mb-2"
                      style={{
                        left: `${(hoveredCadence / (periodActivities.length - 1 || 1)) * 100}%`,
                        top: '40px',
                      }}
                    >
                      <div className="font-semibold text-zinc-100">{periodActivities[hoveredCadence].date}</div>
                      <div className="text-purple-400">
                        {periodActivities[hoveredCadence].cadenceSpm ? `${periodActivities[hoveredCadence].cadenceSpm} spm` : 'N/A'}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Row 3: 12-Week Weekly Mileage & HR Zone Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Weekly Mileage Bar Chart */}
        <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">12-Week Running Mileage</h2>
            <p className="text-xs text-zinc-400 font-mono mt-0.5">
              Weekly volume in kilometers calculated via analytics helper
            </p>
          </div>

          <div className="h-[180px] flex items-end justify-between gap-1.5 pt-4">
            {weeklyMileageData.map((w, idx) => {
              const heightPct = Math.round((w.distanceKm / (maxWeeklyKm || 1)) * 100);
              const isCurrent = idx === weeklyMileageData.length - 1;

              return (
                <div key={idx} className="flex-1 flex flex-col items-center h-full justify-end group relative">
                  <div className="opacity-0 group-hover:opacity-100 transition-opacity absolute -top-8 bg-zinc-950 border border-zinc-700 text-[10px] font-mono px-2 py-1 rounded shadow-lg pointer-events-none whitespace-nowrap z-10">
                    {w.distanceKm} km
                  </div>

                  <div
                    style={{ height: `${Math.max(4, heightPct)}%` }}
                    className={`w-full rounded-t transition-all duration-200 ${
                      isCurrent ? 'bg-cyan-400 hover:bg-cyan-300' : 'bg-emerald-500/70 hover:bg-emerald-400'
                    }`}
                  />
                  <span className="text-[9px] font-mono text-zinc-500 mt-1 truncate w-full text-center">
                    {w.weekLabel}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-between text-xs font-mono text-zinc-400 border-t border-zinc-800 pt-3">
            <span>Last 12 Weeks Running Total</span>
            <span className="text-emerald-400">
              {weeklyMileageData.reduce((acc, w) => acc + w.distanceKm, 0).toFixed(1)} km
            </span>
          </div>
        </div>

        {/* HR Zone Distribution for Running */}
        <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">Running Heart Rate Intensity</h2>
            <p className="text-xs text-zinc-400 font-mono mt-0.5">
              HR Zone breakdown computed strictly for running activities
            </p>
          </div>

          <div className="space-y-2">
            <div className="h-5 w-full rounded-md overflow-hidden flex bg-zinc-800">
              {zonesList.map((z, idx) => (
                <div
                  key={idx}
                  style={{ width: `${z.pct}%` }}
                  className={`${z.color} h-full transition-all duration-300`}
                  title={`${z.name}: ${z.pct}%`}
                />
              ))}
            </div>
            <div className="flex justify-between text-[10px] font-mono text-zinc-500">
              <span>Low Intensity</span>
              <span>High Intensity</span>
            </div>
          </div>

          <div className="space-y-2 pt-2">
            {zonesList.map((z, idx) => (
              <div
                key={idx}
                className="p-2.5 rounded border border-zinc-800/80 bg-zinc-950/40 flex items-center justify-between text-xs"
              >
                <div className="flex items-center gap-2.5">
                  <span className={`w-3 h-3 rounded-sm ${z.color}`}></span>
                  <span className="font-medium text-zinc-200">{z.name}</span>
                </div>
                <span className={`font-mono font-bold ${z.text}`}>{z.pct}%</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
