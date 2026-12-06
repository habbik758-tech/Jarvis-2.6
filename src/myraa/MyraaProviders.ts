/**
 * MyraaProviders — Mapped from Stonic `providers.py`
 *
 * Queries each provider's official API to verify an API key and list available
 * chat ("brain") models along with capability checks for Gemini Ears & Voice:
 *   - Supports `anthropic`, `gemini`, `groq`, and `openrouter`.
 *   - Uses `@google/genai` for Gemini and official REST endpoints with bounded
 *     timeouts for Anthropic, Groq, and OpenRouter.
 *   - Returns `{ ok: true, models, ears?, voice? }` or `{ ok: false, code, message }`,
 *     mapping auth, rate-limit, daily-quota, credit, network, and status errors
 *     to stable `MyraaErrors` codes while scrubbing any key from error text.
 */

import { GoogleGenAI } from '@google/genai';
import { defaultStaticLimits, openrouterClaude } from './MyraaConfig';
import { classifyGoogleError } from './MyraaGeminiTts';

export const TIMEOUT_SECS = 15.0;
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export type ProviderName = 'anthropic' | 'gemini' | 'groq' | 'openrouter';

export interface ProviderModelItem {
  id: string;
  label: string;
  note: string;
}

export type ListModelsSuccess = {
  ok: true;
  models: ProviderModelItem[];
  ears?: boolean;
  voice?: boolean;
};

export type ListModelsFailure = {
  ok: false;
  code: string;
  message: string;
};

export type ListModelsResult = ListModelsSuccess | ListModelsFailure;

export const NOTES: Readonly<Record<ProviderName, Readonly<Record<string, string>>>> = {
  anthropic: {
    'claude-haiku-5-5': 'Fastest',
    'claude-sonnet-5-5': 'Balanced',
    'claude-opus-5-5': 'Smartest',
  },
  // Muft Gemini key par Flash-Lite ki din ki hadd ~500 requests, 3.8 Flash ki ~20.
  gemini: {
    'gemini-3.5-flash-lite': 'Recommended for free keys',
    'gemini-3.8-flash': 'Smarter, low free limit',
  },
  groq: {
    'openai/gpt-oss-120b': 'Recommended',
    'llama-3.3-70b-versatile': 'Fast',
  },
  // OpenRouter par sirf Claude models.
  openrouter: {
    'anthropic/claude-haiku-5.5': 'Recommended',
    'anthropic/claude-sonnet-5.5': 'Balanced',
    'anthropic/claude-opus-5.5': 'Smartest',
  },
};

export const GEMINI_BRAIN_RE =
  /^gemini-(\d+(?:\.\d+)?-)?(flash|pro)(-lite)?(-latest|-preview(-[\d-]+)?)?$/;

export const GROQ_NOT_A_BRAIN: readonly string[] = [
  'whisper',
  'tts',
  'guard',
  'playai',
  'orpheus',
  'compound',
  'embed',
  'safeguard',
];

export interface GeminiModelsClientLike {
  models: {
    list: (params?: Record<string, unknown>) => Promise<
      | AsyncIterable<{
          name?: string;
          displayName?: string;
          supportedActions?: string[];
        }>
      | Iterable<{
          name?: string;
          displayName?: string;
          supportedActions?: string[];
        }>
    >;
  };
}

export interface ListModelsOptions {
  fetchImpl?: typeof fetch;
  timeoutSecs?: number;
  geminiClientFactory?: (apiKey: string) => GeminiModelsClientLike;
  earsModel?: string;
  voiceModel?: string;
  baseUrl?: string;
}

export function orderedModels(
  provider: ProviderName,
  models: Array<{ id: string; label: string; note?: string }>
): ProviderModelItem[] {
  const notes = NOTES[provider];
  const withNotes: ProviderModelItem[] = models.map((model) => ({
    id: model.id,
    label: model.label,
    note: notes[model.id] ?? '',
  }));

  const featured: ProviderModelItem[] = [];
  for (const wanted of Object.keys(notes)) {
    for (const model of withNotes) {
      if (model.id === wanted) {
        featured.push(model);
      }
    }
  }
  const rest = withNotes.filter((model) => !(model.id in notes));
  return [...featured, ...rest];
}

function scrubKey(text: string, key?: string): string {
  if (!key) return text;
  return text.split(key).join('<key>');
}

