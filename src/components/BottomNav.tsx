import React from 'react';
import { MessageCircle, Briefcase, Compass, SlidersHorizontal, PanelRight } from 'lucide-react';
import { useAssistant } from '../context/AssistantContext';

export type TabType = 'home' | 'history' | 'settings' | 'features';

interface BottomNavProps {
  currentTab: TabType;
  onSelectTab: (tab: TabType) => void;
}

const NAV_ITEMS: ReadonlyArray<{
  id: TabType;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'Talk', subtitle: 'Voice & live stage', icon: MessageCircle },
  { id: 'history', label: 'Desk', subtitle: 'Tasks, soul & talks', icon: Briefcase },
  { id: 'features', label: 'Explore', subtitle: 'Search, vision & tools', icon: Compass },
  { id: 'settings', label: 'Settings', subtitle: 'Voice & intelligence', icon: SlidersHorizontal },
];

export const BottomNav: React.FC<BottomNavProps> = ({ currentTab, onSelectTab }) => {
  return (
    <nav
      aria-label="Primary Navigation"
      className="lg:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-[var(--stonic-border)] bg-[#faf8f5]/95 dark:bg-[#09090b]/95 backdrop-blur-md"
    >
      <div className="max-w-lg mx-auto px-2 py-1 flex items-center justify-around">
        {NAV_ITEMS.map((tab) => {
          const Icon = tab.icon;
          const isActive = currentTab === tab.id;

          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={`min-h-[46px] min-w-[64px] flex-1 flex flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1 transition ${
                isActive
                  ? 'text-[#c85a32] dark:text-[#e07148] font-semibold'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[11px] leading-none">{tab.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};

export const DesktopSidebar: React.FC<BottomNavProps> = ({ currentTab, onSelectTab }) => {
  const { settings, isVisualDrawerOpen, openVisualDrawer, closeVisualDrawer, jarvisStatus } =
    useAssistant();

  return (
    <aside
      aria-label="Workspace Navigation"
      className="hidden lg:flex lg:w-60 lg:shrink-0 lg:flex-col lg:justify-between border-r border-[var(--stonic-border)] bg-[#f3efe8]/60 dark:bg-zinc-950/60 p-4"
    >
      <div className="space-y-6">
        <div className="px-2 pt-1">
          <p className="text-[11px] font-medium uppercase tracking-widest text-zinc-500 dark:text-zinc-400">
            Stonic Workspace
          </p>
          <p className="mt-1 font-editorial text-lg font-bold text-zinc-900 dark:text-zinc-100">
            J.A.R.V.I.S
          </p>
        </div>

        <nav className="space-y-1">
          {NAV_ITEMS.map((tab) => {
            const Icon = tab.icon;
            const isActive = currentTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                className={`w-full min-h-[44px] px-3 py-2.5 rounded-xl flex items-center gap-3 text-left transition ${
                  isActive
                    ? 'bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:bg-white/60 dark:hover:bg-zinc-900/50 hover:text-zinc-900 dark:hover:text-zinc-100 border border-transparent'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-[#c85a32] dark:text-[#e07148]' : ''
                  }`}
                />
                <div className="min-w-0">
                  <span className="block text-sm font-semibold leading-tight">{tab.label}</span>
                  <span className="block text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                    {tab.subtitle}
                  </span>
                </div>
              </button>
            );
          })}
        </nav>

        <div className="pt-2 border-t border-[var(--stonic-border)]">
          <button
            type="button"
            onClick={() => (isVisualDrawerOpen ? closeVisualDrawer() : openVisualDrawer())}
            className={`w-full min-h-[44px] px-3 py-2.5 rounded-xl flex items-center justify-between text-left transition border ${
              isVisualDrawerOpen
                ? 'bg-[#c85a32] dark:bg-[#e07148] text-white border-transparent'
                : 'bg-white dark:bg-zinc-900 border-[var(--stonic-border)] text-zinc-800 dark:text-zinc-200 hover:bg-[#f3efe8] dark:hover:bg-zinc-800'
            }`}
          >
            <span className="flex items-center gap-2.5 text-sm font-medium">
              <PanelRight className="w-4 h-4" />
              <span>Visual Drawer</span>
            </span>
            <span className="text-[11px] opacity-80">
              {isVisualDrawerOpen ? 'Open' : 'Show'}
            </span>
          </button>
        </div>
      </div>

      {/* Concise Session Summary Footer (Zero telemetry or glowing dots) */}
      <div className="p-3 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-1 text-xs">
        <div className="flex items-center justify-between text-zinc-700 dark:text-zinc-300 font-medium">
          <span>Voice</span>
          <span className="font-mono-tabular text-[11px] text-zinc-500 dark:text-zinc-400">
            {settings.voiceName || 'Kore'}
          </span>
        </div>
        <div className="flex items-center justify-between text-zinc-700 dark:text-zinc-300 font-medium">
          <span>Language</span>
          <span className="font-mono-tabular text-[11px] text-zinc-500 dark:text-zinc-400">
            {settings.language}
          </span>
        </div>
        {jarvisStatus?.schedulesCount !== undefined && (
          <div className="flex items-center justify-between text-zinc-700 dark:text-zinc-300 font-medium">
            <span>Schedules</span>
            <span className="font-mono-tabular text-[11px] text-zinc-500 dark:text-zinc-400">
              {jarvisStatus.schedulesCount}
            </span>
          </div>
        )}
      </div>
    </aside>
  );
};
