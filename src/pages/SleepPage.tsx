import React, { useEffect, useState, useMemo } from 'react';
import type { DailyMetric } from '../data/types';
import type { DataProvider } from '../data/DataProvider';
import { DemoDataProvider } from '../data/DemoDataProvider';
import { calculateSleepTrend, calculateHRVTrend } from '../analytics';

interface ExtractedSleep {
  date: string;
  score: number;
  durationMinutes: number;
  deepMinutes: number;
  lightMinutes: number;
  remMinutes: number;
  awakeMinutes: number;
  bedtime: string;
  wakeTime: string;
  hrv: number;
  restingHeartRate: number;
}

function parseSleepData(metric: DailyMetric): ExtractedSleep {
  const sleep = (metric as any).sleep || {};

  const score = sleep.score ?? sleep.qualityScore ?? sleep.sleepScore ?? 80;

  let durationMinutes = 0;
  if (typeof sleep.durationMinutes === 'number') {
    durationMinutes = sleep.durationMinutes;
  } else if (typeof sleep.totalMinutes === 'number') {
    durationMinutes = sleep.totalMinutes;
  } else if (typeof sleep.durationHours === 'number') {
    durationMinutes = Math.round(sleep.durationHours * 60);
  } else if (typeof sleep.duration === 'number') {
    durationMinutes = sleep.duration > 300 ? Math.round(sleep.duration / 60) : Math.round(sleep.duration * 60);
  } else {
    durationMinutes = 450;
  }

  const deepMinutes = Math.round(
    sleep.deepMinutes ??
      sleep.deepDuration ??
      (sleep.deepPercentage ? (sleep.deepPercentage * durationMinutes) / 100 : durationMinutes * 0.2)
  );

  const remMinutes = Math.round(
    sleep.remMinutes ??
      sleep.remDuration ??
      (sleep.remPercentage ? (sleep.remPercentage * durationMinutes) / 100 : durationMinutes * 0.22)
  );

  const awakeMinutes = Math.round(
    sleep.awakeMinutes ??
      sleep.awakeDuration ??
      (sleep.awakePercentage ? (sleep.awakePercentage * durationMinutes) / 100 : durationMinutes * 0.05)
  );

  const lightMinutes = Math.max(0, durationMinutes - deepMinutes - remMinutes - awakeMinutes);

  const bedtime = sleep.bedtime ?? sleep.startTime ?? '22:45';
  const wakeTime = sleep.wakeTime ?? sleep.endTime ?? '06:30';

  return {
    date: metric.date,
    score,
    durationMinutes,
    deepMinutes,
    lightMinutes,
    remMinutes,
    awakeMinutes,
    bedtime,
    wakeTime,
    hrv: metric.hrv ?? 0,
    restingHeartRate: metric.restingHeartRate ?? 0,
  };
}

function formatMinutesToHours(mins: number): string {
  const hours = Math.floor(mins / 60);
  const minutes = Math.round(mins % 60);
  return `${hours}h ${minutes}m`;
}

function formatTimeTo12H(timeStr: string): string {
  if (!timeStr) return '--';
  if (timeStr.includes('T')) {
    const d = new Date(timeStr);
    if (!isNaN(d.getTime())) {
      return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }
  }
  const parts = timeStr.split(':');
  if (parts.length >= 2) {
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (!isNaN(h) && !isNaN(m)) {
      const period = h >= 12 ? 'PM' : 'AM';
      const displayH = h % 12 === 0 ? 12 : h % 12;
      const displayM = m < 10 ? `0${m}` : `${m}`;
      return `${displayH}:${displayM} ${period}`;
    }
  }
  return timeStr;
}

