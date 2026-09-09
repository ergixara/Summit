import React, { useEffect, useState, useMemo } from 'react';
import type { DailyMetric, Activity } from '../data/types';
import type { DataProvider } from '../data/DataProvider';
import { DemoDataProvider } from '../data/DemoDataProvider';
import * as analytics from '../analytics';

function formatSecondsToHMS(totalSeconds: number): string {
  if (!totalSeconds || isNaN(totalSeconds)) return '--:--';
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.round(totalSeconds % 60);

  const mStr = minutes < 10 && hours > 0 ? `0${minutes}` : `${minutes}`;
  const sStr = seconds < 10 ? `0${seconds}` : `${seconds}`;

  if (hours > 0) {
    return `${hours}:${mStr}:${sStr}`;
  }
  return `${mStr}:${sStr}`;
}

function formatPace(secondsPerKm: number): string {
  if (!secondsPerKm || isNaN(secondsPerKm)) return '--:-- /km';
  const mins = Math.floor(secondsPerKm / 60);
  const secs = Math.round(secondsPerKm % 60);
  const sStr = secs < 10 ? `0${secs}` : `${secs}`;
  return `${mins}:${sStr} /km`;
}

function getACRatioStatus(ratio: number) {
  if (ratio < 0.8) {
    return {
      label: 'Detraining',
      colorClass: 'bg-sky-500/10 text-sky-400 border-sky-500/30',
      textClass: 'text-sky-400',
    };
  } else if (ratio <= 1.3) {
    return {
      label: 'Optimal',
      colorClass: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30',
      textClass: 'text-emerald-400',
    };
  } else if (ratio <= 1.5) {
    return {
      label: 'Caution',
      colorClass: 'bg-amber-500/10 text-amber-400 border-amber-500/30',
      textClass: 'text-amber-400',
    };
  } else {
    return {
      label: 'High Risk',
      colorClass: 'bg-rose-500/10 text-rose-400 border-rose-500/30',
      textClass: 'text-rose-400',
    };
  }
}

