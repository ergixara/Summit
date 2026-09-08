import React, { useEffect, useState, useMemo } from 'react';
import { DemoDataProvider } from '../data/DemoDataProvider';
import type { Activity } from '../data/types';
import { MetricCard } from '../components/MetricCard';
import { ActivityRow } from '../components/ActivityRow';
import { WeeklyDistanceChart } from '../components/WeeklyDistanceChart';

const dataProvider = new DemoDataProvider();

export const ActivitiesPage: React.FC = () => {
  const [activities, setActivities] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const data = await dataProvider.getActivities();
        setActivities(data);
      } catch (error) {
        console.error('Failed to fetch activities:', error);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, []);

  const stats = useMemo(() => {
    if (activities.length === 0) return null;

    const totalDistance = activities.reduce((acc, a) => acc + a.distanceKm, 0);
    const totalSeconds = activities.reduce((acc, a) => acc + a.durationSeconds, 0);
    const dates = activities.map(a => a.date).sort();
    
    const totalHours = Math.floor(totalSeconds / 3600);
    const totalMins = Math.floor((totalSeconds % 3600) / 60);

    return {
      count: activities.length,
      distance: totalDistance.toFixed(1),
      duration: `${totalHours}h ${totalMins}m`,
      range: `${dates[0]} to ${dates[dates.length - 1]}`
    };
  }, [activities]);

  const weeklyData = useMemo(() => {
    if (activities.length === 0) return [];

    // Get last 12 weeks
    const now = new Date();
    const weeks = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - (i * 7));
      // Get start of week (Monday)
      const day = d.getDay();
      const diff = d.getDate() - day + (day === 0 ? -6 : 1);
      const startOfWeek = new Date(d.setDate(diff));
      weeks.push({
        start: startOfWeek.toISOString().split('T')[0],
        distance: 0
      });
    }

    activities.forEach(a => {
      const activityDate = a.date;
      const weekIndex = weeks.findIndex((w, i) => {
        const nextWeekStart = weeks[i + 1]?.start || '9999-99-99';
        return activityDate >= w.start && activityDate < nextWeekStart;
      });
      if (weekIndex !== -1) {
        weeks[weekIndex].distance += a.distanceKm;
      }
    });

    return weeks.map(w => ({ week: w.start, distance: w.distance }));
  }, [activities]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64 text-zinc-500 font-mono text-xs">
        LOADING ACTIVITIES...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-end">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Activities</h1>
          <p className="text-xs text-zinc-400 mt-1 font-mono">WORKOUT & ACTIVITY LOGS</p>
        </div>
        {stats && (
          <div className="text-right">
            <div className="text-[10px] text-zinc-500 font-mono uppercase">Data Range</div>
            <div className="text-xs text-zinc-300 font-mono">{stats.range}</div>
          </div>
        )}
      </div>

      {activities.length === 0 ? (
        <div className="p-8 rounded border border-zinc-800 bg-zinc-900/50 flex items-center justify-center text-zinc-500 font-mono text-xs">
          NO ACTIVITIES FOUND
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <MetricCard title="Total Activities" value={stats?.count || 0} />
            <MetricCard title="Total Distance" value={stats?.distance || 0} unit="KM" />
            <MetricCard title="Total Time" value={stats?.duration || '0h 0m'} />
          </div>

          <WeeklyDistanceChart data={weeklyData} />

          <div className="rounded border border-zinc-800 bg-zinc-900/50 overflow-hidden">
            <div className="flex items-center gap-4 p-3 border-b border-zinc-800 bg-zinc-800/20 text-[10px] font-mono text-zinc-500 uppercase tracking-wider">
              <div className="w-4 flex-shrink-0" />
              <div className="w-20 flex-shrink-0">Date</div>
              <div className="w-24 flex-shrink-0">Type</div>
              <div className="flex-grow">Activity</div>
              <div className="w-20 text-right">Dist</div>
              <div className="w-20 text-right">Time</div>
              <div className="w-16 text-right">Pace</div>
              <div className="w-16 text-right">HR</div>
              <div className="w-8 text-center">Int</div>
            </div>
            <div className="divide-y divide-zinc-800">
              {activities.map(activity => (
                <ActivityRow key={activity.id} activity={activity} />
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
