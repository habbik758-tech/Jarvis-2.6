import React, { useState, useRef, useEffect } from 'react';
import {
  X,
  Mic,
  Send,
  Volume2,
  Sparkles,
  Globe,
  ExternalLink,
  BookOpen,
  Radio,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { useAssistant } from '../../context/AssistantContext';
import { EMOTION_MAP, getEmotionProfile } from '../../data/emotionsData';

interface VoiceAssistantModalProps {
  onClose: () => void;
}

export const VoiceAssistantModal: React.FC<VoiceAssistantModalProps> = ({ onClose }) => {
  const {
    history,
    sendMessage,
    startVoiceListening,
    stopVoiceListening,
    isListening,
    isContinuousActive,
    liveTranscript,
    isSpeaking,
    speakText,
    state,
    statusMessage,
    openModal,
    openVisualDrawer,
    setLatestResearchResult,
    isClipRecording,
    micLoudnessLufs,
    startClipRecording,
    stopClipRecording,
    settings,
    currentEmotionId,
  } = useAssistant();

  const [inputVal, setInputVal] = useState<string>('');
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const companionName = 'J.A.R.V.I.S';
  const activeEmotion = getEmotionProfile(
    settings.emotionMode && settings.emotionMode !== 'auto'
      ? settings.emotionMode
      : currentEmotionId
  );

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [history, liveTranscript, state]);

  const handleSend = () => {
    if (inputVal.trim()) {
      void sendMessage(inputVal.trim());
      setInputVal('');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      handleSend();
    }
  };

  const suggestions = [
    'Aaj ki badi news batao',
    'Odisha ki latest news batao',
    'Quantum AI par research karo',
    'Camera kholo',
    'Visual Drawer me Pomodoro timer banao',
    'Meri soul memories dikhao',
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-zinc-950/75 backdrop-blur-xs">
      <div className="bg-[#faf8f5] dark:bg-[#09090b] border border-[var(--stonic-border)] rounded-3xl max-w-xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--stonic-border)] flex items-center justify-between bg-white dark:bg-zinc-900">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-full overflow-hidden bg-[#09090b] border border-[var(--stonic-border)] shrink-0">
              <video
                src="/assets/aistudio/VID-20261205-WA0001_73a6acf4.mp4"
                autoPlay
                loop
                muted
                playsInline
                className="w-full h-full object-cover"
              />
            </div>
            <div className="min-w-0">
              <h3 className="font-editorial font-bold text-base text-zinc-900 dark:text-zinc-100 truncate">
                {companionName}
              </h3>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                {statusMessage}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                onClose();
                openVisualDrawer();
              }}
              className="min-h-[40px] px-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-zinc-800 dark:text-zinc-200 text-xs font-medium flex items-center gap-1.5 hover:border-[#c85a32] transition"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#c85a32] dark:text-[#e07148]" />
              <span>Visual</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                openModal('research');
              }}
              className="min-h-[40px] px-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-zinc-800 dark:text-zinc-200 text-xs font-medium flex items-center gap-1.5 hover:border-[#c85a32] transition"
            >
              <Globe className="w-3.5 h-3.5 text-[#c85a32] dark:text-[#e07148]" />
              <span>Search</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close voice window"
              className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center hover:bg-[#f3efe8] dark:hover:bg-zinc-800 text-zinc-500 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Live Video Stage */}
        <div
          className={`relative w-full h-36 bg-[#09090b] border-b border-[var(--stonic-border)] overflow-hidden shrink-0 transition-all ${
            isSpeaking
              ? `ring-2 ring-inset ${settings.emotionsEnabled !== false ? activeEmotion.stageRingClass : 'ring-emerald-500/70'}`
              : isListening || isContinuousActive
              ? 'ring-2 ring-inset ring-[#c85a32]/80 dark:ring-[#e07148]/80'
              : ''
          }`}
        >
          <video
            src="/assets/aistudio/VID-20261205-WA0001_73a6acf4.mp4"
            autoPlay
            loop
            muted
            playsInline
            preload="auto"
            className="w-full h-full object-contain"
          />
        </div>

        {/* Conversation Area */}
        <div className="flex-1 p-4 overflow-y-auto space-y-3 stonic-scroll">
          {history.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[90%] rounded-2xl px-4 py-2.5 text-xs sm:text-sm leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-[#c85a32] dark:bg-[#e07148] text-white rounded-br-sm'
                    : 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 border border-[var(--stonic-border)] rounded-bl-sm'
                }`}
              >
                <p className="whitespace-pre-wrap">{msg.content}</p>

                {msg.groundingInfo?.detailedExplanation &&
                  msg.groundingInfo.detailedExplanation !== msg.content && (
                    <div className="mt-2 p-2.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap max-h-40 overflow-y-auto stonic-scroll">
                      {msg.groundingInfo.detailedExplanation}
                    </div>
                  )}

                {msg.groundingInfo?.sources && msg.groundingInfo.sources.length > 0 && (
                  <div className="mt-2.5 pt-2 border-t border-[var(--stonic-border)] space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                      <span>Sources ({msg.groundingInfo.sources.length})</span>
                      <button
                        type="button"
                        onClick={() => {
                          setLatestResearchResult(msg.groundingInfo || null);
                          onClose();
                          const targetTab =
                            msg.groundingInfo?.mode === 'deep_research'
                              ? 'deep_research'
                              : msg.groundingInfo?.mode === 'news'
                              ? 'news'
                              : 'search';
                          openModal('research', { tab: targetTab });
                        }}
                        className="text-[#c85a32] dark:text-[#e07148] hover:underline flex items-center gap-1 font-medium"
                      >
                        <BookOpen className="w-3 h-3" />
                        <span>Full View</span>
                      </button>
                    </div>
                    <div className="space-y-1">
                      {msg.groundingInfo.sources.slice(0, 3).map((src, sIdx) => (
                        <a
                          key={sIdx}
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center justify-between gap-2 p-2 rounded-xl bg-[#f3efe8]/70 dark:bg-zinc-800/70 border border-[var(--stonic-border)] text-xs hover:border-[#c85a32] transition"
                        >
                          <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">
                            {src.title}
                          </span>
                          <ExternalLink className="w-3 h-3 shrink-0 text-zinc-400" />
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {msg.toolsExecuted && msg.toolsExecuted.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-[var(--stonic-border)] space-y-1 text-[11px] text-zinc-500 dark:text-zinc-400">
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
                  <div className="mt-2 pt-2 border-t border-amber-500/30 text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{msg.errorInfo.message}</span>
                  </div>
                )}
              </div>

              {msg.role === 'assistant' && (
                <div className="mt-1 flex items-center gap-2.5 px-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {msg.emotion && EMOTION_MAP[msg.emotion] && (
                    <span>{EMOTION_MAP[msg.emotion].label} · {EMOTION_MAP[msg.emotion].labelHi}</span>
                  )}
                  <button
                    type="button"
                    onClick={() => speakText(msg.spokenText || msg.content, false, msg.emotion)}
                    className="hover:text-[#c85a32] dark:hover:text-[#e07148] flex items-center gap-1 transition"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>Replay</span>
                  </button>
                </div>
              )}
            </div>
          ))}

          {isListening && liveTranscript && (
            <div className="flex justify-end">
              <div className="max-w-[85%] rounded-2xl px-4 py-2 bg-[#f3efe8] dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border border-[#c85a32]/40 text-xs italic">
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

          <div ref={messagesEndRef} />
        </div>

        {/* Quick Suggestions */}
        <div className="px-3 py-2 border-t border-[var(--stonic-border)] bg-white dark:bg-zinc-900 flex gap-1.5 overflow-x-auto stonic-scroll text-xs">
          {suggestions.map((s, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => void sendMessage(s)}
              className="min-h-[36px] px-3 rounded-xl whitespace-nowrap bg-[#f3efe8] dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 border border-[var(--stonic-border)] hover:border-[#c85a32] transition"
            >
              {s}
            </button>
          ))}
        </div>

        {/* Input Bar */}
        <div className="p-3 bg-white dark:bg-zinc-900 border-t border-[var(--stonic-border)] flex items-center gap-2">
          <button
            type="button"
            onClick={isContinuousActive || isListening ? stopVoiceListening : startVoiceListening}
            aria-label={isContinuousActive || isListening ? 'Stop listening' : 'Start listening'}
            className={`min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition ${
              isContinuousActive || isListening
                ? 'bg-rose-600 text-white'
                : 'bg-[#f3efe8] dark:bg-zinc-800 text-[#c85a32] dark:text-[#e07148] border border-[var(--stonic-border)]'
            }`}
          >
            <Mic className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => void (isClipRecording ? stopClipRecording() : startClipRecording())}
            className={`min-h-[44px] px-3 rounded-xl border transition flex items-center gap-1.5 text-xs font-mono-tabular ${
              isClipRecording
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-[#f3efe8] dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 border-[var(--stonic-border)]'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            <span>
              {isClipRecording
                ? micLoudnessLufs !== null
                  ? `${micLoudnessLufs} LUFS`
                  : 'REC'
                : 'Clip'}
            </span>
          </button>

          <input
            type="text"
            value={inputVal}
            onChange={(e) => setInputVal(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={`Message ${companionName}...`}
            className="flex-1 min-w-0 min-h-[44px] px-3.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-transparent focus:border-[#c85a32] text-xs sm:text-sm text-zinc-900 dark:text-zinc-100 outline-none"
          />

          <button
            type="button"
            onClick={handleSend}
            disabled={!inputVal.trim()}
            aria-label="Send"
            className="min-w-[44px] min-h-[44px] rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] text-white disabled:opacity-40 flex items-center justify-center transition"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
