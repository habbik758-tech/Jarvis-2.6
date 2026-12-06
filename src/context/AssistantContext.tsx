import React, { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import {
  ChatMessage,
  MemoryItem,
  ReminderItem,
  AssistantSettings,
  AssistantState,
  GroundingInfo,
  AiVoiceProfile,
  JarvisSystemStatus,
  ApiIntelligenceConfig,
  AiProviderId,
  ApiIntelligenceSettings,
  ProviderTestResult,
} from '../types';
import { speechEngine } from '../utils/speech';
import { AI_VOICE_PRESETS } from '../data/voicesData';
import { generateDynamicJarvisGreeting, isPureGreetingInput } from '../utils/greetings';
import { isStopRequest, isBackchannel } from '../myraa/MyraaAgentService';
import { describeTool } from '../myraa/MyraaAgentEngine';
import { openReply, settleReply } from '../myraa/MyraaFloor';
import { integratedLoudness } from '../myraa/MyraaLoudnessGuard';
import { codeFor } from '../myraa/MyraaErrors';
import { EMOTION_MAP, getEmotionProfile } from '../data/emotionsData';

// Matches both English and Hindi Devanagari wake words for J.A.R.V.I.S
const WAKE_WORD_REGEX =
  /(?:\b(?:hey\s*(?:stonic|j\.?a\.?r\.?v\.?i\.?s\.?)|hello\s*(?:stonic|j\.?a\.?r\.?v\.?i\.?s\.?)|hi\s*(?:stonic|j\.?a\.?r\.?v\.?i\.?s\.?)|oye\s*j\.?a\.?r\.?v\.?i\.?s\.?|suno\s*j\.?a\.?r\.?v\.?i\.?s\.?|sunno\s*j\.?a\.?r\.?v\.?i\.?s\.?|j\.?a\.?r\.?v\.?i\.?s\.?\s*(?:on|activate)|^j\.?a\.?r\.?v\.?i\.?s\.?)\b|(?:हे\s*जार्विस|है\s*जार्विस|ए\s*जार्विस|हेलो\s*जार्विस|हाय\s*जार्विस|ओए\s*जार्विस|सुनो\s*जार्विस|जार्विस\s*(?:ऑन|चालू)|हे\s*जर्विस|है\s*जर्विस|^जार्विस|^जर्विस|^जरविस))/i;

const SLEEP_WORD_REGEX =
  /(?:\b(?:by+e*\s*(?:stonic|j\.?a\.?r\.?v\.?i\.?s\.?)|b+y+\s*(?:stonic|j\.?a\.?r\.?v\.?i\.?s\.?)|good\s*bye\s*(?:stonic|j\.?a\.?r\.?v\.?i\.?s\.?)|alvida\s*(?:stonic|j\.?a\.?r\.?v\.?i\.?s\.?)|band\s*ho\s*jao(?:\s*j\.?a\.?r\.?v\.?i\.?s\.?)?|stop\s*j\.?a\.?r\.?v\.?i\.?s\.?|ruk\s*jao(?:\s*j\.?a\.?r\.?v\.?i\.?s\.?)?|so\s*jao(?:\s*j\.?a\.?r\.?v\.?i\.?s\.?)?|j\.?a\.?r\.?v\.?i\.?s\.?\s*(?:off|band|stop|sleep))\b|(?:बाय\s*जार्विस|बाय-बाय\s*जार्विस|बाय\s*जर्विस|बाय\s*जरविस|अलविदा\s*जार्विस|बंद\s*हो\s*जाओ|रुक\s*जाओ|सो\s*जाओ|जार्विस\s*(?:बंद|ऑफ)))/i;

interface AssistantContextType {
  state: AssistantState;
  setState: (s: AssistantState) => void;
  statusMessage: string;
  history: ChatMessage[];
  memories: MemoryItem[];
  reminders: ReminderItem[];
  settings: AssistantSettings;
  updateSettings: (updates: Partial<AssistantSettings>) => void;
  allVoices: AiVoiceProfile[];
  selectAiVoice: (voice: AiVoiceProfile) => void;
  addCustomVoice: (voiceInput: Omit<AiVoiceProfile, 'id' | 'isCustom'>) => AiVoiceProfile;
  deleteCustomVoice: (id: string) => void;

  // Browser-backed Battery & Live Weather/Location
  batteryLevel: number | null;
  isCharging: boolean;
  locationInfo: { city: string; state: string; temp: string; condition: string };
  locationLoading: boolean;
  refreshLocation: () => void;

  // Active Modals & Inline Visual Drawer
  activeModal: string | null;
  openModal: (modalId: string, payload?: any) => void;
  closeModal: () => void;
  modalPayload: any;
  isVisualDrawerOpen: boolean;
  visualDrawerBrief: string;
  openVisualDrawer: (brief?: string) => void;
  closeVisualDrawer: () => void;

  // Voice & Chat Actions
  sendMessage: (text: string) => Promise<void>;
  startVoiceListening: () => void;
  stopVoiceListening: () => void;
  isListening: boolean;
  isContinuousActive: boolean;
  liveTranscript: string;
  currentEmotionId: string;
  setEmotionMode: (mode: string) => void;
  speakText: (text: string, autoResume?: boolean, emotionOverride?: string) => void;
  stopSpeaking: () => void;
  isSpeaking: boolean;
  clearHistory: () => void;
  latestResearchResult: GroundingInfo | null;
  setLatestResearchResult: (res: GroundingInfo | null) => void;

  // Memory & Reminders Actions
  addMemory: (content: string, category?: string) => Promise<void>;
  deleteMemory: (id: string) => Promise<void>;
  clearAllMemories: () => Promise<void>;
  addReminder: (message: string, timeString: string) => Promise<void>;
  deleteReminder: (id: string) => Promise<void>;

  // Unified MYRAA Capabilities (Visual Hub, Work Desk, Soul, Schedules, Clip STT, Loudness, Status)
  jarvisStatus: JarvisSystemStatus | null;
  refreshJarvisStatus: () => Promise<JarvisSystemStatus | null>;
  saveApiIntelligence: (config: ApiIntelligenceConfig) => Promise<void>;
  saveProviderIntelligence: (
    next: ApiIntelligenceSettings
  ) => Promise<{ ok: boolean; error?: string; providerIntelligence?: ApiIntelligenceSettings }>;
  testProviderConnection: (
    provider: AiProviderId,
    baseUrl?: string
  ) => Promise<ProviderTestResult>;
  checkProviders: () => Promise<any>;
  runVisualHub: (brief: string) => Promise<any>;
  stopVisualHub: (runId?: string) => Promise<boolean>;
  submitWorkTask: (text: string, desk?: string) => Promise<any>;
  stopWorkTask: (desk?: string) => Promise<boolean>;
  closeWorkDesk: (desk?: string) => Promise<boolean>;
  reflectSoul: (prompt?: string, mode?: 'moment' | 'sleep') => Promise<any>;
  fetchSoulNotes: () => Promise<{ memoryDir: string; notes: Array<{ file: string; bytes: number; preview: string }> }>;
  fetchSchedules: () => Promise<{ tasks: any[]; dueSoon: boolean }>;
  createSchedule: (prompt: string, cron?: string, recurring?: boolean) => Promise<any>;
  deleteSchedule: (id: string) => Promise<any>;
  transcribeAudioClip: (
    audioBase64: string,
    mime?: string,
    sampleRate?: number
  ) => Promise<{ ok: boolean; text: string; skipped?: string; error?: string; code?: string }>;
  measureMicLoudness: (samples: Float32Array, sampleRate: number) => number | null;
  isClipRecording: boolean;
  micLoudnessLufs: number | null;
  startClipRecording: () => Promise<void>;
  stopClipRecording: () => Promise<void>;
}

export const DEFAULT_API_INTELLIGENCE: ApiIntelligenceConfig = {
  reasoning: {
    id: 'reasoning',
    name: 'Reasoning & Chat API',
    endpoint: '/api/chat',
    provider: 'gemini',
    model: 'gemini-4-hydrogen',
    thinkingLevel: 'low',
    enabled: true,
    notes: 'Primary multilingual assistant chat, tool routing & reasoning engine',
  },
  tts: {
    id: 'tts',
    name: 'Voice TTS Engine API',
    endpoint: '/api/tts',
    provider: 'gemini',
    model: 'gemini-3.8-flash-tts',
    enabled: true,
    notes: 'Expressive multi-voice 24kHz WAV speech synthesis',
  },
  stt: {
    id: 'stt',
    name: 'Speech Clip STT API',
    endpoint: '/api/myraa/ears/clip/transcribe',
    provider: 'gemini',
    model: 'gemini-3.5-transcribe',
    enabled: true,
    notes: 'Push-to-talk PCM16 voice clip transcription',
  },
  visionSearch: {
    id: 'visionSearch',
    name: 'Vision & Live Search API',
    endpoint: '/api/vision & /api/search',
    provider: 'gemini',
    model: 'gemini-3.1-flash-lite',
    enabled: true,
    notes: 'Camera scene analysis, Google Search grounding & Deep Research',
  },
};

export const DEFAULT_PROVIDER_INTELLIGENCE: ApiIntelligenceSettings = {
  activeProvider: 'gemini',
  providers: {
    gemini: {
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      baseUrl: 'https://generativelanguage.googleapis.com',
    },
    groq: {
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      baseUrl: 'https://api.groq.com/openai/v1',
    },
    openrouter: {
      provider: 'openrouter',
      model: 'anthropic/claude-haiku-5.5',
      baseUrl: 'https://openrouter.ai/api/v1',
    },
  },
};

function mergeProviderIntelligence(raw: unknown): ApiIntelligenceSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return DEFAULT_PROVIDER_INTELLIGENCE;
  }
  const obj = raw as Record<string, any>;
  const activeProvider: AiProviderId =
    obj.activeProvider === 'groq' || obj.activeProvider === 'openrouter'
      ? obj.activeProvider
      : 'gemini';
  const rawProviders =
    obj.providers && typeof obj.providers === 'object' ? obj.providers : {};

  return {
    activeProvider,
    providers: {
      gemini: {
        provider: 'gemini',
        model: String(rawProviders.gemini?.model || DEFAULT_PROVIDER_INTELLIGENCE.providers.gemini.model).trim() || DEFAULT_PROVIDER_INTELLIGENCE.providers.gemini.model,
        baseUrl: String(rawProviders.gemini?.baseUrl || DEFAULT_PROVIDER_INTELLIGENCE.providers.gemini.baseUrl).trim() || DEFAULT_PROVIDER_INTELLIGENCE.providers.gemini.baseUrl,
      },
      groq: {
        provider: 'groq',
        model: String(rawProviders.groq?.model || DEFAULT_PROVIDER_INTELLIGENCE.providers.groq.model).trim() || DEFAULT_PROVIDER_INTELLIGENCE.providers.groq.model,
        baseUrl: String(rawProviders.groq?.baseUrl || DEFAULT_PROVIDER_INTELLIGENCE.providers.groq.baseUrl).trim() || DEFAULT_PROVIDER_INTELLIGENCE.providers.groq.baseUrl,
      },
      openrouter: {
        provider: 'openrouter',
        model: String(rawProviders.openrouter?.model || DEFAULT_PROVIDER_INTELLIGENCE.providers.openrouter.model).trim() || DEFAULT_PROVIDER_INTELLIGENCE.providers.openrouter.model,
        baseUrl: String(rawProviders.openrouter?.baseUrl || DEFAULT_PROVIDER_INTELLIGENCE.providers.openrouter.baseUrl).trim() || DEFAULT_PROVIDER_INTELLIGENCE.providers.openrouter.baseUrl,
      },
    },
  };
}

