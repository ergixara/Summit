import React from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { Layout } from './components/Layout';
import { DashboardPage } from './pages/DashboardPage';
import { ActivitiesPage } from './pages/ActivitiesPage';
import { TrainingPage } from './pages/TrainingPage';
import { RecoveryPage } from './pages/RecoveryPage';
import { SleepPage } from './pages/SleepPage';
import { HealthPage } from './pages/HealthPage';
import { RunningPage } from './pages/RunningPage';
import { StrengthPage } from './pages/StrengthPage';
import { HabitsPage } from './pages/HabitsPage';
import { CalendarPage } from './pages/CalendarPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { ReportsPage } from './pages/ReportsPage';
import { SettingsPage } from './pages/SettingsPage';

export const App: React.FC = () => {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Layout />}>
          <Route index element={<DashboardPage />} />
          <Route path="activities" element={<ActivitiesPage />} />
          <Route path="training" element={<TrainingPage />} />
          <Route path="recovery" element={<RecoveryPage />} />
          <Route path="sleep" element={<SleepPage />} />
          <Route path="health" element={<HealthPage />} />
          <Route path="running" element={<RunningPage />} />
          <Route path="strength" element={<StrengthPage />} />
          <Route path="habits" element={<HabitsPage />} />
          <Route path="calendar" element={<CalendarPage />} />
          <Route path="analytics" element={<AnalyticsPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
};

export default App;
