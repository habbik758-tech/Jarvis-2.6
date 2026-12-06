/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { AssistantProvider, useAssistant } from './context/AssistantContext';
import { Header } from './components/Header';
import { BottomNav, DesktopSidebar, TabType } from './components/BottomNav';
import { HomeScreen } from './screens/HomeScreen';
import { HistoryScreen } from './screens/HistoryScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { FeaturesScreen } from './screens/FeaturesScreen';
import { VisualDrawerPanel } from './components/VisualDrawerPanel';
import { VoiceAssistantModal } from './components/modals/VoiceAssistantModal';
import { CameraModal } from './components/modals/CameraModal';
import { DeviceActionsModal } from './components/modals/DeviceActionsModal';
import { ResearchModal } from './components/modals/ResearchModal';
import { VisualHubModal } from './components/modals/VisualHubModal';
import { WorkDeskModal } from './components/modals/WorkDeskModal';

function MainApp() {
  const [currentTab, setCurrentTab] = useState<TabType>('home');
  const [showVoiceModal, setShowVoiceModal] = useState<boolean>(false);

  const {
    activeModal,
    closeModal,
    modalPayload,
    settings,
    isVisualDrawerOpen,
    visualDrawerBrief,
    closeVisualDrawer,
  } = useAssistant();

  return (
    <div
      className={`min-h-screen flex flex-col transition-colors duration-200 ${
        settings.darkMode
          ? 'dark bg-[#09090b] text-zinc-100'
          : 'bg-[#faf8f5] text-zinc-900'
      }`}
    >
      {/* Top Header */}
      <Header />

      {/* Responsive Desktop Rail + Main Workspace + Inline Visual Drawer */}
      <div className="flex-1 flex min-h-0">
        <DesktopSidebar currentTab={currentTab} onSelectTab={setCurrentTab} />

        <main className="flex-1 min-w-0 overflow-y-auto stonic-scroll pb-20 lg:pb-6">
          {currentTab === 'home' && (
            <HomeScreen onOpenVoiceModal={() => setShowVoiceModal(true)} />
          )}
          {currentTab === 'history' && (
            <HistoryScreen
              onOpenVoiceModal={() => setShowVoiceModal(true)}
              onSwitchToTalk={() => setCurrentTab('home')}
            />
          )}
          {currentTab === 'features' && (
            <FeaturesScreen onOpenVoiceModal={() => setShowVoiceModal(true)} />
          )}
          {currentTab === 'settings' && <SettingsScreen />}
        </main>

        {/* Desktop Inline Visual Drawer */}
        {isVisualDrawerOpen && (
          <aside
            aria-label="Visual Drawer"
            className="hidden lg:flex lg:w-[420px] xl:w-[460px] shrink-0 border-l border-[var(--stonic-border)] h-[calc(100vh-3.5rem)] sticky top-14"
          >
            <div className="w-full h-full">
              <VisualDrawerPanel
                initialBrief={visualDrawerBrief}
                onClose={closeVisualDrawer}
              />
            </div>
          </aside>
        )}
      </div>

      {/* Mobile Slide-Over Visual Drawer */}
      {isVisualDrawerOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-zinc-950/70 backdrop-blur-xs flex justify-end">
          <div className="w-full max-w-md h-full shadow-2xl border-l border-[var(--stonic-border)]">
            <VisualDrawerPanel
              initialBrief={visualDrawerBrief}
              onClose={closeVisualDrawer}
            />
          </div>
        </div>
      )}

      {/* Mobile Bottom Navigation Bar */}
      <BottomNav currentTab={currentTab} onSelectTab={setCurrentTab} />

      {/* Active Voice Interaction Modal */}
      {showVoiceModal && (
        <VoiceAssistantModal onClose={() => setShowVoiceModal(false)} />
      )}

      {/* Camera & Vision Modal */}
      {activeModal === 'camera' && (
        <CameraModal
          onClose={closeModal}
          initialMode={modalPayload?.mode || 'photo'}
        />
      )}

      {/* Live Google Search, News & Deep Research Modal */}
      {activeModal === 'research' && (
        <ResearchModal
          onClose={closeModal}
          initialTab={modalPayload?.tab || 'search'}
          initialQuery={modalPayload?.query || ''}
          initialCategory={modalPayload?.category || 'India'}
        />
      )}

      {/* Visual Hub Modal Fallback */}
      {activeModal === 'visual-hub' && (
        <VisualHubModal
          onClose={closeModal}
          initialBrief={modalPayload?.brief || modalPayload?.prompt || ''}
        />
      )}

      {/* Task Desk Modal */}
      {activeModal === 'work-desk' && (
        <WorkDeskModal
          onClose={closeModal}
          initialTask={modalPayload?.text || modalPayload?.prompt || ''}
          initialDesk={modalPayload?.desk || 'jarvis_main'}
        />
      )}

      {/* Device Actions Modals (WhatsApp, Reminders, Memory Brain, Maps) */}
      {activeModal &&
        activeModal !== 'camera' &&
        activeModal !== 'research' &&
        activeModal !== 'visual-hub' &&
        activeModal !== 'work-desk' && (
          <DeviceActionsModal
            modalType={activeModal}
            payload={modalPayload}
            onClose={closeModal}
          />
        )}
    </div>
  );
}

export default function App() {
  return (
    <AssistantProvider>
      <MainApp />
    </AssistantProvider>
  );
}