export function refused(
  provider: string,
  suffix: string,
  error: unknown,
  keyToScrub?: string
): ListModelsFailure {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const cleaned = scrubKey(raw, keyToScrub).replace(/\s+/g, ' ').trim().slice(0, 240);
  return {
    ok: false,
    code: suffix === 'network' ? 'network' : `${provider}_${suffix}`,
    message: cleaned,
  };
}

class HttpStatusError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

async function fetchJsonWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const rawBody = await response.text().catch(() => '');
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
    throw new HttpStatusError(response.status, detail || `HTTP ${response.status}`);
  }

  return response.json();
}

export async function anthropicModels(
  key: string,
  options: ListModelsOptions = {}
): Promise<ListModelsResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(100, (options.timeoutSecs ?? TIMEOUT_SECS) * 1000);
  try {
    const page = await fetchJsonWithTimeout(
      fetchFn,
      `${ANTHROPIC_BASE_URL}/models?limit=100`,
      {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      timeoutMs
    );
    const items = Array.isArray(page?.data) ? page.data : [];
    const models = items.map((model: any) => ({
      id: String(model?.id ?? ''),
      label: String(model?.display_name || model?.id || ''),
    }));
    return { ok: true, models: orderedModels('anthropic', models) };
  } catch (error) {
    if (error instanceof HttpStatusError) {
      if (error.status === 401 || error.status === 403) {
        return refused('anthropic', 'key_invalid', error, key);
      }
      if (error.status === 429) {
        return refused('anthropic', 'rate_limit', error, key);
      }
      return refused('anthropic', 'failed', error, key);
    }
    return refused('anthropic', 'network', error, key);
  }
}

export async function geminiModels(
  key: string,
  options: ListModelsOptions = {}
): Promise<ListModelsResult> {
  const timeoutMs = Math.max(100, (options.timeoutSecs ?? TIMEOUT_SECS) * 1000);
  const cleanBaseUrl = String(options.baseUrl || '').trim().replace(/\/+$/, '');
  const useCustomBase = Boolean(
    cleanBaseUrl && cleanBaseUrl !== 'https://generativelanguage.googleapis.com'
  );
  const client: GeminiModelsClientLike = options.geminiClientFactory
    ? options.geminiClientFactory(key)
    : new GoogleGenAI({
        apiKey: key,
        apiVersion: 'v1beta',
        httpOptions: useCustomBase ? { timeout: timeoutMs, baseUrl: cleanBaseUrl } : { timeout: timeoutMs },
      });

  const names = new Map<string, string[]>();
  const labels = new Map<string, string>();

  try {
    const pager = await client.models.list();
    for await (const model of pager) {
      const rawName = String(model?.name || '');
      const name = rawName.startsWith('models/') ? rawName.slice('models/'.length) : rawName;
      if (!name) continue;
      names.set(name, Array.isArray(model?.supportedActions) ? [...model.supportedActions] : []);
      labels.set(name, String(model?.displayName || '').trim() || name);
    }
  } catch (error: any) {
    const kind = classifyGoogleError(error);
    const hasHttpStatus =
      typeof error?.status === 'number' ||
      typeof error?.statusCode === 'number' ||
      typeof error?.status_code === 'number' ||
      typeof error?.code === 'number';
    if (kind === 'auth') {
      return refused('gemini', 'key_invalid', error, key);
    }
    if (kind === 'rate') {
      return refused('gemini', 'rate_limit', error, key);
    }
    if (kind === 'daily') {
      return refused('gemini', 'daily_quota', error, key);
    }
    if (hasHttpStatus || error?.name === 'ApiError') {
      return refused('gemini', 'failed', error, key);
    }
    return refused('gemini', 'network', error, key);
  }

  const sortedNames = Array.from(names.keys()).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const brains: Array<{ id: string; label: string }> = [];
  for (const name of sortedNames) {
    const actions = names.get(name) ?? [];
    if (GEMINI_BRAIN_RE.test(name) && actions.includes('generateContent')) {
      brains.push({ id: name, label: labels.get(name) ?? name });
    }
  }

  const defaults = defaultStaticLimits();
  const earsModel = options.earsModel ?? defaults.ears.model;
  const voiceModel = options.voiceModel ?? defaults.voice.model;

  return {
    ok: true,
    models: orderedModels('gemini', brains),
    ears: names.has(earsModel),
    voice: names.has(voiceModel),
  };
}

