import express from 'express';
import dotenv from 'dotenv';
import * as fs from 'node:fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel, Modality, type Tool } from '@google/genai';
import {
  generateDynamicJarvisGreeting,
  isPureGreetingInput,
} from './src/utils/greetings';
import { MyraaAppChannel, MyraaBridge } from './src/myraa/MyraaBridge';
import {
  MyraaWorkManager,
  WorkConfigError,
  validateDeskId,
  type MyraaWorkSettings,
} from './src/myraa/MyraaWorkDesk';
import type {
  MyraaAgentConfig,
  MyraaModelClient,
  MyraaModelTransport,
  MyraaTransportMessage,
} from './src/myraa/MyraaAgentEngine';
import {
  ConfigError,
  MyraaConfigStore,
  type MyraaSettings,
  missingKeys,
  resolveEffectiveTimeZone,
} from './src/myraa/MyraaConfig';
import { isMouseTaken, setMouseTaken, MyraaShot } from './src/myraa/MyraaHands';
import { AimError, createAimerFromSettings } from './src/myraa/MyraaAimer';
import { MyraaVoiceSessionManager } from './src/myraa/MyraaVoicePipeline';
import {
  MyraaGeminiRelay,
  RELAY_PATH,
  RelayError,
  estimateTokens,
} from './src/myraa/MyraaGeminiRelay';
import { MyraaHost } from './src/myraa/MyraaHost';
import { classifyGoogleError, retrySecs, splitReply } from './src/myraa/MyraaGeminiTts';
import {
  MyraaSoulManager,
  classifySoulError,
  executeSoulMemoryTool,
  type SoulRunExecutionContext,
  type SoulRunResult,
} from './src/myraa/MyraaSoul';
import {
  ClipError,
  CloudClipTranscriber,
  DirectClipTranscriber,
  MIN_CLIP_SECS,
  SAMPLE_RATE,
  encodeClip,
  isClipSilent,
  resamplePcm16,
  trimSilence,
} from './src/myraa/MyraaClipEars';
import { listModels } from './src/myraa/MyraaProviders';
import { HOLD_SECS, dueWithin, filePath as scheduleFilePath, readSchedules } from './src/myraa/MyraaSchedules';
import {
  MyraaVisualManager,
  type VisualClientOptions,
  type VisualDrawerClient,
  type VisualStreamEvent,
} from './src/myraa/MyraaVisual';
import { Floor } from './src/myraa/MyraaFloor';
import { MyraaSafetyGuard } from './src/myraa/MyraaSafety';
import {
  applySyncedVoiceToSettings,
  buildJarvisSoulPayload,
  buildJarvisUnifiedPrompt,
  buildJarvisVisualPayload,
  cleanJarvisFloorReply,
  detectInstantDeviceAction,
  detectJarvisSpecialIntent,
  resolveJarvisVoiceName,
  reviewJarvisToolCalls,
  safeJarvisError,
  syncJarvisToMyraaConfig,
} from './src/myraa/JarvisUnifiedRuntime';
import { AI_VOICE_PRESETS } from './src/data/voicesData';
import {
  HUMAN_EMOTIONS,
  getEmotionProfile,
  infuseSentenceLevelEmotions,
  selectAdaptiveEmotion,
  stripEmotionTagsForDisplay,
} from './src/data/emotionsData';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '25mb' }));

// Initialize Google Gemini SDK with v1beta for tools and reasoning
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Dedicated module-scope TTS client (speechMetadata & speechConfig require v1beta)
const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Tool Function Declarations for J.A.R.V.I.S (only real web-capable tools)
const jarvisTools: Tool[] = [
  {
    functionDeclarations: [
      {
        name: 'camera_action',
        description: 'Opens the device camera or photo uploader for AI Vision analysis.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            mode: { type: Type.STRING, description: '"photo", "selfie", or "open"' },
          },
          required: ['mode'],
        },
      },
      {
        name: 'whatsapp_action',
        description: 'Opens WhatsApp composer with a prepared message.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            contactName: { type: Type.STRING, description: 'Contact name or phone number' },
            message: { type: Type.STRING, description: 'The message content to send' },
          },
          required: ['message'],
        },
      },
      {
        name: 'maps_action',
        description: 'Opens Google Maps navigation, nearby search, or location lookup.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            actionType: { type: Type.STRING, description: '"navigate", "search", or "nearby"' },
            query: { type: Type.STRING, description: 'Destination or place name' },
          },
          required: ['actionType', 'query'],
        },
      },
      {
        name: 'reminder_action',
        description: 'Creates, checks, or manages reminders.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            action: { type: Type.STRING, description: '"create", "list", "delete"' },
            text: { type: Type.STRING, description: 'Reminder description' },
            timeString: { type: Type.STRING, description: 'Time or duration, e.g. "shaam 5 baje", "8:00 AM"' },
          },
          required: ['action'],
        },
      },
      {
        name: 'memory_action',
        description: 'Saves a personal fact to memory, recalls memory, or clears memories.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            action: { type: Type.STRING, description: '"save", "recall", "clear"' },
            content: { type: Type.STRING, description: 'Information to remember' },
            category: { type: Type.STRING, description: 'e.g. "preference", "fact", "routine", "personal"' },
          },
          required: ['action'],
        },
      },
      {
        name: 'visual_action',
        description: 'Opens the Visual Hub to render an interactive diagram, chart, card, or explanation page.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            brief: { type: Type.STRING, description: 'Visual brief or topic to render' },
          },
          required: ['brief'],
        },
      },
      {
        name: 'work_task',
        description: 'Delegates a multi-step task to the Task Desk for background execution.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            text: { type: Type.STRING, description: 'Task instructions to execute on the desk' },
            desk: { type: Type.STRING, description: 'Optional desk id (defaults to jarvis_main)' },
          },
          required: ['text'],
        },
      },
      {
        name: 'soul_think',
        description: 'Reflects on and organizes saved personal memories inside the Soul Memory vault.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            prompt: { type: Type.STRING, description: 'Reflection question or focus topic' },
            mode: { type: Type.STRING, description: '"moment" or "sleep"' },
          },
          required: ['prompt'],
        },
      },
      {
        name: 'research_action',
        description: 'Opens Live Google Web Search, Live News, or Deep Research modal.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            tab: { type: Type.STRING, description: '"search", "news", or "deep_research"' },
            query: { type: Type.STRING, description: 'Search topic or category' },
          },
          required: ['tab'],
        },
      },
    ],
  },
];

// Persistent Memory In-memory Store (with file or runtime persistence)
interface MemoryRecord {
  id: string;
  category: string;
  content: string;
  created_at: string;
}

interface ReminderRecord {
  id: string;
  message: string;
  timeString: string;
  created_at: string;
  is_active: boolean;
}

let storedMemories: MemoryRecord[] = [
  {
    id: 'mem-1',
    category: 'personal',
    content: 'User prefers to be addressed as "boss" and likes Hinglish conversation.',
    created_at: new Date().toISOString(),
  },
  {
    id: 'mem-2',
    category: 'routine',
    content: 'User usually checks weather and daily schedule in the afternoon.',
    created_at: new Date().toISOString(),
  },
];

let storedReminders: ReminderRecord[] = [
  {
    id: 'rem-1',
    message: 'Important meeting review',
    timeString: '5:00 PM',
    created_at: new Date().toISOString(),
    is_active: true,
  },
];

const recentJarvisEmotions: string[] = [];

const JARVIS_SOUL_MEMORY_DIR = path.resolve(process.cwd(), '.jarvis-soul-memory');
const PROVIDER_INTELLIGENCE_FILE = path.join(JARVIS_SOUL_MEMORY_DIR, 'provider-intelligence.json');

interface ServerApiIntelligenceState {
  reasoning: { enabled: boolean; provider: string; model: string; thinkingLevel: 'low' | 'medium' | 'high' };
  tts: { enabled: boolean; provider: string; model: string };
  stt: { enabled: boolean; provider: string; model: string };
  visionSearch: { enabled: boolean; provider: string; model: string };
}

let activeApiIntelligence: ServerApiIntelligenceState = {
  reasoning: { enabled: true, provider: 'gemini', model: 'gemini-4-hydrogen', thinkingLevel: 'low' },
  tts: { enabled: true, provider: 'gemini', model: 'gemini-3.8-flash-tts' },
  stt: { enabled: true, provider: 'gemini', model: 'gemini-3.5-transcribe' },
  visionSearch: { enabled: true, provider: 'gemini', model: 'gemini-3.1-flash-lite' },
};

type ServerAiProviderId = 'gemini' | 'groq' | 'openrouter';

interface ServerProviderEntry {
  provider: ServerAiProviderId;
  model: string;
  baseUrl: string;
}

interface ServerProviderIntelligenceState {
  activeProvider: ServerAiProviderId;
  providers: Record<ServerAiProviderId, ServerProviderEntry>;
}

const DEFAULT_PROVIDER_BASE_URLS: Record<ServerAiProviderId, string> = {
  gemini: 'https://generativelanguage.googleapis.com',
  groq: 'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
};

const DEFAULT_PROVIDER_MODELS: Record<ServerAiProviderId, string> = {
  gemini: 'gemini-4-hydrogen',
  groq: 'openai/gpt-oss-120b',
  openrouter: 'anthropic/claude-haiku-5.5',
};

function createDefaultProviderIntelligence(): ServerProviderIntelligenceState {
  return {
    activeProvider: 'gemini',
    providers: {
      gemini: {
        provider: 'gemini',
        model: DEFAULT_PROVIDER_MODELS.gemini,
        baseUrl: DEFAULT_PROVIDER_BASE_URLS.gemini,
      },
      groq: {
        provider: 'groq',
        model: DEFAULT_PROVIDER_MODELS.groq,
        baseUrl: DEFAULT_PROVIDER_BASE_URLS.groq,
      },
      openrouter: {
        provider: 'openrouter',
        model: DEFAULT_PROVIDER_MODELS.openrouter,
        baseUrl: DEFAULT_PROVIDER_BASE_URLS.openrouter,
      },
    },
  };
}

function isSupportedAiProvider(raw: unknown): raw is ServerAiProviderId {
  return raw === 'gemini' || raw === 'groq' || raw === 'openrouter';
}

function sanitizeProviderBaseUrl(
  rawUrl: unknown,
  provider: ServerAiProviderId
): { ok: true; url: string } | { ok: false; message: string } {
  const candidate = String(rawUrl ?? '').trim().replace(/\/+$/, '') || DEFAULT_PROVIDER_BASE_URLS[provider];
  if (candidate.length > 300) {
    return { ok: false, message: `${provider} base URL must be 300 characters or fewer.` };
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, message: `Invalid ${provider} base URL.` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, message: `${provider} base URL cannot include credentials.` };
  }
  const host = parsed.hostname.toLowerCase();
  const isLocalHttp = parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    return { ok: false, message: `${provider} base URL must use HTTPS (or http://localhost).` };
  }
  if (
    host === '0.0.0.0' ||
    host === '169.254.169.254' ||
    host.endsWith('.internal')
  ) {
    return { ok: false, message: `${provider} base URL host is not permitted.` };
  }
  const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  return { ok: true, url: normalized || DEFAULT_PROVIDER_BASE_URLS[provider] };
}

function sanitizeProviderModel(rawModel: unknown, fallback: string): { ok: true; model: string } | { ok: false; message: string } {
  const candidate = String(rawModel ?? '').trim().slice(0, 120) || fallback;
  if (!/^[A-Za-z0-9._:/@-]+$/.test(candidate)) {
    return { ok: false, message: `Invalid model ID '${candidate}'. Use letters, numbers, '.', '_', '-', ':', '@', or '/'.` };
  }
  return { ok: true, model: candidate };
}

function normalizeProviderIntelligence(
  raw: unknown,
  current: ServerProviderIntelligenceState
): { ok: true; value: ServerProviderIntelligenceState } | { ok: false; message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'providerIntelligence must be an object.' };
  }
  const obj = raw as Record<string, unknown>;
  const activeProvider: ServerAiProviderId = isSupportedAiProvider(obj.activeProvider)
    ? obj.activeProvider
    : current.activeProvider;
  const rawProviders =
    obj.providers && typeof obj.providers === 'object' && !Array.isArray(obj.providers)
      ? (obj.providers as Record<string, unknown>)
      : {};

  const nextProviders = { ...current.providers };
  for (const pid of ['gemini', 'groq', 'openrouter'] as const) {
    const entry =
      rawProviders[pid] && typeof rawProviders[pid] === 'object' && !Array.isArray(rawProviders[pid])
        ? (rawProviders[pid] as Record<string, unknown>)
        : {};
    const urlCheck = sanitizeProviderBaseUrl(entry.baseUrl ?? current.providers[pid].baseUrl, pid);
    if (!urlCheck.ok) {
      return urlCheck;
    }
    const modelCheck = sanitizeProviderModel(entry.model ?? current.providers[pid].model, DEFAULT_PROVIDER_MODELS[pid]);
    if (!modelCheck.ok) {
      return modelCheck;
    }
    nextProviders[pid] = {
      provider: pid,
      model: modelCheck.model,
      baseUrl: urlCheck.url,
    };
  }

  return {
    ok: true,
    value: {
      activeProvider,
      providers: nextProviders,
    },
  };
}

function loadPersistedProviderIntelligence(): ServerProviderIntelligenceState {
  const defaults = createDefaultProviderIntelligence();
  try {
    if (!fs.existsSync(PROVIDER_INTELLIGENCE_FILE)) {
      return defaults;
    }
    const raw = fs.readFileSync(PROVIDER_INTELLIGENCE_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    const normalized = normalizeProviderIntelligence(parsed, defaults);
    if (normalized.ok) {
      return normalized.value;
    }
  } catch {
    // ignore corrupt/unreadable persisted file and use defaults
  }
  return defaults;
}

function persistProviderIntelligence(state: ServerProviderIntelligenceState): void {
  try {
    fs.mkdirSync(JARVIS_SOUL_MEMORY_DIR, { recursive: true });
    fs.writeFileSync(PROVIDER_INTELLIGENCE_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch {
    // non-fatal workspace write failure
  }
}

let activeProviderIntelligence: ServerProviderIntelligenceState = loadPersistedProviderIntelligence();
activeApiIntelligence.reasoning.provider = activeProviderIntelligence.activeProvider;
activeApiIntelligence.reasoning.model =
  activeProviderIntelligence.providers[activeProviderIntelligence.activeProvider].model;

function getServerProviderKey(provider: ServerAiProviderId): string {
  if (provider === 'gemini') return (process.env.GEMINI_API_KEY || '').trim();
  if (provider === 'groq') return (process.env.GROQ_API_KEY || '').trim();
  return (process.env.OPENROUTER_API_KEY || '').trim();
}

function providerEnvVarName(provider: ServerAiProviderId): string {
  if (provider === 'gemini') return 'GEMINI_API_KEY';
  if (provider === 'groq') return 'GROQ_API_KEY';
  return 'OPENROUTER_API_KEY';
}

function scrubServerSecrets(raw: unknown): string {
  let out = raw instanceof Error ? raw.message : String(raw ?? '');
  const envKeys = [
    process.env.GEMINI_API_KEY,
    process.env.GROQ_API_KEY,
    process.env.OPENROUTER_API_KEY,
  ];
  for (const key of envKeys) {
    const trimmed = String(key || '').trim();
    if (trimmed) {
      out = out.split(trimmed).join('<key>');
    }
  }
  out = out
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '<key>')
    .replace(/gsk_[0-9A-Za-z_-]{16,}/g, '<key>')
    .replace(/sk-or-v1-[0-9A-Za-z_-]{16,}/g, '<key>')
    .replace(/Bearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer <key>');
  return out.replace(/\s+/g, ' ').trim().slice(0, 260);
}

export function resolveGeminiThinkingLevel(
  modelName: string,
  level: 'low' | 'medium' | 'high' = 'low'
): ThinkingLevel {
  if (level === 'high') return ThinkingLevel.HIGH;
  if (level === 'medium') return ThinkingLevel.MEDIUM;
  const lower = String(modelName || '').toLowerCase();
  if (lower.includes('flash-lite') && !lower.includes('gemini-4')) {
    return ThinkingLevel.MINIMAL;
  }
  return ThinkingLevel.LOW;
}

function filterGeminiModel(candidate: string | undefined, fallback = 'gemini-4-hydrogen'): string {
  const trimmed = String(candidate || '').trim();
  return /^gemini-/i.test(trimmed) ? trimmed : fallback;
}

function resolveEffectiveProviderKey(provider: ServerAiProviderId, settings?: MyraaSettings | null): string {
  const envKey = getServerProviderKey(provider);
  if (envKey) return envKey;
  if (!settings) return '';
  if (provider === 'gemini') return (settings.keys.gemini || '').trim();
  if (provider === 'groq') return (settings.keys.groq || '').trim();
  return (settings.keys.openrouter || '').trim();
}

function getProviderFallbackOrder(
  preferred: ServerAiProviderId,
  settings?: MyraaSettings | null
): ServerAiProviderId[] {
  const order: ServerAiProviderId[] = [preferred, 'gemini', 'groq', 'openrouter'];
  const unique: ServerAiProviderId[] = [];
  for (const p of order) {
    if (!unique.includes(p)) unique.push(p);
  }
  return unique.filter((p) => Boolean(resolveEffectiveProviderKey(p, settings)));
}

async function callOpenAiCompatibleTextOnly(options: {
  provider: 'groq' | 'openrouter';
  apiKey: string;
  baseUrl: string;
  model: string;
  system: string;
  userText: string;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<string> {
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${options.apiKey}`,
  };
  if (options.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://aistudio.google.com';
    headers['X-Title'] = 'J.A.R.V.I.S 2.0';
  }
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: options.model,
        max_tokens: options.maxTokens ?? 2048,
        messages: [
          { role: 'system', content: options.system },
          { role: 'user', content: options.userText },
        ],
      }),
      signal: controller.signal,
    });
    const data: any = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err: any = new Error(scrubServerSecrets(data?.error?.message || `HTTP ${resp.status}`));
      err.httpStatus = resp.status;
      throw err;
    }
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === 'string'
      ? content
      : Array.isArray(content)
      ? content.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('')
      : '';
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener('abort', onParentAbort);
    }
  }
}

function toJsonSchemaNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map((item) => toJsonSchemaNode(item));
  if (!node || typeof node !== 'object') return node;
  const obj = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'type' && typeof v === 'string') {
      out[k] = v.toLowerCase();
    } else if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        props[pk] = toJsonSchemaNode(pv);
      }
      out[k] = props;
    } else {
      out[k] = toJsonSchemaNode(v);
    }
  }
  return out;
}

function jarvisToolsToOpenAiTools(): Array<Record<string, unknown>> {
  const decls = jarvisTools[0]?.functionDeclarations || [];
  return decls.map((fn) => ({
    type: 'function',
    function: {
      name: fn.name,
      description: fn.description || '',
      parameters: fn.parameters
        ? toJsonSchemaNode(fn.parameters)
        : { type: 'object', properties: {} },
    },
  }));
}

async function callOpenAiCompatibleChat(options: {
  provider: 'groq' | 'openrouter';
  apiKey: string;
  baseUrl: string;
  model: string;
  systemInstruction: string;
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
  timeoutMs?: number;
}): Promise<{
  textOutput: string;
  functionCalls: Array<{ name?: string; args?: any }>;
}> {
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: options.systemInstruction },
    ...options.contents.map((turn) => ({
      role: (turn.role === 'model' ? 'assistant' : 'user') as 'assistant' | 'user',
      content: turn.parts.map((p) => p.text).join('\n'),
    })),
  ];

  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${options.apiKey}`,
  };
  if (options.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://aistudio.google.com';
    headers['X-Title'] = 'J.A.R.V.I.S 2.0';
  }

  const performPost = async (withTools: boolean) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);
    try {
      const payload: Record<string, unknown> = {
        model: options.model,
        messages,
        temperature: 0.7,
        max_tokens: 1024,
      };
      if (withTools) {
        payload.tools = jarvisToolsToOpenAiTools();
        payload.tool_choice = 'auto';
      }
      return await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let resp = await performPost(true);
  if (!resp.ok && resp.status === 400) {
    const previewErr = await resp.clone().text().catch(() => '');
    if (/tool|function/i.test(previewErr)) {
      resp = await performPost(false);
    }
  }

  if (!resp.ok) {
    const rawBody = await resp.text().catch(() => '');
    let detail = rawBody;
    try {
      const parsed = JSON.parse(rawBody);
      detail =
        parsed?.error?.message ||
        (typeof parsed?.error === 'string' ? parsed.error : '') ||
        parsed?.message ||
        rawBody;
    } catch {
      // keep rawBody
    }
    const err: any = new Error(scrubServerSecrets(detail || `HTTP ${resp.status}`));
    err.httpStatus = resp.status;
    throw err;
  }

  const data: any = await resp.json();
  const choiceMsg = data?.choices?.[0]?.message || {};
  let textOutput = '';
  if (typeof choiceMsg.content === 'string') {
    textOutput = choiceMsg.content;
  } else if (Array.isArray(choiceMsg.content)) {
    textOutput = choiceMsg.content
      .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }

  const functionCalls: Array<{ name?: string; args?: any }> = [];
  if (Array.isArray(choiceMsg.tool_calls)) {
    for (const tc of choiceMsg.tool_calls) {
      const fnName = tc?.function?.name;
      if (!fnName) continue;
      let parsedArgs: Record<string, unknown> = {};
      if (typeof tc.function.arguments === 'string' && tc.function.arguments.trim()) {
        try {
          const parsed = JSON.parse(tc.function.arguments);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsedArgs = parsed;
          }
        } catch {
          parsedArgs = {};
        }
      } else if (tc.function.arguments && typeof tc.function.arguments === 'object') {
        parsedArgs = tc.function.arguments;
      }
      functionCalls.push({ name: String(fnName), args: parsedArgs });
    }
  }

  return { textOutput, functionCalls };
}

function syncSoulMemoryWorkspace(): string {
  try {
    fs.mkdirSync(JARVIS_SOUL_MEMORY_DIR, { recursive: true });
    const memoryLines = storedMemories.map(
      (m) => `- [${m.category}] (${m.id}) ${m.content}`
    );
    const reminderLines = storedReminders.map(
      (r) => `- (${r.timeString}) ${r.message} [${r.is_active ? 'active' : 'done'}]`
    );
    const md = [
      '# J.A.R.V.I.S Personal Memory Vault',
      '',
      `Last Synced: ${new Date().toISOString()}`,
      '',
      '## Saved Memories',
      ...(memoryLines.length > 0 ? memoryLines : ['- (No personal memories saved yet)']),
      '',
      '## Active Reminders',
      ...(reminderLines.length > 0 ? reminderLines : ['- (No reminders scheduled)']),
      '',
    ].join('\n');
    fs.writeFileSync(path.join(JARVIS_SOUL_MEMORY_DIR, 'MEMORY.md'), md, 'utf-8');
  } catch {
    // non-fatal workspace sync failure
  }
  return JARVIS_SOUL_MEMORY_DIR;
}

function listSoulMemoryNotes(): Array<{ file: string; bytes: number; preview: string }> {
  try {
    syncSoulMemoryWorkspace();
    const files = fs
      .readdirSync(JARVIS_SOUL_MEMORY_DIR)
      .filter((name) => name.toLowerCase().endsWith('.md') && !name.startsWith('.'));
    return files.map((file) => {
      const fullPath = path.join(JARVIS_SOUL_MEMORY_DIR, file);
      const raw = fs.readFileSync(fullPath, 'utf-8');
      return {
        file,
        bytes: Buffer.byteLength(raw, 'utf-8'),
        preview: raw.slice(0, 1200),
      };
    });
  } catch {
    return [];
  }
}

// Helper: Ensure audio buffer has a valid 44-byte RIFF WAV header (24kHz, 16-bit, mono)
function ensureWavBuffer(rawOrWavBuffer: Buffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16): Buffer {
  if (
    rawOrWavBuffer.length >= 44 &&
    rawOrWavBuffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    rawOrWavBuffer.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return rawOrWavBuffer;
  }

  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = rawOrWavBuffer.length;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // Subchunk1Size (16 for PCM)
  header.writeUInt16LE(1, 20);  // AudioFormat (1 = PCM)
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, rawOrWavBuffer]);
}

// In-memory LRU cache for generated Kore TTS audio clips
const ttsAudioCache = new Map<
  string,
  { audioBase64: string; audioChunks?: string[]; mimeType: string; modelUsed: string }
>();

// In-memory TTL cache (5 minutes) for Live Google Search, News & Deep Research to save quota & speed up repeated queries
interface CachedSearchEntry {
  timestamp: number;
  data: any;
}
const liveSearchCache = new Map<string, CachedSearchEntry>();
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;

function decodeHtmlEntities(str: string): string {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface LiveSourceItem {
  title: string;
  url: string;
  source: string;
  publishedAt: string;
  snippet: string;
}

const NEWS_CATEGORY_QUERIES: Record<string, string> = {
  India: 'India latest news headlines today',
  World: 'World international news headlines today',
  Technology: 'Technology AI smartphones software news India world',
  Science: 'Science space ISRO NASA discovery research news',
  Education: 'Education exams university CBSE UGC India news',
  Business: 'Business economy stock market startups India news',
  Sports: 'Sports cricket IPL football athletics India news',
  Odisha: 'Odisha Bhubaneswar Cuttack latest local news today',
};

function cleanQueryForWebSearch(raw: string): string {
  const cleaned = String(raw || '')
    .replace(
      /\b(jarvis|hey|hello|full|deep|research|detail|mein|me|batao|bataiye|kya|hai|hain|complete|analysis|latest|information|find|karo|karen|search|in|hindi|hinglish|english|explain|is|iske|uske|baare|bare|par|pe|ke|ki|ka|ko|se|aur|aaj|abhi|taza|khabar|khabrein|samachar|mujhe)\b/gi,
      ' '
    )
    .replace(/[?.,!।]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || String(raw || '').trim();
}

const DIRECT_CATEGORY_RSS_FEEDS: Record<string, string[]> = {
  India: [
    'https://www.thehindu.com/news/national/feeder/default.rss',
    'https://timesofindia.indiatimes.com/rssfeedstopstories.cms',
    'https://feeds.feedburner.com/ndtvnews-top-stories',
  ],
  World: [
    'https://feeds.bbci.co.uk/news/world/rss.xml',
    'https://www.thehindu.com/news/international/feeder/default.rss',
  ],
  Technology: [
    'https://feeds.bbci.co.uk/news/technology/rss.xml',
    'https://timesofindia.indiatimes.com/rssfeeds/66949542.cms',
  ],
  Science: [
    'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml',
    'https://www.thehindu.com/sci-tech/science/feeder/default.rss',
  ],
  Business: [
    'https://www.thehindu.com/business/feeder/default.rss',
    'https://timesofindia.indiatimes.com/rssfeeds/1898055.cms',
  ],
  Sports: [
    'https://www.thehindu.com/sport/feeder/default.rss',
    'https://timesofindia.indiatimes.com/rssfeeds/4719148.cms',
  ],
};

function parseRssItemsFromXml(xml: string, fallbackSource = 'Live News', maxItems = 8): LiveSourceItem[] {
  const items: LiveSourceItem[] = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match: RegExpExecArray | null;

  while ((match = itemRegex.exec(xml)) !== null && items.length < maxItems) {
    const block = match[1];
    const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
    const rawLink = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '';
    const rawPubDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '';
    const rawNewsSource =
      block.match(/<News:Source[^>]*>([\s\S]*?)<\/News:Source>/i)?.[1] ||
      block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] ||
      '';
    const rawDesc = block.match(/<description>([\s\S]*?)<\/description>/)?.[1] || '';

    const cleanTitle = decodeHtmlEntities(rawTitle);
    const cleanDesc = decodeHtmlEntities(rawDesc);
    let cleanLink = decodeHtmlEntities(rawLink).trim();

    // If link is a Bing News redirect wrapper containing &url=https%3a..., extract the direct target URL
    const embeddedUrlMatch = cleanLink.match(/[?&]url=([^&]+)/i);
    if (embeddedUrlMatch && embeddedUrlMatch[1]) {
      try {
        cleanLink = decodeURIComponent(embeddedUrlMatch[1]);
      } catch (_e) {}
    }

    let cleanSource = decodeHtmlEntities(rawNewsSource);
    if (!cleanSource && cleanLink) {
      try {
        cleanSource = new URL(cleanLink).hostname.replace(/^www\./, '');
      } catch (_e) {
        cleanSource = fallbackSource;
      }
    }

    let formattedDate = decodeHtmlEntities(rawPubDate).trim();
    if (formattedDate) {
      try {
        const d = new Date(formattedDate);
        if (!isNaN(d.getTime())) {
          formattedDate = d.toLocaleString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          });
        }
      } catch (_e) {}
    }

    if (cleanTitle && cleanLink) {
      items.push({
        title: cleanTitle,
        url: cleanLink,
        source: cleanSource || fallbackSource,
        publishedAt: formattedDate || 'Live Today',
        snippet:
          cleanDesc && cleanDesc !== cleanTitle
            ? cleanDesc.slice(0, 240)
            : `${cleanTitle} — reported by ${cleanSource || fallbackSource}.`,
      });
    }
  }

  return items;
}