const defaultSettings: AssistantSettings = {
  companionId: 'jarvis',
  nickname: 'boss',
  language: 'Hinglish',
  voiceId: 'kore-indian',
  voiceName: 'Kore',
  voiceGender: 'female',
  voiceStylePrompt: AI_VOICE_PRESETS[0].tone,
  customVoices: [],
  ttsSpeed: 1.0,
  ttsPitch: 1.0,
  emotionsEnabled: true,
  emotionMode: 'auto',
  wakeWordEnabled: true,
  screenAwarenessEnabled: false,
  drivingMode: false,
  darkMode: false,
  apiIntelligence: DEFAULT_API_INTELLIGENCE,
  providerIntelligence: DEFAULT_PROVIDER_INTELLIGENCE,
};

const AssistantContext = createContext<AssistantContextType | undefined>(undefined);

export const AssistantProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [state, setState] = useState<AssistantState>('idle');
  const [statusMessage, setStatusMessage] = useState<string>('Tap mic or type to start');
  const [isListening, setIsListening] = useState<boolean>(false);
  const [isContinuousActive, setIsContinuousActive] = useState<boolean>(false);
  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);
  const [liveTranscript, setLiveTranscript] = useState<string>('');
  const [activeModal, setActiveModal] = useState<string | null>(null);
  const [modalPayload, setModalPayload] = useState<any>(null);
  const [isVisualDrawerOpen, setIsVisualDrawerOpen] = useState<boolean>(false);
  const [visualDrawerBrief, setVisualDrawerBrief] = useState<string>('');
  const [latestResearchResult, setLatestResearchResult] = useState<GroundingInfo | null>(null);
  const [jarvisStatus, setJarvisStatus] = useState<JarvisSystemStatus | null>(null);
  const [isClipRecording, setIsClipRecording] = useState<boolean>(false);
  const [micLoudnessLufs, setMicLoudnessLufs] = useState<number | null>(null);
  const [currentEmotionId, setCurrentEmotionId] = useState<string>('love');

  const continuousActiveRef = useRef<boolean>(false);
  const voiceActivatedRef = useRef<boolean>(false);
  const isSpeakingRef = useRef<boolean>(false);
  const isProcessingRef = useRef<boolean>(false);
  const restartTimerRef = useRef<any>(null);
  const silenceCommitTimerRef = useRef<any>(null);
  const beginRecognitionLoopRef = useRef<() => void>(() => {});
  const sendMessageRef = useRef<(text: string) => Promise<void>>(async () => {});
  const clipCaptureRef = useRef<{
    stream: MediaStream | null;
    ctx: AudioContext | null;
    processor: ScriptProcessorNode | null;
    chunks: Int16Array[];
    floatSamples: Float32Array[];
    sampleRate: number;
  }>({
    stream: null,
    ctx: null,
    processor: null,
    chunks: [],
    floatSamples: [],
    sampleRate: 16000,
  });

  // Load Settings from LocalStorage
  const [settings, setSettings] = useState<AssistantSettings>(() => {
    try {
      const saved = localStorage.getItem('jarvis_settings');
      if (saved) {
        const parsed = JSON.parse(saved);
        const matchedPreset = AI_VOICE_PRESETS.find(
          (v) => v.id === parsed.voiceId || v.baseVoice === parsed.voiceName
        );
        const savedApiIntel =
          parsed.apiIntelligence && typeof parsed.apiIntelligence === 'object'
            ? {
                reasoning: { ...DEFAULT_API_INTELLIGENCE.reasoning, ...(parsed.apiIntelligence.reasoning || {}) },
                tts: { ...DEFAULT_API_INTELLIGENCE.tts, ...(parsed.apiIntelligence.tts || {}) },
                stt: { ...DEFAULT_API_INTELLIGENCE.stt, ...(parsed.apiIntelligence.stt || {}) },
                visionSearch: { ...DEFAULT_API_INTELLIGENCE.visionSearch, ...(parsed.apiIntelligence.visionSearch || {}) },
              }
            : DEFAULT_API_INTELLIGENCE;
        return {
          ...defaultSettings,
          ...parsed,
          companionId: 'jarvis',
          ttsPitch: parsed.ttsPitch === 1.12 || !parsed.ttsPitch ? 1.0 : parsed.ttsPitch,
          voiceStylePrompt:
            typeof parsed.voiceStylePrompt === 'string' && parsed.voiceStylePrompt.trim()
              ? parsed.voiceStylePrompt
              : matchedPreset?.tone || defaultSettings.voiceStylePrompt,
          emotionsEnabled: parsed.emotionsEnabled !== false,
          emotionMode:
            typeof parsed.emotionMode === 'string' && parsed.emotionMode.trim()
              ? parsed.emotionMode.trim()
              : 'auto',
          customVoices: Array.isArray(parsed.customVoices) ? parsed.customVoices : [],
          apiIntelligence: savedApiIntel,
          providerIntelligence: mergeProviderIntelligence(parsed.providerIntelligence),
        };
      }
    } catch (e) {
      // ignore
    }
    return defaultSettings;
  });

  // Dark mode effect
  useEffect(() => {
    if (settings.darkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    localStorage.setItem('jarvis_settings', JSON.stringify(settings));
  }, [settings]);

  const updateSettings = useCallback((updates: Partial<AssistantSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...updates };
      localStorage.setItem('jarvis_settings', JSON.stringify(next));
      return next;
    });
  }, []);

  const allVoices: AiVoiceProfile[] = [
    ...AI_VOICE_PRESETS,
    ...(Array.isArray(settings.customVoices) ? settings.customVoices : []),
  ];

  const selectAiVoice = useCallback((voice: AiVoiceProfile) => {
    updateSettings({
      voiceId: voice.id,
      voiceName: voice.baseVoice,
      voiceGender: voice.gender,
      voiceStylePrompt: voice.tone || '',
    });
  }, []);

  const addCustomVoice = useCallback((voiceInput: Omit<AiVoiceProfile, 'id' | 'isCustom'>): AiVoiceProfile => {
    const cleanName = String(voiceInput.name || 'Custom Voice').trim().slice(0, 48) || 'Custom Voice';
    const newVoice: AiVoiceProfile = {
      id: `custom-${Date.now().toString(36)}`,
      name: cleanName,
      baseVoice: voiceInput.baseVoice || 'Kore',
      gender: voiceInput.gender === 'male' ? 'male' : 'female',
      tone: String(voiceInput.tone || '').trim().slice(0, 260),
      description: String(voiceInput.description || voiceInput.tone || 'Custom AI voice profile').trim().slice(0, 140),
      isCustom: true,
    };
    setSettings((prev) => {
      const existing = Array.isArray(prev.customVoices) ? prev.customVoices : [];
      const next: AssistantSettings = {
        ...prev,
        customVoices: [...existing, newVoice],
        voiceId: newVoice.id,
        voiceName: newVoice.baseVoice,
        voiceGender: newVoice.gender,
        voiceStylePrompt: newVoice.tone,
      };
      localStorage.setItem('jarvis_settings', JSON.stringify(next));
      return next;
    });
    return newVoice;
  }, []);

  const deleteCustomVoice = useCallback((id: string) => {
    setSettings((prev) => {
      const remaining = (Array.isArray(prev.customVoices) ? prev.customVoices : []).filter((v) => v.id !== id);
      const isDeletingActive = prev.voiceId === id;
      const fallback = AI_VOICE_PRESETS[0];
      const next: AssistantSettings = {
        ...prev,
        customVoices: remaining,
        ...(isDeletingActive
          ? {
              voiceId: fallback.id,
              voiceName: fallback.baseVoice,
              voiceGender: fallback.gender,
              voiceStylePrompt: fallback.tone,
            }
          : {}),
      };
      localStorage.setItem('jarvis_settings', JSON.stringify(next));
      return next;
    });
  }, []);

  // Real Battery & Weather states (no hardcoded hardware stats)
  const [batteryLevel, setBatteryLevel] = useState<number | null>(null);
  const [isCharging, setIsCharging] = useState<boolean>(false);
  const [locationLoading, setLocationLoading] = useState<boolean>(false);
  const [locationInfo, setLocationInfo] = useState({
    city: 'New Delhi',
    state: 'Loading weather...',
    temp: '--°C',
    condition: 'Checking',
  });

  const fetchWeatherForCoords = useCallback(async (params: { lat?: number; lon?: number; city?: string }) => {
    setLocationLoading(true);
    try {
      const qs =
        params.lat !== undefined && params.lon !== undefined
          ? `lat=${encodeURIComponent(String(params.lat))}&lon=${encodeURIComponent(String(params.lon))}`
          : `city=${encodeURIComponent(params.city || 'New Delhi')}`;
      const resp = await fetch(`/api/weather?${qs}`);
      const data = await resp.json().catch(() => null);
      if (resp.ok && data?.ok) {
        setLocationInfo({
          city: data.city || 'Current Location',
          state: data.state || 'Live Weather',
          temp: data.temp || '--°C',
          condition: data.condition || 'Live',
        });
      }
    } catch {
      setLocationInfo((prev) => ({
        ...prev,
        state: prev.state === 'Loading weather...' ? 'Weather unavailable' : prev.state,
        condition: prev.condition === 'Checking' ? 'Offline' : prev.condition,
      }));
    } finally {
      setLocationLoading(false);
    }
  }, []);

  // Real Battery API if supported in browser
  useEffect(() => {
    if ('getBattery' in navigator) {
      (navigator as any).getBattery().then((battery: any) => {
        setBatteryLevel(Math.round(battery.level * 100));
        setIsCharging(battery.charging);

        battery.addEventListener('levelchange', () => {
          setBatteryLevel(Math.round(battery.level * 100));
        });
        battery.addEventListener('chargingchange', () => {
          setIsCharging(battery.charging);
        });
      }).catch(() => {
        // Battery API unavailable
      });
    }
  }, []);

  const refreshJarvisStatus = useCallback(async (): Promise<JarvisSystemStatus | null> => {
    try {
      const resp = await fetch('/api/jarvis/status');
      const data = await resp.json().catch(() => null);
      if (resp.ok && data?.ok) {
        setJarvisStatus(data as JarvisSystemStatus);
        if (data.providerIntelligence) {
          try {
            const rawSaved = localStorage.getItem('jarvis_settings');
            const parsedSaved = rawSaved ? JSON.parse(rawSaved) : null;
            if (!parsedSaved?.providerIntelligence) {
              setSettings((prev) => {
                const merged = mergeProviderIntelligence(data.providerIntelligence);
                const next = { ...prev, providerIntelligence: merged };
                localStorage.setItem('jarvis_settings', JSON.stringify(next));
                return next;
              });
            }
          } catch {
            // ignore storage parse error
          }
        }
        return data as JarvisSystemStatus;
      }
    } catch {
      // ignore transient status error
    }
    return null;
  }, []);

  // Load initial weather, runtime status & server memories/reminders on mount
  useEffect(() => {
    void fetchWeatherForCoords({ city: 'New Delhi' });
    void refreshJarvisStatus();
    void fetch('/api/memories')
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d?.memories)) setMemories(d.memories);
      })
      .catch(() => {});
    void fetch('/api/reminders')
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d?.reminders)) setReminders(d.reminders);
      })
      .catch(() => {});
  }, [fetchWeatherForCoords, refreshJarvisStatus]);

  const refreshLocation = () => {
    if ('geolocation' in navigator) {
      setLocationLoading(true);
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          void fetchWeatherForCoords({
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
          });
        },
        () => {
          void fetchWeatherForCoords({ city: 'New Delhi' });
        },
        { timeout: 8000 }
      );
    } else {
      void fetchWeatherForCoords({ city: 'New Delhi' });
    }
  };

  // Memories & Reminders (hydrated from server APIs on mount)
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [reminders, setReminders] = useState<ReminderItem[]>([]);

  // History
  const [history, setHistory] = useState<ChatMessage[]>(() => {
    const freshOpeningGreeting = generateDynamicJarvisGreeting({
      nickname: settings.nickname || 'boss',
      language: settings.language || 'Hinglish',
      clientHour: new Date().getHours(),
      companionId: 'jarvis',
    });
    try {
      const saved = localStorage.getItem('jarvis_history');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Remove any legacy fixed greeting mentioning "Live Google Search and super-fast speed" and refresh initial msg-0
          return parsed.map((item: ChatMessage, idx: number) => {
            if (
              (idx === 0 && item.id === 'msg-0' && item.role === 'assistant') ||
              (item.role === 'assistant' &&
                /Live Google Search and super-fast speed|I'm doing great and ready with/i.test(
                  item.content || ''
                ))
            ) {
              return {
                ...item,
                content: freshOpeningGreeting,
              };
            }
            return item;
          });
        }
      }
    } catch (_e) {
      // ignore
    }
    return [
      {
        id: 'msg-0',
        role: 'assistant',
        content: freshOpeningGreeting,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ];
  });

  useEffect(() => {
    localStorage.setItem('jarvis_history', JSON.stringify(history));
  }, [history]);

  const clearHistory = () => {
    setHistory([]);
    localStorage.removeItem('jarvis_history');
  };

  const setEmotionMode = useCallback((mode: string) => {
    const normalized = String(mode || 'auto').trim().toLowerCase() || 'auto';
    updateSettings({ emotionMode: normalized, emotionsEnabled: true });
    if (normalized !== 'auto' && EMOTION_MAP[normalized]) {
      setCurrentEmotionId(normalized);
    }
  }, [updateSettings]);

  // Speak with Gemini Flash TTS (Active AI Voice + Human Emotion) and auto-resume continuous listening when finished
  const speakText = useCallback(
    (text: string, autoResume = true, emotionOverride?: string) => {
      if (restartTimerRef.current) {
        clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      speechEngine.stopListening();
      setIsListening(false);

      const resolvedEmotion =
        settings.emotionsEnabled === false
          ? 'calm'
          : emotionOverride && EMOTION_MAP[emotionOverride]
          ? emotionOverride
          : settings.emotionMode && settings.emotionMode !== 'auto' && EMOTION_MAP[settings.emotionMode]
          ? settings.emotionMode
          : currentEmotionId;

      if (emotionOverride && EMOTION_MAP[emotionOverride]) {
        setCurrentEmotionId(emotionOverride);
      }

      const activeEmotionProfile = getEmotionProfile(resolvedEmotion);
      const activeVoiceLabel = settings.voiceName || 'Kore';
      isSpeakingRef.current = true;
      setState('speaking');
      setIsSpeaking(true);
      setStatusMessage(
        settings.emotionsEnabled === false
          ? `Speaking (${activeVoiceLabel} Voice)...`
          : `Speaking · ${activeEmotionProfile.label} (${activeVoiceLabel})`
      );

      speechEngine.speak(text, {
        pitch: settings.ttsPitch,
        rate: settings.ttsSpeed,
        language: settings.language,
        voiceName: settings.voiceName || 'Kore',
        voiceStyle: settings.voiceStylePrompt || '',
        voiceGender: settings.voiceGender || 'female',
        emotion: resolvedEmotion,
        onStart: () => {
          isSpeakingRef.current = true;
          setIsSpeaking(true);
          setState('speaking');
          setStatusMessage(
            settings.emotionsEnabled === false
              ? `Speaking (${activeVoiceLabel} Voice)...`
              : `Speaking · ${activeEmotionProfile.label} (${activeVoiceLabel})`
          );
        },
        onEnd: () => {
          isSpeakingRef.current = false;
          setIsSpeaking(false);

          const companionCallout = 'Hey J.A.R.V.I.S';
          const stopCallout = 'Bye Jarvis';
          if (autoResume && continuousActiveRef.current) {
            setStatusMessage(`Listening • Say "${stopCallout}" to stop`);
            restartTimerRef.current = setTimeout(() => {
              if (continuousActiveRef.current && !isSpeakingRef.current && !isProcessingRef.current) {
                beginRecognitionLoopRef.current();
              }
            }, 250);
          } else {
            setState('idle');
            setStatusMessage(
              settings.wakeWordEnabled
                ? `Standby • Say "${companionCallout}" to talk`
                : 'Ready'
            );
            if (autoResume && voiceActivatedRef.current && settings.wakeWordEnabled && !continuousActiveRef.current) {
              restartTimerRef.current = setTimeout(() => {
                if (!continuousActiveRef.current && !isSpeakingRef.current && !isProcessingRef.current) {
                  beginRecognitionLoopRef.current();
                }
              }, 450);
            }
          }
        },
        onError: (errMsg?: string) => {
          isSpeakingRef.current = false;
          setIsSpeaking(false);

          if (autoResume && continuousActiveRef.current) {
            restartTimerRef.current = setTimeout(() => {
              if (continuousActiveRef.current && !isSpeakingRef.current && !isProcessingRef.current) {
                beginRecognitionLoopRef.current();
              }
            }, 300);
          } else {
            setState('idle');
            setStatusMessage(errMsg || 'Ready');
          }
        },
      });
    },
    [
      settings.ttsPitch,
      settings.ttsSpeed,
      settings.language,
      settings.wakeWordEnabled,
      settings.voiceName,
      settings.voiceGender,
      settings.voiceStylePrompt,
    ]
  );

  const stopSpeaking = () => {
    speechEngine.stopSpeaking();
    isSpeakingRef.current = false;
    setIsSpeaking(false);
    if (state === 'speaking') {
      if (continuousActiveRef.current) {
        beginRecognitionLoopRef.current();
      } else {
        setState('idle');
        setStatusMessage('Ready');
      }
    }
  };

  // Tool execution dispatcher (merges canonical server records & covers every MYRAA/Jarvis tool)
  const executeClientSideTool = (toolName: string, args: any, serverRecord?: any): string => {
    switch (toolName) {
      case 'camera_action':
        setActiveModal('camera');
        setModalPayload(args);
        return `Camera launch kiya gaya (${args.mode || 'photo'} mode).`;

      case 'whatsapp_action':
        setActiveModal('whatsapp');
        setModalPayload(args);
        return `WhatsApp message composer tayyar hai.`;

      case 'maps_action': {
        const cleanQuery = String(args?.query || '').trim() || 'Connaught Place New Delhi';
        setActiveModal('maps');
        setModalPayload({
          query: cleanQuery,
          actionType: String(args?.actionType || 'navigate'),
        });
        return `Google Maps par "${cleanQuery}" open kiya gaya.`;
      }

      case 'reminder_action':
        if (args.action === 'create') {
          const newR: ReminderItem = serverRecord
            ? { ...serverRecord, is_active: serverRecord.is_active ?? true }
            : {
                id: args.id || 'rem-' + Date.now(),
                message: args.text || 'Reminder',
                timeString: args.timeString || 'Soon',
                created_at: args.created_at || new Date().toISOString(),
                is_active: true,
              };
          setReminders((prev) =>
            prev.some((r) => r.id === newR.id) ? prev : [newR, ...prev]
          );
          setActiveModal('reminders');
          return `Reminder set: "${newR.message}" (${newR.timeString})`;
        } else {
          setActiveModal('reminders');
          return 'Reminders screen khol di gayi hai.';
        }

      case 'memory_action':
        if (args.action === 'save' && args.content) {
          const newM: MemoryItem = serverRecord
            ? { ...serverRecord, user_confirmed: true }
            : {
                id: args.id || 'mem-' + Date.now(),
                category: (args.category as any) || 'personal',
                content: args.content,
                created_at: args.created_at || new Date().toISOString(),
                user_confirmed: true,
              };
          setMemories((prev) =>
            prev.some((m) => m.id === newM.id) ? prev : [newM, ...prev]
          );
          setActiveModal('memory-brain');
          return `Maine ye baat yaad rakh li hai: "${newM.content}"`;
        } else if (args.action === 'clear') {
          setMemories([]);
          return 'Saari memories clear kar di gayi hain.';
        } else {
          setActiveModal('memory-brain');
          return 'Memory Brain open kar diya gaya hai.';
        }

      case 'visual_action':
      case 'show_visual': {
        const visualBrief = String(args?.brief || args?.prompt || '').trim();
        setVisualDrawerBrief(visualBrief);
        setIsVisualDrawerOpen(true);
        return `Visual Drawer par "${visualBrief || 'visual'}" open kiya gaya.`;
      }

      case 'work_task':
      case 'agent_task':
        setActiveModal('work-desk');
        setModalPayload({ text: args?.text || '', desk: args?.desk || 'jarvis_main', ...args });
        return `Task Desk par kaam start kiya ja raha hai.`;

      case 'soul_think':
        setActiveModal('memory-brain');
        setModalPayload({
          soulPrompt: args?.prompt || '',
          soulMode: args?.mode === 'sleep' ? 'sleep' : 'moment',
          autoReflect: true,
        });
        return `Soul Memory reflection open kiya gaya hai.`;

      case 'research_action':
        setActiveModal('research');
        setModalPayload({
          tab: args?.tab || 'search',
          query: args?.query || '',
        });
        return `Live Search & Research Hub open kiya gaya.`;

      default:
        return 'Command executed';
    }
  };

  // Main Send Message Function (also handles "Hey Jarvis" activation & "Byy Jarvis" deactivation)
  const sendMessage = async (userText: string) => {
    const trimmed = userText.trim();
    if (!trimmed) return;

    // 1. Check if user said "Byy Jarvis" / "Bye Jarvis" -> Deactivate Continuous Mode immediately
    if (SLEEP_WORD_REGEX.test(trimmed)) {
      continuousActiveRef.current = false;
      setIsContinuousActive(false);
      isProcessingRef.current = false;
      speechEngine.stopListening();
      setIsListening(false);
      setLiveTranscript('');

      const userMsg: ChatMessage = {
        id: 'msg-' + Date.now(),
        role: 'user',
        content: trimmed,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };

      const wakeCallout = 'Hey J.A.R.V.I.S';
      const byeReply =
        settings.language === 'Hindi'
          ? `अलविदा ${settings.nickname}! मैं अभी रुक रही हूँ। जब भी बात करनी हो, बस "${wakeCallout}" कह दीजिएगा।`
          : settings.language === 'English'
          ? `Goodbye ${settings.nickname}! Stepping back for now. Just say "${wakeCallout}" whenever you want to talk.`
          : `Alvida ${settings.nickname}! Main abhi rest kar rahi hoon... jab bhi zarurat ho, bas "${wakeCallout}" bol dijiyega!`;

      const botMsg: ChatMessage = {
        id: 'msg-' + (Date.now() + 1),
        role: 'assistant',
        content: byeReply,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };

      setHistory((prev) => [...prev, userMsg, botMsg]);
      speakText(byeReply, false);
      return;
    }

    // 1b. Stop request ("ruk jao", "stop it", "bas karo") -> halt active speaking/processing without cutting off session
    if (isStopRequest(trimmed)) {
      stopSpeaking();
      isProcessingRef.current = false;
      setState('idle');
      setStatusMessage(
        continuousActiveRef.current
          ? 'Continuous Mode: Listening... (Say "Byy Jarvis" to stop)'
          : 'Stopped • Ready'
      );
      if (continuousActiveRef.current) {
        beginRecognitionLoopRef.current();
      }
      return;
    }

    // 1c. Passive backchannel ("hmm", "achha", "theek hai", "ji") while speaking/processing -> ignore without interrupting
    if (isBackchannel(trimmed) && (isSpeakingRef.current || isProcessingRef.current)) {
      return;
    }

    // 2. Check if user said "Hey Jarvis" -> Activate Continuous Mode
    const hasWakeWord = WAKE_WORD_REGEX.test(trimmed);
    if (hasWakeWord) {
      continuousActiveRef.current = true;
      setIsContinuousActive(true);
    }

    const remainderAfterWake = hasWakeWord
      ? trimmed
          .replace(WAKE_WORD_REGEX, '')
          .replace(/^[,!?. -]+/, '')
          .trim()
      : trimmed;

    // 3. If user greeted ("Hello", "Hi", "Hey Jarvis", "Good morning", "Kaise ho", etc.), respond with a dynamic greeting and wait for command
    if (
      (hasWakeWord && (!remainderAfterWake || isPureGreetingInput(remainderAfterWake))) ||
      isPureGreetingInput(trimmed)
    ) {
      const userMsg: ChatMessage = {
        id: 'msg-' + Date.now(),
        role: 'user',
        content: trimmed,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };

      const recentAssistantMsgs = history
        .filter((h) => h.role === 'assistant')
        .map((h) => h.content);

      const dynamicGreetingReply = generateDynamicJarvisGreeting({
        userInput: trimmed,
        nickname: settings.nickname,
        language: settings.language,
        recentAssistantMessages: recentAssistantMsgs,
        clientHour: new Date().getHours(),
        companionId: 'jarvis',
      });

      const botMsg: ChatMessage = {
        id: 'msg-' + (Date.now() + 1),
        role: 'assistant',
        content: dynamicGreetingReply,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };

      setHistory((prev) => [...prev, userMsg, botMsg]);
      speakText(dynamicGreetingReply, true);
      return;
    }

    const userMessage: ChatMessage = {
      id: 'msg-' + Date.now(),
      role: 'user',
      content: trimmed,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    isProcessingRef.current = true;
    setHistory((prev) => [...prev, userMessage]);
    setState('processing');
    setStatusMessage('J.A.R.V.I.S is thinking...');

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: trimmed,
          history: history.slice(-6),
          nickname: settings.nickname,
          language: settings.language,
          companionId: 'jarvis',
          voiceName: settings.voiceName || 'Kore',
          voiceGender: settings.voiceGender || 'female',
          voiceStylePrompt: settings.voiceStylePrompt || '',
          activeMemories: memories.map((m) => m.content),
          emotionMode: settings.emotionMode || 'auto',
          emotionsEnabled: settings.emotionsEnabled !== false,
          clientHour: new Date().getHours(),
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
        }),
      });

      const data = await response.json().catch(() => ({}));
      const rawAssistantText =
        data.text ??
        data.fallbackText ??
        (settings.voiceGender === 'male'
          ? 'Ji boss, main aapki baat samajh gaya.'
          : 'Ji boss, main aapki baat samajh gayi.');

      const floorCheck = openReply(rawAssistantText);
      const settledFloor =
        floorCheck.verdict === 'wait' ? settleReply(rawAssistantText, true) : floorCheck;
      const shouldSpeak = data.speak !== false && settledFloor.verdict !== 'quiet';
      const assistantText =
        settledFloor.verdict === 'speak' && settledFloor.text
          ? settledFloor.text
          : String(rawAssistantText || '').trim();

      const responseEmotion =
        settings.emotionsEnabled === false
          ? 'calm'
          : typeof data.emotion === 'string' && EMOTION_MAP[data.emotion]
          ? data.emotion
          : settings.emotionMode && settings.emotionMode !== 'auto' && EMOTION_MAP[settings.emotionMode]
          ? settings.emotionMode
          : currentEmotionId;

      if (EMOTION_MAP[responseEmotion]) {
        setCurrentEmotionId(responseEmotion);
      }

      const spokenToPlay =
        typeof data.spokenText === 'string' && data.spokenText.trim() && settledFloor.verdict !== 'wait'
          ? data.spokenText.trim()
          : assistantText;

      const executedTools: Array<{ name: string; args: any; result: string }> = [];
      const serverTools = Array.isArray(data.executedTools) ? data.executedTools : [];

      if (Array.isArray(data.functionCalls) && data.functionCalls.length > 0) {
        setState('executing');
        const firstCall = data.functionCalls[0];
        setStatusMessage(`${describeTool(firstCall.name, firstCall.args || {})}...`);
        data.functionCalls.forEach((fc: any, idx: number) => {
          const matchingServer = serverTools[idx];
          const resultStr = executeClientSideTool(
            fc.name,
            fc.args || {},
            matchingServer?.record
          );
          executedTools.push({
            name: fc.name,
            args: fc.args,
            result: matchingServer?.result || resultStr,
          });
        });
      }

      if (data.groundingInfo) {
        setLatestResearchResult(data.groundingInfo);
      }

      const botMessage: ChatMessage = {
        id: 'msg-' + (Date.now() + 1),
        role: 'assistant',
        content: assistantText || '…',
        spokenText: spokenToPlay || assistantText || '…',
        emotion: responseEmotion,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        toolsExecuted: executedTools,
        groundingInfo: data.groundingInfo,
        ...(data.errorInfo ? { errorInfo: data.errorInfo } : {}),
      };

      setHistory((prev) => [...prev, botMessage]);
      isProcessingRef.current = false;

      if (shouldSpeak && spokenToPlay) {
        speakText(spokenToPlay, true, responseEmotion);
      } else if (continuousActiveRef.current) {
        beginRecognitionLoopRef.current();
      } else {
        setState('idle');
      }
    } catch (err: any) {
      isProcessingRef.current = false;
      setState('idle');
      setStatusMessage('Ready');

      const errCode = codeFor(String(err?.message || err || ''), 'gemini', false);
      const isOffline =
        (typeof navigator !== 'undefined' && navigator.onLine === false) || errCode === 'network';
      const fallbackText = isOffline
        ? 'Boss, abhi aapka internet connection offline hai. Live Google Search aur internet research ke liye kripya internet on karein.'
        : 'Ji boss, main aapki seva mein tayyar hoon. Kripya apna aadesh dobara batayein.';
      const errMsg: ChatMessage = {
        id: 'msg-' + (Date.now() + 1),
        role: 'assistant',
        content: fallbackText,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
      setHistory((prev) => [...prev, errMsg]);
      speakText(fallbackText, true);
    }
  };

  useEffect(() => {
    sendMessageRef.current = sendMessage;
  });

  // Internal recognition loop supporting both Active Continuous Conversation and Standby "Hey Jarvis" Wake-Word
  const beginRecognitionLoop = useCallback(() => {
    if (isSpeakingRef.current || isProcessingRef.current) return;

    speechEngine.setLanguage(settings.language);
    let finalHandled = false;
    let latestTranscript = '';

    const clearSilenceTimer = () => {
      if (silenceCommitTimerRef.current) {
        clearTimeout(silenceCommitTimerRef.current);
        silenceCommitTimerRef.current = null;
      }
    };

    const commitUtterance = (utteranceText: string) => {
      const textToSend = utteranceText.trim();
      if (finalHandled || !textToSend) return;
      finalHandled = true;
      clearSilenceTimer();
      setLiveTranscript('');
      speechEngine.stopListening();
      sendMessageRef.current(textToSend);
    };

    speechEngine.startListening({
      onStart: () => {
        const companionCallout = 'Hey J.A.R.V.I.S';
        const stopCallout = 'Bye Jarvis';
        if (continuousActiveRef.current) {
          setIsListening(true);
          setState('listening');
          setStatusMessage(`Listening • Say "${stopCallout}" to stop`);
        } else {
          setIsListening(false);
          setState('idle');
          setStatusMessage(`Standby • Say "${companionCallout}" to talk`);
        }
      },
      onResult: (text, isFinal) => {
        const cleaned = text.trim();
        if (!cleaned) return;
        latestTranscript = cleaned;

        // If in Standby Mode (not yet activated), listen specifically for "Hey Jarvis" or "Jarvis..."
        if (!continuousActiveRef.current) {
          if (WAKE_WORD_REGEX.test(cleaned)) {
            if (isFinal) {
              commitUtterance(cleaned);
            } else {
              setLiveTranscript(cleaned);
              clearSilenceTimer();
              silenceCommitTimerRef.current = setTimeout(() => {
                commitUtterance(latestTranscript);
              }, 950);
            }
          }
          return;
        }

        // In Active Continuous Mode: show live transcript & check instant "Byy Jarvis"
        setLiveTranscript(cleaned);

        if (SLEEP_WORD_REGEX.test(cleaned)) {
          commitUtterance(cleaned);
          return;
        }

        if (isFinal) {
          commitUtterance(cleaned);
        } else {
          // Auto-commit if user pauses speaking for 1.25s and browser hasn't emitted isFinal yet
          clearSilenceTimer();
          silenceCommitTimerRef.current = setTimeout(() => {
            if (continuousActiveRef.current && latestTranscript.trim()) {
              commitUtterance(latestTranscript);
            }
          }, 1250);
        }
      },
      onError: (err) => {
        clearSilenceTimer();
        setIsListening(false);
        const lower = String(err || '').toLowerCase();
        const isFatal =
          lower.includes('not-allowed') ||
          lower.includes('service-not-allowed') ||
          lower.includes('not supported') ||
          lower.includes('audio-capture');

        if (isFatal) {
          continuousActiveRef.current = false;
          setIsContinuousActive(false);
          setState('idle');
          setStatusMessage(
            lower.includes('not supported')
              ? 'Voice input unsupported in this browser — please type'
              : 'Microphone permission needed — tap mic or type'
          );
          return;
        }

        if (continuousActiveRef.current && !isSpeakingRef.current && !isProcessingRef.current) {
          if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
          restartTimerRef.current = setTimeout(() => {
            if (continuousActiveRef.current && !isSpeakingRef.current && !isProcessingRef.current) {
              beginRecognitionLoopRef.current();
            }
          }, 450);
        } else {
          setState('idle');
        }
      },
      onEnd: () => {
        clearSilenceTimer();
        if (finalHandled) return;

        // If the user spoke words (interim transcript captured) and recognition ended before isFinal=true, commit immediately!
        if (continuousActiveRef.current && latestTranscript.trim()) {
          commitUtterance(latestTranscript);
          return;
        }
        if (!continuousActiveRef.current && latestTranscript.trim() && WAKE_WORD_REGEX.test(latestTranscript)) {
          commitUtterance(latestTranscript);
          return;
        }

        if (continuousActiveRef.current && !isSpeakingRef.current && !isProcessingRef.current) {
          // Keep continuous conversation alive automatically
          if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
          restartTimerRef.current = setTimeout(() => {
            if (continuousActiveRef.current && !isSpeakingRef.current && !isProcessingRef.current) {
              beginRecognitionLoopRef.current();
            }
          }, 250);
        } else {
          setIsListening(false);
          setState('idle');
        }
      },
    });
  }, [settings.language]);

  useEffect(() => {
    beginRecognitionLoopRef.current = beginRecognitionLoop;
  }, [beginRecognitionLoop]);

  // Voice Recognition Controls (Activating Orb / Mic starts Continuous Conversation Mode)
  const startVoiceListening = () => {
    voiceActivatedRef.current = true;
    speechEngine.unlockAudio();
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (silenceCommitTimerRef.current) {
      clearTimeout(silenceCommitTimerRef.current);
      silenceCommitTimerRef.current = null;
    }
    stopSpeaking();
    continuousActiveRef.current = true;
    setIsContinuousActive(true);
    setLiveTranscript('');
    setState('listening');
    setIsListening(true);
    const stopCallout = 'Bye Jarvis';
    setStatusMessage(`Listening • Say "${stopCallout}" to stop`);
    beginRecognitionLoopRef.current();
  };

  const stopVoiceListening = () => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (silenceCommitTimerRef.current) {
      clearTimeout(silenceCommitTimerRef.current);
      silenceCommitTimerRef.current = null;
    }
    continuousActiveRef.current = false;
    setIsContinuousActive(false);
    speechEngine.stopListening();
    setIsListening(false);
    setLiveTranscript('');
    setState('idle');
    const companionCallout = 'Hey J.A.R.V.I.S';
    setStatusMessage(
      settings.wakeWordEnabled
        ? `Standby • Say "${companionCallout}" to talk`
        : 'Ready'
    );
  };

  // Modals & Inline Visual Drawer management
  const openModal = (modalId: string, payload?: any) => {
    if (modalId === 'visual-hub') {
      const brief = String(payload?.brief || payload?.prompt || '').trim();
      setVisualDrawerBrief(brief);
      setIsVisualDrawerOpen(true);
      return;
    }
    setActiveModal(modalId);
    setModalPayload(payload || null);
  };

  const closeModal = () => {
    setActiveModal(null);
    setModalPayload(null);
  };

  const openVisualDrawer = useCallback((brief = '') => {
    if (brief.trim()) {
      setVisualDrawerBrief(brief.trim());
    }
    setIsVisualDrawerOpen(true);
  }, []);

  const closeVisualDrawer = useCallback(() => {
    setIsVisualDrawerOpen(false);
  }, []);

  // Memory operations (sync canonical IDs from server)
  const addMemory = async (content: string, category = 'personal') => {
    const tempId = 'mem-temp-' + Date.now();
    const optimistic: MemoryItem = {
      id: tempId,
      category: category as any,
      content,
      created_at: new Date().toISOString(),
      user_confirmed: true,
    };
    setMemories((prev) => [optimistic, ...prev]);
    try {
      const resp = await fetch('/api/memories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, category }),
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data?.memory?.id) {
        setMemories((prev) =>
          prev.map((m) => (m.id === tempId ? { ...data.memory, user_confirmed: true } : m))
        );
      }
    } catch {
      // Local fallback already added
    }
  };

  const deleteMemory = async (id: string) => {
    setMemories((prev) => prev.filter((m) => m.id !== id));
    try {
      await fetch(`/api/memories/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch {
      // ignore
    }
  };

  const clearAllMemories = async () => {
    setMemories([]);
    try {
      await fetch('/api/memories', { method: 'DELETE' });
    } catch {
      // ignore
    }
  };

  // Reminder operations (sync canonical IDs from server)
  const addReminder = async (message: string, timeString: string) => {
    const tempId = 'rem-temp-' + Date.now();
    const optimistic: ReminderItem = {
      id: tempId,
      message,
      timeString,
      created_at: new Date().toISOString(),
      is_active: true,
    };
    setReminders((prev) => [optimistic, ...prev]);
    try {
      const resp = await fetch('/api/reminders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, timeString }),
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data?.reminder?.id) {
        setReminders((prev) =>
          prev.map((r) => (r.id === tempId ? data.reminder : r))
        );
      }
    } catch {
      // local fallback
    }
  };

  const deleteReminder = async (id: string) => {
    setReminders((prev) => prev.filter((r) => r.id !== id));
    try {
      await fetch(`/api/reminders/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch {
      // ignore
    }
  };

  // Sync Jarvis preferences + awareness + memories into unified MYRAA runtime on server
  useEffect(() => {
    const apiIntel = settings.apiIntelligence || DEFAULT_API_INTELLIGENCE;
    const provIntel = settings.providerIntelligence || DEFAULT_PROVIDER_INTELLIGENCE;
    const activeProv = provIntel.activeProvider;
    const activeModel = provIntel.providers[activeProv]?.model || apiIntel.reasoning.model;
    const syncTimer = setTimeout(() => {
      void fetch('/api/jarvis/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companionId: 'jarvis',
          nickname: settings.nickname,
          language: settings.language,
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
          voiceName: settings.voiceName || 'Kore',
          voiceGender: settings.voiceGender || 'female',
          voiceStylePrompt: settings.voiceStylePrompt || '',
          wakeWordEnabled: settings.wakeWordEnabled,
          screenAwarenessEnabled: Boolean(settings.screenAwarenessEnabled),
          drivingMode: Boolean(settings.drivingMode),
          activeMemories: memories.map((m) => m.content),
          provider: activeProv,
          model: activeModel,
          thinkingLevel: apiIntel.reasoning.thinkingLevel || 'low',
          ttsModel: apiIntel.tts.model,
          sttModel: apiIntel.stt.model,
          visionModel: apiIntel.visionSearch.model,
          apiIntelligence: {
            ...apiIntel,
            reasoning: {
              ...apiIntel.reasoning,
              provider: activeProv,
              model: activeModel,
            },
          },
          providerIntelligence: provIntel,
        }),
      })
        .then(() => refreshJarvisStatus())
        .catch(() => {});
    }, 250);

    return () => clearTimeout(syncTimer);
  }, [
    settings.companionId,
    settings.nickname,
    settings.language,
    settings.voiceName,
    settings.voiceGender,
    settings.voiceStylePrompt,
    settings.wakeWordEnabled,
    settings.screenAwarenessEnabled,
    settings.drivingMode,
    settings.apiIntelligence,
    settings.providerIntelligence,
    memories,
    refreshJarvisStatus,
  ]);

  const saveApiIntelligence = useCallback(
    async (nextConfig: ApiIntelligenceConfig) => {
      updateSettings({ apiIntelligence: nextConfig });
      try {
        await fetch('/api/jarvis/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nickname: settings.nickname,
            language: settings.language,
            voiceName: settings.voiceName || 'Kore',
            voiceGender: settings.voiceGender || 'female',
            voiceStylePrompt: settings.voiceStylePrompt || '',
            wakeWordEnabled: settings.wakeWordEnabled,
            screenAwarenessEnabled: Boolean(settings.screenAwarenessEnabled),
            drivingMode: Boolean(settings.drivingMode),
            activeMemories: memories.map((m) => m.content),
            model: nextConfig.reasoning.model,
            thinkingLevel: nextConfig.reasoning.thinkingLevel || 'low',
            ttsModel: nextConfig.tts.model,
            sttModel: nextConfig.stt.model,
            visionModel: nextConfig.visionSearch.model,
            apiIntelligence: nextConfig,
            providerIntelligence: settings.providerIntelligence || DEFAULT_PROVIDER_INTELLIGENCE,
          }),
        });
        await refreshJarvisStatus();
      } catch {
        // local state is still persisted in localStorage
      }
    },
    [
      settings.nickname,
      settings.language,
      settings.voiceName,
      settings.voiceGender,
      settings.voiceStylePrompt,
      settings.wakeWordEnabled,
      settings.screenAwarenessEnabled,
      settings.drivingMode,
      settings.providerIntelligence,
      memories,
      refreshJarvisStatus,
    ]
  );

  const saveProviderIntelligence = useCallback(
    async (
      next: ApiIntelligenceSettings
    ): Promise<{ ok: boolean; error?: string; providerIntelligence?: ApiIntelligenceSettings }> => {
      const normalized = mergeProviderIntelligence(next);
      const baseApiIntel = settings.apiIntelligence || DEFAULT_API_INTELLIGENCE;
      const activeCfg = normalized.providers[normalized.activeProvider];
      const nextApiIntel: ApiIntelligenceConfig = {
        ...baseApiIntel,
        reasoning: {
          ...baseApiIntel.reasoning,
          provider: normalized.activeProvider,
          model: activeCfg.model,
        },
      };

      try {
        const resp = await fetch('/api/jarvis/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nickname: settings.nickname,
            language: settings.language,
            voiceName: settings.voiceName || 'Kore',
            voiceGender: settings.voiceGender || 'female',
            voiceStylePrompt: settings.voiceStylePrompt || '',
            wakeWordEnabled: settings.wakeWordEnabled,
            screenAwarenessEnabled: Boolean(settings.screenAwarenessEnabled),
            drivingMode: Boolean(settings.drivingMode),
            activeMemories: memories.map((m) => m.content),
            provider: normalized.activeProvider,
            model: activeCfg.model,
            thinkingLevel: nextApiIntel.reasoning.thinkingLevel || 'low',
            ttsModel: nextApiIntel.tts.model,
            sttModel: nextApiIntel.stt.model,
            visionModel: nextApiIntel.visionSearch.model,
            apiIntelligence: nextApiIntel,
            providerIntelligence: normalized,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data?.ok) {
          return {
            ok: false,
            error: String(data?.message || 'Unable to save API Intelligence settings.'),
          };
        }
        const serverSaved = data.providerIntelligence
          ? mergeProviderIntelligence(data.providerIntelligence)
          : normalized;
        updateSettings({
          providerIntelligence: serverSaved,
          apiIntelligence: nextApiIntel,
        });
        await refreshJarvisStatus();
        return { ok: true, providerIntelligence: serverSaved };
      } catch (err: any) {
        return {
          ok: false,
          error: String(err?.message || 'Network error while saving settings.'),
        };
      }
    },
    [
      settings.nickname,
      settings.language,
      settings.voiceName,
      settings.voiceGender,
      settings.voiceStylePrompt,
      settings.wakeWordEnabled,
      settings.screenAwarenessEnabled,
      settings.drivingMode,
      settings.apiIntelligence,
      memories,
      refreshJarvisStatus,
    ]
  );

  const testProviderConnection = useCallback(
    async (provider: AiProviderId, baseUrl?: string): Promise<ProviderTestResult> => {
      try {
        const resp = await fetch('/api/jarvis/providers/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider, baseUrl }),
        });
        const data = await resp.json().catch(() => ({}));
        const status: ProviderTestResult['status'] =
          data?.status === 'connected'
            ? 'connected'
            : data?.status === 'not_configured'
            ? 'not_configured'
            : 'failed';
        void refreshJarvisStatus();
        return {
          provider,
          status,
          message: String(data?.message || (status === 'connected' ? 'Connected' : 'Connection test failed.')),
          models: Array.isArray(data?.models) ? data.models : [],
          checkedAt: String(data?.checkedAt || new Date().toISOString()),
        };
      } catch (err: any) {
        return {
          provider,
          status: 'failed',
          message: String(err?.message || 'Unable to reach server to test provider connection.'),
          models: [],
          checkedAt: new Date().toISOString(),
        };
      }
    },
    [refreshJarvisStatus]
  );

  // Unified MYRAA Capability Dispatchers
  const checkProviders = useCallback(async () => {
    const resp = await fetch('/api/jarvis/providers');
    return resp.json();
  }, []);

  const runVisualHub = useCallback(async (brief: string) => {
    const resp = await fetch('/api/jarvis/visual/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brief }),
    });
    return resp.json();
  }, []);

  const stopVisualHub = useCallback(async (runId?: string) => {
    const resp = await fetch('/api/myraa/visual/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(runId ? { run: runId } : {}),
    });
    const data = await resp.json().catch(() => ({}));
    return Boolean(data?.stopped);
  }, []);

  const submitWorkTask = useCallback(async (text: string, desk = 'jarvis_main') => {
    const resp = await fetch('/api/myraa/work/task', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, desk }),
    });
    return resp.json();
  }, []);

  const stopWorkTask = useCallback(async (desk = 'jarvis_main') => {
    const resp = await fetch('/api/myraa/work/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ desk }),
    });
    const data = await resp.json().catch(() => ({}));
    return Boolean(data?.stopped);
  }, []);

  const closeWorkDesk = useCallback(async (desk = 'jarvis_main') => {
    const resp = await fetch('/api/myraa/work/close', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ desk }),
    });
    const data = await resp.json().catch(() => ({}));
    return Boolean(data?.closed);
  }, []);

  const reflectSoul = useCallback(
    async (
      prompt = 'Review my saved personal memories and active reminders in MEMORY.md, organize insights clearly, and highlight key routines or preferences.',
      mode: 'moment' | 'sleep' = 'moment'
    ) => {
      const resp = await fetch('/api/jarvis/soul/reflect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, mode }),
      });
      const data = await resp.json().catch(() => ({ ok: false, error: 'Soul reflect request failed' }));
      void refreshJarvisStatus();
      return data;
    },
    [refreshJarvisStatus]
  );

  const fetchSoulNotes = useCallback(async () => {
    const resp = await fetch('/api/jarvis/soul/notes');
    const data = await resp.json().catch(() => ({}));
    return {
      memoryDir: String(data?.memoryDir || '.jarvis-soul-memory'),
      notes: Array.isArray(data?.notes) ? data.notes : [],
    };
  }, []);

  const fetchSchedules = useCallback(async () => {
    const resp = await fetch('/api/myraa/schedules');
    const data = await resp.json().catch(() => ({}));
    return {
      tasks: Array.isArray(data?.tasks) ? data.tasks : [],
      dueSoon: Boolean(data?.dueSoon),
    };
  }, []);

  const createSchedule = useCallback(
    async (prompt: string, cron = '0 9 * * *', recurring = true) => {
      const resp = await fetch('/api/myraa/schedules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, cron, recurring }),
      });
      const data = await resp.json().catch(() => ({}));
      void refreshJarvisStatus();
      return data;
    },
    [refreshJarvisStatus]
  );

  const deleteSchedule = useCallback(
    async (id: string) => {
      const resp = await fetch(`/api/myraa/schedules/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = await resp.json().catch(() => ({}));
      void refreshJarvisStatus();
      return data;
    },
    [refreshJarvisStatus]
  );

  const transcribeAudioClip = useCallback(
    async (audioBase64: string, mime = 'audio/pcm', sampleRate = 16000) => {
      const resp = await fetch('/api/myraa/ears/clip/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audio: audioBase64, mime, sampleRate }),
      });
      const data = await resp.json().catch(() => ({}));
      return {
        ok: Boolean(data?.ok),
        text: String(data?.text || ''),
        skipped: data?.skipped,
        error: data?.error,
        code: data?.code,
      };
    },
    []
  );

  const measureMicLoudness = useCallback((samples: Float32Array, sampleRate: number): number | null => {
    try {
      const lufs = integratedLoudness(samples, sampleRate);
      return Number.isFinite(lufs) ? lufs : null;
    } catch {
      return null;
    }
  }, []);

  const cleanupClipCapture = useCallback(() => {
    const cap = clipCaptureRef.current;
    try {
      cap.processor?.disconnect();
    } catch {
      // ignore
    }
    try {
      cap.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore
    }
    try {
      if (cap.ctx && cap.ctx.state !== 'closed') {
        void cap.ctx.close();
      }
    } catch {
      // ignore
    }
    cap.processor = null;
    cap.stream = null;
    cap.ctx = null;
  }, []);

  const startClipRecording = useCallback(async () => {
    if (isClipRecording) return;
    if (!navigator?.mediaDevices?.getUserMedia) {
      setStatusMessage('Microphone capture is not supported in this browser.');
      return;
    }
    stopSpeaking();
    speechEngine.stopListening();
    setIsListening(false);
    setMicLoudnessLufs(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);

      const cap = clipCaptureRef.current;
      cap.stream = stream;
      cap.ctx = ctx;
      cap.processor = processor;
      cap.chunks = [];
      cap.floatSamples = [];
      cap.sampleRate = ctx.sampleRate || 16000;

      processor.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        const copyFloat = new Float32Array(input.length);
        copyFloat.set(input);
        cap.floatSamples.push(copyFloat);

        const pcm16 = new Int16Array(input.length);
        for (let i = 0; i < input.length; i += 1) {
          const clamped = Math.max(-1, Math.min(1, input[i]));
          pcm16[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
        }
        cap.chunks.push(pcm16);

        // Rolling loudness calculation over ~0.5s window
        const recent = cap.floatSamples.slice(-4);
        const totalLen = recent.reduce((sum, arr) => sum + arr.length, 0);
        if (totalLen >= cap.sampleRate * 0.4) {
          const merged = new Float32Array(totalLen);
          let offset = 0;
          for (const arr of recent) {
            merged.set(arr, offset);
            offset += arr.length;
          }
          const lufs = measureMicLoudness(merged, cap.sampleRate);
          if (lufs !== null) {
            setMicLoudnessLufs(Math.round(lufs * 10) / 10);
          }
        }
      };

      source.connect(processor);
      processor.connect(ctx.destination);
      setIsClipRecording(true);
      setState('listening');
      setStatusMessage('Gemini Clip Mic Recording... Tap again to transcribe');
    } catch {
      cleanupClipCapture();
      setIsClipRecording(false);
      setState('idle');
      setStatusMessage('Microphone permission denied or unavailable.');
    }
  }, [cleanupClipCapture, isClipRecording, measureMicLoudness]);

  const stopClipRecording = useCallback(async () => {
    if (!isClipRecording) return;
    const cap = clipCaptureRef.current;
    const capturedChunks = [...cap.chunks];
    const sampleRate = cap.sampleRate || 16000;
    cleanupClipCapture();
    setIsClipRecording(false);
    setMicLoudnessLufs(null);

    if (capturedChunks.length === 0) {
      setState('idle');
      setStatusMessage('No audio captured.');
      return;
    }

    setState('processing');
    setStatusMessage('Transcribing audio clip via Gemini Ears...');

    const totalSamples = capturedChunks.reduce((sum, c) => sum + c.length, 0);
    const mergedPcm = new Int16Array(totalSamples);
    let offset = 0;
    for (const chunk of capturedChunks) {
      mergedPcm.set(chunk, offset);
      offset += chunk.length;
    }

    const bytes = new Uint8Array(mergedPcm.buffer);
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    const base64Audio = btoa(binary);

    try {
      const res = await transcribeAudioClip(base64Audio, 'audio/pcm', sampleRate);
      if (res.ok && res.text.trim()) {
        setStatusMessage(`Heard: "${res.text.trim()}"`);
        await sendMessageRef.current(res.text.trim());
      } else if (res.skipped === 'silent') {
        setState('idle');
        setStatusMessage('Audio clip was silent — please speak louder and try again.');
      } else {
        setState('idle');
        setStatusMessage(res.error || 'Unable to transcribe audio clip.');
      }
    } catch (err: any) {
      setState('idle');
      setStatusMessage(err?.message || 'Clip transcription error.');
    }
  }, [cleanupClipCapture, isClipRecording, transcribeAudioClip]);

  useEffect(() => {
    return () => {
      if (restartTimerRef.current) {
        clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      if (silenceCommitTimerRef.current) {
        clearTimeout(silenceCommitTimerRef.current);
        silenceCommitTimerRef.current = null;
      }
      cleanupClipCapture();
    };
  }, [cleanupClipCapture]);

  return (
    <AssistantContext.Provider
      value={{
        state,
        setState,
        statusMessage,
        history,
        memories,
        reminders,
        settings,
        updateSettings,
        allVoices,
        selectAiVoice,
        addCustomVoice,
        deleteCustomVoice,
        batteryLevel,
        isCharging,
        locationInfo,
        locationLoading,
        refreshLocation,
        activeModal,
        openModal,
        closeModal,
        modalPayload,
        isVisualDrawerOpen,
        visualDrawerBrief,
        openVisualDrawer,
        closeVisualDrawer,
        sendMessage,
        startVoiceListening,
        stopVoiceListening,
        isListening,
        isContinuousActive,
        liveTranscript,
        currentEmotionId,
        setEmotionMode,
        speakText,
        stopSpeaking,
        isSpeaking,
        clearHistory,
        latestResearchResult,
        setLatestResearchResult,
        addMemory,
        deleteMemory,
        clearAllMemories,
        addReminder,
        deleteReminder,
        jarvisStatus,
        refreshJarvisStatus,
        saveApiIntelligence,
        saveProviderIntelligence,
        testProviderConnection,
        checkProviders,
        runVisualHub,
        stopVisualHub,
        submitWorkTask,
        stopWorkTask,
        closeWorkDesk,
        reflectSoul,
        fetchSoulNotes,
        fetchSchedules,
        createSchedule,
        deleteSchedule,
        transcribeAudioClip,
        measureMicLoudness,
        isClipRecording,
        micLoudnessLufs,
        startClipRecording,
        stopClipRecording,
      }}
    >
      {children}
    </AssistantContext.Provider>
  );
};

export const useAssistant = () => {
  const context = useContext(AssistantContext);
  if (!context) throw new Error('useAssistant must be used within an AssistantProvider');
  return context;
};
