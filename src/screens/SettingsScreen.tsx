import React, { useState, useEffect } from 'react';
import {
  User,
  Globe,
  Check,
  ChevronDown,
  ChevronUp,
  Cpu,
  Volume2,
  Plus,
  Trash2,
  Sparkles,
  Download,
  Loader2,
  AlertCircle,
  Layers,
  ShieldCheck,
  Mic,
  Radio,
  Brain,
  Briefcase,
  Clock,
  Search,
  Camera,
  MessageSquare,
  ChevronRight,
  Zap,
  Network,
  Save,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  HeartHandshake,
} from 'lucide-react';
import { DEFAULT_PROVIDER_INTELLIGENCE, useAssistant } from '../context/AssistantContext';
import { speechEngine, GeneratedTtsMetadata, TtsErrorInfo } from '../utils/speech';
import { GEMINI_PREBUILT_VOICES, type GeminiPrebuiltVoice } from '../data/voicesData';
import { HUMAN_EMOTIONS, getEmotionProfile, type EmotionFamily } from '../data/emotionsData';
import type {
  AiProviderId,
  AiVoiceProfile,
  ApiIntelligenceSettings,
  ProviderConnectionStatus,
  ProviderTestResult,
} from '../types';

const PROVIDER_META: ReadonlyArray<{
  id: AiProviderId;
  order: number;
  name: string;
  defaultBaseUrl: string;
}> = [
  {
    id: 'gemini',
    order: 1,
    name: 'Gemini API',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
  },
  {
    id: 'openrouter',
    order: 2,
    name: 'OpenRouter API',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
  },
  {
    id: 'groq',
    order: 3,
    name: 'Groq API',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
  },
];