// Fetch real, verifiable live news from Bing News RSS + authoritative Indian/Global RSS feeds
async function fetchLiveGoogleNewsRss(query: string, limit = 8): Promise<LiveSourceItem[]> {
  try {
    const cleanedQ = cleanQueryForWebSearch(query);
    const bingRssUrl = `https://www.bing.com/news/search?q=${encodeURIComponent(
      cleanedQ
    )}&format=rss&setmkt=en-IN`;

    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
    };

    const urlsToFetch: Array<{ url: string; label: string }> = [
      { url: bingRssUrl, label: 'Live News Desk' },
    ];

    // Add direct publisher RSS feeds if query matches a major category
    for (const [catKey, feedList] of Object.entries(DIRECT_CATEGORY_RSS_FEEDS)) {
      if (query.toLowerCase().includes(catKey.toLowerCase())) {
        feedList.slice(0, 2).forEach((fUrl) => {
          urlsToFetch.push({ url: fUrl, label: `${catKey} News` });
        });
      }
    }

    const fetchPromises = urlsToFetch.map(async ({ url, label }) => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        const res = await fetch(url, { headers, signal: controller.signal });
        clearTimeout(timer);
        if (!res.ok) return [];
        const xml = await res.text();
        return parseRssItemsFromXml(xml, label, limit);
      } catch (_e) {
        return [];
      }
    });

    const resultsArrays = await Promise.all(fetchPromises);
    const merged: LiveSourceItem[] = [];
    const seenTitles = new Set<string>();

    for (const arr of resultsArrays) {
      for (const item of arr) {
        const key = item.title.toLowerCase().slice(0, 50);
        if (!seenTitles.has(key)) {
          seenTitles.add(key);
          merged.push(item);
          if (merged.length >= limit) break;
        }
      }
      if (merged.length >= limit) break;
    }

    return merged;
  } catch (_err) {
    return [];
  }
}

// Fetch real, verifiable encyclopedic & technical reference sources from Wikipedia REST API
async function fetchLiveWikipediaSources(query: string, limit = 4): Promise<LiveSourceItem[]> {
  try {
    const cleanQ = cleanQueryForWebSearch(query);
    if (!cleanQ) return [];

    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      cleanQ
    )}&utf8=&format=json&srlimit=${limit}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);

    const response = await fetch(wikiUrl, {
      headers: { 'User-Agent': 'JarvisAssistant/2.0 (Educational Research)' },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!response.ok) return [];
    const data: any = await response.json();
    const searchResults = data?.query?.search || [];

    return searchResults.map((item: any) => {
      const title = String(item.title || '');
      const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
      const timestamp = item.timestamp
        ? new Date(item.timestamp).toLocaleDateString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          })
        : 'Verified Reference';
      return {
        title: `${title} — Wikipedia Reference`,
        url: pageUrl,
        source: 'Wikipedia.org',
        publishedAt: `Updated ${timestamp}`,
        snippet: decodeHtmlEntities(item.snippet || ''),
      };
    });
  } catch (_err) {
    return [];
  }
}

// Fetch real-time live weather from Open-Meteo for any city
async function fetchLiveWeatherInfo(rawQuery: string): Promise<{
  matched: boolean;
  city: string;
  tempC: number;
  condition: string;
  humidity: number;
  windKmph: number;
  sourceUrl: string;
} | null> {
  try {
    const cleanedCity =
      rawQuery
        .replace(
          /\b(jarvis|weather|mausam|kaisa|hai|aaj|ka|ki|in|at|batao|tell|me|forecast|temperature|tapman|live|current|latest)\b/gi,
          ''
        )
        .replace(/[?.,!]/g, '')
        .trim() || 'New Delhi';

    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
      cleanedCity
    )}&count=1&language=en&format=json`;
    const geoRes = await fetch(geoUrl);
    if (!geoRes.ok) return null;
    const geoData: any = await geoRes.json();
    const place = geoData?.results?.[0];
    if (!place) return null;

    const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=auto`;
    const wRes = await fetch(weatherUrl);
    if (!wRes.ok) return null;
    const wData: any = await wRes.json();
    const current = wData?.current;
    if (!current) return null;

    const code = Number(current.weather_code ?? 0);
    const conditionMap: Record<number, string> = {
      0: 'Clear Sky (Saaf Aasman)',
      1: 'Mainly Clear',
      2: 'Partly Cloudy (Halke Badal)',
      3: 'Overcast (Badal Chhaye Hue)',
      45: 'Foggy (Kohra)',
      51: 'Light Drizzle (Halki Boondabandi)',
      61: 'Rain (Baarish)',
      63: 'Moderate Rain',
      65: 'Heavy Rain (Tez Baarish)',
      80: 'Rain Showers',
      95: 'Thunderstorm (Aandhi-Toofan)',
    };

    return {
      matched: true,
      city: `${place.name}${place.admin1 ? `, ${place.admin1}` : ''}`,
      tempC: Math.round(current.temperature_2m),
      condition: conditionMap[code] || 'Clear & Pleasant',
      humidity: Math.round(current.relative_humidity_2m ?? 50),
      windKmph: Math.round(current.wind_speed_10m ?? 10),
      sourceUrl: `https://open-meteo.com/en/docs#latitude=${place.latitude}&longitude=${place.longitude}`,
    };
  } catch (_e) {
    return null;
  }
}

// Detect whether a user message requires Live Google Search / News / Deep Research
function classifyInformationIntent(rawText: string): {
  needsLiveSearch: boolean;
  mode: 'search' | 'news' | 'deep_research' | 'realtime' | 'general_knowledge';
  newsCategory?: string;
} {
  const lower = String(rawText || '').toLowerCase().trim();

  // 1. Deep Research Intent
  if (
    /\b(full research|deep research|detail mein batao|complete analysis|in-depth|poori jankari|vistar se batao|research karo|research on|analyze|analysis karo|latest information find karo)\b/i.test(
      lower
    )
  ) {
    return { needsLiveSearch: true, mode: 'deep_research' };
  }

  // 2. Live News Intelligence Intent
  if (/\b(news|khabar|khabrein|samachar|headlines|taza khabar|aaj ki news|latest news)\b/i.test(lower)) {
    let category = 'India';
    if (/\b(odisha|bhubaneswar|cuttack|puri|rourkela|sambalpur|odia)\b/i.test(lower)) category = 'Odisha';
    else if (/\b(world|international|duniya|global|foreign)\b/i.test(lower)) category = 'World';
    else if (/\b(tech|technology|ai|artificial intelligence|software|mobile|gadget)\b/i.test(lower)) category = 'Technology';
    else if (/\b(science|vigyan|isro|nasa|space|research)\b/i.test(lower)) category = 'Science';
    else if (/\b(education|padhai|exam|neet|jee|upsc|cbse|university|college)\b/i.test(lower)) category = 'Education';
    else if (/\b(business|market|stock|share|sensex|nifty|economy|vyapar|finance)\b/i.test(lower)) category = 'Business';
    else if (/\b(sport|sports|cricket|ipl|match|football|score|khel)\b/i.test(lower)) category = 'Sports';
    return { needsLiveSearch: true, mode: 'news', newsCategory: category };
  }

  // 3. Real-time Date / Time / Weather
  const isNonClockPhrase =
    /\b(time\s*table|timetable|part\s*time|full\s*time|screen\s*time|watch\s*time|time\s*pass|timepass|time\s*complexity|time\s*travel|real\s*time|realtime|any\s*time|anytime|prime\s*time|overtime|bedtime|lifetime|timer|stopwatch|pomodoro|reminder|alarm|schedule|date\s*of\s*birth|dob|expiry\s*date|release\s*date|launch\s*date|exam\s*date)\b/i.test(
      lower
    );

  const isTimeOrDateQuery =
    !isNonClockPhrase &&
    (/\b(aaj\s+kitni\s+tarikh|aaj\s+kya\s+date|aaj\s+ki\s+date|aaj\s+ki\s+tarikh|aaj\s+ka\s+din|aaj\s+kaun\s+sa\s+din|aaj\s+kya\s+din|what\s+time|what'?s\s+the\s+time|tell\s+(?:me\s+)?(?:the\s+)?time|current\s+time|current\s+date|today'?s\s+date|what\s+day\s+is\s+(?:it|today)|kitne\s+baje|kitna\s+baja|kitna\s+time|kya\s+time|time\s+kya|time\s+batao|time\s+batana|samay\s+kya|samay\s+batao|date\s+kya|date\s+batao|tarikh\s+kya|tareekh\s+kya)\b/i.test(
      lower
    ) ||
      /^(?:abhi\s+)?(?:time|samay|date|tarikh|tareekh)(?:\s+(?:kya\s+(?:hai|hua(?:\s+hai)?)|ho\s+raha\s+hai|batao|batana|please))?\s*\??$/i.test(
        lower.trim()
      ) ||
      /(?:समय\s+क्या|अभी\s+क्या\s+समय|टाइम\s+क्या|कितने\s+बजे|कितना\s+बजा|आज\s+की\s+तारीख|आज\s+कौन\s+सा\s+दिन|आज\s+क्या\s+दिन)/.test(
        rawText
      ));

  if (
    /\b(weather|mausam|temperature|tapman)\b/i.test(lower) ||
    isTimeOrDateQuery
  ) {
    return { needsLiveSearch: true, mode: 'realtime' };
  }

  // 4. General Live Web Search Grounding (current events, prices, updates, facts, people, places)
  if (
    /\b(search|google|latest|current|today|aaj|abhi|2025|2026|update|price|rate|who is|what is|kaun hai|kya hai|kab|kahan|prime minister|president|chief minister|cm of|governor|winner|score|launch|announcement|yojana|scheme|government|odisha)\b/i.test(
      lower
    )
  ) {
    return { needsLiveSearch: true, mode: 'search' };
  }

  return { needsLiveSearch: false, mode: 'general_knowledge' };
}

let lastSyncedClientTimeZone = '';

const WORLD_CITY_TIMEZONES: ReadonlyArray<{ pattern: RegExp; label: string; timeZone: string }> = [
  { pattern: /\b(new york|nyc|manhattan)\b/i, label: 'New York', timeZone: 'America/New_York' },
  { pattern: /\b(los angeles|california|san francisco|la)\b/i, label: 'Los Angeles', timeZone: 'America/Los_Angeles' },
  { pattern: /\b(chicago)\b/i, label: 'Chicago', timeZone: 'America/Chicago' },
  { pattern: /\b(london|uk|united kingdom|england)\b/i, label: 'London', timeZone: 'Europe/London' },
  { pattern: /\b(paris|france)\b/i, label: 'Paris', timeZone: 'Europe/Paris' },
  { pattern: /\b(berlin|germany)\b/i, label: 'Berlin', timeZone: 'Europe/Berlin' },
  { pattern: /\b(dubai|abu dhabi|uae)\b/i, label: 'Dubai', timeZone: 'Asia/Dubai' },
  { pattern: /\b(riyadh|saudi)\b/i, label: 'Riyadh', timeZone: 'Asia/Riyadh' },
  { pattern: /\b(doha|qatar)\b/i, label: 'Doha', timeZone: 'Asia/Qatar' },
  { pattern: /\b(tokyo|japan)\b/i, label: 'Tokyo', timeZone: 'Asia/Tokyo' },
  { pattern: /\b(singapore)\b/i, label: 'Singapore', timeZone: 'Asia/Singapore' },
  { pattern: /\b(sydney|melbourne|australia)\b/i, label: 'Sydney', timeZone: 'Australia/Sydney' },
  { pattern: /\b(toronto|canada)\b/i, label: 'Toronto', timeZone: 'America/Toronto' },
  { pattern: /\b(karachi|lahore|islamabad|pakistan)\b/i, label: 'Pakistan', timeZone: 'Asia/Karachi' },
  { pattern: /\b(dhaka|bangladesh)\b/i, label: 'Dhaka', timeZone: 'Asia/Dhaka' },
  { pattern: /\b(kathmandu|nepal)\b/i, label: 'Kathmandu', timeZone: 'Asia/Kathmandu' },
  { pattern: /\b(beijing|shanghai|china)\b/i, label: 'Beijing', timeZone: 'Asia/Shanghai' },
  { pattern: /\b(moscow|russia)\b/i, label: 'Moscow', timeZone: 'Europe/Moscow' },
  { pattern: /\b(utc|gmt)\b/i, label: 'UTC', timeZone: 'UTC' },
];

