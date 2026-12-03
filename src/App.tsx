import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { NotFoundPage } from "./components/PageUI";
import { OverviewPage } from "./pages/OverviewPage";

// Every page but the overview loads when first opened, so a phone downloads less before
// the first screen appears; the rest are fetched quietly once the app is idle.
const loaders = {
  activities: () => import("./pages/ActivitiesPage").then((m) => ({ default: m.ActivitiesPage })),
  activity: () => import("./pages/ActivityPage").then((m) => ({ default: m.ActivityPage })),
  calendar: () => import("./pages/CalendarPage").then((m) => ({ default: m.CalendarPage })),
  coach: () => import("./pages/CoachPage").then((m) => ({ default: m.CoachPage })),
  marathon: () => import("./pages/MarathonPage").then((m) => ({ default: m.MarathonPage })),
  performance: () => import("./pages/PerformanceLabPage").then((m) => ({ default: m.PerformanceLabPage })),
  recovery: () => import("./pages/RecoveryPage").then((m) => ({ default: m.RecoveryPage })),
  settings: () => import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })),
  strength: () => import("./pages/StrengthPage").then((m) => ({ default: m.StrengthPage })),
};
const ActivitiesPage = lazy(loaders.activities);
const ActivityPage = lazy(loaders.activity);
const CalendarPage = lazy(loaders.calendar);
const CoachPage = lazy(loaders.coach);
const MarathonPage = lazy(loaders.marathon);
const PerformanceLabPage = lazy(loaders.performance);
const RecoveryPage = lazy(loaders.recovery);
const SettingsPage = lazy(loaders.settings);
const StrengthPage = lazy(loaders.strength);

function Page({ children }: { children: ReactNode }) {
  return <Suspense fallback={<div className="page" aria-busy="true"><p className="muted">Loading…</p></div>}>{children}</Suspense>;
}

// Earlier Summit URLs that now live in one of the consolidated views.
const MOVED: Record<string, string> = {
  lab: "/performance", running: "/performance", training: "/performance", analytics: "/performance",
  improve: "/", dashboard: "/", habits: "/", reports: "/",
  calendar: "/plan", sleep: "/recovery", health: "/recovery",
};

export function App() {
  useEffect(() => {
    // Warm the other pages after the first screen, so later navigation is instant.
    const prefetch = () => Object.values(loaders).forEach((load) => void load().catch(() => undefined));
    const idle = window.requestIdleCallback ? window.requestIdleCallback(prefetch, { timeout: 4000 }) : window.setTimeout(prefetch, 2500);
    return () => (window.cancelIdleCallback ? window.cancelIdleCallback(idle) : window.clearTimeout(idle));
  }, []);
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Layout />}>
          <Route index element={<OverviewPage />} />
          <Route path="activities" element={<Page><ActivitiesPage /></Page>} />
          <Route path="activities/:id" element={<Page><ActivityPage /></Page>} />
          <Route path="performance" element={<Page><PerformanceLabPage /></Page>} />
          <Route path="recovery" element={<Page><RecoveryPage /></Page>} />
          <Route path="marathon" element={<Page><MarathonPage /></Page>} />
          <Route path="plan" element={<Page><CalendarPage /></Page>} />
          <Route path="strength" element={<Page><StrengthPage /></Page>} />
          <Route path="coach" element={<Page><CoachPage /></Page>} />
          <Route path="settings" element={<Page><SettingsPage /></Page>} />
          {Object.entries(MOVED).map(([from, to]) => <Route key={from} path={from} element={<Navigate to={to} replace />} />)}
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
export default App;