export const SettingsScreen: React.FC = () => {
  const {
    settings,
    updateSettings,
    allVoices,
    selectAiVoice,
    addCustomVoice,
    deleteCustomVoice,
    speakText,
    isSpeaking,
    stopSpeaking,
    jarvisStatus,
    refreshJarvisStatus,
    saveProviderIntelligence,
    testProviderConnection,
    openModal,
    openVisualDrawer,
    currentEmotionId,
    setEmotionMode,
  } = useAssistant();

  const [providerDraft, setProviderDraft] = useState<ApiIntelligenceSettings>(
    () => settings.providerIntelligence || DEFAULT_PROVIDER_INTELLIGENCE
  );
  const [providerDirty, setProviderDirty] = useState<boolean>(false);
  const [savingProviders, setSavingProviders] = useState<boolean>(false);
  const [providerSaveNotice, setProviderSaveNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [providerTests, setProviderTests] = useState<Partial<Record<AiProviderId, ProviderTestResult>>>({});
  const [hasAutoTestedOnOpen, setHasAutoTestedOnOpen] = useState<boolean>(false);

  const [openSection, setOpenSection] = useState<string>('profile');

  const [tempNickname, setTempNickname] = useState<string>(settings.nickname);
  const [nicknameSaved, setNicknameSaved] = useState<boolean>(false);

  const [showAddVoice, setShowAddVoice] = useState<boolean>(false);
  const [newVoiceName, setNewVoiceName] = useState<string>('');
  const [newBaseVoice, setNewBaseVoice] = useState<GeminiPrebuiltVoice>('Aoede');
  const [newVoiceGender, setNewVoiceGender] = useState<'female' | 'male'>('female');
  const [newVoiceTone, setNewVoiceTone] = useState<string>('');
  const [voiceSavedBanner, setVoiceSavedBanner] = useState<boolean>(false);

  const companionName = 'J.A.R.V.I.S';

  const [customTtsText, setCustomTtsText] = useState<string>(
    `Namaste ${settings.nickname}! Main ${companionName} hoon... aapka personal AI assistant. Bataiye, aaj hum kis cheez par kaam karein?`
  );
  const [isGeneratingTts, setIsGeneratingTts] = useState<boolean>(false);
  const [lastTtsMeta, setLastTtsMeta] = useState<GeneratedTtsMetadata | null>(() =>
    speechEngine.getLastGeneratedAudio()
  );
  const [ttsError, setTtsError] = useState<TtsErrorInfo | null>(() =>
    speechEngine.getLastTtsError()
  );

  useEffect(() => {
    const unsubAudio = speechEngine.subscribeAudioUpdates((meta) => {
      setLastTtsMeta(meta);
    });
    const unsubErr = speechEngine.subscribeTtsErrors((err) => {
      setTtsError(err);
    });
    return () => {
      unsubAudio();
      unsubErr();
    };
  }, []);

  useEffect(() => {
    if (!providerDirty && settings.providerIntelligence) {
      setProviderDraft(settings.providerIntelligence);
    }
  }, [settings.providerIntelligence, providerDirty]);

  const handleRunProviderTest = async (providerId: AiProviderId, baseUrlOverride?: string) => {
    const targetUrl = baseUrlOverride ?? providerDraft.providers[providerId].baseUrl;
    const result = await testProviderConnection(providerId, targetUrl);
    setProviderTests((prev) => ({ ...prev, [providerId]: result }));
    return result;
  };

  useEffect(() => {
    if (openSection !== 'api' || hasAutoTestedOnOpen) return;
    setHasAutoTestedOnOpen(true);
    void refreshJarvisStatus().then((latestStatus) => {
      const keys = latestStatus?.providerKeys || jarvisStatus?.providerKeys;
      PROVIDER_META.forEach((meta) => {
        if (keys?.[meta.id]) {
          void handleRunProviderTest(meta.id, providerDraft.providers[meta.id].baseUrl);
        }
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSection, hasAutoTestedOnOpen]);

  const handleDraftActiveProvider = (providerId: AiProviderId) => {
    setProviderDraft((prev) => ({ ...prev, activeProvider: providerId }));
    setProviderDirty(true);
    setProviderSaveNotice(null);
  };

  const handleSaveProviderSettings = async () => {
    setSavingProviders(true);
    setProviderSaveNotice(null);
    try {
      const res = await saveProviderIntelligence(providerDraft);
      if (!res.ok) {
        setProviderSaveNotice({
          type: 'error',
          text: res.error || 'Failed to save API Intelligence configuration.',
        });
        return;
      }
      if (res.providerIntelligence) {
        setProviderDraft(res.providerIntelligence);
      }
      setProviderDirty(false);

      const latestStatus = await refreshJarvisStatus();
      const results = await Promise.all(
        PROVIDER_META.map((meta) =>
          handleRunProviderTest(meta.id, providerDraft.providers[meta.id].baseUrl)
        )
      );

      const configuredCount = results.filter((r) => r.status === 'connected').length;
      const failedProviders = results.filter((r) => r.status === 'failed');

      if (failedProviders.length > 0) {
        setProviderSaveNotice({
          type: 'error',
          text: `Settings saved, but ${failedProviders.map((f) => f.provider).join(', ')} failed verification: ${failedProviders[0].message}`,
        });
      } else if (configuredCount === 0 && !latestStatus?.hasGeminiKey) {
        setProviderSaveNotice({
          type: 'error',
          text: 'Configuration saved, but no server API providers are configured yet.',
        });
      } else {
        const summary = results
          .map((r) => {
            const label = PROVIDER_META.find((m) => m.id === r.provider)?.name || r.provider;
            return `${label}: ${r.status === 'connected' ? 'Configured & Connected' : 'Not Set'}`;
          })
          .join(' · ');
        setProviderSaveNotice({
          type: 'success',
          text: `Saved and synced (${summary}).`,
        });
      }
    } finally {
      setSavingProviders(false);
    }
  };

  const resolveProviderStatus = (providerId: AiProviderId): ProviderConnectionStatus => {
    const tested = providerTests[providerId];
    if (tested) return tested.status;
    const keys = jarvisStatus?.providerKeys;
    const isSecretPresent =
      providerId === 'gemini'
        ? Boolean(keys?.gemini ?? jarvisStatus?.hasGeminiKey)
        : Boolean(keys?.[providerId]);
    return isSecretPresent ? 'connected' : 'not_configured';
  };

  const handleTestVoice = async (
    sampleText: string,
    langOverride?: 'Hinglish' | 'Hindi' | 'English',
    voiceOverride?: { voiceName?: string; voiceStyle?: string; voiceGender?: 'female' | 'male'; emotion?: string }
  ) => {
    setCustomTtsText(sampleText);
    setIsGeneratingTts(true);
    try {
      await speechEngine.speak(sampleText, {
        rate: settings.ttsSpeed,
        pitch: settings.ttsPitch,
        language: langOverride || settings.language,
        voiceName: voiceOverride?.voiceName || settings.voiceName || 'Kore',
        voiceStyle: voiceOverride?.voiceStyle ?? settings.voiceStylePrompt ?? '',
        voiceGender: voiceOverride?.voiceGender || settings.voiceGender || 'female',
        emotion:
          voiceOverride?.emotion ||
          (settings.emotionsEnabled === false
            ? 'calm'
            : settings.emotionMode && settings.emotionMode !== 'auto'
            ? settings.emotionMode
            : currentEmotionId),
        onStart: () => setIsGeneratingTts(false),
        onEnd: () => setIsGeneratingTts(false),
        onError: () => setIsGeneratingTts(false),
      });
    } finally {
      setIsGeneratingTts(false);
    }
  };

  const handlePreviewVoiceProfile = async (voice: AiVoiceProfile) => {
    selectAiVoice(voice);
    const sample =
      voice.gender === 'male'
        ? `Namaste ${settings.nickname}, main ${voice.name} hoon. Aapka AI companion taiyar hai.`
        : `Namaste ${settings.nickname}, main ${voice.name} hoon. Aapki companion taiyar hai.`;
    await handleTestVoice(sample, settings.language, {
      voiceName: voice.baseVoice,
      voiceStyle: voice.tone,
      voiceGender: voice.gender,
    });
  };

  const handleCreateCustomVoice = () => {
    if (!newVoiceName.trim()) return;
    const created = addCustomVoice({
      name: newVoiceName.trim(),
      baseVoice: newBaseVoice,
      gender: newVoiceGender,
      tone:
        newVoiceTone.trim() ||
        `Natural, warm ${newVoiceGender} AI conversational voice with clear pronunciation`,
      description: newVoiceTone.trim() || `Custom ${newBaseVoice} (${newVoiceGender}) voice`,
    });
    setNewVoiceName('');
    setNewVoiceTone('');
    setShowAddVoice(false);
    setVoiceSavedBanner(true);
    setTimeout(() => setVoiceSavedBanner(false), 2500);
    void handlePreviewVoiceProfile(created);
  };

  const toggleSection = (sec: string) => {
    setOpenSection((prev) => (prev === sec ? '' : sec));
  };

  const handleSaveNickname = () => {
    if (tempNickname.trim()) {
      updateSettings({ nickname: tempNickname.trim() });
      setNicknameSaved(true);
      speakText(`Nickname save kar diya hai, ${tempNickname}!`, false);
      setTimeout(() => setNicknameSaved(false), 2000);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-5 pb-8 space-y-5">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500 dark:text-zinc-400">
          Settings
        </p>
        <h2 className="text-2xl sm:text-3xl font-editorial font-bold text-zinc-900 dark:text-zinc-50">
          Companion &amp; Voice Studio
        </h2>
      </div>

      {/* SECTION 1: Companion, Profile, Language & Gemini Voice Studio */}
      <div className="stonic-surface rounded-3xl overflow-hidden">
        <button
          type="button"
          onClick={() => toggleSection('profile')}
          className="w-full min-h-[60px] px-5 py-4 flex items-center justify-between text-left hover:bg-[#f3efe8]/60 dark:hover:bg-zinc-800/40 transition"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 text-[#c85a32] dark:text-[#e07148] flex items-center justify-center">
              <User className="w-5 h-5" />
            </div>
            <div>
              <span className="font-editorial font-bold text-base text-zinc-900 dark:text-zinc-100 block">
                Companion, Profile &amp; Voice
              </span>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                {companionName} · {settings.language} · {settings.voiceName || 'Kore'}
              </span>
            </div>
          </div>
          {openSection === 'profile' ? (
            <ChevronUp className="w-4 h-4 text-zinc-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-zinc-400" />
          )}
        </button>

        {openSection === 'profile' && (
          <div className="p-5 pt-3 border-t border-[var(--stonic-border)] space-y-5">
            {/* Nickname */}
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148]">
                Your Nickname
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={tempNickname}
                  onChange={(e) => setTempNickname(e.target.value)}
                  className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-sm text-zinc-900 dark:text-zinc-100 outline-none"
                />
                <button
                  type="button"
                  onClick={handleSaveNickname}
                  className="min-h-[44px] px-4 rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] text-white text-xs font-semibold flex items-center gap-1.5 transition"
                >
                  {nicknameSaved && <Check className="w-4 h-4" />}
                  <span>{nicknameSaved ? 'Saved' : 'Save'}</span>
                </button>
              </div>
            </div>

            {/* Language */}
            <div className="space-y-2 pt-3 border-t border-[var(--stonic-border)]">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148]">
                Assistant Language
              </p>
              <div className="grid grid-cols-3 gap-2">
                {(['Hinglish', 'Hindi', 'English'] as const).map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => {
                      updateSettings({ language: lang });
                      speakText(`Language changed to ${lang}.`, false);
                    }}
                    className={`min-h-[44px] px-3 rounded-xl text-xs font-medium border transition ${
                      settings.language === lang
                        ? 'bg-[#c85a32] dark:bg-[#e07148] text-white border-transparent'
                        : 'bg-[#f3efe8]/70 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border-[var(--stonic-border)] hover:bg-[#f3efe8] dark:hover:bg-zinc-700'
                    }`}
                  >
                    {lang === 'Hinglish' ? 'Hinglish (IN)' : lang}
                  </button>
                ))}
              </div>
              <div className="p-3 rounded-xl bg-[#f3efe8]/70 dark:bg-zinc-800/60 border border-[var(--stonic-border)] text-xs text-zinc-600 dark:text-zinc-300 flex items-start gap-2">
                <Globe className="w-4 h-4 text-[#c85a32] dark:text-[#e07148] shrink-0 mt-0.5" />
                <span>
                  {companionName} replies and speaks naturally in {settings.language}.
                </span>
              </div>
            </div>

            {/* Gemini 3.8 TTS Voice Studio */}
            <div className="space-y-3 pt-3 border-t border-[var(--stonic-border)]">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148] flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5" />
                    Gemini 3.8 TTS · Voice Studio
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Active: {settings.voiceName || 'Kore'} ({settings.voiceGender || 'female'})
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setShowAddVoice((v) => !v)}
                  className="min-h-[40px] px-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs font-semibold text-zinc-800 dark:text-zinc-200 hover:border-[#c85a32] flex items-center gap-1.5 transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{showAddVoice ? 'Close Builder' : 'Add Custom Voice'}</span>
                </button>
              </div>

              {voiceSavedBanner && (
                <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                  <Check className="w-4 h-4" />
                  <span>Custom voice added and activated.</span>
                </div>
              )}

              {showAddVoice && (
                <div className="p-3.5 rounded-2xl border border-[var(--stonic-border)] bg-[#f3efe8]/70 dark:bg-zinc-800/60 space-y-2.5">
                  <input
                    type="text"
                    value={newVoiceName}
                    onChange={(e) => setNewVoiceName(e.target.value)}
                    placeholder="Voice Name (e.g. Jarvis Warm, Stonic Studio)"
                    className="w-full min-h-[42px] px-3 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs text-zinc-900 dark:text-zinc-100"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={newBaseVoice}
                      onChange={(e) => {
                        const val = e.target.value as GeminiPrebuiltVoice;
                        setNewBaseVoice(val);
                        setNewVoiceGender(
                          ['Charon', 'Fenrir', 'Puck'].includes(val) ? 'male' : 'female'
                        );
                      }}
                      className="min-h-[42px] px-2.5 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs text-zinc-900 dark:text-zinc-100"
                    >
                      {GEMINI_PREBUILT_VOICES.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(['female', 'male'] as const).map((g) => (
                        <button
                          key={g}
                          type="button"
                          onClick={() => setNewVoiceGender(g)}
                          className={`min-h-[42px] rounded-xl text-xs font-medium border capitalize transition ${
                            newVoiceGender === g
                              ? 'bg-[#c85a32] dark:bg-[#e07148] text-white border-transparent'
                              : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-[var(--stonic-border)]'
                          }`}
                        >
                          {g}
                        </button>
                      ))}
                    </div>
                  </div>
                  <textarea
                    rows={2}
                    value={newVoiceTone}
                    onChange={(e) => setNewVoiceTone(e.target.value)}
                    placeholder="Style prompt (e.g. Warm, grounded Hindi companion with soft pauses)"
                    className="w-full p-2.5 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs text-zinc-900 dark:text-zinc-100 resize-none"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        handleTestVoice(
                          `Namaste ${settings.nickname}, ye meri nayi ${newVoiceName.trim() || newBaseVoice} voice ka preview hai.`,
                          settings.language,
                          {
                            voiceName: newBaseVoice,
                            voiceStyle: newVoiceTone.trim(),
                            voiceGender: newVoiceGender,
                          }
                        )
                      }
                      className="min-h-[42px] px-3.5 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs font-medium text-zinc-800 dark:text-zinc-200 flex items-center gap-1.5"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>Preview</span>
                    </button>
                    <button
                      type="button"
                      disabled={!newVoiceName.trim()}
                      onClick={handleCreateCustomVoice}
                      className="flex-1 min-h-[42px] rounded-xl bg-[#c85a32] dark:bg-[#e07148] text-white text-xs font-semibold disabled:opacity-50"
                    >
                      Save &amp; Activate
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {allVoices.map((voice) => {
                  const isActive =
                    settings.voiceId === voice.id ||
                    (!settings.voiceId && settings.voiceName === voice.baseVoice);
                  return (
                    <div
                      key={voice.id}
                      className={`p-3 rounded-2xl border flex items-center justify-between gap-2 transition ${
                        isActive
                          ? 'bg-[#f3efe8] dark:bg-zinc-800 border-[#c85a32] dark:border-[#e07148]'
                          : 'bg-white dark:bg-zinc-900 border-[var(--stonic-border)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => selectAiVoice(voice)}
                        className="flex-1 text-left min-w-0"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                            {voice.name}
                          </span>
                          {isActive && (
                            <Check className="w-3.5 h-3.5 text-[#c85a32] dark:text-[#e07148] shrink-0" />
                          )}
                        </div>
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                          {voice.isCustom ? `Custom · ${voice.baseVoice} · ` : ''}
                          {voice.description}
                        </p>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handlePreviewVoiceProfile(voice)}
                          title={`Test ${voice.name}`}
                          className="min-w-[38px] min-h-[38px] rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-zinc-700 dark:text-zinc-200 hover:text-[#c85a32] flex items-center justify-center transition"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                        {voice.isCustom && (
                          <button
                            type="button"
                            onClick={() => deleteCustomVoice(voice.id)}
                            title="Delete custom voice"
                            className="min-w-[38px] min-h-[38px] rounded-xl text-zinc-400 hover:text-rose-500 flex items-center justify-center transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between text-xs pt-1">
                <span className="text-zinc-700 dark:text-zinc-300">
                  Speaking Rate (<span className="font-mono-tabular">{settings.ttsSpeed.toFixed(2)}x</span>)
                </span>
                <input
                  type="range"
                  min="0.85"
                  max="1.25"
                  step="0.05"
                  value={settings.ttsSpeed}
                  onChange={(e) => updateSettings({ ttsSpeed: parseFloat(e.target.value) })}
                  className="w-36 accent-[#c85a32]"
                />
              </div>

              {/* Quick Multilingual Test */}
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleTestVoice(
                      `Namaste ${settings.nickname}! Main ${companionName} hoon... bataiye, aaj hum kis topic par baat karein?`,
                      'Hinglish'
                    )
                  }
                  className="min-h-[40px] px-2.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs font-medium text-zinc-800 dark:text-zinc-200 flex items-center justify-center gap-1"
                >
                  <Volume2 className="w-3.5 h-3.5 text-[#c85a32] dark:text-[#e07148]" />
                  <span>Hinglish</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleTestVoice(
                      `नमस्ते ${settings.nickname}! आपके सारे टूल्स और मेमोरी तैयार हैं। बताइए, मैं आपकी क्या मदद करूँ?`,
                      'Hindi'
                    )
                  }
                  className="min-h-[40px] px-2.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs font-medium text-zinc-800 dark:text-zinc-200 flex items-center justify-center gap-1"
                >
                  <Volume2 className="w-3.5 h-3.5 text-[#c85a32] dark:text-[#e07148]" />
                  <span>Hindi</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleTestVoice(
                      `Hello ${settings.nickname}, everything is ready with the ${settings.voiceName || 'Kore'} voice.`,
                      'English'
                    )
                  }
                  className="min-h-[40px] px-2.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs font-medium text-zinc-800 dark:text-zinc-200 flex items-center justify-center gap-1"
                >
                  <Volume2 className="w-3.5 h-3.5 text-[#c85a32] dark:text-[#e07148]" />
                  <span>English</span>
                </button>
              </div>

              <div className="space-y-2">
                <textarea
                  rows={2}
                  value={customTtsText}
                  onChange={(e) => setCustomTtsText(e.target.value)}
                  className="w-full p-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs text-zinc-900 dark:text-zinc-100 resize-none outline-none"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleTestVoice(customTtsText)}
                    disabled={isGeneratingTts || !customTtsText.trim()}
                    className="flex-1 min-h-[44px] rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 transition"
                  >
                    {isGeneratingTts ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Synthesizing...</span>
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-3.5 h-3.5" />
                        <span>Speak ({settings.voiceName || 'Kore'})</span>
                      </>
                    )}
                  </button>

                  {isSpeaking && (
                    <button
                      type="button"
                      onClick={stopSpeaking}
                      className="min-h-[44px] px-4 rounded-xl bg-rose-600 text-white text-xs font-semibold"
                    >
                      Stop
                    </button>
                  )}
                </div>
              </div>

              {ttsError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">{ttsError.voiceName} voice unavailable</p>
                    <p className="text-[11px]">{ttsError.message}</p>
                  </div>
                </div>
              )}

              {lastTtsMeta && !ttsError && (
                <div className="p-3 rounded-2xl bg-[#f3efe8]/70 dark:bg-zinc-800/60 border border-[var(--stonic-border)] space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono-tabular">
                    <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                      WAV Ready ({lastTtsMeta.voiceName} · 24kHz)
                    </span>
                    <span className="text-zinc-500 dark:text-zinc-400">
                      {lastTtsMeta.cached ? 'Cached' : `${lastTtsMeta.latencyMs}ms`}
                    </span>
                  </div>
                  <audio controls src={lastTtsMeta.audioUrl} className="w-full h-8" />
                  <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                    <span className="truncate max-w-[68%]">{lastTtsMeta.modelUsed}</span>
                    <a
                      href={lastTtsMeta.audioUrl}
                      download={`stonic_${(lastTtsMeta.voiceName || 'voice').toLowerCase()}_${Date.now()}.wav`}
                      className="text-[#c85a32] dark:text-[#e07148] font-semibold flex items-center gap-1 hover:underline"
                    >
                      <Download className="w-3 h-3" />
                      <span>Download</span>
                    </a>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* SECTION 1.5: Full Human Emotions Engine (24 Emotions) */}
      <div className="stonic-surface rounded-3xl overflow-hidden">
        <button
          type="button"
          onClick={() => toggleSection('emotions')}
          className="w-full min-h-[60px] px-5 py-4 flex items-center justify-between text-left hover:bg-[#f3efe8]/60 dark:hover:bg-zinc-800/40 transition"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 text-[#c85a32] dark:text-[#e07148] flex items-center justify-center">
              <HeartHandshake className="w-5 h-5" />
            </div>
            <div>
              <span className="font-editorial font-bold text-base text-zinc-900 dark:text-zinc-100 block">
                Human Emotions Engine ({HUMAN_EMOTIONS.length})
              </span>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                {settings.emotionsEnabled === false
                  ? 'Neutral mode'
                  : settings.emotionMode && settings.emotionMode !== 'auto'
                  ? `Pinned: ${getEmotionProfile(settings.emotionMode).label} (${getEmotionProfile(settings.emotionMode).labelHi})`
                  : `Autonomous (All 24) · Feeling: ${getEmotionProfile(currentEmotionId).label}`}
              </span>
            </div>
          </div>
          {openSection === 'emotions' ? (
            <ChevronUp className="w-4 h-4 text-zinc-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-zinc-400" />
          )}
        </button>

        {openSection === 'emotions' && (
          <div className="p-5 pt-3 border-t border-[var(--stonic-border)] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2.5 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.emotionsEnabled !== false}
                  onChange={(e) => updateSettings({ emotionsEnabled: e.target.checked })}
                  className="w-4 h-4 accent-[#c85a32]"
                />
                <span className="font-medium text-zinc-800 dark:text-zinc-200">
                  Let J.A.R.V.I.S freely use all 24 human emotions
                </span>
              </label>

              <button
                type="button"
                onClick={() => setEmotionMode('auto')}
                className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold border transition ${
                  !settings.emotionMode || settings.emotionMode === 'auto'
                    ? 'bg-[#c85a32] dark:bg-[#e07148] text-white border-transparent'
                    : 'bg-[#f3efe8] dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border-[var(--stonic-border)]'
                }`}
              >
                Autonomous · J.A.R.V.I.S Picks All 24
              </button>
            </div>

            {(
              [
                { family: 'uplifting' as EmotionFamily, title: 'Uplifting & Joyful' },
                { family: 'warm' as EmotionFamily, title: 'Warm & Affectionate' },
                { family: 'tender' as EmotionFamily, title: 'Tender, Sad & Compassionate' },
                { family: 'reflective' as EmotionFamily, title: 'Curious, Reflective & Calm' },
                { family: 'intense' as EmotionFamily, title: 'Intense, Protective & Focused' },
              ] as const
            ).map((group) => {
              const items = HUMAN_EMOTIONS.filter((e) => e.family === group.family);
              return (
                <div key={group.family} className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148]">
                    {group.title}
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {items.map((em) => {
                      const isSelected =
                        settings.emotionMode === em.id ||
                        ((!settings.emotionMode || settings.emotionMode === 'auto') &&
                          currentEmotionId === em.id);
                      const langKey =
                        settings.language === 'Hindi' || settings.language === 'English'
                          ? settings.language
                          : 'Hinglish';
                      return (
                        <div
                          key={em.id}
                          className={`p-3 rounded-2xl border flex items-center justify-between gap-2 transition ${
                            isSelected
                              ? 'bg-[#f3efe8] dark:bg-zinc-800 border-[#c85a32] dark:border-[#e07148]'
                              : 'bg-white dark:bg-zinc-900 border-[var(--stonic-border)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setEmotionMode(settings.emotionMode === em.id ? 'auto' : em.id)
                            }
                            className="flex-1 text-left min-w-0"
                            title={
                              settings.emotionMode === em.id
                                ? 'Click to return to Autonomous mode'
                                : `Click to pin ${em.label}`
                            }
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                                {em.label} · {em.labelHi}
                              </span>
                              {settings.emotionMode === em.id && (
                                <Check className="w-3.5 h-3.5 text-[#c85a32] dark:text-[#e07148] shrink-0" />
                              )}
                            </div>
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                              {em.summary}
                            </p>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              void handleTestVoice(em.sampleLine[langKey], settings.language, {
                                emotion: em.id,
                              });
                            }}
                            title={`Preview ${em.label} voice`}
                            className="min-w-[38px] min-h-[38px] rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-zinc-700 dark:text-zinc-200 hover:text-[#c85a32] flex items-center justify-center shrink-0 transition"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* SECTION 2: API Intelligence & Behavior */}
      <div className="stonic-surface rounded-3xl overflow-hidden">
        <button
          type="button"
          onClick={() => toggleSection('api')}
          className="w-full min-h-[60px] px-5 py-4 flex items-center justify-between text-left hover:bg-[#f3efe8]/60 dark:hover:bg-zinc-800/40 transition"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 text-[#c85a32] dark:text-[#e07148] flex items-center justify-center">
              <Cpu className="w-5 h-5" />
            </div>
            <div>
              <span className="font-editorial font-bold text-base text-zinc-900 dark:text-zinc-100 block">
                API Intelligence &amp; Behavior
              </span>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                Active: {PROVIDER_META.find((m) => m.id === providerDraft.activeProvider)?.name}
              </span>
            </div>
          </div>
          {openSection === 'api' ? (
            <ChevronUp className="w-4 h-4 text-zinc-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-zinc-400" />
          )}
        </button>

        {openSection === 'api' && (
          <div className="p-5 pt-3 border-t border-[var(--stonic-border)] space-y-4">
            <div className="space-y-2.5">
              {PROVIDER_META.map((meta) => {
                const isActive = providerDraft.activeProvider === meta.id;
                const status = resolveProviderStatus(meta.id);
                const testResult = providerTests[meta.id];
                const IconComponent =
                  meta.id === 'gemini' ? Sparkles : meta.id === 'openrouter' ? Network : Zap;

                return (
                  <div
                    key={meta.id}
                    className={`p-3.5 rounded-2xl border space-y-2 transition ${
                      isActive
                        ? 'bg-[#f3efe8] dark:bg-zinc-800 border-[#c85a32] dark:border-[#e07148]'
                        : 'bg-white dark:bg-zinc-900 border-[var(--stonic-border)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <IconComponent className="w-4 h-4 text-[#c85a32] dark:text-[#e07148] shrink-0" />
                        <span className="text-xs sm:text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {meta.order}. {meta.name}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`text-[11px] font-mono-tabular inline-flex items-center gap-1 ${
                            status === 'connected'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : status === 'failed'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {status === 'connected' ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : status === 'failed' ? (
                            <XCircle className="w-3.5 h-3.5" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {status === 'connected'
                              ? 'Configured'
                              : status === 'failed'
                              ? 'Failed'
                              : 'Not Set'}
                          </span>
                        </span>

                        <button
                          type="button"
                          onClick={() => handleDraftActiveProvider(meta.id)}
                          className={`min-h-[36px] px-3 rounded-xl text-xs font-semibold border transition ${
                            isActive
                              ? 'bg-[#c85a32] dark:bg-[#e07148] text-white border-transparent'
                              : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-[var(--stonic-border)] hover:bg-[#f3efe8] dark:hover:bg-zinc-800'
                          }`}
                        >
                          {isActive ? 'Active' : 'Use'}
                        </button>
                      </div>
                    </div>

                    {testResult?.status === 'failed' && (
                      <p className="text-xs text-rose-600 dark:text-rose-300">
                        {testResult.message}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              disabled={savingProviders}
              onClick={() => void handleSaveProviderSettings()}
              className="w-full min-h-[44px] px-4 rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] text-white text-xs font-semibold disabled:opacity-50 transition flex items-center justify-center gap-1.5"
            >
              {savingProviders ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>Save Provider Settings</span>
                </>
              )}
            </button>

            {providerSaveNotice && (
              <div
                className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                  providerSaveNotice.type === 'success'
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                }`}
              >
                {providerSaveNotice.type === 'success' ? (
                  <Check className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{providerSaveNotice.text}</span>
              </div>
            )}

            <div className="space-y-3 pt-2 border-t border-[var(--stonic-border)]">
              <label className="flex items-center justify-between text-xs py-1 cursor-pointer">
                <span className="font-medium text-zinc-800 dark:text-zinc-200">
                  Auto-resume listening after reply
                </span>
                <input
                  type="checkbox"
                  checked={settings.wakeWordEnabled}
                  onChange={(e) => updateSettings({ wakeWordEnabled: e.target.checked })}
                  className="w-4 h-4 accent-[#c85a32]"
                />
              </label>

              <label className="flex items-center justify-between text-xs py-1 cursor-pointer">
                <div>
                  <span className="font-medium text-zinc-800 dark:text-zinc-200 block">
                    Screen Awareness Sync
                  </span>
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Share context &amp; coordinate screen automation guard
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(settings.screenAwarenessEnabled)}
                  onChange={(e) =>
                    updateSettings({ screenAwarenessEnabled: e.target.checked })
                  }
                  className="w-4 h-4 accent-[#c85a32]"
                />
              </label>

              <label className="flex items-center justify-between text-xs py-1 cursor-pointer">
                <div>
                  <span className="font-medium text-zinc-800 dark:text-zinc-200 block">
                    Smart Driving Mode
                  </span>
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Short, hands-free voice replies for driving
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(settings.drivingMode)}
                  onChange={(e) => updateSettings({ drivingMode: e.target.checked })}
                  className="w-4 h-4 accent-[#c85a32]"
                />
              </label>
            </div>
          </div>
        )}
      </div>

      {/* SECTION 3: Connected Modules */}
      <div className="stonic-surface rounded-3xl overflow-hidden">
        <button
          type="button"
          onClick={() => toggleSection('modules')}
          className="w-full min-h-[60px] px-5 py-4 flex items-center justify-between text-left hover:bg-[#f3efe8]/60 dark:hover:bg-zinc-800/40 transition"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 text-[#c85a32] dark:text-[#e07148] flex items-center justify-center">
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <span className="font-editorial font-bold text-base text-zinc-900 dark:text-zinc-100 block">
                Connected Modules
              </span>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                12 active Stonic runtime services
              </span>
            </div>
          </div>
          {openSection === 'modules' ? (
            <ChevronUp className="w-4 h-4 text-zinc-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-zinc-400" />
          )}
        </button>

        {openSection === 'modules' && (
          <div className="p-5 pt-3 border-t border-[var(--stonic-border)] grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {[
              {
                id: 'chat-brain',
                name: 'AI Chat & Tool Brain',
                desc: 'Multilingual Gemini reasoning & instant tool routing',
                icon: Sparkles,
                action: undefined,
              },
              {
                id: 'gemini-tts',
                name: 'Gemini 3.8 Voice TTS',
                desc: `${settings.voiceName || 'Kore'} · ${settings.voiceGender || 'female'}`,
                icon: Volume2,
                action: () => setOpenSection('profile'),
              },
              {
                id: 'clip-ears',
                name: 'Clip Mic & Loudness Guard',
                desc: 'Push-to-talk PCM16 voice capture with LUFS metering',
                icon: Radio,
                action: undefined,
              },
              {
                id: 'voice-relay',
                name: 'Live Voice Relay & Floor',
                desc: 'Conversational turn floor control & session relay',
                icon: Mic,
                action: undefined,
              },
              {
                id: 'visual-hub',
                name: 'Visual Drawer',
                desc: 'Sandboxed HTML cards, timers & calculators',
                icon: Sparkles,
                action: () => openVisualDrawer(),
              },
              {
                id: 'work-desk',
                name: 'Multi-Step Work Desk',
                desc: 'Background task executor with follow-up queue',
                icon: Briefcase,
                action: () => openModal('work-desk'),
              },
              {
                id: 'soul-memory',
                name: 'Soul Memory Vault',
                desc: 'Persistent Markdown memory vault & AI reflection',
                icon: Brain,
                action: () => openModal('memory-brain'),
              },
              {
                id: 'schedules',
                name: 'Schedules & Reminders',
                desc: `${jarvisStatus?.schedulesCount ?? 0} scheduled workspace routines`,
                icon: Clock,
                action: () => openModal('reminders'),
              },
              {
                id: 'camera-vision',
                name: 'Camera & Vision',
                desc: 'Real-time scene & document inspection',
                icon: Camera,
                action: () => openModal('camera', { mode: 'photo' }),
              },
              {
                id: 'search-news',
                name: 'Web Search, News & Weather',
                desc: 'Grounded search, Deep Research & live news',
                icon: Search,
                action: () => openModal('research', { tab: 'search' }),
              },
              {
                id: 'safety-screen',
                name: 'Safety & Screen Guard',
                desc: 'Action safety enforcement & automation guard',
                icon: ShieldCheck,
                action: undefined,
              },
              {
                id: 'whatsapp-maps',
                name: 'WhatsApp & Maps Actions',
                desc: 'Quick WhatsApp composer & Google Maps launcher',
                icon: MessageSquare,
                action: () => openModal('whatsapp'),
              },
            ].map((mod) => {
              const Icon = mod.icon;
              return (
                <div
                  key={mod.id}
                  onClick={mod.action}
                  role={mod.action ? 'button' : undefined}
                  tabIndex={mod.action ? 0 : undefined}
                  onKeyDown={
                    mod.action
                      ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            mod.action?.();
                          }
                        }
                      : undefined
                  }
                  className={`p-3 rounded-2xl bg-[#f3efe8]/60 dark:bg-zinc-800/60 border border-[var(--stonic-border)] flex items-center justify-between gap-3 ${
                    mod.action ? 'cursor-pointer hover:border-[#c85a32]/50 transition' : ''
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-8 h-8 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] flex items-center justify-center text-[#c85a32] dark:text-[#e07148] shrink-0">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {mod.name}
                      </p>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                        {mod.desc}
                      </p>
                    </div>
                  </div>
                  {mod.action && <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