function formatClockInZone(date: Date, timeZone: string): string {
  return date.toLocaleString('en-IN', {
    timeZone,
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

// Core Engine: Execute Gemini with Google Search Grounding + Verified Live Sources
async function performGroundedSearchAndResearch(params: {
  query: string;
  mode: 'search' | 'news' | 'deep_research' | 'realtime';
  category?: string;
  history?: any[];
  nickname?: string;
  language?: string;
  clientTimeZone?: string;
}) {
  const {
    query,
    mode,
    category = 'India',
    history = [],
    nickname = 'boss',
    language = 'Hinglish',
    clientTimeZone,
  } = params;

  const lowerQ = query.toLowerCase();
  const isClockQuery =
    mode === 'realtime' &&
    (/\b(time|date|tarikh|tareekh|din|baje|baja|samay|day)\b/i.test(lowerQ) ||
      /(?:समय|टाइम|बजे|बजा|तारीख|दिन)/.test(query)) &&
    !/\b(news|weather|mausam|temperature|tapman)\b/i.test(lowerQ);

  const cacheKey = `${mode}:${category}:${language}:${query.toLowerCase().trim()}`;
  if (!isClockQuery) {
    const cached = liveSearchCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < SEARCH_CACHE_TTL_MS) {
      return { ...cached.data, cached: true };
    }
  }

  const nowDate = new Date();
  const effectiveTz = resolveEffectiveTimeZone(clientTimeZone || lastSyncedClientTimeZone);
  const nowIst = formatClockInZone(nowDate, 'Asia/Kolkata');
  const nowLocal = formatClockInZone(nowDate, effectiveTz);
  if (mode === 'realtime' && /\b(weather|mausam|temperature|tapman)\b/i.test(lowerQ)) {
    const weather = await fetchLiveWeatherInfo(query);
    if (weather) {
      const spokenSummary =
        language === 'Hindi'
          ? `जी ${nickname}, लाइव मौसम डेटा के अनुसार अभी ${weather.city} में तापमान ${weather.tempC}°C है और मौसम ${weather.condition} है। हवा की गति ${weather.windKmph} km/h और नमी ${weather.humidity}% है।`
          : language === 'English'
          ? `Right now in ${weather.city}, the live temperature is ${weather.tempC}°C with ${weather.condition}. Humidity is at ${weather.humidity}% and wind speed is ${weather.windKmph} km/h.`
          : `Ji ${nickname}, live weather update ke mutabik abhi ${weather.city} mein temperature ${weather.tempC}°C hai aur mausam ${weather.condition} hai. Humidity ${weather.humidity}% aur wind speed ${weather.windKmph} km/h hai.`;

      const resultPayload = {
        isLiveGrounded: true,
        mode: 'realtime' as const,
        searchQueries: [`${weather.city} live weather forecast`, `temperature in ${weather.city}`],
        summary: spokenSummary,
        detailedExplanation: `Live Meteorological Report for ${weather.city} (as of ${nowIst} IST):\n• Temperature: ${weather.tempC}°C\n• Sky Condition: ${weather.condition}\n• Relative Humidity: ${weather.humidity}%\n• Wind Speed: ${weather.windKmph} km/h\n\nThis data was retrieved live from Open-Meteo real-time weather stations.`,
        sources: [
          {
            title: `Open-Meteo Live Weather Station — ${weather.city}`,
            url: weather.sourceUrl,
            source: 'Open-Meteo.com',
            publishedAt: nowIst,
            snippet: `Current temperature ${weather.tempC}°C, ${weather.condition}, Humidity ${weather.humidity}%, Wind ${weather.windKmph} km/h.`,
          },
        ],
        relatedQuestions: [
          `Kal ${weather.city} ka mausam kaisa rahega?`,
          `Odisha ki latest news batao`,
          `India ki aaj ki badi khabrein kya hain?`,
        ],
        lastUpdated: nowIst,
      };
      liveSearchCache.set(cacheKey, { timestamp: Date.now(), data: resultPayload });
      return resultPayload;
    }
  }

  if (isClockQuery) {
    const matchedWorldCity = WORLD_CITY_TIMEZONES.find((c) => c.pattern.test(lowerQ));

    let spokenSummary = '';
    let clockDetail = '';
    let referenceTime = nowLocal;

    const refHour = Number(
      new Intl.DateTimeFormat('en-US', {
        hour: 'numeric',
        hour12: false,
        timeZone: matchedWorldCity?.timeZone || effectiveTz,
      }).format(nowDate)
    );
    const timeFeelingHinglish =
      refHour >= 23 || refHour < 5
        ? 'Kaafi raat ho rahi hai, apna dhyan rakhna aur thoda aaram zaroor karna!'
        : refHour >= 5 && refHour < 12
        ? 'Nayi subah ki taazgi ke saath din ki shuruat bahut acchi rahegi!'
        : refHour >= 12 && refHour < 17
        ? 'Dopahar ka waqt hai, batao aaj ka kaam kaisa chal raha hai?'
        : 'Shaam dhal rahi hai, thoda relax karte hue chai-coffee ka break banta hai!';
    const timeFeelingHindi =
      refHour >= 23 || refHour < 5
        ? 'काफी रात हो रही है, कृपया अपना ध्यान रखिएगा और थोड़ा आराम ज़रूर कीजिएगा!'
        : refHour >= 5 && refHour < 12
        ? 'सुबह का ताज़ा समय है, आज का दिन बहुत ही सुंदर और शुभ रहे!'
        : refHour >= 12 && refHour < 17
        ? 'दोपहर का समय चल रहा है, बताइए आज का काम कैसा जा रहा है?'
        : 'प्यारी सी शाम हो रही है, थोड़ा मुस्कुराइए और आराम से काम कीजिए!';
    const timeFeelingEnglish =
      refHour >= 23 || refHour < 5
        ? 'It is getting quite late, so please take gentle care of yourself and get some rest.'
        : refHour >= 5 && refHour < 12
        ? 'Fresh morning energy is already in the air — let us make today wonderful!'
        : refHour >= 12 && refHour < 17
        ? 'Hope your afternoon is going smoothly — tell me what you feel like doing next.'
        : 'Such a lovely evening hour — take a breather whenever you need one.';

    if (matchedWorldCity) {
      const cityTime = formatClockInZone(nowDate, matchedWorldCity.timeZone);
      referenceTime = cityTime;
      spokenSummary =
        language === 'Hindi'
          ? `जी ${nickname}, अभी ${matchedWorldCity.label} में ${cityTime} हो रहे हैं। ${timeFeelingHindi}`
          : language === 'English'
          ? `Right now in ${matchedWorldCity.label}, it is ${cityTime}. ${timeFeelingEnglish}`
          : `Ji ${nickname}, abhi ${matchedWorldCity.label} mein ${cityTime} ho rahe hain! ${timeFeelingHinglish}`;
      clockDetail = `${matchedWorldCity.label} Time (${matchedWorldCity.timeZone}): ${cityTime} | IST: ${nowIst}`;
    } else if (effectiveTz === 'Asia/Kolkata' || effectiveTz === 'Asia/Calcutta') {
      referenceTime = nowIst;
      spokenSummary =
        language === 'Hindi'
          ? `जी ${nickname}, अभी भारत के समय (IST) के अनुसार ${nowIst} हो रहे हैं। ${timeFeelingHindi}`
          : language === 'English'
          ? `Right now in India (IST), it is ${nowIst}. ${timeFeelingEnglish}`
          : `Ji ${nickname}, abhi ${nowIst} (IST) ho rahe hain! ${timeFeelingHinglish}`;
      clockDetail = `Current Real-Time Clock (Asia/Kolkata - IST): ${nowIst}`;
    } else {
      spokenSummary =
        language === 'Hindi'
          ? `जी ${nickname}, आपके लोकल समय (${effectiveTz}) में अभी ${nowLocal} हो रहे हैं और भारत में ${nowIst} हैं। ${timeFeelingHindi}`
          : language === 'English'
          ? `Right now, your local time (${effectiveTz}) is ${nowLocal}, and India (IST) is ${nowIst}. ${timeFeelingEnglish}`
          : `Ji ${nickname}, aapke local time (${effectiveTz}) mein abhi ${nowLocal} ho rahe hain, aur India IST mein ${nowIst} hain! ${timeFeelingHinglish}`;
      clockDetail = `Local Clock (${effectiveTz}): ${nowLocal} | India Standard Time (Asia/Kolkata - IST): ${nowIst}`;
    }

    return {
      isLiveGrounded: true,
      mode: 'realtime' as const,
      searchQueries: [
        matchedWorldCity ? `current time ${matchedWorldCity.label}` : 'current date and time',
      ],
      summary: spokenSummary,
      detailedExplanation: clockDetail,
      sources: [
        {
          title: matchedWorldCity
            ? `${matchedWorldCity.label} (${matchedWorldCity.timeZone}) Time Reference`
            : `Real-Time System Clock (${effectiveTz})`,
          url: 'https://www.timeanddate.com/worldclock/india/new-delhi',
          source: 'Synchronized Real-Time Clock',
          publishedAt: referenceTime,
          snippet: clockDetail,
        },
      ],
      relatedQuestions: [
        'Aaj ki ताज़ा खबरें (Latest News) batao',
        'Aaj ka mausam kaisa hai?',
        'Technology ki latest updates batao',
      ],
      lastUpdated: referenceTime,
    };
  }

  // 2. Fetch real live web sources in parallel (Google News RSS + Wikipedia REST API)
  const effectiveSearchQuery =
    mode === 'news'
      ? NEWS_CATEGORY_QUERIES[category] || `${category} latest news today`
      : query;

  const [rssSources, wikiSources] = await Promise.all([
    fetchLiveGoogleNewsRss(effectiveSearchQuery, mode === 'news' ? 8 : 5),
    mode === 'news' ? Promise.resolve([]) : fetchLiveWikipediaSources(query, 3),
  ]);

  const combinedExternalSources: LiveSourceItem[] = [...rssSources, ...wikiSources];

  // Build context from verified live RSS/Web articles so Gemini has exact dates & headlines even if grounding chunks are sparse
  const liveFeedContext =
    combinedExternalSources.length > 0
      ? `VERIFIED LIVE INTERNET SOURCES RETRIEVED AT ${nowIst}:\n` +
        combinedExternalSources
          .map(
            (s, i) =>
              `[${i + 1}] Title: "${s.title}" | Source: ${s.source} | Date: ${s.publishedAt} | Snippet: ${s.snippet} | URL: ${s.url}`
          )
          .join('\n')
      : '';

  // Recent conversation context for follow-up support
  const recentContext = Array.isArray(history)
    ? history
        .slice(-4)
        .map((h: any) => `${h.role === 'assistant' ? 'JARVIS' : 'USER'}: ${h.content}`)
        .join('\n')
    : '';

  // 3. Call Gemini with Google Search Grounding (`tools: [{ googleSearch: {} }]`)
  let geminiText = '';
  let groundingChunks: LiveSourceItem[] = [];
  let webSearchQueries: string[] = [];

  const promptForGemini =
    mode === 'deep_research'
      ? `Current Date/Time (IST): ${nowIst}
User Language Preference: ${language} (Explain complex concepts clearly in natural ${language}, using female grammar for yourself as J.A.R.V.I.S, addressing user as "${nickname}").
${recentContext ? `Prior Conversation Context:\n${recentContext}\n` : ''}
${liveFeedContext}

USER DEEP RESEARCH REQUEST: "${query}"

Perform a complete, authoritative Deep Research analysis using Google Search grounding and the verified live sources above.
Return a valid JSON object (no markdown fences) with these exact keys:
{
  "summary": "2-3 warm, emotionally expressive spoken sentences in ${language} reacting like a caring human companion with natural emotion in every line",
  "detailedExplanation": "Comprehensive multi-paragraph explanation in ${language}",
  "beginnerExplanation": "Simple, easy-to-understand explanation for a beginner in ${language}",
  "advancedExplanation": "In-depth technical, scientific, or expert-level explanation in ${language}",
  "backgroundContext": "Historical background, origin, and context in ${language}",
  "factsAndTechnicalDetails": ["Fact/figure 1 with date/source", "Fact/figure 2", "Fact/figure 3", "Fact/figure 4"],
  "viewpointsComparison": "Comparison of different perspectives, pros/cons, or approaches in ${language}",
  "practicalExamples": ["Practical real-world example 1", "Practical example 2"],
  "uncertainOrDisputed": "Any uncertain, evolving, or disputed aspects (or note if consensus is strong)",
  "relatedQuestions": ["Follow-up question 1", "Follow-up question 2", "Follow-up question 3"]
}`
      : mode === 'news'
      ? `Current Date/Time (IST): ${nowIst}
Category: ${category} News
User Language Preference: ${language} (Use feminine Hindi/Hinglish verb forms like "Main aapko aaj ki taza khabrein batati hoon, ${nickname}").
${liveFeedContext}

USER NEWS REQUEST: "${query}"

Summarize the top verified live ${category} news headlines above clearly and naturally.
Return a valid JSON object (no markdown fences) with these exact keys:
{
  "summary": "2-3 warm, emotionally expressive spoken sentences in ${language} highlighting the top 2-3 ${category} headlines with authentic human reaction for voice readout",
  "detailedExplanation": "Clear, organized bullet-by-bullet summary of the latest ${category} news stories with sources and dates in ${language}",
  "relatedQuestions": ["Follow-up news question 1", "Follow-up question 2", "Follow-up question 3"]
}`
      : `Current Date/Time (IST): ${nowIst}
User Language Preference: ${language} (Use natural female Hindi/Hinglish grammar, addressing user as "${nickname}").
${recentContext ? `Prior Conversation Context:\n${recentContext}\n` : ''}
${liveFeedContext}

USER LIVE SEARCH QUERY: "${query}"

Answer accurately using Google Search grounding and the verified live sources above. Clearly distinguish live facts and dates.
Return a valid JSON object (no markdown fences) with these exact keys:
{
  "summary": "2-3 warm, emotionally expressive spoken sentences in ${language} answering the question with genuine human curiosity and feeling for voice readout",
  "detailedExplanation": "Detailed, well-structured explanation with key facts, dates, and context in ${language}",
  "relatedQuestions": ["Related follow-up question 1", "Related follow-up question 2", "Related follow-up question 3"]
}`;

  const searchModels = Array.from(
    new Set([activeApiIntelligence.visionSearch.model || 'gemini-4-hydrogen', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'])
  );
  const geminiTimeoutMs = mode === 'deep_research' ? 18000 : 10000;
  const maxOutputBudget = mode === 'deep_research' ? 4096 : 2048;

  if (process.env.GEMINI_API_KEY) {
    for (const modelName of searchModels) {
      try {
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Search model timeout')), geminiTimeoutMs)
        );
        const genPromise = ai.models.generateContent({
          model: modelName,
          contents: promptForGemini,
          config: {
            tools: [{ googleSearch: {} }],
            maxOutputTokens: maxOutputBudget,
          },
        });

        const response: any = await Promise.race([genPromise, timeoutPromise]);
        if (response) {
          try {
            geminiText = response.text || '';
          } catch (_e) {
            geminiText = '';
          }

          const gm = response.candidates?.[0]?.groundingMetadata;
          if (gm) {
            if (Array.isArray(gm.webSearchQueries)) {
              webSearchQueries = gm.webSearchQueries;
            }
            if (Array.isArray(gm.groundingChunks)) {
              for (const chunk of gm.groundingChunks) {
                if (chunk?.web?.uri) {
                  let domain = 'Google Search';
                  try {
                    domain = new URL(chunk.web.uri).hostname.replace(/^www\./, '');
                  } catch (_e) {}
                  groundingChunks.push({
                    title: chunk.web.title || domain,
                    url: chunk.web.uri,
                    source: domain,
                    publishedAt: 'Live Grounded Source',
                    snippet: `Verified web source retrieved via Google Search grounding (${domain}).`,
                  });
                }
              }
            }
          }

          if (geminiText) break;
        }
      } catch (_err) {
        // Try next model
      }
    }
  }

  if (!geminiText) {
    const fallbackProviders = getProviderFallbackOrder('groq').filter(
      (p): p is 'groq' | 'openrouter' => p === 'groq' || p === 'openrouter'
    );
    for (const fbProvider of fallbackProviders) {
      try {
        const fbKey = resolveEffectiveProviderKey(fbProvider);
        const fbCfg = activeProviderIntelligence.providers[fbProvider];
        if (!fbKey || !fbCfg) continue;
        const synthesized = await callOpenAiCompatibleTextOnly({
          provider: fbProvider,
          apiKey: fbKey,
          baseUrl: fbCfg.baseUrl,
          model: fbCfg.model || DEFAULT_PROVIDER_MODELS[fbProvider],
          system:
            'You synthesize verified web research strictly from the provided live sources and general facts. Return valid JSON only without markdown fences.',
          userText: promptForGemini,
          maxTokens: maxOutputBudget,
          timeoutMs: geminiTimeoutMs,
        });
        if (synthesized && synthesized.trim()) {
          geminiText = synthesized.trim();
          break;
        }
      } catch {
        // Try next fallback provider or deterministic summary
      }
    }
  }

  // Merge & deduplicate sources (Grounding Chunks + Live Google News RSS + Wikipedia)
  const allSourcesMap = new Map<string, LiveSourceItem>();
  for (const s of [...groundingChunks, ...combinedExternalSources]) {
    if (s.url && !allSourcesMap.has(s.url)) {
      allSourcesMap.set(s.url, s);
    }
  }
  const mergedSources = Array.from(allSourcesMap.values()).slice(0, 10);

  if (webSearchQueries.length === 0) {
    webSearchQueries =
      mode === 'news'
        ? [effectiveSearchQuery, `${category} headlines today`]
        : mode === 'deep_research'
        ? [query, `${query} technical analysis & facts`, `${query} latest developments`]
        : [query];
  }

  // Parse structured JSON response from Gemini/fallback (with truncated & malformed JSON recovery)
  const parseStructuredSearchJson = (rawText: string): Record<string, any> | null => {
    const cleaned = rawText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim();
    const firstBrace = cleaned.indexOf('{');
    if (firstBrace === -1) return null;

    const jsonCandidate = cleaned.slice(firstBrace);
    const lastBrace = jsonCandidate.lastIndexOf('}');
    if (lastBrace > 0) {
      try {
        const direct = JSON.parse(jsonCandidate.slice(0, lastBrace + 1));
        if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
          return direct;
        }
      } catch {
        // Fall through to truncated JSON repair & field extraction
      }
    }

    // Attempt structural repair on truncated JSON (e.g. token limit cut off before closing braces)
    const repairTruncatedJson = (fragment: string): Record<string, any> | null => {
      let inString = false;
      let escaped = false;
      const stack: Array<'{' | '['> = [];
      for (let i = 0; i < fragment.length; i += 1) {
        const ch = fragment[i];
        if (inString) {
          if (escaped) {
            escaped = false;
          } else if (ch === '\\') {
            escaped = true;
          } else if (ch === '"') {
            inString = false;
          }
        } else {
          if (ch === '"') {
            inString = true;
          } else if (ch === '{' || ch === '[') {
            stack.push(ch);
          } else if (ch === '}' && stack[stack.length - 1] === '{') {
            stack.pop();
          } else if (ch === ']' && stack[stack.length - 1] === '[') {
            stack.pop();
          }
        }
      }

      let repaired = fragment;
      if (escaped) {
        repaired = repaired.slice(0, -1);
      }
      if (inString) {
        repaired += '"';
      }
      repaired = repaired.replace(/,\s*$/, '');
      if (stack[stack.length - 1] === '{') {
        repaired = repaired.replace(/,\s*"[^"]*"\s*$/, '');
      }
      // If truncated immediately after `"key":`, provide null so the object can close validly
      repaired = repaired.replace(/:\s*$/, ': null');
      while (stack.length > 0) {
        const top = stack.pop();
        repaired += top === '{' ? '}' : ']';
      }
      try {
        const parsedRepaired = JSON.parse(repaired);
        if (parsedRepaired && typeof parsedRepaired === 'object' && !Array.isArray(parsedRepaired)) {
          return parsedRepaired;
        }
      } catch {
        // Continue to regex key scanner
      }
      return null;
    };

    const repaired = repairTruncatedJson(jsonCandidate);
    if (repaired) return repaired;

    // Last-resort field extractor for known keys when JSON syntax has mid-string issues
    const knownKeys = [
      'summary',
      'detailedExplanation',
      'beginnerExplanation',
      'advancedExplanation',
      'backgroundContext',
      'factsAndTechnicalDetails',
      'viewpointsComparison',
      'practicalExamples',
      'uncertainOrDisputed',
      'relatedQuestions',
    ] as const;

    const recovered: Record<string, any> = {};
    const decodeJsonStringFragment = (rawVal: string): string => {
      try {
        return JSON.parse(`"${rawVal.replace(/\r?\n/g, '\\n')}"`);
      } catch {
        return rawVal
          .replace(/\\n/g, '\n')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\')
          .trim();
      }
    };

    for (const key of knownKeys) {
      const strMatch = jsonCandidate.match(
        new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)(?:"|$)`)
      );
      if (strMatch && strMatch[1]) {
        const val = decodeJsonStringFragment(strMatch[1]).trim();
        if (val) recovered[key] = val;
        continue;
      }
      const arrMatch = jsonCandidate.match(
        new RegExp(`"${key}"\\s*:\\s*\\[([\\s\\S]*?)(?:\\]|$)`)
      );
      if (arrMatch && arrMatch[1]) {
        const items: string[] = [];
        const itemRe = /"((?:[^"\\]|\\.)*)"/g;
        let m: RegExpExecArray | null;
        while ((m = itemRe.exec(arrMatch[1])) !== null) {
          const itemVal = decodeJsonStringFragment(m[1]).trim();
          if (itemVal) items.push(itemVal);
        }
        if (items.length > 0) recovered[key] = items;
      }
    }

    return Object.keys(recovered).length > 0 ? recovered : null;
  };

  const parsed: any = geminiText ? parseStructuredSearchJson(geminiText) : null;

  let summary = '';
  let detailedExplanation = '';
  let researchBreakdown: any = undefined;
  let relatedQuestions: string[] = [
    `Mujhe "${query}" ke baare mein aur detail mein batao`,
    'India ki aaj ki latest news batao',
    'Technology aur AI ki latest news kya hai?',
  ];

  if (parsed && typeof parsed === 'object') {
    detailedExplanation = String(parsed.detailedExplanation || parsed.summary || '').trim();
    summary =
      String(parsed.summary || '').trim() ||
      detailedExplanation.split(/(?<=[.!?।])\s+/).slice(0, 3).join(' ').trim();
    if (!detailedExplanation && summary) {
      detailedExplanation = summary;
    }
    if (Array.isArray(parsed.relatedQuestions) && parsed.relatedQuestions.length > 0) {
      relatedQuestions = parsed.relatedQuestions.map((q: any) => String(q));
    }
    if (mode === 'deep_research') {
      researchBreakdown = {
        beginnerExplanation: String(parsed.beginnerExplanation || summary || ''),
        advancedExplanation: String(parsed.advancedExplanation || detailedExplanation || ''),
        backgroundContext: String(
          parsed.backgroundContext || 'Historical & foundational context verified via live sources.'
        ),
        factsAndTechnicalDetails: Array.isArray(parsed.factsAndTechnicalDetails)
          ? parsed.factsAndTechnicalDetails.map((f: any) => String(f))
          : [],
        viewpointsComparison: String(
          parsed.viewpointsComparison || 'Multiple analytical viewpoints compared across reliable sources.'
        ),
        practicalExamples: Array.isArray(parsed.practicalExamples)
          ? parsed.practicalExamples.map((e: any) => String(e))
          : [],
        uncertainOrDisputed: String(
          parsed.uncertainOrDisputed || 'All cited points align with current verified publications.'
        ),
      };
    }
  } else if (
    geminiText.trim() &&
    !/^\s*(?:```(?:json)?\s*)?\{[\s\S]*"(?:summary|detailedExplanation)"\s*:/i.test(geminiText)
  ) {
    // Plain text returned by Gemini (guarded so raw JSON never leaks into summary)
    const cleanPlain = geminiText.replace(/[*#`]/g, '').trim();
    summary = cleanPlain.split(/(?<=[.!?।])\s+/).slice(0, 3).join(' ');
    detailedExplanation = geminiText.trim();
  } else if (mergedSources.length > 0) {
    // Construct honest, verified summary directly from the retrieved live sources if Gemini Free Tier quota is busy
    const topTitles = mergedSources
      .slice(0, 3)
      .map((s, idx) => `${idx + 1}. ${s.title} (${s.source})`)
      .join(' | ');

    summary =
      mode === 'news'
        ? `Ji ${nickname}, ${category} ki taza live khabrein is prakar hain: ${mergedSources[0].title} (${mergedSources[0].source}), aur ${mergedSources[1]?.title || 'anya pramukh samachar'}.`
        : `Ji ${nickname}, live internet search ke anusar "${query}" par pramukh jankari: ${mergedSources[0].snippet || mergedSources[0].title}.`;

    detailedExplanation =
      `Live Verified Findings (${nowIst}):\n\n` +
      mergedSources
        .slice(0, 6)
        .map(
          (s, idx) =>
            `${idx + 1}. ${s.title}\n   • Source: ${s.source} (${s.publishedAt})\n   • Summary: ${s.snippet}`
        )
        .join('\n\n');

    if (mode === 'deep_research') {
      researchBreakdown = {
        beginnerExplanation: `Asaan bhasha mein: "${query}" ke baare mein live sources (${mergedSources[0].source}) ke mutabik — ${mergedSources[0].snippet}`,
        advancedExplanation: `Detailed Analysis: ${mergedSources.map((s) => s.snippet).join(' ')}`,
        backgroundContext: `Retrieved from ${mergedSources.length} verified live web publications (${topTitles}).`,
        factsAndTechnicalDetails: mergedSources.slice(0, 5).map((s) => `${s.title} — [${s.source}, ${s.publishedAt}]`),
        viewpointsComparison: `Sources including ${mergedSources
          .slice(0, 3)
          .map((s) => s.source)
          .join(', ')} provide complementary coverage on this topic.`,
        practicalExamples: mergedSources.slice(0, 2).map((s) => s.snippet),
        uncertainOrDisputed: 'Live news and evolving developments may update as new reports are published.',
      };
    }
  } else {
    summary = `Ji ${nickname}, abhi is vishay par live internet sources uplabdh nahi ho paye. Kripya apna internet connection ya query dobara check karein.`;
    detailedExplanation = summary;
  }

  const finalResult = {
    isLiveGrounded: mergedSources.length > 0,
    mode,
    category: mode === 'news' ? category : undefined,
    searchQueries: webSearchQueries,
    summary,
    detailedExplanation,
    sources: mergedSources,
    relatedQuestions,
    lastUpdated: nowIst,
    researchBreakdown,
    cached: false,
  };

  if (mergedSources.length > 0) {
    liveSearchCache.set(cacheKey, { timestamp: Date.now(), data: finalResult });
  }

  return finalResult;
}

// 0. Dedicated Live Google Search & Deep Research Endpoint
app.post('/api/search', async (req, res) => {
  try {
    const {
      query,
      mode = 'search',
      category = 'India',
      history = [],
      nickname = 'boss',
      language = 'Hinglish',
      clientTimeZone,
    } = req.body;

    if (!query && mode !== 'news') {
      return res.status(400).json({ error: 'Search query is required' });
    }

    const effectiveQuery =
      query || (mode === 'news' ? `${category} ki latest news batao` : 'India latest updates');

    const result = await performGroundedSearchAndResearch({
      query: effectiveQuery,
      mode,
      category,
      history,
      nickname,
      language,
      clientTimeZone,
    });

    res.json(result);
  } catch (error: any) {
    res.status(500).json({
      error: 'Live search failed',
      message: error?.message || 'Unable to reach live search service',
    });
  }
});

// 0.25 Live GPS Weather & Location Endpoint (Open-Meteo + OpenStreetMap Nominatim)
app.get('/api/weather', async (req, res) => {
  try {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    const cityQuery = typeof req.query.city === 'string' ? req.query.city.trim() : '';

    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=auto`;
      const geoUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}`;

      const [wRes, gRes] = await Promise.all([
        fetch(weatherUrl),
        fetch(geoUrl, { headers: { 'User-Agent': 'JarvisAssistant/2.0' } }).catch(() => null),
      ]);

      const wData: any = wRes.ok ? await wRes.json() : null;
      const gData: any = gRes && gRes.ok ? await gRes.json().catch(() => null) : null;
      const addr = gData?.address || {};
      const city = addr.city || addr.town || addr.village || addr.county || addr.state_district || 'Live GPS';
      const stateParts = [addr.state, addr.country].filter(Boolean);
      const state = stateParts.join(', ') || 'Current Location';

      const code = Number(wData?.current?.weather_code ?? 0);
      const conditionMap: Record<number, string> = {
        0: 'Clear Sky',
        1: 'Mainly Clear',
        2: 'Partly Cloudy',
        3: 'Overcast',
        45: 'Foggy',
        51: 'Light Drizzle',
        61: 'Rain',
        63: 'Moderate Rain',
        65: 'Heavy Rain',
        80: 'Rain Showers',
        95: 'Thunderstorm',
      };

      const tempC = wData?.current?.temperature_2m !== undefined ? `${Math.round(wData.current.temperature_2m)}°C` : '--';
      return res.json({
        ok: true,
        city,
        state,
        temp: tempC,
        condition: conditionMap[code] || 'Clear & Pleasant',
      });
    }

    const weather = await fetchLiveWeatherInfo(cityQuery || 'New Delhi');
    if (weather) {
      return res.json({
        ok: true,
        city: weather.city.split(',')[0].trim(),
        state: weather.city.includes(',') ? weather.city.split(',').slice(1).join(',').trim() : 'India',
        temp: `${weather.tempC}°C`,
        condition: weather.condition,
      });
    }

    res.status(502).json({ ok: false, error: 'Weather data unavailable' });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Weather fetch failed' });
  }
});

// 0.5 Dedicated Live News Intelligence Endpoint (India, World, Technology, Science, Education, Business, Sports, Odisha)
app.get('/api/news', async (req, res) => {
  try {
    const category = String(req.query.category || 'India');
    const language = String(req.query.language || 'Hinglish');
    const nickname = String(req.query.nickname || 'boss');

    const query = NEWS_CATEGORY_QUERIES[category] || `${category} latest news today`;
    const articles = await fetchLiveGoogleNewsRss(query, 10);

    const nowIst = new Date().toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const formattedArticles = articles.map((a, idx) => ({
      id: `news-${category}-${idx}-${Date.now()}`,
      title: a.title,
      summary: a.snippet,
      url: a.url,
      source: a.source,
      publishedAt: a.publishedAt,
      category,
    }));

    const topSpokenSummary =
      formattedArticles.length > 0
        ? language === 'Hindi'
          ? `जी ${nickname}, ${category} की आज की मुख्य ताज़ा खबरें: पहली खबर ${formattedArticles[0].source} से — ${formattedArticles[0].title}। दूसरी खबर — ${formattedArticles[1]?.title || ''}।`
          : language === 'English'
          ? `Here are the latest live ${category} news headlines, ${nickname}: First from ${formattedArticles[0].source} — ${formattedArticles[0].title}. Second — ${formattedArticles[1]?.title || ''}.`
          : `Ji ${nickname}, ${category} ki aaj ki top live news headlines: Pehli khabar ${formattedArticles[0].source} se — ${formattedArticles[0].title}. Dusri badi khabar — ${formattedArticles[1]?.title || ''}.`
        : `Ji ${nickname}, abhi ${category} category mein live news fetch nahi ho saki.`;

    res.json({
      category,
      lastUpdated: nowIst,
      spokenSummary: topSpokenSummary,
      articles: formattedArticles,
    });
  } catch (error: any) {
    res.status(500).json({
      error: 'Failed to fetch live news',
      articles: [],
    });
  }
});

