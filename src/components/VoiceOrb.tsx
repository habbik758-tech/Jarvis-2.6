import React from 'react';
import { Mic, Square, Volume2, Loader2, Radio, HeartHandshake } from 'lucide-react';
import { useAssistant } from '../context/AssistantContext';
import { HUMAN_EMOTIONS, getEmotionProfile } from '../data/emotionsData';

interface VoiceOrbProps {
  onTapQuickInput?: () => void;
}

export const VoiceOrb: React.FC<VoiceOrbProps> = ({ onTapQuickInput }) => {
  const {
    state,
    statusMessage,
    startVoiceListening,
    stopVoiceListening,
    isListening,
    isContinuousActive,
    liveTranscript,
    isSpeaking,
    stopSpeaking,
    settings,
    currentEmotionId,
    setEmotionMode,
    isClipRecording,
    micLoudnessLufs,
    startClipRecording,
    stopClipRecording,
  } = useAssistant();

  const emotionsActive = settings.emotionsEnabled !== false;
  const activeEmotion = getEmotionProfile(
    settings.emotionMode && settings.emotionMode !== 'auto'
      ? settings.emotionMode
      : currentEmotionId
  );

  const handleStageClick = () => {
    if (isContinuousActive || isListening) {
      stopSpeaking();
      stopVoiceListening();
    } else if (isSpeaking) {
      stopSpeaking();
    } else {
      startVoiceListening();
    }
  };

  return (
    <div className="stonic-surface rounded-3xl p-4 sm:p-5 flex flex-col items-center text-center select-none">
      {/* Companion Video Stage */}
      <div className="relative w-full max-w-[340px]">
        <button
          type="button"
          onClick={handleStageClick}
          aria-label={isContinuousActive || isListening ? 'Stop voice listening' : 'Start voice conversation'}
          className={`relative z-10 w-full aspect-video rounded-2xl overflow-hidden bg-[#09090b] transition-all duration-300 group ${
            isListening || isContinuousActive
              ? 'ring-2 ring-[#c85a32] dark:ring-[#e07148]'
              : isSpeaking
              ? `ring-2 ${emotionsActive ? activeEmotion.stageRingClass : 'ring-emerald-500'}`
              : state === 'processing'
              ? 'ring-2 ring-zinc-400 dark:ring-zinc-500'
              : 'ring-1 ring-[var(--stonic-border)] hover:ring-[#c85a32]/60 dark:hover:ring-[#e07148]/60'
          }`}
        >
          <video
            src="/assets/aistudio/VID-20261205-WA0001_73a6acf4.mp4"
            autoPlay
            loop
            muted
            playsInline
            preload="auto"
            className="w-full h-full object-cover pointer-events-none"
          />

          <span
            className={`absolute bottom-2.5 right-2.5 w-9 h-9 rounded-xl flex items-center justify-center backdrop-blur-md border transition ${
              isListening || isContinuousActive
                ? 'bg-[#c85a32] border-white/25 text-white'
                : isSpeaking
                ? 'bg-emerald-600 border-white/25 text-white'
                : state === 'processing'
                ? 'bg-zinc-900/80 border-white/20 text-zinc-100'
                : 'bg-zinc-900/75 border-white/20 text-zinc-100 group-hover:bg-[#c85a32]'
            }`}
          >
            {state === 'processing' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : isSpeaking ? (
              <Volume2 className="w-4 h-4" />
            ) : isListening || isContinuousActive ? (
              <Square className="w-3.5 h-3.5" />
            ) : (
              <Mic className="w-4 h-4" />
            )}
          </span>
        </button>
      </div>

      {/* Companion Name & Calm Status */}
      <div className="mt-4 space-y-1.5 w-full">
        <div className="flex items-center justify-center gap-2">
          <h2 className="text-xl font-editorial font-bold text-zinc-900 dark:text-zinc-50">
            J.A.R.V.I.S
          </h2>
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            · {settings.voiceName || 'Kore'}
          </span>
        </div>

        {(isContinuousActive || isListening || isSpeaking) && (
          <div className="flex items-center justify-center gap-1 h-7 pt-0.5" aria-hidden="true">
            <span className="w-1 bg-[#c85a32] dark:bg-[#e07148] rounded-full animate-wave-bar" style={{ animationDelay: '0ms' }} />
            <span className="w-1 bg-[#c85a32] dark:bg-[#e07148] rounded-full animate-wave-bar" style={{ animationDelay: '140ms' }} />
            <span className="w-1 bg-[#c85a32] dark:bg-[#e07148] rounded-full animate-wave-bar" style={{ animationDelay: '280ms' }} />
            <span className="w-1 bg-[#c85a32] dark:bg-[#e07148] rounded-full animate-wave-bar" style={{ animationDelay: '420ms' }} />
            <span className="w-1 bg-[#c85a32] dark:bg-[#e07148] rounded-full animate-wave-bar" style={{ animationDelay: '210ms' }} />
          </div>
        )}

        {liveTranscript ? (
          <p className="text-xs italic text-[#c85a32] dark:text-[#e07148] px-3 line-clamp-2">
            "{liveTranscript}"
          </p>
        ) : (
          <p className="text-xs text-zinc-600 dark:text-zinc-400 px-2">
            {statusMessage}
          </p>
        )}

        {emotionsActive && (
          <div className="pt-1 flex items-center justify-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-400">
            <HeartHandshake className="w-3.5 h-3.5 text-[#c85a32] dark:text-[#e07148] shrink-0" />
            <span>
              Feeling: <strong className="text-zinc-800 dark:text-zinc-200">{activeEmotion.label}</strong> ({activeEmotion.labelHi})
            </span>
            <select
              aria-label="Emotion Mode"
              value={settings.emotionMode || 'auto'}
              onChange={(e) => setEmotionMode(e.target.value)}
              className="px-2 py-1 rounded-lg bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-[11px] text-zinc-800 dark:text-zinc-200 outline-none"
            >
              <option value="auto">Auto · Autonomous (All 24)</option>
              {HUMAN_EMOTIONS.map((em) => (
                <option key={em.id} value={em.id}>
                  Pin: {em.label} · {em.labelHi}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Primary Voice Controls */}
      <div className="mt-4 w-full grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={handleStageClick}
          className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
            isContinuousActive || isListening
              ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900'
              : isSpeaking
              ? 'bg-emerald-600 text-white hover:bg-emerald-700'
              : 'bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] dark:hover:bg-[#ea825b] text-white'
          }`}
        >
          {isContinuousActive || isListening ? (
            <>
              <Square className="w-3.5 h-3.5" />
              <span>Stop Live</span>
            </>
          ) : isSpeaking ? (
            <>
              <Volume2 className="w-3.5 h-3.5" />
              <span>Stop Voice</span>
            </>
          ) : (
            <>
              <Mic className="w-3.5 h-3.5" />
              <span>Talk Live</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => void (isClipRecording ? stopClipRecording() : startClipRecording())}
          className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
            isClipRecording
              ? 'bg-emerald-600 text-white border-emerald-600'
              : 'bg-[#f3efe8] dark:bg-zinc-800/80 border-[var(--stonic-border)] text-zinc-800 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-zinc-800'
          }`}
          title="Record voice clip & transcribe via Gemini Ears"
        >
          <Radio className="w-3.5 h-3.5 shrink-0" />
          <span className={isClipRecording ? 'font-mono-tabular' : ''}>
            {isClipRecording
              ? micLoudnessLufs !== null
                ? `${micLoudnessLufs} LUFS`
                : 'Tap to Send'
              : 'Clip Mic'}
          </span>
        </button>
      </div>

      {onTapQuickInput && (
        <button
          type="button"
          onClick={onTapQuickInput}
          className="mt-2.5 min-h-[40px] w-full rounded-xl text-xs text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-[#f3efe8]/70 dark:hover:bg-zinc-800/50 transition"
        >
          Open focused voice window
        </button>
      )}
    </div>
  );
};