export async function groqModels(
  key: string,
  options: ListModelsOptions = {}
): Promise<ListModelsResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(100, (options.timeoutSecs ?? TIMEOUT_SECS) * 1000);
  const baseUrl = String(options.baseUrl || GROQ_BASE_URL).trim().replace(/\/+$/, '') || GROQ_BASE_URL;
  try {
    const page = await fetchJsonWithTimeout(
      fetchFn,
      `${baseUrl}/models`,
      {
        Authorization: `Bearer ${key}`,
      },
      timeoutMs
    );
    const items = Array.isArray(page?.data) ? [...page.data] : [];
    items.sort((a: any, b: any) => {
      const idA = String(a?.id ?? '');
      const idB = String(b?.id ?? '');
      return idA < idB ? -1 : idA > idB ? 1 : 0;
    });
    const models = items
      .filter((model: any) => {
        const lower = String(model?.id ?? '').toLowerCase();
        return Boolean(lower) && !GROQ_NOT_A_BRAIN.some((tag) => lower.includes(tag));
      })
      .map((model: any) => {
        const id = String(model.id);
        return { id, label: id };
      });
    return { ok: true, models: orderedModels('groq', models) };
  } catch (error) {
    if (error instanceof HttpStatusError) {
      if (error.status === 401 || error.status === 403) {
        return refused('groq', 'key_invalid', error, key);
      }
      if (error.status === 429) {
        return refused('groq', 'rate_limit', error, key);
      }
      return refused('groq', 'failed', error, key);
    }
    return refused('groq', 'network', error, key);
  }
}

export async function openrouterModels(
  key: string,
  options: ListModelsOptions = {}
): Promise<ListModelsResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(100, (options.timeoutSecs ?? TIMEOUT_SECS) * 1000);
  const baseUrl = String(options.baseUrl || OPENROUTER_BASE_URL).trim().replace(/\/+$/, '') || OPENROUTER_BASE_URL;
  const headers = { Authorization: `Bearer ${key}` };
  try {
    await fetchJsonWithTimeout(fetchFn, `${baseUrl}/key`, headers, timeoutMs);
    const page = await fetchJsonWithTimeout(fetchFn, `${baseUrl}/models`, headers, timeoutMs);
    const items = Array.isArray(page?.data) ? page.data : [];
    const models: Array<{ id: string; label: string }> = [];

    for (const model of items) {
      const id = String(model?.id ?? '');
      const modality: string[] = Array.isArray(model?.architecture?.output_modalities)
        ? model.architecture.output_modalities
        : ['text'];
      if (!openrouterClaude(id) || id.endsWith(':batch') || !modality.includes('text')) {
        continue;
      }
      const rawLabel = String(model?.name || id);
      const label = rawLabel.startsWith('Anthropic: ')
        ? rawLabel.slice('Anthropic: '.length)
        : rawLabel;
      models.push({ id, label });
    }

    models.sort((a, b) => {
      const la = a.label.toLowerCase();
      const lb = b.label.toLowerCase();
      return la < lb ? -1 : la > lb ? 1 : 0;
    });

    return { ok: true, models: orderedModels('openrouter', models) };
  } catch (error) {
    if (error instanceof HttpStatusError) {
      if (error.status === 401 || error.status === 403) {
        return refused('openrouter', 'key_invalid', error, key);
      }
      if (error.status === 402) {
        return refused('openrouter', 'no_credit', error, key);
      }
      if (error.status === 429) {
        return refused('openrouter', 'rate_limit', error, key);
      }
      return refused('openrouter', 'failed', error, key);
    }
    return refused('openrouter', 'network', error, key);
  }
}

export async function listModels(
  provider: string,
  key: string,
  options: ListModelsOptions = {}
): Promise<ListModelsResult> {
  const normalizedProvider = String(provider ?? '').trim().toLowerCase();
  if (
    normalizedProvider !== 'anthropic' &&
    normalizedProvider !== 'gemini' &&
    normalizedProvider !== 'groq' &&
    normalizedProvider !== 'openrouter'
  ) {
    return {
      ok: false,
      code: 'bad_provider',
      message: String(provider ?? '').slice(0, 60),
    };
  }
  if (!key) {
    return {
      ok: false,
      code: `${normalizedProvider}_key_missing`,
      message: '',
    };
  }
  if (normalizedProvider === 'anthropic') {
    return anthropicModels(key, options);
  }
  if (normalizedProvider === 'gemini') {
    return geminiModels(key, options);
  }
  if (normalizedProvider === 'groq') {
    return groqModels(key, options);
  }
  return openrouterModels(key, options);
}