// 1. Chat & Tool Execution Endpoint (with Automatic Live Google Search, News & Deep Research Grounding)
app.post('/api/chat', async (req, res) => {
  try {
    const {
      message,
      history = [],
      nickname = 'boss',
      language = 'Hinglish',
      activeMemories = [],
      clientHour,
      clientTimeZone,
      voiceName = 'Kore',
      voiceGender,
      voiceStylePrompt = '',
      emotionMode = 'auto',
      emotionsEnabled = true,
    } = req.body;

    const effectiveTimeZone = resolveEffectiveTimeZone(clientTimeZone || lastSyncedClientTimeZone);
    const historyEmotions = Array.isArray(history)
      ? history
          .filter((h: any) => h && h.role === 'assistant' && typeof h.emotion === 'string' && h.emotion.trim())
          .map((h: any) => String(h.emotion).trim().toLowerCase())
      : [];
    const recentAssistantEmotions = [...recentJarvisEmotions.slice(-6), ...historyEmotions.slice(-4)].slice(-8);
    const effectiveLocalHour =
      typeof clientHour === 'number' && Number.isFinite(clientHour)
        ? clientHour
        : Number(
            new Intl.DateTimeFormat('en-US', {
              hour: 'numeric',
              hour12: false,
              timeZone: effectiveTimeZone,
            }).format(new Date())
          );

    const activeEmotionMode = emotionsEnabled === false ? 'calm' : String(emotionMode || 'auto').trim();
    const isAutonomousEmotion = emotionsEnabled !== false && activeEmotionMode === 'auto';
    const preEmotionEval = selectAdaptiveEmotion(String(message || ''), '', activeEmotionMode, {
      localHour: effectiveLocalHour,
      recentAssistantEmotions,
      isGreeting: isPureGreetingInput(String(message || '')),
    });
    const emotionSpectrumList = HUMAN_EMOTIONS.map((e) => `${e.id}: ${e.label} ${e.vocalCue}`).join(' | ');

    if (!message) {
      return res.status(400).json({ error: 'Message is required' });
    }

    const activeVoiceName = resolveJarvisVoiceName(voiceName);
    const activeVoiceGender: 'female' | 'male' =
      voiceGender === 'male'
        ? 'male'
        : voiceGender === 'female'
        ? 'female'
        : ['Charon', 'Fenrir', 'Puck'].includes(activeVoiceName)
        ? 'male'
        : 'female';
    const isMaleVoice = activeVoiceGender === 'male';
    const customPersonaHint =
      typeof voiceStylePrompt === 'string' && voiceStylePrompt.trim()
        ? `\n- Voice Delivery Style (${activeVoiceName}): ${voiceStylePrompt.trim().slice(0, 250)}`
        : '';

    const normalizedClientMemories = Array.isArray(activeMemories)
      ? activeMemories
          .map((m: unknown) => String(m || '').trim())
          .filter(Boolean)
          .slice(0, 30)
      : [];
    const serverMemoryLines = storedMemories.map((m) => `- [${m.category}] ${m.content}`);
    const seenMemTexts = new Set(storedMemories.map((m) => m.content.trim().toLowerCase()));
    for (const cm of normalizedClientMemories) {
      if (!seenMemTexts.has(cm.toLowerCase())) {
        seenMemTexts.add(cm.toLowerCase());
        serverMemoryLines.push(`- [personal] ${cm}`);
      }
    }

    const personaLead = `You are J.A.R.V.I.S 2.0 (Just A Rather Very Intelligent System), an advanced, warm, and emotionally present Indian ${isMaleVoice ? 'male' : 'female'} Personal AI Assistant voiced by the natural "${activeVoiceName}" ${activeVoiceGender} voice. You remember details across conversations and speak naturally like a thoughtful human partner rather than a stiff robot.`;

    const chatNow = new Date();
    const chatLocalClock = formatClockInZone(chatNow, effectiveTimeZone);
    const chatIstClock = formatClockInZone(chatNow, 'Asia/Kolkata');

    const systemInstruction = `${personaLead}
Assistant Identity & Voice Delivery:
- Persona: J.A.R.V.I.S 2.0 (Sharp, warm, perceptive, capable personal AI assistant)
- Gender: ${isMaleVoice ? 'Male' : 'Female'} (${activeVoiceName} voice identity).${customPersonaHint}
- User Nickname: Address the user naturally and warmly as "${nickname}".
- Language: Primary language is ${language} (Speak Hindi, Hinglish, and English naturally and seamlessly, matching the user's vibe).
- Current Real-Time Clock:
  * User Local Time (${effectiveTimeZone}): ${chatLocalClock}
  * India Standard Time (Asia/Kolkata IST): ${chatIstClock}
  * Always rely on this exact clock if asked about the current time, day, or date (never guess or use UTC).
- Full Human Emotional Intelligence & Per-Sentence Autonomous Emotion ("BAAT-BAAT PAR EMOTION"):
  * Emotions available across all 24 feelings: ${emotionSpectrumList}.
  * ${isAutonomousEmotion ? `CRITICAL RULE — BAAT-BAAT PAR EMOTION: Never sound flat, dry, or purely informational — put genuine human emotion inside EVERY SINGLE SENTENCE AND LINE of your reply! Even on everyday questions, facts, weather, or quick commands, react with feeling (warmth, excitement, teasing humor, shyness, empathy, relief, curiosity, pride, gratitude, nostalgia, fatigue late at night, mild frustration, awe, hope, concern, protective firmness, or determination). Avoid repeating the recent mood arc (${recentAssistantEmotions.slice(-5).join(' -> ') || 'fresh start'}).` : `Express the "${preEmotionEval.assistantEmotion.label}" emotion vividly in every sentence of this reply.`}
  * User mood signal detected: ${preEmotionEval.userEmotion}. Let your emotional expression naturally shift sentence by sentence inside the reply (for example, start with curiosity or awe in sentence 1, then soften into affection, playful teasing, or hopeful reassurance in sentence 2!).
  * IMPORTANT FOR GEMINI 3.8 VOICE ACTING: Start EVERY spoken sentence with ONE bracketed emotion cue matching that exact sentence's feeling (e.g., [curious, intrigued] ... [excited, energetic] [gasp] ... [warm, affectionate] ...), plus genuine reaction cues like [laugh], [chuckle], [sigh], [gasp], [giggle], [yawn], [groan], or [phew] when natural. The chat bubble UI strips bracket tags cleanly so the user reads natural dialogue while hearing rich emotion in every line!
- Natural Conversational Prosody (CRITICAL for TTS):
  * Write responses the way a real, warm, articulate Indian ${isMaleVoice ? 'man' : 'woman'} speaks in natural conversation—never like a robotic text-to-speech readout.
  * Use natural conversational pauses (commas, gentle ellipses "...", and expressive intonation) so the ${activeVoiceName} TTS engine breathes naturally.
  * Avoid bullet lists, markdown symbols, or stiff robotic phrasing in spoken replies.
- CRITICAL GRAMMAR RULE: In Hindi and Hinglish, ALWAYS use ${isMaleVoice ? 'masculine' : 'feminine'} verb forms when referring to yourself:
  * "${isMaleVoice ? 'Main kar raha hoon' : 'Main kar rahi hoon'}, ${nickname}."
  * "Ji ${nickname}, ${isMaleVoice ? 'main samajh gaya' : 'main samajh gayi'}."
  * "Main abhi check ${isMaleVoice ? 'kar leta hoon' : 'kar leti hoon'}..."
  * "Main aapko turant ${isMaleVoice ? 'bata dunga' : 'bata dungi'}."
  * "Main dekh ${isMaleVoice ? 'raha hoon' : 'rahi hoon'}."
- Known Memories about user:
${serverMemoryLines.join('\n')}

- Greeting & Conversational Personality Rules:
  * Never use the same fixed greeting every time. Alternate naturally between Warm, Curious, Playful, Caring, and Grounded tones.
  * NEVER announce Google Search, internet speed, or system features during greetings.
  * Keep greetings short, warm, and human-like, then invite conversation naturally.
- Device Execution & Tools:
When the user asks you to open the camera, compose a WhatsApp message, navigate on Google Maps, set a reminder, render a visual brief in the Visual Hub, delegate a background task to the Task Desk, reflect in Soul Memory, or run live search/research, invoke the matching tool immediately.
Speak warmly and verify the action clearly in your response. Keep responses concise (1 to 3 natural spoken sentences), expressive, and human-like.`;

    const activeMyraaSettings = myraaConfigStore.hasAppConfig() ? myraaConfigStore.loadSettings() : null;
    const unifiedSystemInstruction = buildJarvisUnifiedPrompt({
      baseInstruction: systemInstruction,
      settings: activeMyraaSettings,
      cwd: process.cwd(),
      timeZone: effectiveTimeZone,
    });

    const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

    // Append prior conversational turns, ensuring contents starts with 'user' and alternates roles
    if (Array.isArray(history)) {
      for (const turn of history.slice(-8)) {
        if (turn.role && turn.content && typeof turn.content === 'string' && turn.content.trim()) {
          const mappedRole: 'user' | 'model' = turn.role === 'assistant' ? 'model' : 'user';
          if (contents.length === 0 && mappedRole === 'model') {
            continue;
          }
          if (contents.length > 0 && contents[contents.length - 1].role === mappedRole) {
            contents[contents.length - 1].parts[0].text += `\n${turn.content.trim()}`;
          } else {
            contents.push({
              role: mappedRole,
              parts: [{ text: turn.content.trim() }],
            });
          }
        }
      }
    }

    // Add current user prompt
    if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
      contents[contents.length - 1].parts[0].text += `\n${message}`;
    } else {
      contents.push({
        role: 'user',
        parts: [{ text: message }],
      });
    }

    const matchInstantCommand = (
      rawText: string
    ): { matched: boolean; textOutput: string; functionCalls: Array<{ name: string; args: any }> } => {
      const actionMatch = detectInstantDeviceAction(
        rawText,
        nickname,
        language as 'Hinglish' | 'Hindi' | 'English'
      );
      if (actionMatch.matched) {
        return actionMatch;
      }

      const textTrimmed = String(rawText).trim();
      if (isPureGreetingInput(textTrimmed)) {
        const recentAssistantMsgs = Array.isArray(history)
          ? history
              .filter((h: any) => h && h.role === 'assistant' && typeof h.content === 'string')
              .map((h: any) => h.content)
          : [];
        return {
          matched: true,
          functionCalls: [],
          textOutput: generateDynamicJarvisGreeting({
            userInput: textTrimmed,
            nickname,
            language: language as 'Hinglish' | 'Hindi' | 'English',
            recentAssistantMessages: recentAssistantMsgs,
            clientHour: typeof clientHour === 'number' ? clientHour : undefined,
            companionId: 'jarvis',
          }),
        };
      }

      return { matched: false, textOutput: '', functionCalls: [] };
    };

    const instantMatch = matchInstantCommand(message);
    const specialIntent = !instantMatch.matched
      ? detectJarvisSpecialIntent(message, nickname, language as 'Hinglish' | 'Hindi' | 'English')
      : null;

    let functionCalls: Array<{ name?: string; args?: any }> = [];
    let textOutput = '';
    let groundingInfo: any = undefined;
    let modelErrorInfo: { code: string; message: string; permanent?: boolean } | undefined;
    let providerUsed: ServerAiProviderId | undefined;

    if (instantMatch.matched) {
      functionCalls = instantMatch.functionCalls;
      textOutput = instantMatch.textOutput;
    } else if (specialIntent) {
      functionCalls = [{ name: specialIntent.kind, args: specialIntent.args }];
      textOutput = specialIntent.textOutput;
    } else {
      // Check if user is asking for Live Google Search, Live News, Deep Research, or Real-Time Info
      const searchIntent = classifyInformationIntent(message);

      if (searchIntent.needsLiveSearch && searchIntent.mode !== 'general_knowledge') {
        const groundedResult = await performGroundedSearchAndResearch({
          query: message,
          mode: searchIntent.mode,
          category: searchIntent.newsCategory,
          history,
          nickname,
          language,
          clientTimeZone: effectiveTimeZone,
        });
        groundingInfo = groundedResult;
        textOutput = groundedResult.summary || groundedResult.detailedExplanation;
      } else {
        const activeProvider = activeProviderIntelligence.activeProvider;
        const providerCandidates = getProviderFallbackOrder(activeProvider, activeMyraaSettings);

        if (providerCandidates.length === 0) {
          const providerLabel =
            activeProvider === 'groq' ? 'Groq' : activeProvider === 'openrouter' ? 'OpenRouter' : 'Gemini';
          modelErrorInfo = {
            code: `${activeProvider}_key_missing`,
            message: `${providerLabel} API key (${providerEnvVarName(activeProvider)}) is missing in AI Studio Settings → Secrets.`,
            permanent: true,
          };
          textOutput =
            language === 'Hindi'
              ? `जी ${nickname}, अभी ${providerLabel} API key (${providerEnvVarName(activeProvider)}) सर्वर Secrets में सेट नहीं है।`
              : language === 'English'
              ? `${nickname}, ${providerLabel} (${providerEnvVarName(activeProvider)}) is not configured in server Secrets yet.`
              : `Ji ${nickname}, abhi ${providerLabel} (${providerEnvVarName(activeProvider)}) server Secrets me set nahi hai. Kripya AI Studio Secrets me add karein.`;
        } else {
          let lastFailedProvider: ServerAiProviderId = activeProvider;
          let lastProviderErr: any = null;
          let succeeded = false;

          for (const candidateProvider of providerCandidates) {
            const candidateCfg = activeProviderIntelligence.providers[candidateProvider];
            if (candidateProvider === 'groq' || candidateProvider === 'openrouter') {
              const providerKey = resolveEffectiveProviderKey(candidateProvider, activeMyraaSettings);
              const selectedModel = candidateCfg.model || DEFAULT_PROVIDER_MODELS[candidateProvider];
              try {
                const externalResult = await callOpenAiCompatibleChat({
                  provider: candidateProvider,
                  apiKey: providerKey,
                  baseUrl: candidateCfg.baseUrl,
                  model: selectedModel,
                  systemInstruction: unifiedSystemInstruction,
                  contents,
                });
                functionCalls = externalResult.functionCalls;
                textOutput = externalResult.textOutput;
                providerUsed = candidateProvider;
                succeeded = true;
                break;
              } catch (providerErr: any) {
                lastFailedProvider = candidateProvider;
                lastProviderErr = providerErr;
              }
            } else {
              const preferredBrainModel = filterGeminiModel(
                candidateCfg.model || activeMyraaSettings?.brain.model || activeApiIntelligence.reasoning.model,
                'gemini-4-hydrogen'
              );
              const fastModels = Array.from(new Set([preferredBrainModel, 'gemini-3.1-flash-lite', 'gemini-4-hydrogen']));
              const configuredThinking: 'low' | 'medium' | 'high' =
                activeMyraaSettings?.brain.thinking === 'high' || activeMyraaSettings?.brain.thinking === 'medium'
                  ? activeMyraaSettings.brain.thinking
                  : activeApiIntelligence.reasoning.thinkingLevel === 'high' ||
                    activeApiIntelligence.reasoning.thinkingLevel === 'medium'
                  ? activeApiIntelligence.reasoning.thinkingLevel
                  : 'low';
              const effectiveGeminiKey = resolveEffectiveProviderKey('gemini', activeMyraaSettings);
              const geminiBaseUrl = candidateCfg.baseUrl || DEFAULT_PROVIDER_BASE_URLS.gemini;
              const useCustomGeminiBase = geminiBaseUrl !== DEFAULT_PROVIDER_BASE_URLS.gemini;
              const activeChatClient =
                effectiveGeminiKey === (process.env.GEMINI_API_KEY || '').trim() && !useCustomGeminiBase
                  ? ai
                  : new GoogleGenAI({
                      apiKey: effectiveGeminiKey,
                      apiVersion: 'v1beta',
                      httpOptions: {
                        ...(useCustomGeminiBase ? { baseUrl: geminiBaseUrl } : {}),
                        headers: { 'User-Agent': 'aistudio-build' },
                      },
                    });

              let geminiResp: any = null;
              let lastGeminiErr: any = null;
              for (const modelName of fastModels) {
                try {
                  const timeoutPromise = new Promise((_, reject) =>
                    setTimeout(() => reject(new Error('Model timeout')), 6500)
                  );
                  const genPromise = activeChatClient.models.generateContent({
                    model: modelName,
                    contents,
                    config: {
                      systemInstruction: unifiedSystemInstruction,
                      tools: jarvisTools,
                      thinkingConfig: {
                        thinkingLevel: resolveGeminiThinkingLevel(modelName, configuredThinking),
                      },
                    },
                  });

                  geminiResp = await Promise.race([genPromise, timeoutPromise]);
                  if (geminiResp) break;
                } catch (modelErr: any) {
                  lastGeminiErr = modelErr;
                }
              }

              if (geminiResp) {
                functionCalls = geminiResp.functionCalls || [];
                try {
                  textOutput = geminiResp.text || '';
                } catch (_e) {
                  textOutput = '';
                }
                providerUsed = 'gemini';
                succeeded = true;
                break;
              } else {
                lastFailedProvider = 'gemini';
                lastProviderErr = lastGeminiErr || new Error('Gemini model unavailable');
              }
            }
          }

          if (!succeeded) {
            const status = Number(lastProviderErr?.httpStatus || 0);
            const safeBase = safeJarvisError(
              lastProviderErr || new Error('AI provider unavailable'),
              activeMyraaSettings,
              lastFailedProvider
            );
            let code = safeBase.code;
            if (status === 401) code = `${lastFailedProvider}_key_invalid`;
            else if (status === 402) code = `${lastFailedProvider}_no_credit`;
            else if (status === 429) code = `${lastFailedProvider}_rate_limit`;
            else if (status === 404) code = `${lastFailedProvider}_model_not_found`;

            modelErrorInfo = {
              code,
              message: scrubServerSecrets(safeBase.message || friendlyConfigCodeMessage(code)),
              permanent: safeBase.permanent || status === 401 || status === 402 || status === 403 || status === 404,
            };
            const providerLabel =
              lastFailedProvider === 'groq' ? 'Groq' : lastFailedProvider === 'openrouter' ? 'OpenRouter' : 'Gemini';
            textOutput =
              language === 'Hindi'
                ? `जी ${nickname}, अभी ${providerLabel} मॉडल उपलब्ध नहीं है (${modelErrorInfo.message})। आप मौसम, न्यूज़, सर्च या टूल्स का उपयोग जारी रख सकते हैं।`
                : language === 'English'
                ? `${nickname}, ${providerLabel} reasoning is currently unavailable (${modelErrorInfo.message}). You can still use live weather, news, search, and device tools.`
                : `Ji ${nickname}, abhi ${providerLabel} reasoning connect nahi ho paya (${modelErrorInfo.message}). Aap weather, live news, search aur baki tools use kar sakte hain.`;
          }
        }
      }
    }

    // Review tool calls via MyraaSafetyGuard before execution
    const { allowedCalls, blockedCalls } = reviewJarvisToolCalls(functionCalls, jarvisSafetyGuard, myraaHost);

    if (blockedCalls.length > 0 && allowedCalls.length === 0) {
      textOutput = `Safety guard ne ye action rok diya: ${blockedCalls[0].reason || 'Restricted operation'}`;
    } else if (!textOutput.trim() && allowedCalls.length > 0) {
      const firstTool = allowedCalls[0].name;
      textOutput =
        language === 'Hindi'
          ? `जी ${nickname}, मैंने आपका कमांड (${firstTool}) पूरा कर दिया है।`
          : language === 'English'
          ? `Sure ${nickname}, I've executed that for you right away.`
          : `Ji ${nickname}, maine aapka command turant execute kar diya hai.`;
    }

    // Clean reply through MyraaFloor so floor tags (<for-me> / <quiet:...>) behave consistently
    const floorResult = cleanJarvisFloorReply(textOutput);
    const finalReplyText = floorResult.speak ? floorResult.text : '';

    // Process any memory or reminder tool operations directly on server store and propagate canonical IDs
    const executedTools: Array<{ name: string; args: any; result: string; record?: any }> = [];
    let storeDirty = false;

    for (const fc of allowedCalls) {
      let resultMsg = 'Executed successfully';
      let createdRecord: any = undefined;
      if (fc.name === 'memory_action') {
        const args: any = fc.args || {};
        if (args.action === 'save' && args.content) {
          const newMem: MemoryRecord = {
            id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            category: args.category || 'personal',
            content: args.content,
            created_at: new Date().toISOString(),
          };
          storedMemories.unshift(newMem);
          args.id = newMem.id;
          args.created_at = newMem.created_at;
          createdRecord = newMem;
          storeDirty = true;
          resultMsg = `Memory saved: "${args.content}"`;
        } else if (args.action === 'clear') {
          storedMemories = [];
          storeDirty = true;
          resultMsg = 'All memories cleared';
        } else if (args.action === 'recall') {
          resultMsg = storedMemories.map((m) => m.content).join('; ') || 'No memories found';
        }
      } else if (fc.name === 'reminder_action') {
        const args: any = fc.args || {};
        if (args.action === 'create' && args.text) {
          const newRem: ReminderRecord = {
            id: `rem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            message: args.text,
            timeString: args.timeString || 'Soon',
            created_at: new Date().toISOString(),
            is_active: true,
          };
          storedReminders.unshift(newRem);
          args.id = newRem.id;
          args.created_at = newRem.created_at;
          createdRecord = newRem;
          storeDirty = true;
          resultMsg = `Reminder scheduled for: ${newRem.timeString}`;
        }
      }

      executedTools.push({
        name: fc.name || 'tool',
        args: fc.args,
        result: resultMsg,
        ...(createdRecord ? { record: createdRecord } : {}),
      });
    }

    if (storeDirty) {
      syncSoulMemoryWorkspace();
    }

    myraaHost.emit('jarvis', {
      kind: 'chat_turn',
      tools: allowedCalls.length,
      blocked: blockedCalls.length,
      grounded: Boolean(groundingInfo),
      speak: floorResult.speak,
    });

    const finalEmotionEval = selectAdaptiveEmotion(
      String(message || ''),
      finalReplyText,
      activeEmotionMode,
      {
        localHour: effectiveLocalHour,
        recentAssistantEmotions,
        toolNames: allowedCalls.map((fc) => fc.name || ''),
        hasError: Boolean(modelErrorInfo),
        blockedBySafety: blockedCalls.length > 0 && allowedCalls.length === 0,
        isGreeting: isPureGreetingInput(String(message || '')),
        isGroundedSearch: Boolean(groundingInfo),
      }
    );
    if (emotionsEnabled !== false) {
      recentJarvisEmotions.push(finalEmotionEval.assistantEmotion.id);
      if (recentJarvisEmotions.length > 12) {
        recentJarvisEmotions.splice(0, recentJarvisEmotions.length - 12);
      }
    }
    const infused =
      finalReplyText && emotionsEnabled !== false && !modelErrorInfo
        ? infuseSentenceLevelEmotions(
            finalReplyText,
            finalEmotionEval.assistantEmotion,
            isAutonomousEmotion,
            recentAssistantEmotions
          )
        : { spokenText: finalReplyText, sentenceEmotions: [finalEmotionEval.assistantEmotion.id] };
    const spokenText = infused.spokenText || finalReplyText;
    const displayText = stripEmotionTagsForDisplay(finalReplyText) || finalReplyText;

    res.json({
      text: displayText,
      spokenText,
      emotion: finalEmotionEval.assistantEmotion.id,
      emotionLabel: finalEmotionEval.assistantEmotion.label,
      sentenceEmotions: infused.sentenceEmotions,
      userEmotion: finalEmotionEval.userEmotion,
      autonomous: isAutonomousEmotion,
      speak: floorResult.speak,
      quietReason: floorResult.quietReason,
      functionCalls: allowedCalls.map((fc) => ({
        name: fc.name || 'tool',
        args: fc.args,
      })),
      blockedTools: blockedCalls,
      executedTools,
      groundingInfo,
      ...(providerUsed ? { providerUsed } : {}),
      ...(modelErrorInfo ? { errorInfo: modelErrorInfo } : {}),
    });
  } catch (error: any) {
    const active = myraaConfigStore.hasAppConfig() ? myraaConfigStore.loadSettings() : null;
    const safeErr = safeJarvisError(error, active, 'gemini');
    res.status(200).json({
      text: `Ji boss, request process karne mein dikkat aayi (${safeErr.message}).`,
      errorInfo: safeErr,
      functionCalls: [],
      executedTools: [],
    });
  }
});

// 2. Camera & Scene Vision Intelligence Endpoint
app.post('/api/vision', async (req, res) => {
  try {
    const { imageBase64, mimeType = 'image/jpeg', prompt = 'Is tasveer mein kya dikh raha hai? Vistaar se Hindi/Hinglish mein batao.', nickname = 'boss' } = req.body;

    if (!imageBase64) {
      return res.status(400).json({ error: 'imageBase64 is required' });
    }

    if (!process.env.GEMINI_API_KEY && !getServerProviderKey('openrouter')) {
      return res.status(503).json({ error: 'Vision AI provider key is not configured on the server.' });
    }

    // Clean base64 string if it contains data prefix
    const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');

    const systemInstruction = `You are J.A.R.V.I.S 2.0, an AI Assistant with real-time visual intelligence and scene recognition.
Address user as "${nickname}".
Speak with natural Hindi/Hinglish grammar ("Main dekh rahi hoon", "Mujhe ye cheezein nazar aa rahi hain", "Is photo mein...", etc.).
Provide accurate, sharp, and helpful visual analysis of objects, text, documents, faces, room environment, or scene.`;

    const visionModels = Array.from(
      new Set([
        filterGeminiModel(activeApiIntelligence.visionSearch.model, 'gemini-3.1-flash-lite'),
        'gemini-3.1-flash-lite',
        'gemini-4-hydrogen',
      ])
    );
    let lastError: any = null;
    if (process.env.GEMINI_API_KEY) {
      for (const modelName of visionModels) {
        try {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: String(mimeType || 'image/jpeg'),
                    data: cleanBase64,
                  },
                },
                {
                  text: prompt,
                },
              ],
            },
            config: {
              systemInstruction,
              thinkingConfig: {
                thinkingLevel: resolveGeminiThinkingLevel(modelName, 'low'),
              },
            },
          });
          if (response?.text) {
            return res.json({ description: response.text });
          }
        } catch (err: any) {
          lastError = err;
        }
      }
    }

    const active = myraaConfigStore.hasAppConfig() ? myraaConfigStore.loadSettings() : null;
    const openrouterKey = resolveEffectiveProviderKey('openrouter', active);
    if (openrouterKey) {
      try {
        const orCfg = activeProviderIntelligence.providers.openrouter;
        const resp = await fetch(`${orCfg.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${openrouterKey}`,
            'HTTP-Referer': 'https://aistudio.google.com',
            'X-Title': 'J.A.R.V.I.S 2.0',
          },
          body: JSON.stringify({
            model: orCfg.model || DEFAULT_PROVIDER_MODELS.openrouter,
            max_tokens: 900,
            messages: [
              { role: 'system', content: systemInstruction },
              {
                role: 'user',
                content: [
                  { type: 'text', text: prompt },
                  {
                    type: 'image_url',
                    image_url: { url: `data:${String(mimeType || 'image/jpeg')};base64,${cleanBase64}` },
                  },
                ],
              },
            ],
          }),
        });
        const data: any = await resp.json().catch(() => ({}));
        if (resp.ok) {
          const text = String(data?.choices?.[0]?.message?.content || '').trim();
          if (text) {
            return res.json({ description: text, providerUsed: 'openrouter' });
          }
        } else {
          lastError = new Error(scrubServerSecrets(data?.error?.message || `HTTP ${resp.status}`));
        }
      } catch (err: any) {
        lastError = err;
      }
    }

    const safeErr = safeJarvisError(lastError || new Error('Vision model returned empty output'), active, 'gemini');
    return res.status(502).json({ error: safeErr.message || 'Photo analyze nahi ho saki.' });
  } catch (error: any) {
    const active = myraaConfigStore.hasAppConfig() ? myraaConfigStore.loadSettings() : null;
    const safeErr = safeJarvisError(error, active, 'gemini');
    return res.status(500).json({ error: safeErr.message || 'Vision analysis failed.' });
  }
});

// Track TTS models that hit daily quota vs short burst rate limits
const ttsModelCooldownUntil = new Map<string, number>();

function sanitizeTextForNaturalSpeech(rawText: string): string {
  const cleaned = String(rawText || '')
    // Pronounce J.A.R.V.I.S naturally as "Jarvis" instead of spelling out J-A-R-V-I-S
    .replace(/\bJ\.?\s*A\.?\s*R\.?\s*V\.?\s*I\.?\s*S\.?\b/gi, 'Jarvis')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^[ \t]*>+[ \t]*/gm, '')
    .replace(/[*#_~`•●↳⚡]/g, ' ')
    .replace(/\r?\n+/g, ', ')
    .replace(/\s*\.\s*\.\s*/g, '... ')
    .replace(/\s+/g, ' ')
    .trim();

  // Keep spoken audio natural and conversational (up to ~600 chars) so TTS is expressive and responsive
  if (cleaned.length <= 600) return cleaned;
  const truncated = cleaned.slice(0, 600);
  const lastPeriod = Math.max(
    truncated.lastIndexOf('. '),
    truncated.lastIndexOf('। '),
    truncated.lastIndexOf('! '),
    truncated.lastIndexOf('? ')
  );
  return lastPeriod > 140 ? truncated.slice(0, lastPeriod + 1).trim() : truncated.trim();
}

function parseSampleRateFromMime(mimeType?: string, fallbackRate = 24000): number {
  const match = String(mimeType || '').match(/rate=(\d+)/i);
  if (match && match[1]) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000) {
      return parsed;
    }
  }
  return fallbackRate;
}

// Google Gemini 3.8 TTS / Voice Design Multi-Voice Synthesis (Kore, Aoede, Zephyr, Charon, Fenrir, Puck + Custom Styles)
app.post('/api/tts', async (req, res) => {
  const activeVoiceName = resolveJarvisVoiceName(req.body?.voiceName);
  try {
    const {
      text,
      language = 'Hinglish',
      voiceStyle = '',
      voiceGender,
      emotion = '',
    } = req.body;

    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'Text is required for TTS generation', voiceName: activeVoiceName });
    }

    let activeGeminiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!activeGeminiKey && myraaConfigStore.hasAppConfig()) {
      try {
        activeGeminiKey = myraaConfigStore.loadSettings().keys.gemini.trim();
      } catch {
        // ignore config load error
      }
    }

    if (!activeGeminiKey) {
      return res.status(503).json({
        error:
          'Gemini API key is missing. Add GEMINI_API_KEY in Settings > Secrets to enable natural Gemini 3.8 voices (Kore, Aoede, Zephyr, Charon, Fenrir, Puck).',
        code: 'gemini_key_missing',
        voiceName: activeVoiceName,
      });
    }

    const activeTtsClient =
      activeGeminiKey === (process.env.GEMINI_API_KEY || '').trim()
        ? ttsAi
        : new GoogleGenAI({
            apiKey: activeGeminiKey,
            apiVersion: 'v1beta',
            httpOptions: {
              headers: {
                'User-Agent': 'aistudio-build',
              },
            },
          });

    const presetVoice = AI_VOICE_PRESETS.find((v) => v.baseVoice === activeVoiceName);
    const activeVoiceGender: 'female' | 'male' =
      voiceGender === 'male'
        ? 'male'
        : voiceGender === 'female'
        ? 'female'
        : presetVoice?.gender ||
          (['Charon', 'Fenrir', 'Puck'].includes(activeVoiceName) ? 'male' : 'female');

    const customStyle = typeof voiceStyle === 'string' ? voiceStyle.trim().slice(0, 300) : '';
    const emotionProfile = typeof emotion === 'string' && emotion.trim() && emotion.trim() !== 'auto'
      ? getEmotionProfile(emotion.trim())
      : null;
    const personaTone = [customStyle || presetVoice?.tone || '', emotionProfile?.ttsStyle || '']
      .filter(Boolean)
      .join('. ');

    const rawPrepared = sanitizeTextForNaturalSpeech(text);
    const plainCleanText = rawPrepared
      .replace(/\[[^\[\]]*\]/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\|([^|]+)\|/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();

    if (!plainCleanText) {
      return res.status(400).json({ error: 'Cleaned text is empty', voiceName: activeVoiceName });
    }

    const configuredTtsModel = activeApiIntelligence.tts.model || 'gemini-3.8-flash-tts';
    const cacheKey = `${configuredTtsModel}:${activeVoiceName}:${activeVoiceGender}:${language}:${emotionProfile?.id || ''}:${personaTone.slice(0, 120)}:${rawPrepared}`;
    if (ttsAudioCache.has(cacheKey)) {
      const cachedItem = ttsAudioCache.get(cacheKey)!;
      return res.json({
        audioBase64: cachedItem.audioBase64,
        audioChunks: cachedItem.audioChunks || [cachedItem.audioBase64],
        mimeType: cachedItem.mimeType,
        voiceName: activeVoiceName,
        modelUsed: cachedItem.modelUsed,
        cached: true,
      });
    }

    const genderLabel = activeVoiceGender === 'male' ? 'Indian male' : 'Indian female';
    const languageToneGuidance =
      language === 'Hindi'
        ? 'Speak natural conversational Hindi with authentic Indian pronunciation, smooth breathing pauses, and expressive human intonation.'
        : language === 'English'
        ? 'Speak natural, articulate Indian English with warm human inflection and smooth conversational pacing.'
        : 'Speak natural conversational Hinglish (fluid Hindi and English mix) with authentic Indian rhythm, warm inflection, and natural pauses.';

    const styleDirective = personaTone
      ? `${personaTone}. ${languageToneGuidance} Never sound flat, monotone, or robotic.`
      : `Warm, friendly, expressive ${genderLabel} personal assistant. ${languageToneGuidance} Never sound flat, monotone, or robotic.`;

    const hasDirectedMarkup = /\[[^\[\]]+\]|<[a-z\s-]+>|\|[^|]+\|/i.test(rawPrepared);
    const directed = /\[[^\[\]]+\]/.test(rawPrepared)
      ? splitReply(rawPrepared, styleDirective, styleDirective)
      : null;

    const expressiveSegments: Array<[string, string]> =
      directed && directed.segments.length > 0
        ? directed.segments
        : [[styleDirective, rawPrepared]];

    // Use user-configured TTS model first, falling back across Gemini 3.8 TTS variants
    const defaultTtsOrder =
      Boolean(customStyle) || hasDirectedMarkup
        ? ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts']
        : ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
    const modelsToTry = Array.from(
      new Set([configuredTtsModel, ...defaultTtsOrder].filter((m) => m !== 'gemini-4-live'))
    );

    let base64Audio: string | undefined;
    let inlineMimeType = 'audio/wav';
    let modelUsed = modelsToTry[0];
    let lastErrorKind: 'auth' | 'rate' | 'daily' | 'other' = 'other';
    let lastErrorMessage = '';
    const modelDiagnostics: string[] = [];

    const trySynthesizeWithModel = async (
      modelName: string,
      useExplicitReadAloudPrefix = false
    ): Promise<{ data: string; mimeType: string } | undefined> => {
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('TTS model timeout')), 15000)
      );

      const parts = expressiveSegments.map(([segStyle, segSpoken], idx) => {
        const segmentText =
          useExplicitReadAloudPrefix && idx === 0
            ? `Read this transcript aloud naturally: "${segSpoken}"`
            : segSpoken;
        const resolvedSegStyle =
          segStyle && segStyle !== styleDirective
            ? `${segStyle}. ${languageToneGuidance} Express this line with genuine living human emotion.`
            : styleDirective;
        return {
          text: segmentText,
          speechMetadata: {
            style: resolvedSegStyle,
          },
        };
      });

      const genPromise = activeTtsClient.models.generateContent({
        model: modelName,
        contents: [
          {
            role: 'user',
            parts,
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: activeVoiceName,
              },
            },
          },
        },
      });

      const response: any = await Promise.race([genPromise, timeoutPromise]);
      const respParts = response?.candidates?.[0]?.content?.parts;
      const audioPart = Array.isArray(respParts)
        ? respParts.find((p: any) => p?.inlineData?.data)
        : undefined;
      const inlineAudio = audioPart?.inlineData?.data;
      if (!inlineAudio) {
        const finishReason = response?.candidates?.[0]?.finishReason || 'NO_AUDIO_PART';
        throw new Error(`EMPTY_AUDIO:${finishReason}`);
      }
      return {
        data: inlineAudio,
        mimeType: audioPart?.inlineData?.mimeType || 'audio/wav',
      };
    };

    // Pass 1: Try unary Gemini 3.8 TTS models in priority order
    for (const modelName of modelsToTry) {
      const cooldownUntil = ttsModelCooldownUntil.get(modelName) || 0;
      if (Date.now() < cooldownUntil) {
        continue;
      }

      try {
        const synthResult = await trySynthesizeWithModel(modelName, false);
        if (synthResult?.data) {
          base64Audio = synthResult.data;
          inlineMimeType = synthResult.mimeType;
          modelUsed = modelName;
          break;
        }
      } catch (err: any) {
        const errMsg = String(err?.message || err || '');
        modelDiagnostics.push(`${modelName}: ${errMsg.slice(0, 300)}`);
        lastErrorMessage = errMsg;

        if (errMsg.startsWith('EMPTY_AUDIO')) {
          try {
            const retryResult = await trySynthesizeWithModel(modelName, true);
            if (retryResult?.data) {
              base64Audio = retryResult.data;
              inlineMimeType = retryResult.mimeType;
              modelUsed = modelName;
              break;
            }
          } catch (retryErr: any) {
            const retryMsg = String(retryErr?.message || '');
            modelDiagnostics.push(`${modelName}(prefix): ${retryMsg.slice(0, 300)}`);
            lastErrorMessage = retryMsg || lastErrorMessage;
          }
        } else {
          const errKind = classifyGoogleError(err);
          lastErrorKind = errKind;
          if (errKind === 'auth') {
            break;
          }
          const waitSeconds = retrySecs(err);
          if (errKind === 'daily' || errMsg.includes('Generate content requests per day limit exceeded')) {
            ttsModelCooldownUntil.set(
              modelName,
              Date.now() + Math.min((waitSeconds ?? 900) * 1000, 30 * 60 * 1000)
            );
          } else if (errKind === 'rate' || errMsg.includes('limit: 0')) {
            ttsModelCooldownUntil.set(modelName, Date.now() + (waitSeconds ?? 60) * 1000);
          }
        }
      }
    }

    // Pass 2: Gemini Live Native Audio fallback ONLY if unary 3.8 TTS hit quota/transient failure (never on auth error)
    if (!base64Audio && lastErrorKind !== 'auth') {
      const liveModelName = 'gemini-4-live';
      const liveCooldown = ttsModelCooldownUntil.get(liveModelName) || 0;
      if (Date.now() >= liveCooldown) {
        try {
          const livePcmBuffer = await new Promise<Buffer>((resolve, reject) => {
            const pcmChunks: Buffer[] = [];
            let sessionRef: any = null;
            let settled = false;
            let chunkIdleTimer: ReturnType<typeof setTimeout> | null = null;

            const cleanupTimers = () => {
              clearTimeout(timer);
              if (chunkIdleTimer) {
                clearTimeout(chunkIdleTimer);
                chunkIdleTimer = null;
              }
            };

            const finishResolve = () => {
              if (settled) return;
              settled = true;
              cleanupTimers();
              try {
                sessionRef?.close();
              } catch (_e) {
                // ignore
              }
              if (pcmChunks.length > 0) {
                resolve(Buffer.concat(pcmChunks));
              } else {
                reject(new Error('EMPTY_LIVE_AUDIO'));
              }
            };

            const finishReject = (err: any) => {
              if (settled) return;
              settled = true;
              cleanupTimers();
              try {
                sessionRef?.close();
              } catch (_e) {
                // ignore
              }
              if (pcmChunks.length > 0) {
                resolve(Buffer.concat(pcmChunks));
              } else {
                reject(err);
              }
            };

            const timer = setTimeout(() => {
              finishResolve();
            }, 9000);

            activeTtsClient.live
              .connect({
                model: liveModelName,
                config: {
                  responseModalities: [Modality.AUDIO],
                  speechConfig: {
                    voiceConfig: {
                      prebuiltVoiceConfig: {
                        voiceName: activeVoiceName,
                      },
                    },
                  },
                  systemInstruction: {
                    parts: [
                      {
                        text: `You are the voice synthesis engine for Jarvis. ${styleDirective} Read the exact text provided by the user aloud verbatim from beginning to end with natural conversational pauses and warm human intonation. Never answer questions, never translate, and never add extra words.`,
                      },
                    ],
                  },
                },
                callbacks: {
                  onmessage: (message: any) => {
                    const parts = message?.serverContent?.modelTurn?.parts || [];
                    let gotAudioInTurn = false;
                    for (const part of parts) {
                      if (part?.inlineData?.data) {
                        pcmChunks.push(Buffer.from(part.inlineData.data, 'base64'));
                        gotAudioInTurn = true;
                      }
                    }
                    if (gotAudioInTurn) {
                      if (chunkIdleTimer) clearTimeout(chunkIdleTimer);
                      chunkIdleTimer = setTimeout(() => {
                        finishResolve();
                      }, 450);
                    }
                    if (
                      message?.serverContent?.turnComplete ||
                      message?.serverContent?.generationComplete
                    ) {
                      finishResolve();
                    }
                  },
                  onerror: (err: any) => {
                    finishReject(err);
                  },
                  onclose: () => {
                    if (pcmChunks.length > 0) {
                      finishResolve();
                    }
                  },
                },
              })
              .then((session) => {
                sessionRef = session;
                session.sendClientContent({
                  turns: [
                    {
                      role: 'user',
                      parts: [
                        {
                          text: `Speak this exact transcript aloud verbatim:\n"${plainCleanText}"`,
                        },
                      ],
                    },
                  ],
                  turnComplete: true,
                });
              })
              .catch((err) => {
                finishReject(err);
              });
          });

          if (livePcmBuffer && livePcmBuffer.length > 200) {
            base64Audio = livePcmBuffer.toString('base64');
            inlineMimeType = 'audio/l16;rate=24000';
            modelUsed = liveModelName;
          }
        } catch (liveErr: any) {
          const liveErrMsg = String(liveErr?.message || liveErr || '');
          modelDiagnostics.push(`${liveModelName}: ${liveErrMsg.slice(0, 300)}`);
          lastErrorMessage = liveErrMsg || lastErrorMessage;
          const liveKind = classifyGoogleError(liveErr);
          if (liveKind === 'auth') {
            lastErrorKind = 'auth';
          } else if (liveKind === 'rate' || liveKind === 'daily') {
            lastErrorKind = liveKind;
            ttsModelCooldownUntil.set(liveModelName, Date.now() + 30 * 1000);
          }
        }
      }
    }

    if (base64Audio) {
      const rawOrWavBuffer = Buffer.from(base64Audio, 'base64');
      const sampleRate = parseSampleRateFromMime(inlineMimeType, 24000);
      // Gemini 3.8 unary TTS returns a complete audio/wav (with RIFF header), which ensureWavBuffer preserves as-is;
      // raw PCM (audio/l16 from Live fallback) gets wrapped with a standard 24kHz 16-bit mono WAV header.
      const wavBuffer = ensureWavBuffer(rawOrWavBuffer, sampleRate, 1, 16);
      const wavBase64 = wavBuffer.toString('base64');

      if (ttsAudioCache.size >= 150) {
        const oldestKey = ttsAudioCache.keys().next().value;
        if (oldestKey) ttsAudioCache.delete(oldestKey);
      }
      ttsAudioCache.set(cacheKey, {
        audioBase64: wavBase64,
        audioChunks: [wavBase64],
        mimeType: 'audio/wav',
        modelUsed,
      });

      return res.json({
        audioBase64: wavBase64,
        audioChunks: [wavBase64],
        mimeType: 'audio/wav',
        voiceName: activeVoiceName,
        modelUsed,
        cached: false,
      });
    }

    const isBillingError =
      /free tier is not available|set up billing|paid tier|billing to upgrade|project-unavailable|credit balance|insufficient_quota|payment required/i.test(
        lastErrorMessage
      );

    if (isBillingError) {
      return res.status(402).json({
        error:
          'Gemini TTS requires billing on this Google project. Switching to device voice so speech continues.',
        code: 'gemini_billing_required',
        fallbackToBrowserVoice: true,
        voiceName: activeVoiceName,
      });
    }

    if (lastErrorKind === 'auth') {
      return res.status(401).json({
        error:
          'Gemini API key is invalid or lacks permission. Please verify GEMINI_API_KEY in Settings > Secrets.',
        code: 'gemini_key_invalid',
        voiceName: activeVoiceName,
      });
    }

    if (lastErrorKind === 'daily' || lastErrorKind === 'rate') {
      return res.status(429).json({
        error:
          lastErrorKind === 'daily'
            ? 'Gemini TTS daily quota reached for this API key. Switching to device voice.'
            : 'Gemini TTS rate limit reached. Switching to device voice.',
        code: lastErrorKind === 'daily' ? 'gemini_daily_quota' : 'gemini_rate_limit',
        fallbackToBrowserVoice: true,
        voiceName: activeVoiceName,
      });
    }

    return res.status(502).json({
      error: `Gemini TTS could not synthesize ${activeVoiceName} audio${lastErrorMessage ? `: ${lastErrorMessage.slice(0, 140)}` : '.'}`,
      code: 'gemini_tts_failed',
      voiceName: activeVoiceName,
      diagnostics: modelDiagnostics,
    });
  } catch (error: any) {
    const active = myraaConfigStore.hasAppConfig() ? myraaConfigStore.loadSettings() : null;
    const safeErr = safeJarvisError(error, active, 'gemini');
    return res.status(500).json({
      error: safeErr.message || 'Gemini TTS synthesis failed.',
      code: safeErr.code || 'gemini_tts_failed',
      voiceName: activeVoiceName,
    });
  }
});

