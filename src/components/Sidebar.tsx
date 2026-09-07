import React from 'react';
import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard,
  Activity,
  Zap,
  HeartPulse,
  Moon,
  Stethoscope,
  Footprints,
  Dumbbell,
  CheckSquare,
  Calendar,
  LineChart,
  FileText,
  Settings,
  Shield
} from 'lucide-react';

interface NavItem {
  name: string;
  path: string;
  icon: React.ElementType;
}

const navItems: NavItem[] = [
  { name: 'Dashboard', path: '/', icon: LayoutDashboard },
  { name: 'Activities', path: '/activities', icon: Activity },
  { name: 'Training', path: '/training', icon: Zap },
  { name: 'Recovery', path: '/recovery', icon: HeartPulse },
  { name: 'Sleep', path: '/sleep', icon: Moon },
  { name: 'Health', path: '/health', icon: Stethoscope },
  { name: 'Running', path: '/running', icon: Footprints },
  { name: 'Strength', path: '/strength', icon: Dumbbell },
  { name: 'Habits', path: '/habits', icon: CheckSquare },
  { name: 'Calendar', path: '/calendar', icon: Calendar },
  { name: 'Analytics', path: '/analytics', icon: LineChart },
  { name: 'Reports', path: '/reports', icon: FileText },
  { name: 'Settings', path: '/settings', icon: Settings },
];

export const Sidebar: React.FC = () => {
  return (
    <aside className="w-60 bg-zinc-900 border-r border-zinc-800 flex flex-col h-screen sticky top-0 select-none flex-shrink-0">
      {/* Brand Header */}
      <div className="h-14 px-4 flex items-center gap-2.5 border-b border-zinc-800">
        <div className="w-7 h-7 rounded bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
          <Shield className="w-4 h-4" />
        </div>
        <div className="flex flex-col">
          <span className="text-xs font-bold tracking-wider uppercase text-zinc-100 font-mono">
            AETHER
          </span>
          <span className="text-[10px] text-zinc-400 uppercase tracking-widest leading-none font-mono">
            Performance
          </span>
        </div>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-0.5">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.path}
              to={item.path}
              end={item.path === '/'}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2 rounded text-xs font-medium transition-colors ${
                  isActive
                    ? 'bg-zinc-800 text-cyan-400 border-l-2 border-cyan-400 font-semibold'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50'
                }`
              }
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{item.name}</span>
            </NavLink>
          );
        })}
      </nav>

      {/* Status Footer */}
      <div className="p-3 border-t border-zinc-800">
        <div className="flex items-center justify-between text-[11px] text-zinc-500 font-mono">
          <span>SYSTEM</span>
          <span className="flex items-center gap-1 text-emerald-400">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            READY
          </span>
        </div>
      </div>
    </aside>
  );
};
