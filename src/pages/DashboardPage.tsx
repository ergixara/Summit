import React, { useEffect, useState } from 'react';
import { DemoDataProvider } from '../data/DemoDataProvider';
import type { Activity, DailyMetric } from '../data/types';
import {
  calculateTrainingLoad,
  calculateRecoveryTrend,
  calculateVO2MaxTrend,
} from '../analytics';
import { MetricCard } from '../components/MetricCard';

const dataProvider = new DemoDataProvider();

export const DashboardPage: React.FC = () => {
  const [data, setData] = useState<{
    activities: Activity[];
    dailyMetrics: DailyMetric[];
  } | null>(null);

  useEffect(() => {
    const fetchData = async () => {
      const [activities, dailyMetrics] = await Promise.all([
        dataProvider.getActivities(),
        dataProvider.getDailyMetrics(),
      ]);
      setData({ activities, dailyMetrics });
    };
    fetchData();
  }, []);

  if (!data) {
    return <div className="p-8 text-zinc-500 font-mono text-xs">Loading performance data...</div>;
  }

  const { activities, dailyMetrics } = data;
  const today = dailyMetrics[dailyMetrics.length - 1];
  const trainingLoad = calculateTrainingLoad(activities, dailyMetrics);
  const recovery = calculateRecoveryTrend(dailyMetrics);
  const vo2MaxTrend = calculateVO2MaxTrend(dailyMetrics);

  // Derived metrics
  const fitnessAge = Math.max(18, Math.round(20 + (60 - today.vo2Max) * 1.2));
  const recoveryTimeHours = Math.round(today.trainingLoad / 12);

  const last7DaysActivities = activities.filter(a => {
    const d = new Date(a.date);
    const now = new Date(today.date);
    return (now.getTime() - d.getTime()) <= 7 * 24 * 60 * 60 * 1000;
  });
  const weeklyLoad = last7DaysActivities.reduce((sum, a) => sum + a.trainingLoad, 0);

  const last30DaysActivities = activities.filter(a => {
    const d = new Date(a.date);
    const now = new Date(today.date);
    return (now.getTime() - d.getTime()) <= 30 * 24 * 60 * 60 * 1000;
  });
  const monthlyLoad = last30DaysActivities.reduce((sum, a) => sum + a.trainingLoad, 0);

  // Sparkline data (last 30 days)
  const last30DaysMetrics = dailyMetrics.slice(-30);
  const vo2MaxSparkline = last30DaysMetrics.map(m => m.vo2Max);
  const loadSparkline = last30DaysMetrics.map(m => m.trainingLoad);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-zinc-100 uppercase">Dashboard</h1>
        <p className="text-[10px] text-zinc-500 mt-1 font-mono uppercase tracking-widest">Performance & Recovery Overview</p>
      </div>

      {/* TODAY SECTION */}
      <section>
        <h2 className="text-[10px] font-mono text-zinc-500 uppercase tracking-widest mb-3">Today</h2>
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-11 gap-2">
          <TodayStat label="Status" value={trainingLoad.status} color={getStatusColor(trainingLoad.status)} />
          <TodayStat label="Recovery" value={recovery.status} color={getStatusColor(recovery.status)} />
          <TodayStat label="Sleep" value={today.sleep.score} unit="/100" />
          <TodayStat label="Body Battery" value={today.bodyBattery.max} unit="/100" />
          <TodayStat label="HRV" value={today.hrv} unit="ms" />
          <TodayStat label="Resting HR" value={today.restingHeartRate} unit="bpm" />
          <TodayStat label="Stress" value={today.stressScore} />
          <TodayStat label="Readiness" value={recovery.score} unit="%" />
          <TodayStat label="Acute" value={trainingLoad.acuteLoad} />
          <TodayStat label="Chronic" value={trainingLoad.chronicLoad} />
          <TodayStat label="Ratio" value={trainingLoad.ratio} />
        </div>
      </section>

      {/* PERFORMANCE OVERVIEW */}
      <section>
        <h2 className="text-[10px] font-mono text-zinc-500 uppercase tracking-widest mb-3">Performance Overview</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          <MetricCard
            title="VO2 Max"
            value={today.vo2Max}
            trend={vo2MaxTrend.change30Days >= 0 ? 'up' : 'down'}
            trendValue={`${vo2MaxTrend.change30Days > 0 ? '+' : ''}${vo2MaxTrend.change30Days}`}
            sparklineData={vo2MaxSparkline}
            description="Aerobic Capacity"
          />
          <MetricCard
            title="Fitness Age"
            value={fitnessAge}
            unit="years"
            description="Estimated biological age"
          />
          <MetricCard
            title="Training Status"
            value={trainingLoad.status.replace('-', ' ')}
            description="Current adaptation state"
          />
          <MetricCard
            title="Training Load"
            value={today.trainingLoad}
            sparklineData={loadSparkline}
            description="Daily training stress"
          />
          <MetricCard
            title="Recovery Time"
            value={recoveryTimeHours}
            unit="hours"
            description="Estimated time to full recovery"
          />
          <MetricCard
            title="Weekly Load"
            value={Math.round(weeklyLoad)}
            description="Last 7 days total"
          />
          <MetricCard
            title="Monthly Load"
            value={Math.round(monthlyLoad)}
            description="Last 30 days total"
          />
        </div>
      </section>
    </div>
  );
};

const TodayStat: React.FC<{ label: string; value: string | number; unit?: string; color?: string }> = ({ label, value, unit, color }) => (
  <div className="p-2 rounded border border-zinc-800 bg-zinc-900/30 flex flex-col">
    <span className="text-[9px] font-mono text-zinc-500 uppercase truncate">{label}</span>
    <div className="flex items-baseline gap-0.5">
      <span className={`text-xs font-bold truncate ${color || 'text-zinc-200'}`}>{value}</span>
      {unit && <span className="text-[8px] text-zinc-600 font-mono">{unit}</span>}
    </div>
  </div>
);

function getStatusColor(status: string) {
  switch (status) {
    case 'optimal':
    case 'improving':
      return 'text-emerald-500';
    case 'overreaching':
    case 'declining':
      return 'text-amber-500';
    case 'high-injury-risk':
      return 'text-rose-500';
    case 'underreaching':
      return 'text-blue-500';
    case 'stable':
      return 'text-zinc-400';
    default:
      return 'text-zinc-200';
  }
}