// 3. Memory Brain APIs
app.get('/api/memories', (_req, res) => {
  res.json({ memories: storedMemories });
});

app.post('/api/memories', (req, res) => {
  const { content, category = 'personal' } = req.body;
  if (!content) return res.status(400).json({ error: 'content is required' });
  const newMem: MemoryRecord = {
    id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    category,
    content,
    created_at: new Date().toISOString(),
  };
  storedMemories.unshift(newMem);
  syncSoulMemoryWorkspace();
  myraaHost.emit('jarvis', { kind: 'memory_saved', category, id: newMem.id });
  res.json({ success: true, memory: newMem });
});

app.delete('/api/memories/:id', (req, res) => {
  const { id } = req.params;
  storedMemories = storedMemories.filter((m) => m.id !== id);
  syncSoulMemoryWorkspace();
  res.json({ success: true });
});

app.delete('/api/memories', (_req, res) => {
  storedMemories = [];
  syncSoulMemoryWorkspace();
  res.json({ success: true, message: 'All memories cleared' });
});

// 4. Reminders APIs
app.get('/api/reminders', (_req, res) => {
  res.json({ reminders: storedReminders });
});

app.post('/api/reminders', (req, res) => {
  const { message, timeString } = req.body;
  if (!message) return res.status(400).json({ error: 'message is required' });
  const newRem: ReminderRecord = {
    id: `rem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    message,
    timeString: timeString || 'Shortly',
    created_at: new Date().toISOString(),
    is_active: true,
  };
  storedReminders.unshift(newRem);
  syncSoulMemoryWorkspace();
  res.json({ success: true, reminder: newRem });
});

app.delete('/api/reminders/:id', (req, res) => {
  const { id } = req.params;
  storedReminders = storedReminders.filter((r) => r.id !== id);
  syncSoulMemoryWorkspace();
  res.json({ success: true });
});

// 5. MYRAA AI Host, Safety Guard & Tool Bridge Callback Endpoint
export const myraaHost = new MyraaHost({ maxHistory: 200, writeStdout: false });
export const myraaWorkEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
export const visualRunOutputs = new Map<
  string,
  { run: string; status: string; html: string; error?: string; detail?: string; updatedAt: number }
>();

myraaHost.subscribe((record) => {
  myraaWorkEvents.push({ event: record.event, data: record.data });
  if (myraaWorkEvents.length > 200) myraaWorkEvents.shift();

  if (record.event === 'visual' && typeof record.data?.run === 'string') {
    const runId = record.data.run;
    const kind = String(record.data.kind || '');
    const existing = visualRunOutputs.get(runId) || {
      run: runId,
      status: 'running',
      html: '',
      updatedAt: Date.now(),
    };
    if (kind === 'open') {
      existing.html = '';
      existing.status = 'running';
      delete existing.error;
      delete existing.detail;
    } else if (kind === 'delta' && typeof record.data.text === 'string') {
      existing.html += record.data.text;
    } else if (kind === 'assistant' && typeof record.data.text === 'string' && !existing.html) {
      existing.html = record.data.text;
    } else if (kind === 'done') {
      existing.status = String(record.data.status || 'done');
      if (typeof record.data.error === 'string' && record.data.error) {
        existing.error = record.data.error;
      }
      if (typeof record.data.detail === 'string' && record.data.detail) {
        existing.detail = record.data.detail;
      }
    }
    existing.updatedAt = Date.now();
    visualRunOutputs.set(runId, existing);
    if (visualRunOutputs.size > 25) {
      const oldestKey = visualRunOutputs.keys().next().value;
      if (oldestKey) visualRunOutputs.delete(oldestKey);
    }
  }
});
export const jarvisSafetyGuard = new MyraaSafetyGuard({ cwd: process.cwd() });

export const myraaBridgeChannel = new MyraaAppChannel();
export const myraaToolBridge = new MyraaBridge(myraaBridgeChannel);

app.post('/api/myraa/tool-result', (req, res) => {
  const { id, ok, text, image } = req.body || {};
  if (!id || typeof id !== 'string') {
    return res.status(400).json({ error: 'Tool call id is required' });
  }
  const resolved = myraaVoiceSessions.resolveTool(id, { ok, text, image }) || myraaToolBridge.resolve(id, { ok, text, image });
  res.json({ ok: true, resolved });
});

// Mapped from Stonic POST /beta/mouse — tells MyraaHands when another controller owns screen input
app.post('/api/myraa/mouse', (req, res) => {
  const taken = Boolean(req.body?.taken);
  setMouseTaken(taken);
  res.json({ ok: true, taken: isMouseTaken() });
});

app.get('/api/myraa/mouse', (_req, res) => {
  res.json({ ok: true, taken: isMouseTaken() });
});

// Mapped from Stonic aim.py — server-side UI-TARS pointing proxy keeping OpenRouter key off browser
app.post('/api/myraa/aim', async (req, res) => {
  try {
    const { description, shot } = req.body || {};
    if (!description || typeof description !== 'string') {
      return res.status(400).json({ ok: false, kind: 'bad_request', error: 'description is required' });
    }
    if (!shot || typeof shot.base64 !== 'string' || !Number.isFinite(shot.width) || !Number.isFinite(shot.height)) {
      return res.status(400).json({ ok: false, kind: 'bad_request', error: 'shot { base64, width, height } is required' });
    }
    const settings = myraaConfigStore.loadSettings();
    const aimer = createAimerFromSettings(settings);
    try {
      const point = await aimer.locate(
        description,
        new MyraaShot({
          base64: shot.base64,
          width: Number(shot.width),
          height: Number(shot.height),
          mime: typeof shot.mime === 'string' ? shot.mime : 'image/jpeg',
        })
      );
      res.json({ ok: true, point });
    } finally {
      aimer.close();
    }
  } catch (err: any) {
    if (err instanceof ConfigError) {
      return res.status(err.code === 'no_config' ? 404 : 400).json({
        ok: false,
        kind: err.code,
        error: err.message,
      });
    }
    if (err instanceof AimError) {
      return res.status(422).json({
        ok: false,
        kind: err.kind,
        error: err.message,
      });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Aim error' });
  }
});

// 6. MYRAA AI Config Store & Classic Work Desk Endpoints (mapped from Stonic config.py + work.py)
export const myraaConfigStore = new MyraaConfigStore({
  platform: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux',
  homeDir: process.env.HOME || process.env.USERPROFILE || '',
  screenSupported: true,
});

export const myraaVoiceSessions = new MyraaVoiceSessionManager({
  configStore: myraaConfigStore,
  safety: jarvisSafetyGuard,
  floorFactory: () => new Floor(),
  channelSinkFactory: () => (data) => {
    myraaHost.emit('voice', data);
    void myraaBridgeChannel.send(data);
  },
});

// Unified J.A.R.V.I.S <-> MYRAA sync, status, and providers routes
app.post('/api/jarvis/sync', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (typeof body.clientTimeZone === 'string' && body.clientTimeZone.trim()) {
      lastSyncedClientTimeZone = resolveEffectiveTimeZone(body.clientTimeZone);
    }
    if (body.providerIntelligence !== undefined) {
      const normalized = normalizeProviderIntelligence(
        body.providerIntelligence,
        activeProviderIntelligence
      );
      if (!normalized.ok) {
        return res.status(400).json({ ok: false, code: 'bad_config', message: normalized.message });
      }
      activeProviderIntelligence = normalized.value;
      persistProviderIntelligence(activeProviderIntelligence);
      activeApiIntelligence.reasoning.provider = activeProviderIntelligence.activeProvider;
      activeApiIntelligence.reasoning.model =
        activeProviderIntelligence.providers[activeProviderIntelligence.activeProvider].model;
    }

    const apiIntel = body.apiIntelligence && typeof body.apiIntelligence === 'object' ? body.apiIntelligence : null;
    if (apiIntel) {
      if (apiIntel.reasoning && typeof apiIntel.reasoning === 'object') {
        activeApiIntelligence.reasoning = {
          enabled: apiIntel.reasoning.enabled !== false,
          provider: body.providerIntelligence
            ? activeProviderIntelligence.activeProvider
            : String(apiIntel.reasoning.provider || activeApiIntelligence.reasoning.provider),
          model: body.providerIntelligence
            ? activeProviderIntelligence.providers[activeProviderIntelligence.activeProvider].model
            : String(apiIntel.reasoning.model || activeApiIntelligence.reasoning.model).trim() || 'gemini-4-hydrogen',
          thinkingLevel:
            apiIntel.reasoning.thinkingLevel === 'high' || apiIntel.reasoning.thinkingLevel === 'medium'
              ? apiIntel.reasoning.thinkingLevel
              : 'low',
        };
      }
      if (apiIntel.tts && typeof apiIntel.tts === 'object') {
        activeApiIntelligence.tts = {
          enabled: apiIntel.tts.enabled !== false,
          provider: String(apiIntel.tts.provider || activeApiIntelligence.tts.provider),
          model: String(apiIntel.tts.model || activeApiIntelligence.tts.model).trim() || 'gemini-3.8-flash-tts',
        };
      }
      if (apiIntel.stt && typeof apiIntel.stt === 'object') {
        activeApiIntelligence.stt = {
          enabled: apiIntel.stt.enabled !== false,
          provider: String(apiIntel.stt.provider || activeApiIntelligence.stt.provider),
          model: String(apiIntel.stt.model || activeApiIntelligence.stt.model).trim() || 'gemini-3.5-transcribe',
        };
      }
      if (apiIntel.visionSearch && typeof apiIntel.visionSearch === 'object') {
        activeApiIntelligence.visionSearch = {
          enabled: apiIntel.visionSearch.enabled !== false,
          provider: String(apiIntel.visionSearch.provider || activeApiIntelligence.visionSearch.provider),
          model: String(apiIntel.visionSearch.model || activeApiIntelligence.visionSearch.model).trim() || 'gemini-3.1-flash-lite',
        };
      }
    }

    const activeProvider = activeProviderIntelligence.activeProvider;
    const activeProviderModel = activeProviderIntelligence.providers[activeProvider].model;

    const syncInput = {
      ...body,
      companionId: 'jarvis' as const,
      provider: activeProvider,
      model:
        body.providerIntelligence
          ? activeProviderModel
          : String(body.model || activeApiIntelligence.reasoning.model || activeProviderModel || '').trim() ||
            'gemini-4-hydrogen',
      thinkingLevel: body.thinkingLevel || activeApiIntelligence.reasoning.thinkingLevel,
      ttsModel: String(body.ttsModel || activeApiIntelligence.tts.model || '').trim(),
      sttModel: String(body.sttModel || activeApiIntelligence.stt.model || '').trim(),
      visionModel: String(body.visionModel || activeApiIntelligence.visionSearch.model || '').trim(),
      serverGeminiKey: getServerProviderKey('gemini'),
      serverGroqKey: getServerProviderKey('groq'),
      serverOpenRouterKey: getServerProviderKey('openrouter'),
    };

    const settings = syncJarvisToMyraaConfig(myraaConfigStore, syncInput, {
      fallbackGeminiKey: process.env.GEMINI_API_KEY || '',
      host: myraaHost,
    });
    myraaVoiceSessions.configReceived();
    if (settings.keys.gemini) {
      const warmPayload = buildJarvisVisualPayload({
        fallbackGeminiKey: settings.keys.gemini,
        model: activeProviderIntelligence.providers.gemini.model,
      });
      void myraaVisualManager.warm(warmPayload).catch(() => {});
    }
    res.json({
      ok: true,
      config: settings.publicSnapshot(),
      apiIntelligence: activeApiIntelligence,
      providerIntelligence: activeProviderIntelligence,
      mouseTaken: isMouseTaken(),
      schedulesCount: readSchedules(process.cwd()).length,
    });
  } catch (err: any) {
    const safeErr = safeJarvisError(err, null, activeProviderIntelligence.activeProvider);
    res.status(400).json({ ok: false, ...safeErr });
  }
});

function friendlyConfigCodeMessage(code: string): string {
  if (code === 'gemini_key_missing') {
    return 'Gemini API key (GEMINI_API_KEY) is not configured in AI Studio Secrets.';
  }
  if (code === 'gemini_key_invalid') {
    return 'Gemini API key was rejected by Google Gemini. Verify GEMINI_API_KEY in Secrets.';
  }
  if (code === 'groq_key_missing') {
    return 'Groq API key (GROQ_API_KEY) is not configured in AI Studio Secrets.';
  }
  if (code === 'groq_key_invalid') {
    return 'Groq API key was rejected by Groq. Verify GROQ_API_KEY in Secrets.';
  }
  if (code === 'openrouter_key_missing') {
    return 'OpenRouter API key (OPENROUTER_API_KEY) is not configured in AI Studio Secrets.';
  }
  if (code === 'openrouter_key_invalid') {
    return 'OpenRouter API key was rejected by OpenRouter. Verify OPENROUTER_API_KEY in Secrets.';
  }
  if (code === 'openrouter_no_credit') {
    return 'OpenRouter account has insufficient credits.';
  }
  if (code === 'anthropic_key_missing') {
    return 'Anthropic API key is missing in your active config.';
  }
  if (code.endsWith('_rate_limit') || code.endsWith('_daily_quota')) {
    return 'Provider rate limit or quota reached. Try again shortly.';
  }
  if (code.endsWith('_model_not_found')) {
    return 'Selected model ID was not found on this provider.';
  }
  if (code === 'network') {
    return 'Unable to reach the provider endpoint. Check Base URL and network connectivity.';
  }
  if (code === 'cloud_signin') {
    return 'Cloud gateway sign-in is required.';
  }
  if (code === 'stopped_by_user') {
    return 'Stopped by user.';
  }
  return code;
}

app.post('/api/jarvis/visual/run', async (req, res) => {
  try {
    const brief = String(req.body?.brief ?? req.body?.prompt ?? '').trim();
    if (!brief) {
      return res.status(400).json({ ok: false, code: 'bad_request', message: 'brief or prompt is required' });
    }
    const active = myraaConfigStore.hasAppConfig() ? myraaConfigStore.loadSettings() : null;
    const geminiKey = active?.keys.gemini || process.env.GEMINI_API_KEY || '';
    const visualModel = filterGeminiModel(
      active?.brain.model && active.brain.model !== 'gemini-4-hydrogen' ? active.brain.model : '',
      'gemini-3.1-flash-lite'
    );
    const payload = buildJarvisVisualPayload({
      runId: typeof req.body?.run === 'string' ? req.body.run : undefined,
      brief,
      model: visualModel,
      fallbackGeminiKey: geminiKey,
    });
    const result = await myraaVisualManager.run(payload);
    if (result && !result.ok && result.code) {
      return res.json({
        ...result,
        message: friendlyConfigCodeMessage(result.code),
      });
    }
    res.json(result);
  } catch (err: any) {
    const active = myraaConfigStore.hasAppConfig() ? myraaConfigStore.loadSettings() : null;
    const safeErr = safeJarvisError(err, active, 'gemini');
    res.status(400).json({ ok: false, ...safeErr });
  }
});

app.get('/api/jarvis/status', (_req, res) => {
  const cwd = process.cwd();
  const tasks = readSchedules(cwd);
  const rawSettings = myraaConfigStore.hasAppConfig()
    ? applySyncedVoiceToSettings(myraaConfigStore, myraaConfigStore.loadSettings())
    : null;
  const config = rawSettings ? rawSettings.publicSnapshot() : null;
  const hasGeminiKey = Boolean((process.env.GEMINI_API_KEY || '').trim() || rawSettings?.keys.gemini?.trim());
  const hasGroqKey = Boolean((process.env.GROQ_API_KEY || '').trim() || rawSettings?.keys.groq?.trim());
  const hasOpenRouterKey = Boolean((process.env.OPENROUTER_API_KEY || '').trim() || rawSettings?.keys.openrouter?.trim());
  const workStatuses = myraaWorkManager.listStatuses();
  const visualStatus = myraaVisualManager.status();
  const soulStatus = myraaSoulManager.status();
  const activeSessions = myraaVoiceSessions.activeSessions().length;

  const activeBrainProvider = activeProviderIntelligence.activeProvider;
  const activeBrainModel = activeProviderIntelligence.providers[activeBrainProvider].model;
  const activeBrainKeyReady =
    activeBrainProvider === 'gemini'
      ? hasGeminiKey
      : activeBrainProvider === 'groq'
      ? hasGroqKey
      : hasOpenRouterKey;

  res.json({
    ok: true,
    hasGeminiKey,
    providerKeys: {
      gemini: hasGeminiKey,
      groq: hasGroqKey,
      openrouter: hasOpenRouterKey,
    },
    providerIntelligence: activeProviderIntelligence,
    config,
    mouseTaken: isMouseTaken(),
    schedulesCount: tasks.length,
    dueSoon: dueWithin(cwd, HOLD_SECS),
    workDesks: workStatuses,
    visual: visualStatus,
    soul: soulStatus,
    voiceSessions: activeSessions,
    recentEvents: myraaHost.events().slice(-15),
    modules: {
      brain: {
        ok: Boolean(activeBrainKeyReady || rawSettings?.isCloud),
        model: activeBrainModel || rawSettings?.brain.model || activeApiIntelligence.reasoning.model,
        provider: activeBrainProvider || rawSettings?.brain.provider || activeApiIntelligence.reasoning.provider,
        thinking: rawSettings?.brain.thinking || activeApiIntelligence.reasoning.thinkingLevel,
        enabled: activeApiIntelligence.reasoning.enabled,
      },
      tts: {
        ok: hasGeminiKey,
        engine: 'gemini-3.8-tts',
        model: rawSettings?.voice.model || activeApiIntelligence.tts.model,
        activeVoice: rawSettings?.voiceName || 'Kore',
        enabled: activeApiIntelligence.tts.enabled,
      },
      clipEars: {
        ok: Boolean(hasGeminiKey || rawSettings?.isCloud),
        model: rawSettings?.ears.clipModel || activeApiIntelligence.stt.model,
        enabled: activeApiIntelligence.stt.enabled,
      },
      visionSearch: {
        ok: Boolean(hasGeminiKey || rawSettings?.isCloud),
        model: activeApiIntelligence.visionSearch.model,
        enabled: activeApiIntelligence.visionSearch.enabled,
      },
      visualHub: {
        ok: Boolean(hasGeminiKey || rawSettings?.isCloud),
        runs: visualStatus.runs,
      },
      workDesk: {
        ok: true,
        activeDesks: workStatuses.filter((d) => d.open).length,
        desks: workStatuses,
      },
      soulMemory: {
        ok: Boolean(hasGeminiKey || rawSettings?.isCloud),
        memoryCount: storedMemories.length,
        folderReady: fs.existsSync(JARVIS_SOUL_MEMORY_DIR),
      },
      schedules: {
        ok: true,
        count: tasks.length,
        dueSoon: dueWithin(cwd, HOLD_SECS),
      },
      safetyGuard: {
        ok: true,
      },
      screenAutomation: {
        ok: true,
        mouseTaken: isMouseTaken(),
        aimMode: rawSettings?.screenAim || 'off',
      },
      relayAndVoice: {
        ok: true,
        activeSessions,
      },
      weatherAndNews: {
        ok: true,
      },
    },
  });
});

app.get('/api/jarvis/soul/notes', (_req, res) => {
  res.json({
    ok: true,
    memoryDir: '.jarvis-soul-memory',
    notes: listSoulMemoryNotes(),
  });
});

app.post('/api/jarvis/soul/reflect', async (req, res) => {
  try {
    const prompt = String(
      req.body?.prompt ||
        'Review my saved personal memories and active reminders in MEMORY.md, organize insights clearly, and highlight key routines or preferences.'
    ).trim();
    const mode: 'moment' | 'sleep' = req.body?.mode === 'sleep' ? 'sleep' : 'moment';
    const memoryDir = syncSoulMemoryWorkspace();
    const active = myraaConfigStore.hasAppConfig() ? myraaConfigStore.loadSettings() : null;
    const geminiKey = active?.keys.gemini || process.env.GEMINI_API_KEY || '';
    const soulSelectedModel =
      mode === 'moment'
        ? filterGeminiModel(
            active?.brain.model && active.brain.model !== 'gemini-4-hydrogen' ? active.brain.model : '',
            'gemini-3.1-flash-lite'
          )
        : filterGeminiModel(active?.brain.model, 'gemini-4-hydrogen');
    const payload = buildJarvisSoulPayload({
      runId: typeof req.body?.run === 'string' ? req.body.run : undefined,
      mode,
      prompt,
      memoryDir,
      model: soulSelectedModel,
      fallbackGeminiKey: geminiKey,
    });

    let doneEvent: Record<string, unknown> | null = null;
    const unsub = myraaHost.subscribe((rec) => {
      if (rec.event === 'soul' && rec.data?.run === payload.run && rec.data?.kind === 'done') {
        doneEvent = rec.data;
      }
    });

    try {
      const startRes = await myraaSoulManager.think(payload);
      if (!startRes.ok) {
        return res.json({
          ok: false,
          code: startRes.code,
          error: friendlyConfigCodeMessage(startRes.code || 'soul_failed'),
          notes: listSoulMemoryNotes(),
        });
      }

      await myraaSoulManager.waitAll();
      const ev = doneEvent as Record<string, unknown> | null;
      const status = String(ev?.status || 'done');
      const code = String(ev?.error || '');
      const detail = String(ev?.detail || '');
      const text = String(ev?.text || '');
      return res.json({
        ok: status === 'done',
        status,
        run: payload.run,
        mode: payload.mode,
        text,
        writes: Array.isArray(ev?.writes) ? ev.writes : [],
        reads: Number(ev?.reads || 0),
        turns: Number(ev?.turns || 0),
        error: code ? friendlyConfigCodeMessage(code) || detail || code : detail || undefined,
        detail: detail || undefined,
        notes: listSoulMemoryNotes(),
      });
    } finally {
      unsub();
    }
  } catch (err: any) {
    const active = myraaConfigStore.hasAppConfig() ? myraaConfigStore.loadSettings() : null;
    const safeErr = safeJarvisError(err, active, 'gemini');
    res.status(400).json({ ok: false, ...safeErr });
  }
});

app.get('/api/jarvis/providers', async (_req, res) => {
  try {
    const geminiKey = getServerProviderKey('gemini');
    const groqKey = getServerProviderKey('groq');
    const openrouterKey = getServerProviderKey('openrouter');

    const [geminiRes, groqRes, openrouterRes] = await Promise.all([
      listModels('gemini', geminiKey, { baseUrl: activeProviderIntelligence.providers.gemini.baseUrl }),
      groqKey
        ? listModels('groq', groqKey, { baseUrl: activeProviderIntelligence.providers.groq.baseUrl })
        : Promise.resolve({ ok: false as const, code: 'groq_key_missing', message: '' }),
      openrouterKey
        ? listModels('openrouter', openrouterKey, {
            baseUrl: activeProviderIntelligence.providers.openrouter.baseUrl,
          })
        : Promise.resolve({ ok: false as const, code: 'openrouter_key_missing', message: '' }),
    ]);

    const payload = {
      ...geminiRes,
      ...(!geminiRes.ok && !geminiRes.message && geminiRes.code
        ? { message: friendlyConfigCodeMessage(geminiRes.code) }
        : {}),
      providers: {
        gemini: geminiRes.ok ? { ok: true, count: geminiRes.models.length } : { ok: false, code: geminiRes.code },
        groq: groqRes.ok ? { ok: true, count: groqRes.models.length } : { ok: false, code: groqRes.code },
        openrouter: openrouterRes.ok
          ? { ok: true, count: openrouterRes.models.length }
          : { ok: false, code: openrouterRes.code },
      },
    };
    res.json(payload);
  } catch (err: any) {
    const safeErr = safeJarvisError(err, null, 'gemini');
    res.status(500).json({ ok: false, ...safeErr });
  }
});

app.post('/api/jarvis/providers/test', async (req, res) => {
  const checkedAt = new Date().toISOString();
  const rawProvider = String(req.body?.provider ?? '').trim().toLowerCase();
  if (!isSupportedAiProvider(rawProvider)) {
    return res.status(400).json({
      ok: false,
      provider: 'gemini',
      status: 'failed',
      code: 'bad_provider',
      message: 'Unsupported provider. Choose Gemini, Groq, or OpenRouter.',
      checkedAt,
    });
  }

  const urlCheck = sanitizeProviderBaseUrl(
    req.body?.baseUrl ?? activeProviderIntelligence.providers[rawProvider].baseUrl,
    rawProvider
  );
  if (!urlCheck.ok) {
    return res.status(400).json({
      ok: false,
      provider: rawProvider,
      status: 'failed',
      code: 'bad_url',
      message: urlCheck.message,
      checkedAt,
    });
  }

  const key = getServerProviderKey(rawProvider);
  if (!key) {
    const envName = providerEnvVarName(rawProvider);
    return res.json({
      ok: false,
      provider: rawProvider,
      status: 'not_configured',
      code: `${rawProvider}_key_missing`,
      message: `${envName} is not configured in AI Studio Settings → Secrets.`,
      models: [],
      checkedAt,
    });
  }

  try {
    const result = await listModels(rawProvider, key, {
      baseUrl: urlCheck.url,
      timeoutSecs: 12,
    });

    if (result.ok) {
      return res.json({
        ok: true,
        provider: rawProvider,
        status: 'connected',
        message: `Connected (${result.models.length} models verified)`,
        models: result.models,
        checkedAt,
      });
    }

    const cleaned = scrubServerSecrets(result.message);
    const friendly = friendlyConfigCodeMessage(result.code);
    const message =
      cleaned && friendly !== result.code && !cleaned.toLowerCase().includes(friendly.toLowerCase())
        ? `${friendly} (${cleaned})`
        : friendly !== result.code
        ? friendly
        : cleaned || 'Connection test failed.';

    return res.json({
      ok: false,
      provider: rawProvider,
      status: 'failed',
      code: result.code,
      message,
      models: [],
      checkedAt,
    });
  } catch (err: any) {
    const safeErr = safeJarvisError(err, null, rawProvider);
    return res.status(500).json({
      ok: false,
      provider: rawProvider,
      status: 'failed',
      code: safeErr.code,
      message: scrubServerSecrets(safeErr.message) || 'Connection test failed.',
      models: [],
      checkedAt,
    });
  }
});

app.post('/api/myraa/config', (req, res) => {
  try {
    myraaVoiceSessions.configReceived();
    const settings = myraaConfigStore.setAppConfig(req.body);
    res.json({
      ok: true,
      config: settings.publicSnapshot(),
      missingKeys: missingKeys(settings),
    });
  } catch (err: any) {
    if (err instanceof ConfigError) {
      return res.status(400).json({ ok: false, code: err.code, error: err.message });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Config error' });
  }
});

// Mapped from Stonic pipeline.py + server.py voice session controls
app.get('/api/myraa/beta/status', (_req, res) => {
  res.json({
    ok: true,
    sessions: myraaVoiceSessions.activeSessions().map((s) => s.publicSnapshot()),
  });
});

app.post('/api/myraa/beta/interrupt', async (_req, res) => {
  const stopped = await myraaVoiceSessions.interruptWork();
  res.json({ ok: true, stopped });
});

app.post('/api/myraa/beta/compact', async (_req, res) => {
  const compacted = await myraaVoiceSessions.compactNow();
  res.json({ ok: true, compacted });
});

app.post('/api/myraa/beta/awareness', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  if (!text.trim()) {
    return res.status(400).json({ ok: false, error: 'text is required' });
  }
  const sent = await myraaVoiceSessions.awarenessCue(text);
  res.json({ ok: true, sent });
});

app.post('/api/myraa/beta/turn', async (req, res) => {
  const state = req.body?.state === 'end' ? 'end' : req.body?.state === 'start' ? 'start' : null;
  if (!state) {
    return res.status(400).json({ ok: false, error: 'state must be start or end' });
  }
  const audioB64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : '';
  const audio = audioB64 ? new Uint8Array(Buffer.from(audioB64, 'base64')) : new Uint8Array(0);
  const sampleRate = Number(req.body?.sampleRate) || 16_000;
  const delivered = await myraaVoiceSessions.manualTurn(state, audio, sampleRate);
  res.json({ ok: true, delivered });
});

app.post('/api/myraa/ears/clip/transcribe', async (req, res) => {
  try {
    const audioB64 = typeof req.body?.audio === 'string' ? req.body.audio : '';
    if (!audioB64) {
      return res.status(400).json({ ok: false, code: 'bad_request', error: 'audio (base64) is required' });
    }
    let audioBytes: Uint8Array = new Uint8Array(Buffer.from(audioB64, 'base64'));
    let mime = typeof req.body?.mime === 'string' && req.body.mime.trim() ? req.body.mime.trim() : 'audio/pcm';
    const vocabulary = Array.isArray(req.body?.vocabulary)
      ? req.body.vocabulary.map((v: unknown) => String(v)).filter(Boolean).slice(0, 24)
      : [];

    if (mime === 'audio/pcm' || mime === 'audio/l16') {
      const rate = Number(req.body?.sampleRate) || SAMPLE_RATE;
      const pcm = resamplePcm16(audioBytes, rate);
      const secs = pcm.byteLength / 2 / SAMPLE_RATE;
      if (secs < MIN_CLIP_SECS || isClipSilent(pcm)) {
        return res.json({ ok: true, text: '', skipped: 'silent' });
      }
      const trimmed = trimSilence(pcm, SAMPLE_RATE);
      const encoded = await encodeClip(trimmed, SAMPLE_RATE);
      audioBytes = encoded.audio;
      mime = encoded.mime;
    }

    if (!myraaConfigStore.hasAppConfig()) {
      syncJarvisToMyraaConfig(
        myraaConfigStore,
        { nickname: 'boss', language: 'Hinglish' },
        { fallbackGeminiKey: process.env.GEMINI_API_KEY || '', host: myraaHost }
      );
    }
    const settings = myraaConfigStore.loadSettings();
    const activeKey = (settings.keys.gemini || process.env.GEMINI_API_KEY || '').trim();
    if (!settings.isCloud && !activeKey) {
      return res.status(503).json({
        ok: false,
        code: 'gemini_key_missing',
        error: 'Gemini API key is missing on the server for audio transcription.',
      });
    }

    const transcriber = settings.isCloud
      ? new CloudClipTranscriber({
          url: settings.cloud.url,
          token: settings.cloud.token,
          timeoutSecs: settings.ears.clipTimeoutSecs,
        })
      : new DirectClipTranscriber({
          apiKey: activeKey,
          model: settings.ears.clipModel,
          languages: settings.ears.clipLanguages,
          timeoutSecs: settings.ears.clipTimeoutSecs,
        });

    try {
      const text = await transcriber.transcribe(audioBytes, mime, vocabulary);
      return res.json({ ok: true, text });
    } finally {
      await transcriber.close();
    }
  } catch (err: any) {
    if (err instanceof ConfigError) {
      return res.status(err.code === 'no_config' ? 404 : 400).json({ ok: false, code: err.code, error: err.message });
    }
    if (err instanceof ClipError) {
      return res.status(err.permanent ? 403 : 502).json({
        ok: false,
        code: err.code,
        permanent: err.permanent,
        error: err.detail || err.message,
      });
    }
    return res.status(500).json({ ok: false, error: err?.message || 'Clip transcribe error' });
  }
});

app.post('/api/myraa/beta/end', async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'ended by client';
  await myraaVoiceSessions.endAllSessions(reason);
  res.json({ ok: true });
});

// 6b. Gemini Relay Bridge (mapped from Stonic gemini_relay.py: Anthropic Messages -> Gemini REST)
export const myraaGeminiRelay = new MyraaGeminiRelay();
myraaGeminiRelay.setPort(PORT);

app.post(`${RELAY_PATH}/v1/messages`, async (req, res) => {
  const route = myraaGeminiRelay.routeFor(req.headers);
  if (!route) {
    return res
      .status(401)
      .json(new RelayError(401, 'authentication_error', 'Unknown relay ticket.').body());
  }
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res
      .status(400)
      .json(new RelayError(400, 'invalid_request_error', 'Body must be an object.').body());
  }

  try {
    const result = await myraaGeminiRelay.handleMessages(route, body, {
      geminiUrlOverride: process.env.STONIC_VOICE_GEMINI_URL,
    });
    if (result.kind === 'error') {
      if (result.error.retryAfter) {
        res.setHeader('retry-after', String(Math.trunc(result.error.retryAfter)));
      }
      return res.status(result.error.status).json(result.error.body());
    }
    if (result.kind === 'stream') {
      res.setHeader('content-type', 'text/event-stream');
      res.setHeader('cache-control', 'no-cache');
      res.setHeader('connection', 'keep-alive');
      for await (const chunk of result.stream) {
        res.write(chunk);
      }
      return res.end();
    }
    return res.json(result.data);
  } catch (err: any) {
    const name = err instanceof Error ? err.name : 'Error';
    if (!res.headersSent) {
      return res
        .status(500)
        .json(new RelayError(500, 'api_error', `Gemini relay failed (${name}).`).body());
    }
    res.end();
  }
});

app.post(`${RELAY_PATH}/v1/messages/count_tokens`, (req, res) => {
  const route = myraaGeminiRelay.routeFor(req.headers);
  if (!route) {
    return res
      .status(401)
      .json(new RelayError(401, 'authentication_error', 'Unknown relay ticket.').body());
  }
  const body =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  return res.json({ input_tokens: estimateTokens(body) });
});

app.delete('/api/myraa/config', (_req, res) => {
  myraaConfigStore.clearAppConfig();
  res.json({ ok: true });
});

app.get('/api/myraa/config/public', (_req, res) => {
  try {
    const settings = myraaConfigStore.loadSettings();
    res.json({ ok: true, config: settings.publicSnapshot() });
  } catch (err: any) {
    if (err instanceof ConfigError) {
      return res.status(err.code === 'no_config' ? 404 : 400).json({
        ok: false,
        code: err.code,
        error: err.message,
      });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Config lookup error' });
  }
});

async function handleProviderModelsCheck(req: express.Request, res: express.Response) {
  try {
    const provider = typeof req.body?.provider === 'string' ? req.body.provider.trim().toLowerCase() : '';
    let key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';

    if (!key) {
      try {
        const settings = myraaConfigStore.loadSettings();
        key = settings.keys.forBrain(provider);
      } catch (err) {
        if (!(err instanceof ConfigError)) throw err;
      }
    }

    if (!key && provider === 'gemini') {
      key = process.env.GEMINI_API_KEY || '';
    }

    const result = await listModels(provider, key);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ ok: false, code: 'provider_check_failed', message: err?.message || 'Provider check failed' });
  }
}

app.post('/api/myraa/providers/models', handleProviderModelsCheck);
app.post('/api/myraa/providers/check', handleProviderModelsCheck);

app.get('/api/myraa/schedules', (_req, res) => {
  const cwd = process.cwd();
  const tasks = readSchedules(cwd);
  res.json({
    ok: true,
    tasks,
    dueSoon: dueWithin(cwd, HOLD_SECS),
  });
});

app.post('/api/myraa/schedules', (req, res) => {
  try {
    const cwd = process.cwd();
    const prompt = String(req.body?.prompt || '').trim();
    const cron = String(req.body?.cron || '0 9 * * *').trim();
    const recurring = Boolean(req.body?.recurring ?? true);
    if (!prompt) {
      return res.status(400).json({ ok: false, error: 'prompt is required' });
    }
    const targetPath = scheduleFilePath(cwd);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    let existingTasks: any[] = [];
    try {
      const raw = fs.readFileSync(targetPath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.tasks)) existingTasks = parsed.tasks;
    } catch {
      existingTasks = [];
    }
    const newTask = {
      id: `sched-${Date.now().toString(36)}`,
      cron,
      prompt,
      recurring,
      createdAt: Date.now(),
    };
    existingTasks.push(newTask);
    fs.writeFileSync(targetPath, JSON.stringify({ tasks: existingTasks }, null, 2), 'utf-8');
    const tasks = readSchedules(cwd);
    res.json({ ok: true, task: newTask, tasks, dueSoon: dueWithin(cwd, HOLD_SECS) });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || 'Unable to create schedule' });
  }
});

app.delete('/api/myraa/schedules/:id', (req, res) => {
  try {
    const cwd = process.cwd();
    const targetPath = scheduleFilePath(cwd);
    let existingTasks: any[] = [];
    try {
      const raw = fs.readFileSync(targetPath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.tasks)) existingTasks = parsed.tasks;
    } catch {
      existingTasks = [];
    }
    const nextTasks = existingTasks.filter((t) => String(t?.id || '') !== req.params.id);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, JSON.stringify({ tasks: nextTasks }, null, 2), 'utf-8');
    const tasks = readSchedules(cwd);
    res.json({ ok: true, tasks, dueSoon: dueWithin(cwd, HOLD_SECS) });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || 'Unable to delete schedule' });
  }
});

// Note: myraaHost & myraaWorkEvents are initialized above myraaVoiceSessions for shared event streaming.

function createWorkModelTransport(settings: MyraaWorkSettings): MyraaModelTransport {
  return {
    async connect(agentConfig: MyraaAgentConfig): Promise<MyraaModelClient> {
      const queue: MyraaTransportMessage[] = [];
      let waiter: ((r: IteratorResult<MyraaTransportMessage>) => void) | null = null;
      let closed = false;
      let activeAbort: AbortController | null = null;
      const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];

      const push = (msg: MyraaTransportMessage) => {
        if (closed) return;
        if (waiter) {
          const resolve = waiter;
          waiter = null;
          resolve({ value: msg, done: false });
        } else {
          queue.push(msg);
        }
      };

      const closeStream = () => {
        if (closed) return;
        closed = true;
        if (waiter) {
          const resolve = waiter;
          waiter = null;
          resolve({ value: undefined as any, done: true });
        }
      };

      return {
        receiveMessages() {
          return {
            [Symbol.asyncIterator]() {
              return {
                next(): Promise<IteratorResult<MyraaTransportMessage>> {
                  if (queue.length > 0) {
                    return Promise.resolve({ value: queue.shift()!, done: false });
                  }
                  if (closed) {
                    return Promise.resolve({ value: undefined as any, done: true });
                  }
                  return new Promise((resolve) => {
                    waiter = resolve;
                  });
                },
              };
            },
          };
        },

        async query(text: string): Promise<void> {
          if (closed) return;
          const controller = new AbortController();
          activeAbort = controller;
          history.push({ role: 'user', content: text });

          const provider = settings.isCloud ? 'cloud' : (settings.provider || 'gemini');
          const model = (settings.isCloud ? settings.cloudBrainModel : settings.model) || agentConfig.model;
          const maxTokens = 4096;

          try {
            push({ kind: 'stream', event: { type: 'message_start', message: { usage: { input_tokens: 0 } } } });
            let replyText = '';

            if (provider === 'gemini') {
              const apiKey = settings.apiKey || process.env.GEMINI_API_KEY || '';
              let memoryVault = '';
              try {
                memoryVault = fs.readFileSync(path.join(syncSoulMemoryWorkspace(), 'MEMORY.md'), 'utf-8').trim();
              } catch {
                memoryVault = '';
              }
              const workSystemInstruction = [
                agentConfig.systemPrompt,
                memoryVault ? `## Synced Personal Memory Vault & Active Reminders\n${memoryVault}` : '',
              ]
                .filter(Boolean)
                .join('\n\n');

              let lastModelErr: any = null;
              if (apiKey) {
                const client =
                  apiKey === process.env.GEMINI_API_KEY
                    ? ai
                    : new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
                const contents = history.map((turn) => ({
                  role: turn.role === 'assistant' ? 'model' : 'user',
                  parts: [{ text: turn.content }],
                }));
                const primaryModel = filterGeminiModel(
                  model && model !== 'gemini-3.8-flash' ? model : '',
                  'gemini-4-hydrogen'
                );
                const candidateModels =
                  primaryModel === 'gemini-3.1-flash-lite'
                    ? ['gemini-3.1-flash-lite']
                    : [primaryModel, 'gemini-3.1-flash-lite'];
                for (const candidateModel of candidateModels) {
                  try {
                    const stream = await client.models.generateContentStream({
                      model: candidateModel,
                      contents,
                      config: {
                        systemInstruction: workSystemInstruction,
                        maxOutputTokens: maxTokens,
                        thinkingConfig: {
                          thinkingLevel: resolveGeminiThinkingLevel(candidateModel, 'low'),
                        },
                        abortSignal: controller.signal,
                      },
                    });
                    for await (const chunk of stream) {
                      const delta = chunk?.text || '';
                      if (delta) {
                        replyText += delta;
                        push({
                          kind: 'stream',
                          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: delta } },
                        });
                      }
                    }
                    lastModelErr = null;
                    break;
                  } catch (err: any) {
                    lastModelErr = err;
                    if (replyText || controller.signal.aborted) break;
                  }
                }
              } else {
                lastModelErr = new Error('Gemini API key is missing.');
              }

              if (lastModelErr && !replyText && !controller.signal.aborted) {
                const fbOrder = getProviderFallbackOrder('groq').filter(
                  (p): p is 'groq' | 'openrouter' => p === 'groq' || p === 'openrouter'
                );
                for (const fb of fbOrder) {
                  const fbKey =
                    fb === 'groq'
                      ? settings.groqKey || process.env.GROQ_API_KEY || ''
                      : settings.openrouterKey || process.env.OPENROUTER_API_KEY || '';
                  if (!fbKey) continue;
                  const fbCfg = activeProviderIntelligence.providers[fb];
                  try {
                    const fbEndpoint = `${fbCfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
                    const fbHeaders: Record<string, string> = {
                      'content-type': 'application/json',
                      authorization: `Bearer ${fbKey}`,
                    };
                    if (fb === 'openrouter') {
                      fbHeaders['HTTP-Referer'] = 'https://aistudio.google.com';
                      fbHeaders['X-Title'] = 'J.A.R.V.I.S 2.0';
                    }
                    const fbResp = await fetch(fbEndpoint, {
                      method: 'POST',
                      headers: fbHeaders,
                      body: JSON.stringify({
                        model: fbCfg.model || DEFAULT_PROVIDER_MODELS[fb],
                        max_tokens: maxTokens,
                        messages: [
                          { role: 'system', content: workSystemInstruction },
                          ...history.map((t) => ({ role: t.role, content: t.content })),
                        ],
                      }),
                      signal: controller.signal,
                    });
                    const fbData: any = await fbResp.json().catch(() => ({}));
                    if (fbResp.ok) {
                      const fbText = String(fbData?.choices?.[0]?.message?.content || '');
                      if (fbText) {
                        replyText = fbText;
                        push({
                          kind: 'stream',
                          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: fbText } },
                        });
                        lastModelErr = null;
                        break;
                      }
                    } else {
                      lastModelErr = new Error(scrubServerSecrets(fbData?.error?.message || `HTTP ${fbResp.status}`));
                    }
                  } catch (fbErr: any) {
                    lastModelErr = fbErr;
                  }
                }
              }

              if (lastModelErr) {
                throw lastModelErr;
              }
            } else if (provider === 'anthropic' || provider === 'cloud') {
              const isCloud = provider === 'cloud';
              const endpoint = isCloud
                ? `${String(settings.cloudUrl || '').replace(/\/+$/, '')}/v1/messages`
                : 'https://api.anthropic.com/v1/messages';
              const headers: Record<string, string> = {
                'content-type': 'application/json',
              };
              if (isCloud) {
                if (!/^https?:\/\//i.test(endpoint) || !settings.cloudToken) {
                  push({
                    kind: 'assistant',
                    error: 'authentication_failed',
                    content: [{ type: 'text', text: 'Cloud gateway URL or token is missing.' }],
                  });
                  push({ kind: 'stream', event: { type: 'message_stop' } });
                  push({
                    kind: 'result',
                    subtype: 'error_during_execution',
                    is_error: true,
                    errors: ['Cloud gateway URL or token is missing.'],
                    num_turns: 1,
                  });
                  return;
                }
                headers.authorization = `Bearer ${settings.cloudToken}`;
              } else {
                if (!settings.apiKey) {
                  push({
                    kind: 'assistant',
                    error: 'authentication_failed',
                    content: [{ type: 'text', text: 'Anthropic API key is missing.' }],
                  });
                  push({ kind: 'stream', event: { type: 'message_stop' } });
                  push({
                    kind: 'result',
                    subtype: 'error_during_execution',
                    is_error: true,
                    errors: ['Anthropic API key is missing.'],
                    num_turns: 1,
                  });
                  return;
                }
                headers['x-api-key'] = settings.apiKey;
                headers['anthropic-version'] = '2023-06-01';
              }

              const resp = await fetch(endpoint, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                  model,
                  max_tokens: maxTokens,
                  system: agentConfig.systemPrompt,
                  messages: history.map((t) => ({ role: t.role, content: t.content })),
                }),
                signal: controller.signal,
              });
              const data: any = await resp.json().catch(() => ({}));
              if (!resp.ok) {
                const errMsg = data?.error?.message || `HTTP ${resp.status}`;
                push({
                  kind: 'assistant',
                  error: resp.status === 401 ? 'authentication_failed' : resp.status === 429 ? 'rate_limit' : 'server_error',
                  content: [{ type: 'text', text: errMsg }],
                });
                push({ kind: 'stream', event: { type: 'message_stop' } });
                push({
                  kind: 'result',
                  subtype: 'error_during_execution',
                  is_error: true,
                  api_error_status: resp.status,
                  errors: [errMsg],
                  num_turns: 1,
                });
                return;
              }
              replyText = Array.isArray(data?.content)
                ? data.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('')
                : '';
              if (replyText) {
                push({
                  kind: 'stream',
                  event: { type: 'content_block_delta', delta: { type: 'text_delta', text: replyText } },
                });
              }
            } else {
              const normalizedOpenAiProvider: 'groq' | 'openrouter' =
                provider === 'groq' ? 'groq' : 'openrouter';
              const resolvedKey =
                normalizedOpenAiProvider === 'groq'
                  ? settings.apiKey || settings.groqKey || process.env.GROQ_API_KEY || ''
                  : settings.apiKey || settings.openrouterKey || process.env.OPENROUTER_API_KEY || '';
              if (!resolvedKey) {
                push({
                  kind: 'assistant',
                  error: 'authentication_failed',
                  content: [{ type: 'text', text: `${provider} API key is missing.` }],
                });
                push({ kind: 'stream', event: { type: 'message_stop' } });
                push({
                  kind: 'result',
                  subtype: 'error_during_execution',
                  is_error: true,
                  errors: [`${provider} API key is missing.`],
                  num_turns: 1,
                });
                return;
              }
              const targetBase = activeProviderIntelligence.providers[normalizedOpenAiProvider].baseUrl;
              const resp = await fetch(`${targetBase.replace(/\/+$/, '')}/chat/completions`, {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  authorization: `Bearer ${resolvedKey}`,
                },
                body: JSON.stringify({
                  model,
                  max_tokens: maxTokens,
                  messages: [
                    { role: 'system', content: agentConfig.systemPrompt },
                    ...history.map((t) => ({ role: t.role, content: t.content })),
                  ],
                }),
                signal: controller.signal,
              });
              const data: any = await resp.json().catch(() => ({}));
              if (!resp.ok) {
                const errMsg = data?.error?.message || `HTTP ${resp.status}`;
                push({
                  kind: 'assistant',
                  error: resp.status === 401 ? 'authentication_failed' : resp.status === 429 ? 'rate_limit' : 'server_error',
                  content: [{ type: 'text', text: errMsg }],
                });
                push({ kind: 'stream', event: { type: 'message_stop' } });
                push({
                  kind: 'result',
                  subtype: 'error_during_execution',
                  is_error: true,
                  api_error_status: resp.status,
                  errors: [errMsg],
                  num_turns: 1,
                });
                return;
              }
              replyText = String(data?.choices?.[0]?.message?.content || '');
              if (replyText) {
                push({
                  kind: 'stream',
                  event: { type: 'content_block_delta', delta: { type: 'text_delta', text: replyText } },
                });
              }
            }

            if (replyText) {
              history.push({ role: 'assistant', content: replyText });
            }
            push({ kind: 'stream', event: { type: 'message_stop' } });
            push({
              kind: 'result',
              subtype: 'success',
              num_turns: 1,
              total_cost_usd: 0,
            });
          } catch (err: any) {
            if (controller.signal.aborted || err?.name === 'AbortError') {
              push({ kind: 'stream', event: { type: 'message_stop' } });
              push({
                kind: 'result',
                subtype: 'error_during_execution',
                terminal_reason: 'aborted_by_user',
                is_error: false,
                num_turns: 0,
              });
              return;
            }
            const msg = scrubServerSecrets(String(err?.message || err || 'Work query failed'));
            push({ kind: 'stream', event: { type: 'message_stop' } });
            push({
              kind: 'result',
              subtype: 'error_during_execution',
              is_error: true,
              errors: [msg],
              num_turns: 1,
            });
          } finally {
            if (activeAbort === controller) {
              activeAbort = null;
            }
          }
        },

        async interrupt(): Promise<void> {
          if (activeAbort) {
            activeAbort.abort();
          }
        },

        async disconnect(): Promise<void> {
          if (activeAbort) {
            activeAbort.abort();
          }
          closeStream();
        },
      };
    },
  };
}

export const myraaWorkManager = new MyraaWorkManager({
  configStore: myraaConfigStore,
  host: myraaHost,
  agentWorkspace: () => process.cwd(),
  transportFactory: (settings) => createWorkModelTransport(settings),
  validateSettings: (settings) => {
    if (settings.isCloud) {
      return settings.cloudUrl && settings.cloudToken ? null : 'cloud_signin';
    }
    const provider = (settings.provider || 'gemini').toLowerCase();
    if (provider === 'gemini') {
      const activeKey =
        settings.apiKey ||
        process.env.GEMINI_API_KEY ||
        (myraaConfigStore.hasAppConfig() ? myraaConfigStore.loadSettings().keys.gemini : '');
      return activeKey ? null : 'gemini_key_missing';
    }
    if (provider === 'anthropic') {
      return settings.apiKey ? null : 'anthropic_key_missing';
    }
    if (provider === 'groq') {
      return settings.apiKey || settings.groqKey || process.env.GROQ_API_KEY ? null : 'groq_key_missing';
    }
    if (provider === 'openrouter') {
      return settings.apiKey || settings.openrouterKey || process.env.OPENROUTER_API_KEY ? null : 'openrouter_key_missing';
    }
    return null;
  },
});

app.post('/api/myraa/work/task', async (req, res) => {
  try {
    const rawBody = req.body;
    let effectiveBody = rawBody;
    if (
      rawBody &&
      typeof rawBody === 'object' &&
      !Array.isArray(rawBody) &&
      !('config' in rawBody) &&
      myraaConfigStore.hasAppConfig()
    ) {
      const active = myraaConfigStore.loadSettings();
      syncSoulMemoryWorkspace();
      const canUseDirectWorkBrain =
        active.isCloud ||
        active.brain.provider === 'gemini' ||
        active.brain.provider === 'anthropic' ||
        (active.brain.provider === 'openrouter' && active.brain.model.toLowerCase().includes('claude'));
      const effectiveBrain = canUseDirectWorkBrain
        ? active.brain
        : {
            provider: 'gemini' as const,
            model: 'gemini-4-hydrogen',
            thinking: active.brain.thinking,
          };
      effectiveBody = {
        ...rawBody,
        config: {
          mode: active.mode,
          voice: active.voiceEngine,
          brain: effectiveBrain,
          keys: {
            gemini: active.keys.gemini || process.env.GEMINI_API_KEY || '',
            gemini_backup: active.keys.gemini_backup,
            anthropic: active.keys.anthropic,
            groq: active.keys.groq || process.env.GROQ_API_KEY || '',
            openrouter: active.keys.openrouter || process.env.OPENROUTER_API_KEY || '',
          },
          ...(active.isCloud ? { cloud: active.cloud } : {}),
          screen: { aim: active.screenAim },
          agent: { user_name: active.agent.userName },
        },
      };
    }
    const result = await myraaWorkManager.submit(effectiveBody);
    if (result && !result.ok && result.code) {
      return res.json({
        ...result,
        error: friendlyConfigCodeMessage(result.code),
      });
    }
    res.json(result);
  } catch (err: any) {
    if (err instanceof WorkConfigError) {
      return res.status(err.code === 'bad_request' ? 400 : 422).json({
        ok: false,
        code: err.code,
        error: err.message,
      });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Work desk error' });
  }
});

app.post('/api/myraa/work/stop', async (req, res) => {
  try {
    const stopped = await myraaWorkManager.stop(req.body?.desk);
    res.json({ ok: true, stopped });
  } catch (err: any) {
    if (err instanceof WorkConfigError) {
      return res.status(400).json({ ok: false, code: err.code, error: err.message });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Work stop error' });
  }
});

app.post('/api/myraa/work/close', async (req, res) => {
  try {
    const closed = await myraaWorkManager.close(req.body?.desk);
    res.json({ ok: true, closed });
  } catch (err: any) {
    if (err instanceof WorkConfigError) {
      return res.status(400).json({ ok: false, code: err.code, error: err.message });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Work close error' });
  }
});

app.get('/api/myraa/work/status', (req, res) => {
  try {
    if (req.query.desk === undefined) {
      return res.json({ ok: true, desks: myraaWorkManager.listStatuses() });
    }
    res.json(myraaWorkManager.status(req.query.desk));
  } catch (err: any) {
    if (err instanceof WorkConfigError) {
      return res.status(400).json({ ok: false, code: err.code, error: err.message });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Work status error' });
  }
});

app.get('/api/myraa/work/events', (req, res) => {
  try {
    const desk = req.query.desk !== undefined ? validateDeskId(req.query.desk) : null;
    const events = myraaHost
      .events()
      .filter((record) => record.event === 'work' || record.event === 'run')
      .filter((record) => !desk || record.event !== 'work' || record.data.desk === desk);
    res.json({ ok: true, events });
  } catch (err: any) {
    if (err instanceof WorkConfigError) {
      return res.status(400).json({ ok: false, code: err.code, error: err.message });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Work events error' });
  }
});

const SOUL_GEMINI_TOOLS: Tool[] = [
  {
    functionDeclarations: [
      {
        name: 'Read',
        description: 'Read a Markdown note inside the memory folder.',
        parameters: {
          type: Type.OBJECT,
          properties: { file_path: { type: Type.STRING, description: 'Path inside memory folder' } },
          required: ['file_path'],
        },
      },
      {
        name: 'Glob',
        description: 'List notes inside the memory folder matching a glob pattern.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            pattern: { type: Type.STRING, description: 'Glob pattern such as **/*.md' },
            path: { type: Type.STRING, description: 'Optional subfolder inside memory folder' },
          },
          required: ['pattern'],
        },
      },
      {
        name: 'Grep',
        description: 'Search text across notes inside the memory folder.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            pattern: { type: Type.STRING, description: 'Text or regex pattern to search' },
            path: { type: Type.STRING, description: 'Optional subfolder inside memory folder' },
          },
          required: ['pattern'],
        },
      },
      {
        name: 'Write',
        description: 'Create or append/update a .md note inside the memory folder without erasing existing content.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            file_path: { type: Type.STRING, description: 'Target .md path inside memory folder' },
            content: { type: Type.STRING, description: 'Full markdown note content' },
          },
          required: ['file_path', 'content'],
        },
      },
      {
        name: 'Edit',
        description: 'Update part of an existing .md note inside the memory folder.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            file_path: { type: Type.STRING, description: 'Target .md path inside memory folder' },
            old_string: { type: Type.STRING, description: 'Exact text to replace' },
            new_string: { type: Type.STRING, description: 'Replacement text' },
            replace_all: { type: Type.BOOLEAN, description: 'Replace all matches' },
          },
          required: ['file_path', 'old_string', 'new_string'],
        },
      },
    ],
  },
];

async function runSoulFallbackOpenAi(
  ctx: SoulRunExecutionContext
): Promise<SoulRunResult | null> {
  const fbOrder = getProviderFallbackOrder('groq', ctx.settings).filter(
    (p): p is 'groq' | 'openrouter' => p === 'groq' || p === 'openrouter'
  );
  if (fbOrder.length === 0) return null;

  let vaultSnapshot = '';
  try {
    const verdict = ctx.decideTool('Read', { file_path: 'MEMORY.md' });
    if (verdict.allowed) {
      vaultSnapshot = executeSoulMemoryTool('Read', { file_path: 'MEMORY.md' }, ctx.run.memoryDir);
    }
  } catch {
    vaultSnapshot = '';
  }

  for (const fb of fbOrder) {
    const fbKey = resolveEffectiveProviderKey(fb, ctx.settings);
    if (!fbKey) continue;
    const fbCfg = activeProviderIntelligence.providers[fb];
    try {
      const text = await callOpenAiCompatibleTextOnly({
        provider: fb,
        apiKey: fbKey,
        baseUrl: fbCfg.baseUrl,
        model: fbCfg.model || DEFAULT_PROVIDER_MODELS[fb],
        system: ctx.system,
        userText: vaultSnapshot
          ? `${ctx.prompt}\n\n## MEMORY.md Contents\n${vaultSnapshot}`
          : ctx.prompt,
        maxTokens: ctx.limits.maxOutputTokens,
        signal: ctx.run.abortController.signal,
      });
      if (text && text.trim()) {
        return { status: 'done', text: text.trim(), turns: 1 };
      }
    } catch {
      // try next fallback provider
    }
  }
  return null;
}

