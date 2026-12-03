import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { refreshData } from "../data";
import { getStatus, syncGarmin } from "../data/api";
import { API_VERSION, type SummitStatus } from "../data/types";
import { useSummitData } from "../data/useSummitData";
import { AppearanceContext, type Theme } from "../design/theme";
import { Icon, type IconName } from "./Icon";

const NAV: { path: string; name: string; hint: string; icon: IconName; tab: boolean }[] = [
  { path: "/", name: "Overview", hint: "Where you are, what next", icon: "home", tab: true },
  { path: "/marathon", name: "Programme", hint: "Goal race, assessment, programme and progression", icon: "peak", tab: true },
  { path: "/plan", name: "Plan", hint: "Calendar with the coach's sessions", icon: "calendar", tab: true },
  { path: "/activities", name: "Activities", hint: "Every run, post-processed", icon: "list", tab: false },
  { path: "/performance", name: "Performance", hint: "Fitness model, paces, mechanics, load", icon: "chart", tab: true },
  { path: "/recovery", name: "Recovery", hint: "Readiness, HRV, sleep", icon: "heart", tab: true },
  { path: "/strength", name: "Strength", hint: "Hevy workouts", icon: "dumbbell", tab: false },
  { path: "/coach", name: "Coach", hint: "Ask about your data", icon: "spark", tab: false },
  { path: "/settings", name: "Settings", hint: "Connections and sources", icon: "gear", tab: false },
];

const ago = (iso: string | null) => {
  if (!iso) return "never";
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h ago` : new Date(iso).toLocaleDateString();
};

/** Polls the server for sync state; reloads the data when a sync brought something new. */
function useServerStatus() {
  const [status, setStatus] = useState<SummitStatus | null>(null);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let previous = "";
    const poll = async () => {
      try {
        const next = await getStatus();
        if (cancelled) return;
        setStatus(next);
        setOffline(false);
        const stamp = `${next.garmin.lastSuccess}|${next.counts.activities}|${next.counts.activitiesWithDetail}|${next.counts.days}`;
        if (previous && previous !== stamp && next.garmin.state !== "syncing") refreshData();
        previous = stamp;
        timer = setTimeout(poll, next.garmin.state === "syncing" ? 2000 : 30000);
      } catch {
        if (!cancelled) {
          setOffline(true);
          timer = setTimeout(poll, 15000);
        }
      }
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);
  return { status, offline };
}

/** Compact sync chip in the top bar: one coloured dot, one line of text, a sync button. */
function SyncChip({ status, offline }: { status: SummitStatus | null; offline: boolean }) {
  const data = useSummitData();
  const [busy, setBusy] = useState(false);
  const g = status?.garmin;
  let tone = "", text: string;
  if (data.source === "demo") { tone = "is-warn"; text = "Demo data"; }
  else if (offline) { tone = "is-bad"; text = "Server offline"; }
  else if (!g) text = "Connecting…";
  else if (g.state === "syncing") { tone = "is-warn"; text = `Syncing${g.progress ? ` ${g.progress.phase} ${g.progress.done}/${g.progress.total}` : ""}`; }
  else if (g.state === "idle") text = `Garmin synced ${ago(g.lastSuccess)}`;
  else if (g.state === "not_configured") { tone = "is-warn"; text = "Garmin not configured"; }
  else { tone = "is-bad"; text = `Garmin: ${g.message ?? "error"}`; }
  const canSync = data.source === "personal" && g?.configured && g.state !== "syncing";
  return (
    <>
      <Link to="/settings" className={`chip-status ${tone}`} title={text} role="status">
        <span className="pulse" />
        <span className="label">{text.length > 46 ? `${text.slice(0, 44)}…` : text}</span>
      </Link>
      {data.source === "personal" && (
        <button className={`round ${busy || g?.state === "syncing" ? "spin" : ""}`} aria-label="Sync Garmin now" title="Sync Garmin now" disabled={!canSync || busy}
          onClick={() => { setBusy(true); void syncGarmin("recent").catch(() => {}).finally(() => setBusy(false)); }}>
          <Icon name="sync" />
        </button>
      )}
    </>
  );
}

/** Problems that stop the analysis from showing, with what to do about them. */
function Banners({ status, offline }: { status: SummitStatus | null; offline: boolean }) {
  const data = useSummitData();
  const out: ReactNode[] = [];
  if (data.source === "personal" && offline)
    out.push(<div key="off" className="banner banner-bad" role="alert"><b>The Summit server is not running.</b> Start it with <code>npm run dev</code> in the project folder.</div>);
  else if (data.source === "personal" && status && (status.apiVersion ?? 0) < API_VERSION)
    out.push(<div key="ver" className="banner banner-bad" role="alert"><b>The server is running older code than this page.</b> Stop <code>npm run dev</code> (Ctrl+C) and start it again.</div>);
  else if (data.analysisError && !data.loading)
    out.push(<div key="an" className="banner banner-warn" role="alert"><b>Analysis unavailable.</b> {data.analysisError}</div>);
  const g = status?.garmin;
  if (data.source === "personal" && g && (g.state === "error" || g.state === "auth_error"))
    out.push(<div key="g" className="banner banner-warn" role="alert"><b>Garmin sync failed:</b> {g.message} <Link to="/settings">Details</Link></div>);
  return <>{out}</>;
}

export function Layout() {
  const location = useLocation();
  const [more, setMore] = useState(false);
  const [date, setDate] = useState("");
  const { status, offline } = useServerStatus();
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return localStorage.getItem("summit.theme.v2") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("summit.theme.v2", theme);
    } catch {
      /* Appearance still works without storage. */
    }
  }, [theme]);
  useEffect(() => {
    const page = NAV.find((n) => n.path !== "/" && location.pathname.startsWith(n.path)) ?? NAV[0];
    document.title = `${page.name} · Summit`;
    const id = setTimeout(() => setMore(false), 0);
    return () => clearTimeout(id);
  }, [location.pathname]);
  const inMore = NAV.some((n) => !n.tab && location.pathname.startsWith(n.path));
  return (
    <AppearanceContext.Provider value={{ theme, setTheme, date, setDate }}>
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <Link to="/" className="logo" aria-label="Summit home">
          <span className="logo-mark"><Icon name="peak" /></span>Summit
        </Link>
        <nav className="pillnav" aria-label="Main">
          {NAV.map((item) => <NavLink key={item.path} to={item.path} end={item.path === "/"} title={item.hint}>{item.name}</NavLink>)}
        </nav>
        <div className="top-actions">
          <SyncChip status={status} offline={offline} />
          <button className="round" aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"} title={theme === "dark" ? "Light theme" : "Dark theme"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            <Icon name={theme === "dark" ? "sun" : "moon"} />
          </button>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <Banners status={status} offline={offline} />
        <Outlet />
      </main>
      <nav className="tabbar" aria-label="Main (mobile)">
        {NAV.filter((n) => n.tab).map((item) => (
          <NavLink key={item.path} to={item.path} end={item.path === "/"}><Icon name={item.icon} />{item.name === "Performance" ? "Analytics" : item.name}</NavLink>
        ))}
        <button className={inMore ? "active" : ""} aria-expanded={more} onClick={() => setMore(!more)} style={inMore ? { color: "var(--text)" } : undefined}><Icon name="more" />More</button>
      </nav>
      {more && (
        <div className="more-sheet" role="menu">
          {NAV.filter((n) => !n.tab).map((item) => <NavLink key={item.path} to={item.path} role="menuitem">{item.name}</NavLink>)}
        </div>
      )}
    </AppearanceContext.Provider>
  );
}
