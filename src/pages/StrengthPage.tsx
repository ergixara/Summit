import React, { useState, useEffect } from 'react';
import type { Activity } from '../data/types';
import { useDataProvider } from '../data/DataProvider';
import { MetricCard } from '../components/MetricCard';
import { PeriodSelector } from '../components/PeriodSelector';
import { StrengthFrequencyChart } from '../components/StrengthFrequencyChart';
import { StrengthSessionList } from '../components/StrengthSessionList';
import { StrengthSessionDetails } from '../components/StrengthSessionDetails';

export const StrengthPage: React.FC = () => {
  const [period, setPeriod] = useState<'30D' | '90D' | '6M' | 'ALL'>('90D');
  const [activities, setActivities] = useState<Activity[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const dataProvider = useDataProvider();

  useEffect(() => {
    const fetchData = async () => {
      setIsLoading(true);
      try {
        const endDate = new Date().toISOString().split('T')[0];
        let startDate: string | undefined;

        switch (period) {
          case '30D':
            startDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
            break;
          case '6M':
            startDate = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
            break;
          case '1Y':
            startDate = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
            break;
          default:
            startDate = undefined;
        }

        const strengthActivities = await dataProvider.getActivities(startDate, endDate, 'strength');
        setActivities(strengthActivities);
      } catch (error) {
        console.error('Error fetching strength activities:', error);
      } finally {
        setIsLoading(false);
      }
    };

    fetchData();
  }, [period, dataProvider]);

  const calculateSummaryMetrics = () => {
    if (activities.length === 0) return null;

    const totalSessions = activities.length;
    const totalTimeSeconds = activities.reduce((sum, act) => sum + act.durationSeconds, 0);
    const avgDurationSeconds = totalTimeSeconds / totalSessions;
    const totalCalories = activities.reduce((sum, act) => sum + act.calories, 0);
    const avgCalories = totalCalories / totalSessions;

    // Calculate sessions per week
    const firstDate = new Date(Math.min(...activities.map(act => new Date(act.date).getTime())));
    const lastDate = new Date(Math.max(...activities.map(act => new Date(act.date).getTime())));
    const weeks = Math.ceil((lastDate.getTime() - firstDate.getTime()) / (7 * 24 * 60 * 60 * 1000)) || 1;
    const sessionsPerWeek = totalSessions / weeks;

    return {
      totalSessions,
      totalTimeSeconds,
      avgDurationSeconds,
      sessionsPerWeek,
      avgCalories,
    };
  };

  const summaryMetrics = calculateSummaryMetrics();

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Strength</h1>
          <p className="text-xs text-zinc-400 mt-1 font-mono">RESISTANCE TRAINING & VOLUME</p>
        </div>
        <div className="p-8 rounded border border-zinc-800 bg-zinc-900/50 flex items-center justify-center text-zinc-500 font-mono text-xs">
          Loading strength data...
        </div>
      </div>
    );
  }

  if (activities.length === 0) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Strength</h1>
          <p className="text-xs text-zinc-400 mt-1 font-mono">RESISTANCE TRAINING & VOLUME</p>
        </div>
        <div className="p-8 rounded border border-zinc-800 bg-zinc-900/50 flex items-center justify-center text-zinc-500 font-mono text-xs">
          No strength activities found for the selected period
        </div>
      </div>
    );
  }

  const [selectedActivity, setSelectedActivity] = useState<Activity | null>(null);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-zinc-100">Strength</h1>
        <p className="text-xs text-zinc-400 mt-1 font-mono">RESISTANCE TRAINING & VOLUME</p>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <MetricCard
          title="Total Sessions"
          value={summaryMetrics?.totalSessions || 0}
          unit=""
        />
        <MetricCard
          title="Total Time"
          value={summaryMetrics?.totalTimeSeconds ? Math.floor(summaryMetrics.totalTimeSeconds / 3600) : 0}
          unit="hrs"
        />
        <MetricCard
          title="Avg Duration"
          value={summaryMetrics?.avgDurationSeconds ? Math.floor(summaryMetrics.avgDurationSeconds / 60) : 0}
          unit="min"
        />
        <MetricCard
          title="Sessions/Week"
          value={summaryMetrics?.sessionsPerWeek ? summaryMetrics.sessionsPerWeek.toFixed(1) : 0}
          unit=""
        />
        <MetricCard
          title="Avg Calories"
          value={summaryMetrics?.avgCalories ? Math.round(summaryMetrics.avgCalories) : 0}
          unit="kcal"
        />
      </div>

      {/* Period Selector */}
      <PeriodSelector
        period={period}
        onPeriodChange={(newPeriod) => setPeriod(newPeriod as '30D' | '90D' | '6M' | 'ALL')}
        options={['30D', '90D', '6M', 'ALL']}
      />

      {/* Frequency Chart */}
      <div className="p-4 rounded-lg border border-zinc-800/80 bg-zinc-950/40 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-mono font-semibold text-emerald-400">
            Strength Sessions per Week
          </span>
        </div>
        <StrengthFrequencyChart activities={activities} />
      </div>

      {/* Session List */}
      <div className="p-4 rounded-lg border border-zinc-800/80 bg-zinc-950/40 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-mono font-semibold text-emerald-400">
            Recent Strength Sessions
          </span>
        </div>
        <StrengthSessionList
          activities={activities}
          onActivitySelect={setSelectedActivity}
        />
      </div>

      {/* Session Details Modal */}
      {selectedActivity && (
        <StrengthSessionDetails
          activity={selectedActivity}
          onClose={() => setSelectedActivity(null)}
        />
      )}
    </div>
  );
};