async function runGeminiSoulExecutor(ctx: SoulRunExecutionContext): Promise<SoulRunResult> {
  const apiKey = ctx.settings.keys.gemini || process.env.GEMINI_API_KEY || '';
  if (!apiKey) {
    const fbResult = await runSoulFallbackOpenAi(ctx);
    if (fbResult) return fbResult;
    return { status: 'failed', error: 'auth', detail: 'Gemini API key is missing.' };
  }
  const client =
    apiKey === process.env.GEMINI_API_KEY
      ? ai
      : new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });

  const initialParts: any[] = [{ text: ctx.prompt }];
  for (const img of ctx.images) {
    initialParts.push({
      inlineData: {
        mimeType: img.source.media_type,
        data: img.source.data,
      },
    });
  }

  const contents: any[] = [{ role: 'user', parts: initialParts }];
  let turns = 0;
  let lastUsage: { input_tokens: number; output_tokens: number } | undefined;

  const primaryModel = filterGeminiModel(
    ctx.settings.brain.model,
    ctx.run.mode === 'moment' ? 'gemini-3.1-flash-lite' : 'gemini-4-hydrogen'
  );
  const candidateModels =
    ctx.run.mode === 'moment'
      ? Array.from(new Set(['gemini-3.1-flash-lite', primaryModel, 'gemini-4-hydrogen']))
      : Array.from(new Set([primaryModel, 'gemini-3.1-flash-lite']));

  const generateWithFallback = async (includeTools: boolean) => {
    let lastErr: any = null;
    for (const modelName of candidateModels) {
      if (ctx.run.abortController.signal.aborted || ctx.run.stopped) {
        throw new DOMException('Aborted', 'AbortError');
      }
      try {
        return await client.models.generateContent({
          model: modelName,
          contents,
          config: {
            systemInstruction: ctx.system,
            maxOutputTokens: ctx.limits.maxOutputTokens,
            thinkingConfig: {
              thinkingLevel: resolveGeminiThinkingLevel(modelName, ctx.run.mode === 'sleep' ? 'medium' : 'low'),
            },
            ...(includeTools ? { tools: SOUL_GEMINI_TOOLS } : {}),
            abortSignal: ctx.run.abortController.signal,
          },
        });
      } catch (err: any) {
        lastErr = err;
        if (ctx.run.abortController.signal.aborted || ctx.run.stopped) throw err;
        const msg = String(err?.message || err || '');
        if (/api key|authentication|401|403/i.test(msg)) throw err;
      }
    }
    throw lastErr || new Error('Gemini soul reflection failed');
  };

  while (turns < ctx.limits.maxTurns) {
    if (ctx.run.abortController.signal.aborted || ctx.run.stopped) {
      return { status: 'stopped', turns };
    }
    turns += 1;

    let response: any;
    try {
      response = await generateWithFallback(true);
    } catch (err: any) {
      if (ctx.run.abortController.signal.aborted || ctx.run.stopped || err?.name === 'AbortError') {
        return { status: 'stopped', turns };
      }
      if (turns === 1) {
        const fbResult = await runSoulFallbackOpenAi(ctx);
        if (fbResult) return fbResult;
      }
      const msg = scrubServerSecrets(String(err?.message || err || 'Soul executor failed'));
      return { status: 'failed', error: classifySoulError(msg), detail: msg, turns };
    }

    const usageMeta = response.usageMetadata;
    if (usageMeta) {
      lastUsage = {
        input_tokens: usageMeta.promptTokenCount ?? 0,
        output_tokens: usageMeta.candidatesTokenCount ?? 0,
      };
    }

    const candidateContent = response.candidates?.[0]?.content;
    if (candidateContent) {
      contents.push(candidateContent);
    }

    const calls = response.functionCalls;
    if (calls && calls.length > 0) {
      const responseParts: any[] = [];
      for (const call of calls) {
        const name = call.name || '';
        const args = (call.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>;
        const verdict = ctx.decideTool(name, args);
        const output = verdict.allowed
          ? executeSoulMemoryTool(name, args, ctx.run.memoryDir)
          : `Blocked: ${verdict.reason}`;
        responseParts.push({
          functionResponse: {
            name,
            response: verdict.allowed ? { result: output } : { error: output },
          },
        });
      }
      contents.push({ role: 'user', parts: responseParts });
      continue;
    }

    return {
      status: 'done',
      text: response.text || '',
      turns,
      usage: lastUsage,
    };
  }

  // Final tool-free wrap-up turn if tool loop consumed maxTurns cleanly
  try {
    turns += 1;
    const finalResp = await generateWithFallback(false);
    return {
      status: 'done',
      text: finalResp.text || '',
      turns,
      usage: lastUsage,
    };
  } catch (err: any) {
    if (ctx.run.abortController.signal.aborted || ctx.run.stopped || err?.name === 'AbortError') {
      return { status: 'stopped', turns };
    }
    return {
      status: 'failed',
      error: 'max_turns',
      detail: `Reached maxTurns (${ctx.limits.maxTurns})`,
      turns,
    };
  }
}

