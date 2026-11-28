import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { NotFoundPage } from "./components/PageUI";
import { ActivitiesPage } from "./pages/ActivitiesPage";
import { ActivityPage } from "./pages/ActivityPage";
import { CalendarPage } from "./pages/CalendarPage";
import { CoachPage } from "./pages/CoachPage";
import { MarathonPage } from "./pages/MarathonPage";
import { OverviewPage } from "./pages/OverviewPage";
import { PerformanceLabPage } from "./pages/PerformanceLabPage";
import { RecoveryPage } from "./pages/RecoveryPage";
import { SettingsPage } from "./pages/SettingsPage";
import { StrengthPage } from "./pages/StrengthPage";

// Earlier Summit URLs that now live in one of the consolidated views.
const MOVED: Record<string, string> = {
  lab: "/performance", running: "/performance", training: "/performance", analytics: "/performance",
  improve: "/", dashboard: "/", habits: "/", reports: "/",
  calendar: "/plan", sleep: "/recovery", health: "/recovery",
};

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Layout />}>
          <Route index element={<OverviewPage />} />
          <Route path="activities" element={<ActivitiesPage />} />
          <Route path="activities/:id" element={<ActivityPage />} />
          <Route path="performance" element={<PerformanceLabPage />} />
          <Route path="recovery" element={<RecoveryPage />} />
          <Route path="marathon" element={<MarathonPage />} />
          <Route path="plan" element={<CalendarPage />} />
          <Route path="strength" element={<StrengthPage />} />
          <Route path="coach" element={<CoachPage />} />
          <Route path="settings" element={<SettingsPage />} />
          {Object.entries(MOVED).map(([from, to]) => <Route key={from} path={from} element={<Navigate to={to} replace />} />)}
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
export default App;