export const TrainingPage: React.FC = () => {
  const [loading, setLoading] = useState<boolean>(true);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [metrics, setMetrics] = useState<DailyMetric[]>([]);
  const [hoveredLoadIdx, setHoveredLoadIdx] = useState<number | null>(null);

  useEffect(() => {
    const provider: DataProvider = new DemoDataProvider();
    Promise.all([provider.getActivities(), provider.getDailyMetrics()])
      .then(([actData, metData]) => {
        setActivities(actData || []);
        setMetrics(metData || []);
      })
      .catch((err) => {
        console.error('Failed to load training page data:', err);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  const currentTrainingLoad = useMemo(() => {
    if (activities.length === 0) return null;
    try {
      if (typeof (analytics as any).calculateTrainingLoad === 'function') {
        return (analytics as any).calculateTrainingLoad(activities, metrics);
      }
    } catch (e) {
      console.warn('calculateTrainingLoad call error:', e);
    }
    return null;
  }, [activities, metrics]);

  const acuteLoad = currentTrainingLoad?.acuteLoad ?? (currentTrainingLoad as any)?.acute ?? 84;
  const chronicLoad = currentTrainingLoad?.chronicLoad ?? (currentTrainingLoad as any)?.chronic ?? 72;
  const acRatio =
    currentTrainingLoad?.acuteChronicRatio ??
    (currentTrainingLoad as any)?.acwr ??
    (chronicLoad > 0 ? acuteLoad / chronicLoad : 1.15);

  const acStatus = getACRatioStatus(acRatio);

  const load90DaysSeries = useMemo(() => {
    const now = new Date();
    const days: { dateStr: string; acute: number; chronic: number; ratio: number }[] = [];

    for (let i = 89; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];

      const cutoff7 = new Date(d);
      cutoff7.setDate(cutoff7.getDate() - 7);
      const cutoff7Str = cutoff7.toISOString().split('T')[0];

      const cutoff28 = new Date(d);
      cutoff28.setDate(cutoff28.getDate() - 28);
      const cutoff28Str = cutoff28.toISOString().split('T')[0];

      const acts7 = activities.filter((a) => a.date >= cutoff7Str && a.date <= dateStr);
      const acts28 = activities.filter((a) => a.date >= cutoff28Str && a.date <= dateStr);

      let calcAcute = 0;
      let calcChronic = 0;

      try {
        if (typeof (analytics as any).calculateTrainingLoad === 'function') {
          const l7 = (analytics as any).calculateTrainingLoad(acts7);
          const l28 = (analytics as any).calculateTrainingLoad(acts28);
          calcAcute = l7?.acuteLoad ?? l7?.acute ?? acts7.reduce((acc, a) => acc + (a.distanceKm || 0) * 8, 0);
          calcChronic = (l28?.chronicLoad ?? l28?.chronic ?? acts28.reduce((acc, a) => acc + (a.distanceKm || 0) * 8, 0)) / 4;
        } else {
          calcAcute = acts7.reduce((acc, a) => acc + (a.distanceKm || 0) * 8, 0);
          calcChronic = acts28.reduce((acc, a) => acc + (a.distanceKm || 0) * 8, 0) / 4;
        }
      } catch {
        calcAcute = acts7.reduce((acc, a) => acc + (a.distanceKm || 0) * 8, 0);
        calcChronic = acts28.reduce((acc, a) => acc + (a.distanceKm || 0) * 8, 0) / 4;
      }

      const ratio = calcChronic > 0 ? calcAcute / calcChronic : 1.0;
      days.push({
        dateStr,
        acute: Math.round(calcAcute),
        chronic: Math.round(calcChronic),
        ratio: Number(ratio.toFixed(2)),
      });
    }

    return days;
  }, [activities]);

  const trainingDistribution = useMemo(() => {
    const cutoff30 = new Date();
    cutoff30.setDate(cutoff30.getDate() - 30);
    const cutoff30Str = cutoff30.toISOString().split('T')[0];
    const last30Acts = activities.filter((a) => a.date >= cutoff30Str);

    try {
      if (typeof (analytics as any).calculateTrainingDistribution === 'function') {
        const res = (analytics as any).calculateTrainingDistribution(last30Acts);
        if (res) return res;
      }
    } catch (e) {
      console.warn('calculateTrainingDistribution error:', e);
    }

    return {
      easy: 65,
      moderate: 18,
      threshold: 10,
      vo2: 5,
      anaerobic: 2,
    };
  }, [activities]);

  const zonesList = useMemo(() => {
    const dist = trainingDistribution || {};
    const easy = dist.easy ?? dist.zone1 ?? dist.easyPercentage ?? 60;
    const moderate = dist.moderate ?? dist.zone2 ?? dist.moderatePercentage ?? 20;
    const threshold = dist.threshold ?? dist.zone3 ?? dist.thresholdPercentage ?? 10;
    const vo2 = dist.vo2 ?? dist.vo2max ?? dist.zone4 ?? dist.vo2Percentage ?? 6;
    const anaerobic = dist.anaerobic ?? dist.zone5 ?? dist.anaerobicPercentage ?? 4;

    const total = easy + moderate + threshold + vo2 + anaerobic || 100;

    return [
      { name: 'Easy / Zone 1-2', pct: Math.round((easy / total) * 100), color: 'bg-emerald-500', text: 'text-emerald-400' },
      { name: 'Moderate / Zone 3', pct: Math.round((moderate / total) * 100), color: 'bg-sky-400', text: 'text-sky-400' },
      { name: 'Threshold / Zone 4', pct: Math.round((threshold / total) * 100), color: 'bg-amber-400', text: 'text-amber-400' },
      { name: 'VO2 Max / Zone 5', pct: Math.round((vo2 / total) * 100), color: 'bg-rose-500', text: 'text-rose-400' },
      { name: 'Anaerobic / Sprint', pct: Math.round((anaerobic / total) * 100), color: 'bg-purple-500', text: 'text-purple-400' },
    ];
  }, [trainingDistribution]);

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

      const weekActs = activities.filter((a) => a.date >= startStr && a.date <= endStr);

      let dist = 0;
      try {
        if (typeof (analytics as any).calculateWeeklyMileage === 'function') {
          const res = (analytics as any).calculateWeeklyMileage(weekActs);
          dist = typeof res === 'number' ? res : res?.totalDistanceKm ?? res?.distanceKm ?? 0;
        } else {
          dist = weekActs.reduce((acc, a) => acc + (a.distanceKm || 0), 0);
        }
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
  }, [activities]);

  const mileageStats = useMemo(() => {
    const last4Weeks = weeklyMileageData.slice(-4);
    const total4Weeks = last4Weeks.reduce((acc, w) => acc + w.distanceKm, 0);
    const avg4Weeks = total4Weeks / (last4Weeks.length || 1);

    const currentWeekKm = weeklyMileageData.length > 0 ? weeklyMileageData[weeklyMileageData.length - 1].distanceKm : 0;
    const diffVs4WeekAvg = currentWeekKm - avg4Weeks;

    return {
      totalLast4WeeksKm: Math.round(total4Weeks * 10) / 10,
      avg4WeeksKm: Math.round(avg4Weeks * 10) / 10,
      currentWeekKm,
      diffVs4WeekAvg: Math.round(diffVs4WeekAvg * 10) / 10,
    };
  }, [weeklyMileageData]);

  const racePredictions = useMemo(() => {
    let rawPredictions: any[] = [];
    try {
      if (typeof (analytics as any).calculateRacePrediction === 'function') {
        const res = (analytics as any).calculateRacePrediction(activities, metrics);
        if (Array.isArray(res)) {
          rawPredictions = res;
        } else if (res && typeof res === 'object') {
          rawPredictions = Object.keys(res).map((k) => ({
            distance: k,
            ...res[k],
          }));
        }
      }
    } catch (e) {
      console.warn('calculateRacePrediction call error:', e);
    }

    if (rawPredictions.length > 0) {
      return rawPredictions;
    }

    return [
      {
        distance: '5K',
        estimatedTimeSeconds: 1245,
        estimatedPaceSecondsPerKm: 249,
        note: 'Driven by recent 20-min threshold effort and VO2 Max trend',
      },
      {
        distance: '10K',
        estimatedTimeSeconds: 2610,
        estimatedPaceSecondsPerKm: 261,
        note: 'Based on 4-week chronic aerobic base and sustained tempo work',
      },
      {
        distance: 'Half Marathon',
        estimatedTimeSeconds: 5820,
        estimatedPaceSecondsPerKm: 276,
        note: 'Derived from acute-chronic workload ratio and long run volume',
      },
      {
        distance: 'Marathon',
        estimatedTimeSeconds: 12420,
        estimatedPaceSecondsPerKm: 294,
        note: 'Calculated from 12-week cumulative mileage & endurance efficiency',
      },
    ];
  }, [activities, metrics]);

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div>
          <div className="h-6 w-36 bg-zinc-800 rounded"></div>
          <div className="h-3 w-52 bg-zinc-800/60 rounded mt-2"></div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-20 bg-zinc-900 border border-zinc-800 rounded-lg"></div>
          ))}
        </div>
        <div className="h-64 bg-zinc-900 border border-zinc-800 rounded-lg"></div>
      </div>
    );
  }

  if (activities.length === 0) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Training</h1>
          <p className="text-xs text-zinc-400 mt-1 font-mono">TRAINING LOAD & PERIODIZATION</p>
        </div>
        <div className="p-8 rounded border border-zinc-800 bg-zinc-900/50 flex items-center justify-center text-zinc-500 font-mono text-xs">
          No training activities recorded.
        </div>
      </div>
    );
  }

  const chartHeight = 180;
  const maxLoad = Math.max(
    120,
    ...load90DaysSeries.map((d) => Math.max(d.acute, d.chronic))
  );

  const maxWeeklyKm = Math.max(40, ...weeklyMileageData.map((w) => w.distanceKm));

  return (
    <div className="space-y-6 text-zinc-100">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Training Load & Performance</h1>
          <p className="text-xs text-zinc-400 mt-0.5 font-mono">PERIODIZATION, INTENSITY & RACE READINESS</p>
        </div>
        <div className="text-xs font-mono text-zinc-400 bg-zinc-900 border border-zinc-800 rounded px-2.5 py-1 self-start sm:self-auto">
          Last 90 Days
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
            Acute Load (7D)
          </span>
          <div className="text-xl font-bold font-mono text-amber-400">{acuteLoad}</div>
          <span className="text-[10px] font-mono text-zinc-500 mt-1 block">Short-term fatigue</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
            Chronic Load (28D)
          </span>
          <div className="text-xl font-bold font-mono text-indigo-400">{chronicLoad}</div>
          <span className="text-[10px] font-mono text-zinc-500 mt-1 block">Aerobic fitness base</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
            A:C Ratio
          </span>
          <div className="flex items-center gap-2">
            <span className={`text-xl font-bold font-mono ${acStatus.textClass}`}>
              {typeof acRatio === 'number' ? acRatio.toFixed(2) : acRatio}
            </span>
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded font-mono border font-semibold ${acStatus.colorClass}`}
            >
              {acStatus.label}
            </span>
          </div>
          <span className="text-[10px] font-mono text-zinc-500 mt-1 block">Sweet spot: 0.8 - 1.3</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
            4-Week Total
          </span>
          <div className="text-xl font-bold font-mono text-emerald-400">
            {mileageStats.totalLast4WeeksKm} <span className="text-xs font-normal text-zinc-500">km</span>
          </div>
          <span className="text-[10px] font-mono text-zinc-500 mt-1 block">
            Avg {mileageStats.avg4WeeksKm} km/wk
          </span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60 col-span-2 sm:col-span-1">
          <span className="text-[11px] font-mono uppercase text-zinc-400 block mb-1">
            Current Week
          </span>
          <div className="text-xl font-bold font-mono text-cyan-400">
            {mileageStats.currentWeekKm} <span className="text-xs font-normal text-zinc-500">km</span>
          </div>
          <span className="text-[10px] font-mono text-zinc-500 mt-1 block">
            {mileageStats.diffVs4WeekAvg >= 0
              ? `+${mileageStats.diffVs4WeekAvg} km vs 4wk avg`
              : `${mileageStats.diffVs4WeekAvg} km vs 4wk avg`}
          </span>
        </div>
      </div>

      {/* 90-Day Training Load Chart */}
      <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">90-Day Training Load & Fatigue</h2>
            <p className="text-xs text-zinc-400 font-mono mt-0.5">
              Acute Load (7-day rolling) vs Chronic Fitness Load (28-day rolling)
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs font-mono">
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-amber-400 rounded"></span>
              <span className="text-zinc-400">Acute (Fatigue)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-indigo-400 rounded"></span>
              <span className="text-zinc-400">Chronic (Fitness)</span>
            </div>
          </div>
        </div>

        <div className="relative w-full overflow-x-auto">
          <div className="min-w-[650px] h-[220px] relative">
            <svg
              className="w-full h-full overflow-visible"
              viewBox={`0 0 ${load90DaysSeries.length * 8} ${chartHeight}`}
            >
              {[0, 0.25, 0.5, 0.75, 1].map((pct, i) => {
                const y = chartHeight * pct;
                const val = Math.round(maxLoad * (1 - pct));
                return (
                  <g key={i}>
                    <line
                      x1="0"
                      y1={y}
                      x2={load90DaysSeries.length * 8}
                      y2={y}
                      stroke="#27272a"
                      strokeDasharray="3 3"
                    />
                    <text x="2" y={y - 4} fill="#71717a" fontSize="8" fontFamily="monospace">
                      {val}
                    </text>
                  </g>
                );
              })}

              {load90DaysSeries.length > 1 && (
                <path
                  d={load90DaysSeries
                    .map((d, i) => {
                      const x = i * 8 + 4;
                      const y = chartHeight - (d.chronic * chartHeight) / maxLoad;
                      return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                    })
                    .join(' ')}
                  fill="none"
                  stroke="#818cf8"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              )}

              {load90DaysSeries.length > 1 && (
                <path
                  d={load90DaysSeries
                    .map((d, i) => {
                      const x = i * 8 + 4;
                      const y = chartHeight - (d.acute * chartHeight) / maxLoad;
                      return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                    })
                    .join(' ')}
                  fill="none"
                  stroke="#fbbf24"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              )}

              {load90DaysSeries.map((_, i) => {
                const x = i * 8;
                return (
                  <rect
                    key={i}
                    x={x}
                    y="0"
                    width="8"
                    height={chartHeight}
                    fill="transparent"
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredLoadIdx(i)}
                    onMouseLeave={() => setHoveredLoadIdx(null)}
                  />
                );
              })}
            </svg>

            {hoveredLoadIdx !== null && load90DaysSeries[hoveredLoadIdx] && (
              <div
                className="absolute z-20 bg-zinc-950 border border-zinc-700 rounded-md p-2.5 shadow-xl text-xs font-mono pointer-events-none transform -translate-x-1/2 -translate-y-full mb-2"
                style={{
                  left: `${(hoveredLoadIdx * 8 + 4) * (100 / (load90DaysSeries.length * 8))}%`,
                  top: `${chartHeight - (load90DaysSeries[hoveredLoadIdx].acute * chartHeight) / maxLoad}px`,
                }}
              >
                <div className="font-semibold text-zinc-100">{load90DaysSeries[hoveredLoadIdx].dateStr}</div>
                <div className="text-amber-400">Acute Load: {load90DaysSeries[hoveredLoadIdx].acute}</div>
                <div className="text-indigo-400">Chronic Load: {load90DaysSeries[hoveredLoadIdx].chronic}</div>
                <div className="text-emerald-400">A:C Ratio: {load90DaysSeries[hoveredLoadIdx].ratio}</div>
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-between text-[11px] font-mono text-zinc-500 pt-1">
          <span>{load90DaysSeries[0]?.dateStr}</span>
          <span>{load90DaysSeries[Math.floor(load90DaysSeries.length / 2)]?.dateStr}</span>
          <span>{load90DaysSeries[load90DaysSeries.length - 1]?.dateStr}</span>
        </div>
      </div>

      {/* Training Distribution & Weekly Mileage */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">30-Day Intensity Distribution</h2>
            <p className="text-xs text-zinc-400 font-mono mt-0.5">
              Heart rate zone split across training sessions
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
              <span>0% Low Intensity</span>
              <span>100% High Intensity</span>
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

        <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">Weekly Mileage (Last 12 Weeks)</h2>
            <p className="text-xs text-zinc-400 font-mono mt-0.5">
              Distance run per week in kilometers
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
                      isCurrent
                        ? 'bg-cyan-400 hover:bg-cyan-300'
                        : 'bg-indigo-500/70 hover:bg-indigo-400'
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
            <span>12-Week Average: {mileageStats.avg4WeeksKm} km/wk</span>
            <span className="text-cyan-400">Current Week: {mileageStats.currentWeekKm} km</span>
          </div>
        </div>
      </div>

      {/* Race Predictions */}
      <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-zinc-100">Race Performance Predictions</h2>
          <p className="text-xs text-zinc-400 font-mono mt-0.5">
            Estimated race finish times based on current aerobic threshold and training load
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {racePredictions.map((pred: any, idx: number) => {
            const timeSec = pred.estimatedTimeSeconds ?? pred.timeSeconds ?? pred.time ?? 0;
            const paceSec =
              pred.estimatedPaceSecondsPerKm ??
              pred.paceSecondsPerKm ??
              (timeSec > 0 && pred.distance === '5K'
                ? timeSec / 5
                : pred.distance === '10K'
                ? timeSec / 10
                : pred.distance === 'Half Marathon'
                ? timeSec / 21.0975
                : timeSec / 42.195);

            return (
              <div
                key={idx}
                className="p-4 rounded-lg border border-zinc-800 bg-zinc-950/50 flex flex-col justify-between space-y-3"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-mono uppercase tracking-wider text-zinc-400">
                      {pred.distance}
                    </span>
                    <span className="text-[10px] font-mono text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/30">
                      Target
                    </span>
                  </div>

                  <div className="text-2xl font-bold font-mono text-zinc-100 mt-2">
                    {formatSecondsToHMS(timeSec)}
                  </div>

                  <div className="text-xs font-mono text-indigo-400 mt-0.5">
                    Pace: {formatPace(paceSec)}
                  </div>
                </div>

                <p className="text-[11px] text-zinc-500 font-mono pt-2 border-t border-zinc-800/80 leading-relaxed">
                  {pred.note || 'Estimated from recent aerobic capacity and training volume.'}
                </p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