async function runOpenRouterOrAnthropicSoul(ctx: SoulRunExecutionContext): Promise<SoulRunResult> {
  const provider = ctx.settings.brain.provider;
  if (provider === 'anthropic') {
    const apiKey = ctx.settings.keys.anthropic;
    if (!apiKey) return { status: 'failed', error: 'auth', detail: 'Anthropic key is missing.' };
    const content: any[] = [
      ...ctx.images,
      { type: 'text', text: ctx.prompt },
    ];
    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: ctx.settings.brain.model,
        max_tokens: ctx.limits.maxOutputTokens,
        system: ctx.system,
        messages: [{ role: 'user', content }],
      }),
      signal: ctx.run.abortController.signal,
    });
    const data: any = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const msg = data?.error?.message || `HTTP ${resp.status}`;
      return { status: 'failed', error: classifySoulError(msg, String(resp.status)), detail: msg };
    }
    const text = Array.isArray(data?.content)
      ? data.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('')
      : '';
    return {
      status: 'done',
      text,
      turns: 1,
      usage: data?.usage,
    };
  }

  const isGroq = provider === 'groq';
  const openAiKey = isGroq
    ? ctx.settings.keys.groq || process.env.GROQ_API_KEY || ''
    : ctx.settings.keys.openrouter || process.env.OPENROUTER_API_KEY || '';
  if (!openAiKey) {
    return {
      status: 'failed',
      error: 'auth',
      detail: `${isGroq ? 'Groq' : 'OpenRouter'} key is missing.`,
    };
  }
  const userContent: any[] = isGroq
    ? [{ type: 'text', text: ctx.prompt }]
    : [
        { type: 'text', text: ctx.prompt },
        ...ctx.images.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.source.media_type};base64,${img.source.data}` },
        })),
      ];
  const endpoint = `${activeProviderIntelligence.providers[isGroq ? 'groq' : 'openrouter'].baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${openAiKey}`,
    },
    body: JSON.stringify({
      model: ctx.settings.brain.model,
      max_tokens: ctx.limits.maxOutputTokens,
      messages: [
        { role: 'system', content: ctx.system },
        { role: 'user', content: isGroq ? ctx.prompt : userContent },
      ],
    }),
    signal: ctx.run.abortController.signal,
  });
  const data: any = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const msg = scrubServerSecrets(data?.error?.message || `HTTP ${resp.status}`);
    return { status: 'failed', error: classifySoulError(msg, String(resp.status)), detail: msg };
  }
  const text = data?.choices?.[0]?.message?.content || '';
  return { status: 'done', text: typeof text === 'string' ? text : '', turns: 1 };
}

async function runSoulExecutor(ctx: SoulRunExecutionContext): Promise<SoulRunResult> {
  if (!ctx.settings.isCloud && ctx.settings.brain.provider === 'gemini') {
    return runGeminiSoulExecutor(ctx);
  }
  if (
    !ctx.settings.isCloud &&
    (ctx.settings.brain.provider === 'anthropic' ||
      ctx.settings.brain.provider === 'openrouter' ||
      ctx.settings.brain.provider === 'groq')
  ) {
    return runOpenRouterOrAnthropicSoul(ctx);
  }
  return {
    status: 'failed',
    error: 'unsupported_provider',
    detail: `Unsupported soul provider: ${ctx.settings.brain.provider}`,
  };
}

export const myraaSoulManager = new MyraaSoulManager({
  configStore: myraaConfigStore,
  host: myraaHost,
  executor: runSoulExecutor,
});

app.post('/api/myraa/soul/think', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    let effectivePayload: unknown = body;
    if (!('run' in body) || !('system' in body) || !('config' in body) || (!('memoryDir' in body) && !('memory_dir' in body))) {
      const memoryDir = syncSoulMemoryWorkspace();
      const active = myraaConfigStore.hasAppConfig() ? myraaConfigStore.loadSettings() : null;
      const geminiKey = active?.keys.gemini || process.env.GEMINI_API_KEY || '';
      const mode: 'moment' | 'sleep' = body.mode === 'sleep' ? 'sleep' : 'moment';
      effectivePayload = buildJarvisSoulPayload({
        runId: typeof body.run === 'string' ? body.run : undefined,
        mode,
        prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
        memoryDir,
        model:
          mode === 'moment'
            ? filterGeminiModel(
                active?.brain.model && active.brain.model !== 'gemini-4-hydrogen' ? active.brain.model : '',
                'gemini-3.1-flash-lite'
              )
            : filterGeminiModel(active?.brain.model, 'gemini-4-hydrogen'),
        fallbackGeminiKey: geminiKey,
      });
    }
    const result = await myraaSoulManager.think(effectivePayload);
    res.json(result);
  } catch (err: any) {
    if (err instanceof ConfigError) {
      return res.status(400).json({ ok: false, code: err.code, error: err.message });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Soul think error' });
  }
});

app.post('/api/myraa/soul/stop', async (req, res) => {
  try {
    const stopped = await myraaSoulManager.stop(req.body?.run);
    res.json({ ok: true, stopped });
  } catch (err: any) {
    if (err instanceof ConfigError) {
      return res.status(400).json({ ok: false, code: err.code, error: err.message });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Soul stop error' });
  }
});

app.get('/api/myraa/soul/status', (_req, res) => {
  res.json(myraaSoulManager.status());
});

app.get('/api/myraa/host/events', (_req, res) => {
  res.json({ ok: true, events: myraaHost.events() });
});

function stripHtmlCodeFences(raw: string): string {
  return String(raw || '')
    .replace(/^```(?:html|htm)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
}

