import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Globe,
  Sparkles,
  Briefcase,
  Send,
  Volume2,
  ExternalLink,
  Maximize2,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { useAssistant } from '../context/AssistantContext';
import { VoiceOrb } from '../components/VoiceOrb';
import { EMOTION_MAP } from '../data/emotionsData';

interface HomeScreenProps {
  onOpenVoiceModal: () => void;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({ onOpenVoiceModal }) => {
  const {
    history,
    sendMessage,
    speakText,
    state,
    liveTranscript,
    isListening,
    openModal,
    openVisualDrawer,
    setLatestResearchResult,
    settings,
  } = useAssistant();

  const [composerText, setComposerText] = useState<string>('');
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const companionName = 'J.A.R.V.I.S';

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [history.length, liveTranscript, state]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = composerText.trim();
    if (!clean) return;
    setComposerText('');
    void sendMessage(clean);
  };

  const quickPrompts = [
    'Aaj ka mausam kaisa hai?',
    'India ki latest news batao',
    'Pomodoro timer Visual Drawer me kholo',
  ];

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-4 pb-4">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Column: Stonic Voice Stage + Quick Actions */}
        <div className="lg:col-span-5 space-y-3.5">
          <VoiceOrb onTapQuickInput={onOpenVoiceModal} />

          {/* Clean 2x2 Utility Grid (Minimum 44px touch targets) */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => openModal('research', { tab: 'search' })}
              className="stonic-surface min-h-[52px] px-3.5 py-2.5 rounded-2xl flex items-center gap-2.5 text-left hover:border-[#c85a32]/50 dark:hover:border-[#e07148]/50 transition"
            >
              <Globe className="w-4 h-4 text-[#c85a32] dark:text-[#e07148] shrink-0" />
              <div className="min-w-0">
                <span className="block text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  Live Search
                </span>
                <span className="block text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                  Web &amp; News
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => openModal('camera', { mode: 'photo' })}
              className="stonic-surface min-h-[52px] px-3.5 py-2.5 rounded-2xl flex items-center gap-2.5 text-left hover:border-[#c85a32]/50 dark:hover:border-[#e07148]/50 transition"
            >
              <Camera className="w-4 h-4 text-[#c85a32] dark:text-[#e07148] shrink-0" />
              <div className="min-w-0">
                <span className="block text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  Camera Vision
                </span>
                <span className="block text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                  See &amp; read
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => openVisualDrawer()}
              className="stonic-surface min-h-[52px] px-3.5 py-2.5 rounded-2xl flex items-center gap-2.5 text-left hover:border-[#c85a32]/50 dark:hover:border-[#e07148]/50 transition"
            >
              <Sparkles className="w-4 h-4 text-[#c85a32] dark:text-[#e07148] shrink-0" />
              <div className="min-w-0">
                <span className="block text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  Visual Drawer
                </span>
                <span className="block text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                  Cards &amp; tools
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => openModal('work-desk')}
              className="stonic-surface min-h-[52px] px-3.5 py-2.5 rounded-2xl flex items-center gap-2.5 text-left hover:border-[#c85a32]/50 dark:hover:border-[#e07148]/50 transition"
            >
              <Briefcase className="w-4 h-4 text-[#c85a32] dark:text-[#e07148] shrink-0" />
              <div className="min-w-0">
                <span className="block text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  Task Desk
                </span>
                <span className="block text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                  Run &amp; schedule
                </span>
              </div>
            </button>
          </div>
        </div>

        {/* Right Column: Live Stonic Conversation Stream + Composer */}
        <section
          aria-label="Live Conversation"
          className="lg:col-span-7 stonic-surface rounded-3xl flex flex-col overflow-hidden h-[500px] lg:h-[calc(100vh-6.5rem)]"
        >
          {/* Stream Header */}
          <div className="px-4 py-3 border-b border-[var(--stonic-border)] flex items-center justify-between">
            <div>
              <h3 className="font-editorial font-bold text-base text-zinc-900 dark:text-zinc-100">
                Conversation with {companionName}
              </h3>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Voice replies in {settings.language} · Grounded search &amp; tools
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenVoiceModal}
              title="Expand Voice Window"
              aria-label="Expand Voice Window"
              className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-zinc-500 dark:text-zinc-400 hover:bg-[#f3efe8] dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition"
            >
              <Maximize2 className="w-4 h-4" />
            </button>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3 stonic-scroll">
            {history.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-6 space-y-2">
                <p className="font-editorial text-lg font-semibold text-zinc-800 dark:text-zinc-200">
                  Start talking with {companionName}
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm">
                  Tap Talk Live, hold Clip Mic, or type a message below to begin.
                </p>
              </div>
            ) : (
              history.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-[#c85a32] dark:bg-[#e07148] text-white rounded-br-sm'
                        : 'bg-[#f3efe8] dark:bg-zinc-800/90 text-zinc-900 dark:text-zinc-100 border border-[var(--stonic-border)] rounded-bl-sm'
                    }`}
                  >
                    <p className="whitespace-pre-wrap text-[13px] sm:text-sm">{msg.content}</p>

                    {msg.groundingInfo?.sources && msg.groundingInfo.sources.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-[var(--stonic-border)] space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                          <span>Sources ({msg.groundingInfo.sources.length})</span>
                          <button
                            type="button"
                            onClick={() => {
                              setLatestResearchResult(msg.groundingInfo || null);
                              openModal('research', {
                                tab:
                                  msg.groundingInfo?.mode === 'deep_research'
                                    ? 'deep_research'
                                    : msg.groundingInfo?.mode === 'news'
                                    ? 'news'
                                    : 'search',
                              });
                            }}
                            className="text-[#c85a32] dark:text-[#e07148] font-medium hover:underline"
                          >
                            Open Full Report
                          </button>
                        </div>
                        <div className="space-y-1">
                          {msg.groundingInfo.sources.slice(0, 3).map((src, idx) => (
                            <a
                              key={idx}
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-zinc-900/70 border border-[var(--stonic-border)] text-xs text-zinc-800 dark:text-zinc-200 hover:border-[#c85a32] transition"
                            >
                              <span className="truncate">{src.title}</span>
                              <ExternalLink className="w-3 h-3 shrink-0 text-zinc-400" />
                            </a>
                          ))}
                        </div>
                      </div>
                    )}

                    {msg.toolsExecuted && msg.toolsExecuted.length > 0 && (
                      <div className="mt-2 pt-2 border-t border-[var(--stonic-border)] space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                        {msg.toolsExecuted.map((t, idx) => (
                          <div key={idx} className="truncate">
                            <span className="font-mono-tabular font-medium text-[#c85a32] dark:text-[#e07148]">
                              {t.name}
                            </span>
                            {t.result ? ` — ${t.result}` : ''}
                          </div>
                        ))}
                      </div>
                    )}

                    {msg.errorInfo && (
                      <div className="mt-2 pt-2 border-t border-amber-500/30 text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>{msg.errorInfo.message}</span>
                      </div>
                    )}
                  </div>

                  <div className="mt-1 px-1 flex items-center gap-3 text-[11px] text-zinc-500 dark:text-zinc-400">
                    <span>{msg.timestamp}</span>
                    {msg.role === 'assistant' && msg.emotion && EMOTION_MAP[msg.emotion] && (
                      <span>
                        · {EMOTION_MAP[msg.emotion].label}
                      </span>
                    )}
                    {msg.role === 'assistant' && (
                      <button
                        type="button"
                        onClick={() => speakText(msg.spokenText || msg.content, false, msg.emotion)}
                        className="inline-flex items-center gap-1 hover:text-[#c85a32] dark:hover:text-[#e07148] transition"
                      >
                        <Volume2 className="w-3.5 h-3.5" />
                        <span>Replay</span>
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}

            {isListening && liveTranscript && (
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl px-3.5 py-2 bg-[#f3efe8] dark:bg-zinc-800 border border-[#c85a32]/40 text-xs italic text-zinc-800 dark:text-zinc-200">
                  {liveTranscript}...
                </div>
              </div>
            )}

            {state === 'processing' && (
              <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 py-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#c85a32] dark:text-[#e07148]" />
                <span>{companionName} is thinking...</span>
              </div>
            )}

            <div ref={feedEndRef} />
          </div>

          {/* Starter Prompts when conversation just opened */}
          {history.length <= 1 && (
            <div className="px-4 py-2 border-t border-[var(--stonic-border)] flex gap-2 overflow-x-auto stonic-scroll">
              {quickPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void sendMessage(prompt)}
                  className="min-h-[36px] px-3 rounded-xl whitespace-nowrap bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs text-zinc-700 dark:text-zinc-200 hover:border-[#c85a32] transition"
                >
                  {prompt}
                </button>
              ))}
            </div>
          )}

          {/* Composer */}
          <form
            onSubmit={handleSubmit}
            className="p-3 border-t border-[var(--stonic-border)] bg-white dark:bg-zinc-900 flex items-center gap-2"
          >
            <input
              type="text"
              value={composerText}
              onChange={(e) => setComposerText(e.target.value)}
              placeholder={`Message ${companionName} in Hindi, Hinglish, or English...`}
              className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-transparent focus:border-[#c85a32] dark:focus:border-[#e07148] text-xs sm:text-sm text-zinc-900 dark:text-zinc-100 outline-none"
            />
            <button
              type="submit"
              disabled={!composerText.trim()}
              aria-label="Send message"
              className="min-w-[44px] min-h-[44px] px-3.5 rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] dark:hover:bg-[#ea825b] text-white disabled:opacity-40 flex items-center justify-center transition"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </section>
      </div>
    </div>
  );
};
