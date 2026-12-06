export interface SearchSource {
  title: string;
  url: string;
  source?: string;
  publishedAt?: string;
  snippet?: string;
}

export interface ResearchBreakdown {
  beginnerExplanation?: string;
  advancedExplanation?: string;
  backgroundContext?: string;
  factsAndTechnicalDetails?: string[];
  viewpointsComparison?: string;
  practicalExamples?: string[];
  uncertainOrDisputed?: string;
}

export interface GroundingInfo {
  isLiveGrounded: boolean;
  mode: 'search' | 'news' | 'deep_research' | 'realtime' | 'general_knowledge';
  searchQueries: string[];
  summary: string;
  detailedExplanation: string;
  sources: SearchSource[];
  relatedQuestions: string[];
  lastUpdated: string;
  category?: string;
  researchBreakdown?: ResearchBreakdown;
  cached?: boolean;
}

export interface NewsArticle {
  id: string;
  title: string;
  summary: string;
  url: string;
  source: string;
  publishedAt: string;
  category: 'India' | 'World' | 'Technology' | 'Science' | 'Education' | 'Business' | 'Sports' | 'Odisha';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  toolsExecuted?: Array<{
    name: string;
    args: any;
    result?: string;
  }>;
  groundingInfo?: GroundingInfo;
  errorInfo?: {
    code: string;
    message: string;
    permanent?: boolean;
  };
  audioPlaying?: boolean;
  emotion?: string;
  spokenText?: string;
}

export interface MemoryItem {
  id: string;
  category: 'personal' | 'routine' | 'facts' | 'projects' | 'preferences';
  content: string;
  created_at: string;
  user_confirmed?: boolean;
}

export interface ReminderItem {
  id: string;
  message: string;
  timeString: string;
  created_at: string;
  is_active: boolean;
}

export interface AiVoiceProfile {
  id: string;
  name: string;
  baseVoice: 'Kore' | 'Aoede' | 'Zephyr' | 'Puck' | 'Charon' | 'Fenrir';
  gender: 'female' | 'male';
  tone: string;
  description: string;
  isCustom?: boolean;
}

export interface ApiModuleConfig {
  id: 'reasoning' | 'tts' | 'stt' | 'visionSearch';
  name: string;
  endpoint: string;
  provider: 'gemini' | 'anthropic' | 'groq' | 'openrouter';
  model: string;
  thinkingLevel?: 'low' | 'medium' | 'high';
  enabled: boolean;
  notes?: string;
}

export interface ApiIntelligenceConfig {
  reasoning: ApiModuleConfig;
  tts: ApiModuleConfig;
  stt: ApiModuleConfig;
  visionSearch: ApiModuleConfig;
}

export type AiProviderId = 'gemini' | 'groq' | 'openrouter';

export type ProviderConnectionStatus = 'connected' | 'failed' | 'not_configured';

export interface ProviderSettingsEntry {
  provider: AiProviderId;
  model: string;
  baseUrl: string;
}

export interface ApiIntelligenceSettings {
  activeProvider: AiProviderId;
  providers: Record<AiProviderId, ProviderSettingsEntry>;
}

export interface ProviderTestResult {
  provider: AiProviderId;
  status: ProviderConnectionStatus;
  message: string;
  models?: Array<{ id: string; label: string; note?: string }>;
  checkedAt: string;
}

export interface AssistantSettings {
  companionId?: 'jarvis';
  nickname: string;
  language: 'Hinglish' | 'Hindi' | 'English';
  voiceId: string;
  voiceName: string;
  voiceGender: 'female' | 'male';
  voiceStylePrompt: string;
  customVoices: AiVoiceProfile[];
  ttsSpeed: number;
  ttsPitch: number;
  wakeWordEnabled: boolean;
  screenAwarenessEnabled: boolean;
  drivingMode: boolean;
  darkMode: boolean;
  emotionsEnabled?: boolean;
  emotionMode?: string;
  apiIntelligence?: ApiIntelligenceConfig;
  providerIntelligence?: ApiIntelligenceSettings;
}

export interface JarvisSystemStatus {
  ok: boolean;
  hasGeminiKey: boolean;
  providerKeys?: {
    gemini: boolean;
    groq: boolean;
    openrouter: boolean;
  };
  providerIntelligence?: ApiIntelligenceSettings;
  mouseTaken: boolean;
  schedulesCount: number;
  dueSoon: boolean;
  voiceSessions: number;
  modules?: {
    brain?: { ok: boolean; model: string; provider: string; thinking?: string; enabled?: boolean };
    tts?: { ok: boolean; engine: string; activeVoice: string; model?: string; enabled?: boolean };
    clipEars?: { ok: boolean; model: string; enabled?: boolean };
    visionSearch?: { ok: boolean; model: string; enabled?: boolean };
    visualHub?: { ok: boolean; runs?: any[] };
    workDesk?: { ok: boolean; activeDesks: number; desks?: any[] };
    soulMemory?: { ok: boolean; memoryCount: number; folderReady: boolean };
    schedules?: { ok: boolean; count: number; dueSoon: boolean };
    safetyGuard?: { ok: boolean };
    screenAutomation?: { ok: boolean; mouseTaken: boolean; aimMode: string };
    relayAndVoice?: { ok: boolean; activeSessions: number };
    weatherAndNews?: { ok: boolean };
  };
}

export interface FeatureItem {
  id: string;
  titleHi: string;
  titleEn: string;
  category: 'CORE' | 'UTILITY' | 'MEDIA' | 'VISION' | 'SOCIAL';
  iconName: string;
  description: string;
  badgeColor: string;
}

export type AssistantState = 'idle' | 'listening' | 'processing' | 'speaking' | 'executing' | 'error';