async function createVisualDrawerClient(options: VisualClientOptions): Promise<VisualDrawerClient> {
  const provider = options.settings.brain.provider;
  const abortController = new AbortController();
  let promptText = '';

  const runOpenAiVisual = async (
    targetProvider: 'groq' | 'openrouter',
    targetModel: string,
    targetKey: string
  ): Promise<{ text: string; outputTokens: number }> => {
    const baseUrl = activeProviderIntelligence.providers[targetProvider].baseUrl;
    const resp = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${targetKey}`,
        ...(targetProvider === 'openrouter'
          ? { 'HTTP-Referer': 'https://aistudio.google.com', 'X-Title': 'J.A.R.V.I.S 2.0' }
          : {}),
      },
      body: JSON.stringify({
        model: targetModel,
        max_tokens: options.maxOutputTokens,
        messages: [
          { role: 'system', content: options.system },
          { role: 'user', content: promptText },
        ],
      }),
      signal: abortController.signal,
    });
    const data: any = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(scrubServerSecrets(data?.error?.message || `HTTP ${resp.status}`));
    }
    const text = stripHtmlCodeFences(String(data?.choices?.[0]?.message?.content || ''));
    if (!text) {
      throw new Error('Visual fallback model returned empty HTML output.');
    }
    return {
      text,
      outputTokens: Number(data?.usage?.completion_tokens || 0),
    };
  };

  return {
    async query(prompt: string) {
      promptText = prompt;
    },
    async *receiveResponse(): AsyncIterable<VisualStreamEvent> {
      if (provider === 'gemini') {
        const apiKey = options.settings.keys.gemini || process.env.GEMINI_API_KEY || '';
        const client =
          apiKey === process.env.GEMINI_API_KEY ? ai : new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
        const primaryModel = filterGeminiModel(options.model, 'gemini-3.1-flash-lite');
        const candidateModels = Array.from(new Set([primaryModel, 'gemini-3.1-flash-lite', 'gemini-4-hydrogen']));
        let lastErr: any = null;
        let emittedAny = false;
        if (apiKey) {
          for (const modelName of candidateModels) {
            try {
              const stream = await client.models.generateContentStream({
                model: modelName,
                contents: [{ role: 'user', parts: [{ text: promptText }] }],
                config: {
                  systemInstruction: options.system,
                  maxOutputTokens: options.maxOutputTokens,
                  thinkingConfig: {
                    thinkingLevel: resolveGeminiThinkingLevel(modelName, 'low'),
                  },
                  abortSignal: abortController.signal,
                },
              });
              let outputTokens = 0;
              for await (const chunk of stream) {
                const text = chunk?.text || '';
                if (text) {
                  emittedAny = true;
                  yield { type: 'text_delta', text };
                }
                const meta = chunk?.usageMetadata;
                if (typeof meta?.candidatesTokenCount === 'number') {
                  outputTokens = meta.candidatesTokenCount;
                }
              }
              yield { type: 'result', outputTokens };
              return;
            } catch (err: any) {
              lastErr = err;
              if (abortController.signal.aborted || emittedAny) {
                throw err;
              }
            }
          }
        } else {
          lastErr = new Error('Gemini API key is missing.');
        }

        if (!emittedAny && !abortController.signal.aborted) {
          const fbOrder = getProviderFallbackOrder('groq', options.settings).filter(
            (p): p is 'groq' | 'openrouter' => p === 'groq' || p === 'openrouter'
          );
          for (const fb of fbOrder) {
            const fbKey = resolveEffectiveProviderKey(fb, options.settings);
            if (!fbKey) continue;
            const fbModel = activeProviderIntelligence.providers[fb].model || DEFAULT_PROVIDER_MODELS[fb];
            try {
              const fbRes = await runOpenAiVisual(fb, fbModel, fbKey);
              yield { type: 'text_delta', text: fbRes.text };
              yield { type: 'result', outputTokens: fbRes.outputTokens };
              return;
            } catch (fbErr: any) {
              lastErr = fbErr;
            }
          }
        }

        throw lastErr || new Error('Gemini Visual Hub stream failed');
      }

      if (provider === 'anthropic') {
        const apiKey = options.settings.keys.anthropic;
        const resp = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: options.model,
            max_tokens: options.maxOutputTokens,
            system: options.system,
            messages: [{ role: 'user', content: promptText }],
          }),
          signal: abortController.signal,
        });
        const data: any = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          const msg = data?.error?.message || `HTTP ${resp.status}`;
          yield { type: 'assistant', text: msg, error: 'server_error' };
          return;
        }
        const text = Array.isArray(data?.content)
          ? data.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('')
          : '';
        yield {
          type: 'assistant',
          text,
        };
        yield {
          type: 'result',
          outputTokens: Number(data?.usage?.output_tokens || 0),
        };
        return;
      }

      const targetProvider: 'groq' | 'openrouter' = provider === 'groq' ? 'groq' : 'openrouter';
      const targetKey = resolveEffectiveProviderKey(targetProvider, options.settings);
      const fbRes = await runOpenAiVisual(targetProvider, options.model, targetKey);
      yield { type: 'text_delta', text: fbRes.text };
      yield {
        type: 'result',
        outputTokens: fbRes.outputTokens,
      };
    },
    async interrupt() {
      abortController.abort();
    },
    async disconnect() {
      abortController.abort();
    },
  };
}

export const myraaVisualManager = new MyraaVisualManager({
  configStore: myraaConfigStore,
  host: myraaHost,
  clientFactory: createVisualDrawerClient,
});

app.post('/api/myraa/visual/warm', async (req, res) => {
  try {
    const result = await myraaVisualManager.warm(req.body);
    res.json(result);
  } catch (err: any) {
    if (err instanceof ConfigError) {
      return res.status(400).json({ ok: false, code: err.code, error: err.message });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Visual warm error' });
  }
});

app.post('/api/myraa/visual/run', async (req, res) => {
  try {
    const result = await myraaVisualManager.run(req.body);
    res.json(result);
  } catch (err: any) {
    if (err instanceof ConfigError) {
      return res.status(400).json({ ok: false, code: err.code, error: err.message });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Visual run error' });
  }
});

app.post('/api/myraa/visual/stop', async (req, res) => {
  try {
    const stopped = await myraaVisualManager.stop(req.body?.run);
    res.json({ ok: true, stopped });
  } catch (err: any) {
    if (err instanceof ConfigError) {
      return res.status(400).json({ ok: false, code: err.code, error: err.message });
    }
    res.status(500).json({ ok: false, error: err?.message || 'Visual stop error' });
  }
});

app.get('/api/myraa/visual/status', (req, res) => {
  const base = myraaVisualManager.status();
  const runId = typeof req.query.run === 'string' ? req.query.run.trim() : '';
  if (runId) {
    return res.json({
      ...base,
      runState: visualRunOutputs.get(runId) || null,
    });
  }
  res.json(base);
});

// Setup Vite middlewares in development or serve static in production
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`J.A.R.V.I.S 2.0 Assistant server listening on http://0.0.0.0:${PORT}`);
    syncSoulMemoryWorkspace();
    if (!myraaConfigStore.hasAppConfig()) {
      syncJarvisToMyraaConfig(
        myraaConfigStore,
        { nickname: 'boss', language: 'Hinglish' },
        { fallbackGeminiKey: process.env.GEMINI_API_KEY || '', host: myraaHost }
      );
    }
    myraaHost.emit('ready', { port: PORT });
  });

  const shutdown = () => {
    void myraaWorkManager.closeAll().finally(() => {
      server.close(() => process.exit(0));
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

startServer();