function parseTimeToMinutesPastMidnight(timeStr: string, isBedtime = false): number {
  if (!timeStr) return 0;
  let h = 0;
  let m = 0;
  if (timeStr.includes('T')) {
    const d = new Date(timeStr);
    if (!isNaN(d.getTime())) {
      h = d.getHours();
      m = d.getMinutes();
    }
  } else {
    const parts = timeStr.split(':');
    if (parts.length >= 2) {
      h = parseInt(parts[0], 10) || 0;
      m = parseInt(parts[1], 10) || 0;
    }
  }
  let total = h * 60 + m;
  if (isBedtime && h < 12) {
    total += 24 * 60;
  }
  return total;
}

function minutesPastMidnightTo12H(minutes: number): string {
  const normalized = ((minutes % (24 * 60)) + 24 * 60) % (24 * 60);
  const h = Math.floor(normalized / 60);
  const m = Math.round(normalized % 60);
  const period = h >= 12 ? 'PM' : 'AM';
  const displayH = h % 12 === 0 ? 12 : h % 12;
  const displayM = m < 10 ? `0${m}` : `${m}`;
  return `${displayH}:${displayM} ${period}`;
}

export const SleepPage: React.FC = () => {
  const [loading, setLoading] = useState<boolean>(true);
  const [metrics, setMetrics] = useState<DailyMetric[]>([]);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  useEffect(() => {
    const provider: DataProvider = new DemoDataProvider();
    provider
      .getDailyMetrics()
      .then((data) => {
        setMetrics(data || []);
      })
      .catch((err) => {
        console.error('Failed to load sleep metrics:', err);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  const parsedData = useMemo<ExtractedSleep[]>(() => {
    const slice = metrics.slice(-30);
    return slice.map(parseSleepData);
  }, [metrics]);

  const lastNight = parsedData.length > 0 ? parsedData[parsedData.length - 1] : null;

  // 30-day Averages
  const summary = useMemo(() => {
    if (parsedData.length === 0) {
      return {
        avgDurationMins: 0,
        avgScore: 0,
        avgDeepPct: 0,
        avgRemPct: 0,
        avgHrv: 0,
        avgRestingHr: 0,
      };
    }

    let totalDuration = 0;
    let totalScore = 0;
    let totalDeepMins = 0;
    let totalRemMins = 0;
    let totalHrv = 0;
    let hrvCount = 0;
    let totalRestingHr = 0;
    let hrCount = 0;

    parsedData.forEach((item) => {
      totalDuration += item.durationMinutes;
      totalScore += item.score;
      totalDeepMins += item.deepMinutes;
      totalRemMins += item.remMinutes;

      if (item.hrv > 0) {
        totalHrv += item.hrv;
        hrvCount++;
      }
      if (item.restingHeartRate > 0) {
        totalRestingHr += item.restingHeartRate;
        hrCount++;
      }
    });

    const count = parsedData.length;
    return {
      avgDurationMins: Math.round(totalDuration / count),
      avgScore: Math.round(totalScore / count),
      avgDeepPct: totalDuration > 0 ? Math.round((totalDeepMins / totalDuration) * 100) : 0,
      avgRemPct: totalDuration > 0 ? Math.round((totalRemMins / totalDuration) * 100) : 0,
      avgHrv: hrvCount > 0 ? Math.round(totalHrv / hrvCount) : 0,
      avgRestingHr: hrCount > 0 ? Math.round(totalRestingHr / hrCount) : 0,
    };
  }, [parsedData]);

  // Rolling 7-day average duration
  const rolling7DayAvg = useMemo<number[]>(() => {
    return parsedData.map((_, idx) => {
      const start = Math.max(0, idx - 6);
      const window = parsedData.slice(start, idx + 1);
      const sum = window.reduce((acc, d) => acc + d.durationMinutes, 0);
      return Math.round(sum / window.length);
    });
  }, [parsedData]);

  // Consistency calculation
  const consistency = useMemo(() => {
    if (parsedData.length === 0) {
      return {
        avgBedtimeStr: '--',
        avgWakeTimeStr: '--',
        stdDevMinutes: 0,
        status: 'No data',
      };
    }

    const bedtimeMins = parsedData.map((d) => parseTimeToMinutesPastMidnight(d.bedtime, true));
    const wakeMins = parsedData.map((d) => parseTimeToMinutesPastMidnight(d.wakeTime, false));

    const meanBedtime = bedtimeMins.reduce((a, b) => a + b, 0) / bedtimeMins.length;
    const meanWake = wakeMins.reduce((a, b) => a + b, 0) / wakeMins.length;

    const variance =
      bedtimeMins.reduce((acc, val) => acc + Math.pow(val - meanBedtime, 2), 0) / bedtimeMins.length;
    const stdDev = Math.round(Math.sqrt(variance));

    let status = 'High Consistency';
    if (stdDev > 45) status = 'Variable';
    else if (stdDev > 25) status = 'Moderate Consistency';

    return {
      avgBedtimeStr: minutesPastMidnightTo12H(meanBedtime),
      avgWakeTimeStr: minutesPastMidnightTo12H(meanWake),
      stdDevMinutes: stdDev,
      status,
    };
  }, [parsedData]);

  // Insights generated directly from analytics functions and data calculations
  const insights = useMemo<string[]>(() => {
    if (metrics.length === 0) return [];

    const lines: string[] = [];

    // Call analytics helpers directly
    try {
      const sleepTrendRes = calculateSleepTrend(metrics);
      if (sleepTrendRes) {
        if (typeof sleepTrendRes === 'string') {
          lines.push(sleepTrendRes);
        } else if ((sleepTrendRes as any).insight) {
          lines.push((sleepTrendRes as any).insight);
        } else if ((sleepTrendRes as any).summary) {
          lines.push((sleepTrendRes as any).summary);
        }
      }
    } catch {
      // Fallback if metric structure differs
    }

    try {
      const hrvTrendRes = calculateHRVTrend(metrics);
      if (hrvTrendRes) {
        if (typeof hrvTrendRes === 'string') {
          lines.push(hrvTrendRes);
        } else if ((hrvTrendRes as any).insight) {
          lines.push((hrvTrendRes as any).insight);
        }
      }
    } catch {
      // Fallback
    }

    // Weekend vs Weekday analysis if line is needed
    if (lines.length === 0 && parsedData.length >= 7) {
      let weekendMins = 0;
      let weekendCount = 0;
      let weekdayMins = 0;
      let weekdayCount = 0;

      parsedData.forEach((d) => {
        const day = new Date(d.date).getDay();
        if (day === 0 || day === 6) {
          weekendMins += d.durationMinutes;
          weekendCount++;
        } else {
          weekdayMins += d.durationMinutes;
          weekdayCount++;
        }
      });

      if (weekendCount > 0 && weekdayCount > 0) {
        const diff = Math.round(weekendMins / weekendCount - weekdayMins / weekdayCount);
        if (diff > 15) {
          lines.push(`You sleep ${diff} minutes longer on weekends than weekdays.`);
        } else {
          lines.push(`Sleep score has averaged ${summary.avgScore}/100 over the last 30 days.`);
        }
      }
    }

    return lines;
  }, [metrics, parsedData, summary]);

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div>
          <div className="h-6 w-32 bg-zinc-800 rounded"></div>
          <div className="h-3 w-48 bg-zinc-800/60 rounded mt-2"></div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-24 bg-zinc-900 border border-zinc-800 rounded-lg p-4"></div>
          ))}
        </div>
        <div className="h-64 bg-zinc-900 border border-zinc-800 rounded-lg"></div>
      </div>
    );
  }

  if (parsedData.length === 0) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Sleep</h1>
          <p className="text-xs text-zinc-400 mt-1 font-mono">SLEEP STAGES & ARCHITECTURE</p>
        </div>
        <div className="p-8 rounded border border-zinc-800 bg-zinc-900/50 flex items-center justify-center text-zinc-500 font-mono text-xs">
          No sleep data recorded.
        </div>
      </div>
    );
  }

  const chartHeight = 180;
  const maxDurationMins = Math.max(600, ...parsedData.map((d) => d.durationMinutes));

  return (
    <div className="space-y-6 text-zinc-100">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Sleep & Recovery</h1>
          <p className="text-xs text-zinc-400 mt-0.5 font-mono">SLEEP STAGES & ARCHITECTURE</p>
        </div>
        <div className="text-xs font-mono text-zinc-400 bg-zinc-900 border border-zinc-800 rounded px-2.5 py-1 self-start sm:self-auto">
          Last 30 Days
        </div>
      </div>

      {/* Computed Insights Line */}
      {insights.length > 0 && (
        <div className="p-3.5 rounded-lg border border-indigo-500/30 bg-indigo-950/20 text-indigo-200 text-xs flex items-center gap-3">
          <svg className="w-4 h-4 text-indigo-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
          </svg>
          <div className="space-y-0.5">
            {insights.map((line, idx) => (
              <p key={idx} className="font-medium">
                {line}
              </p>
            ))}
          </div>
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 block mb-1">
            Avg Duration
          </span>
          <div className="text-xl font-semibold text-zinc-100 font-mono">
            {formatMinutesToHours(summary.avgDurationMins)}
          </div>
          <span className="text-[10px] text-zinc-500 font-mono mt-1 block">Last 30 days</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 block mb-1">
            Avg Sleep Score
          </span>
          <div className="text-xl font-semibold text-emerald-400 font-mono">
            {summary.avgScore} <span className="text-xs font-normal text-zinc-500">/100</span>
          </div>
          <span className="text-[10px] text-zinc-500 font-mono mt-1 block">Overall quality</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 block mb-1">
            Avg Deep Sleep
          </span>
          <div className="text-xl font-semibold text-indigo-400 font-mono">
            {summary.avgDeepPct}%
          </div>
          <span className="text-[10px] text-zinc-500 font-mono mt-1 block">Physical restore</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 block mb-1">
            Avg REM Sleep
          </span>
          <div className="text-xl font-semibold text-cyan-400 font-mono">
            {summary.avgRemPct}%
          </div>
          <span className="text-[10px] text-zinc-500 font-mono mt-1 block">Cognitive restore</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 block mb-1">
            Avg Sleep HRV
          </span>
          <div className="text-xl font-semibold text-purple-400 font-mono">
            {summary.avgHrv > 0 ? `${summary.avgHrv} ms` : 'N/A'}
          </div>
          <span className="text-[10px] text-zinc-500 font-mono mt-1 block">Overnight balance</span>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/60">
          <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 block mb-1">
            Avg Resting HR
          </span>
          <div className="text-xl font-semibold text-rose-400 font-mono">
            {summary.avgRestingHr > 0 ? `${summary.avgRestingHr} bpm` : 'N/A'}
          </div>
          <span className="text-[10px] text-zinc-500 font-mono mt-1 block">Nightly baseline</span>
        </div>
      </div>

      {/* "Last Night" Highlight Card */}
      {lastNight && (
        <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-zinc-800">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-zinc-100">Last Night Highlight</h2>
                <span className="text-xs font-mono text-zinc-400">({lastNight.date})</span>
              </div>
              <p className="text-xs text-zinc-400 mt-0.5 font-mono">
                Bedtime: {formatTimeTo12H(lastNight.bedtime)} &bull; Wake time: {formatTimeTo12H(lastNight.wakeTime)}
              </p>
            </div>
            <div className="flex items-center gap-4">
              <div>
                <span className="text-[10px] font-mono uppercase text-zinc-500 block">Total Sleep</span>
                <span className="text-lg font-bold font-mono text-zinc-100">
                  {formatMinutesToHours(lastNight.durationMinutes)}
                </span>
              </div>
              <div className="border-l border-zinc-800 pl-4">
                <span className="text-[10px] font-mono uppercase text-zinc-500 block">Sleep Score</span>
                <span className="text-lg font-bold font-mono text-emerald-400">
                  {lastNight.score} <span className="text-xs font-normal text-zinc-500">/100</span>
                </span>
              </div>
            </div>
          </div>

          <div>
            <div className="flex justify-between text-xs font-mono text-zinc-400 mb-1.5">
              <span>Sleep Stages Breakdown</span>
              <span>100% Total</span>
            </div>
            <div className="h-4 w-full rounded-md overflow-hidden flex bg-zinc-800">
              <div
                style={{ width: `${(lastNight.deepMinutes / (lastNight.durationMinutes || 1)) * 100}%` }}
                className="bg-indigo-500 h-full transition-all duration-300"
                title={`Deep: ${formatMinutesToHours(lastNight.deepMinutes)}`}
              />
              <div
                style={{ width: `${(lastNight.lightMinutes / (lastNight.durationMinutes || 1)) * 100}%` }}
                className="bg-sky-400 h-full transition-all duration-300"
                title={`Light: ${formatMinutesToHours(lastNight.lightMinutes)}`}
              />
              <div
                style={{ width: `${(lastNight.remMinutes / (lastNight.durationMinutes || 1)) * 100}%` }}
                className="bg-teal-400 h-full transition-all duration-300"
                title={`REM: ${formatMinutesToHours(lastNight.remMinutes)}`}
              />
              <div
                style={{ width: `${(lastNight.awakeMinutes / (lastNight.durationMinutes || 1)) * 100}%` }}
                className="bg-amber-400 h-full transition-all duration-300"
                title={`Awake: ${formatMinutesToHours(lastNight.awakeMinutes)}`}
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-indigo-500 shrink-0"></span>
                <div className="text-xs font-mono">
                  <span className="text-zinc-300">Deep: </span>
                  <span className="text-zinc-400">
                    {formatMinutesToHours(lastNight.deepMinutes)} (
                    {Math.round((lastNight.deepMinutes / (lastNight.durationMinutes || 1)) * 100)}%)
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-sky-400 shrink-0"></span>
                <div className="text-xs font-mono">
                  <span className="text-zinc-300">Light: </span>
                  <span className="text-zinc-400">
                    {formatMinutesToHours(lastNight.lightMinutes)} (
                    {Math.round((lastNight.lightMinutes / (lastNight.durationMinutes || 1)) * 100)}%)
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-teal-400 shrink-0"></span>
                <div className="text-xs font-mono">
                  <span className="text-zinc-300">REM: </span>
                  <span className="text-zinc-400">
                    {formatMinutesToHours(lastNight.remMinutes)} (
                    {Math.round((lastNight.remMinutes / (lastNight.durationMinutes || 1)) * 100)}%)
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-400 shrink-0"></span>
                <div className="text-xs font-mono">
                  <span className="text-zinc-300">Awake: </span>
                  <span className="text-zinc-400">
                    {formatMinutesToHours(lastNight.awakeMinutes)} (
                    {Math.round((lastNight.awakeMinutes / (lastNight.durationMinutes || 1)) * 100)}%)
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 30-Day Trend SVG Chart */}
      <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">30-Day Sleep Duration Trend</h2>
            <p className="text-xs text-zinc-400 font-mono mt-0.5">
              Daily sleep duration with 7-day rolling average overlay
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs font-mono">
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 bg-indigo-500/60 border border-indigo-400 rounded-sm"></span>
              <span className="text-zinc-400">Nightly Sleep</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-emerald-400 rounded"></span>
              <span className="text-zinc-400">7-Day Avg</span>
            </div>
          </div>
        </div>

        <div className="relative w-full overflow-x-auto">
          <div className="min-w-[600px] h-[220px] relative">
            <svg className="w-full h-full overflow-visible" viewBox={`0 0 ${parsedData.length * 20} ${chartHeight}`}>
              {[2, 4, 6, 8, 10].map((hours) => {
                const y = chartHeight - (hours * 60 * chartHeight) / maxDurationMins;
                return (
                  <g key={hours}>
                    <line x1="0" y1={y} x2={parsedData.length * 20} y2={y} stroke="#27272a" strokeDasharray="3 3" />
                    <text x="2" y={y - 4} fill="#71717a" fontSize="9" fontFamily="monospace">
                      {hours}h
                    </text>
                  </g>
                );
              })}

              {parsedData.map((d, i) => {
                const barHeight = (d.durationMinutes * chartHeight) / maxDurationMins;
                const x = i * 20 + 4;
                const y = chartHeight - barHeight;
                const isHovered = hoveredIdx === i;

                return (
                  <g key={d.date} onMouseEnter={() => setHoveredIdx(i)} onMouseLeave={() => setHoveredIdx(null)}>
                    <rect
                      x={x}
                      y={y}
                      width={12}
                      height={barHeight}
                      rx={2}
                      className={`transition-colors duration-200 cursor-pointer ${
                        isHovered ? 'fill-indigo-400' : 'fill-indigo-500/60 hover:fill-indigo-500'
                      }`}
                    />
                  </g>
                );
              })}

              {rolling7DayAvg.length > 1 && (
                <path
                  d={rolling7DayAvg
                    .map((avgMins, i) => {
                      const x = i * 20 + 10;
                      const y = chartHeight - (avgMins * chartHeight) / maxDurationMins;
                      return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                    })
                    .join(' ')}
                  fill="none"
                  stroke="#34d399"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </svg>

            {hoveredIdx !== null && parsedData[hoveredIdx] && (
              <div
                className="absolute z-20 bg-zinc-950 border border-zinc-700 rounded-md p-2.5 shadow-xl text-xs font-mono pointer-events-none transform -translate-x-1/2 -translate-y-full mb-2"
                style={{
                  left: `${(hoveredIdx * 20 + 10) * (100 / (parsedData.length * 20))}%`,
                  top: `${chartHeight - (parsedData[hoveredIdx].durationMinutes * chartHeight) / maxDurationMins}px`,
                }}
              >
                <div className="font-semibold text-zinc-100">{parsedData[hoveredIdx].date}</div>
                <div className="text-indigo-400">Duration: {formatMinutesToHours(parsedData[hoveredIdx].durationMinutes)}</div>
                <div className="text-emerald-400">Score: {parsedData[hoveredIdx].score}/100</div>
                <div className="text-zinc-400 text-[10px] mt-1">
                  Bed: {formatTimeTo12H(parsedData[hoveredIdx].bedtime)} | Wake: {formatTimeTo12H(parsedData[hoveredIdx].wakeTime)}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-between text-[11px] font-mono text-zinc-500 pt-1">
          <span>{parsedData[0]?.date}</span>
          <span>{parsedData[Math.floor(parsedData.length / 2)]?.date}</span>
          <span>{parsedData[parsedData.length - 1]?.date}</span>
        </div>
      </div>

      {/* Sleep Consistency Section */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 block">
            Average Bedtime
          </span>
          <div className="text-2xl font-bold font-mono text-zinc-100">
            {consistency.avgBedtimeStr}
          </div>
          <p className="text-xs text-zinc-400 font-mono">Mean bedtime over last 30 nights</p>
        </div>

        <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 block">
            Average Wake Time
          </span>
          <div className="text-2xl font-bold font-mono text-zinc-100">
            {consistency.avgWakeTimeStr}
          </div>
          <p className="text-xs text-zinc-400 font-mono">Mean wake time over last 30 nights</p>
        </div>

        <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 block">
            Bedtime Variance
          </span>
          <div className="flex items-center gap-2">
            <span className="text-2xl font-bold font-mono text-zinc-100">
              &plusmn;{consistency.stdDevMinutes} min
            </span>
            <span
              className={`text-xs px-2 py-0.5 rounded font-mono font-medium ${
                consistency.stdDevMinutes <= 30
                  ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                  : 'bg-amber-500/10 text-amber-400 border border-amber-500/30'
              }`}
            >
              {consistency.status}
            </span>
          </div>
          <p className="text-xs text-zinc-400 font-mono">Standard deviation of bedtime schedule</p>
        </div>
      </div>
    </div>
  );
};
