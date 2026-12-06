import React from 'react';
import { Moon, Sun, PanelRight, Sparkles } from 'lucide-react';
import { useAssistant } from '../context/AssistantContext';

export const Header: React.FC = () => {
  const {
    settings,
    updateSettings,
    isVisualDrawerOpen,
    openVisualDrawer,
    closeVisualDrawer,
  } = useAssistant();

  const getGreeting = () => {
    const hour = new Date().getHours();
    if (settings.language === 'English') {
      if (hour >= 4 && hour < 12) return 'Good morning';
      if (hour >= 12 && hour < 17) return 'Good afternoon';
      if (hour >= 17 && hour < 21) return 'Good evening';
      return 'Good night';
    }
    if (hour >= 4 && hour < 12) return 'Shubh prabhat';
    if (hour >= 12 && hour < 17) return 'Shubh dopahar';
    if (hour >= 17 && hour < 21) return 'Shubh sandhya';
    return 'Shubh ratri';
  };

  return (
    <header className="sticky top-0 z-30 h-14 px-4 lg:px-6 flex items-center justify-between border-b border-[var(--stonic-border)] bg-[#faf8f5]/95 dark:bg-[#09090b]/95 backdrop-blur-md transition-colors">
      <div className="flex items-center gap-3 min-w-0">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2.5">
            <h1 className="text-xl sm:text-2xl font-editorial font-bold tracking-tight text-zinc-900 dark:text-zinc-50 truncate">
              J.A.R.V.I.S
            </h1>
            <span className="hidden sm:inline text-xs text-zinc-500 dark:text-zinc-400 truncate">
              {getGreeting()}, {settings.nickname}
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {/* Visual Drawer Toggle */}
        <button
          type="button"
          onClick={() => (isVisualDrawerOpen ? closeVisualDrawer() : openVisualDrawer())}
          title={isVisualDrawerOpen ? 'Close Visual Drawer' : 'Open Visual Drawer'}
          aria-label="Toggle Visual Drawer"
          className={`min-w-[44px] min-h-[44px] px-3 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 transition ${
            isVisualDrawerOpen
              ? 'bg-[#c85a32] dark:bg-[#e07148] text-white border-transparent'
              : 'bg-white dark:bg-zinc-900 border-[var(--stonic-border)] text-zinc-700 dark:text-zinc-200 hover:bg-[#f3efe8] dark:hover:bg-zinc-800'
          }`}
        >
          <PanelRight className="w-4 h-4 shrink-0" />
          <span className="hidden md:inline">Visual</span>
        </button>

        {/* Dark / Light Theme Toggle */}
        <button
          type="button"
          onClick={() => updateSettings({ darkMode: !settings.darkMode })}
          title={settings.darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          aria-label="Toggle Theme"
          className="min-w-[44px] min-h-[44px] rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-zinc-700 dark:text-zinc-200 hover:bg-[#f3efe8] dark:hover:bg-zinc-800 transition flex items-center justify-center"
        >
          {settings.darkMode ? (
            <Sun className="w-4 h-4 text-amber-400" />
          ) : (
            <Moon className="w-4 h-4 text-[#c85a32]" />
          )}
        </button>
      </div>
    </header>
  );
};

export const CompanionTag: React.FC = () => {
  return (
    <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
      <Sparkles className="w-3.5 h-3.5 text-[#c85a32] dark:text-[#e07148]" />
      <span>J.A.R.V.I.S</span>
    </div>
  );
};
