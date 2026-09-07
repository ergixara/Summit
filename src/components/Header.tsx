import React from 'react';

export const Header: React.FC = () => {
  return (
    <header className="h-14 border-b border-zinc-800 bg-zinc-950/80 backdrop-blur px-6 flex items-center justify-between sticky top-0 z-10">
      <div className="flex items-center gap-3">
        <span className="text-xs font-mono uppercase tracking-wider text-zinc-400">
          Aether Performance Analytics
        </span>
      </div>
      <div className="flex items-center gap-4 text-xs font-mono text-zinc-400">
        <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300">
          v0.1.0-alpha
        </span>
      </div>
    </header>
  );
};
