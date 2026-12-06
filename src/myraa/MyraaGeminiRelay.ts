/**
 * MyraaGeminiRelay — Mapped from Stonic `gemini_relay.py` (Anthropic Messages <-> Gemini API Bridge)
 *
 * Translates Anthropic Messages API requests (used by Claude Agent SDK / harness) into
 * Google Gemini REST `streamGenerateContent?alt=sse` calls and translates Gemini SSE chunks
 * back into Anthropic SSE / JSON responses.
 *
 * Security & Gemini 3 invariants preserved from `gemini_relay.py`:
 *  1. Secret key isolation: callers only hold an opaque `stonic-relay-*` ticket, verified with
 *     constant-time comparison; the raw Gemini API key never enters agent/subprocess environments.
 *  2. Gemini 3 `thoughtSignature` & call-ID tracking across turns (with `BYPASS_SIGNATURE`
 *     fallback when prior signature is unavailable).
 *  3. Schema sanitization (`cleanSchema`), tool name compliance (`geminiName` with SHA-1 slug),
 *     trailing image pruning (`KEEP_IMAGES = 3` + `$ref` multimodal function responses),
 *     CLI identity stripping, local token estimation, rate-limit backoff, and malformed-call retries.
 */

export const RELAY_PATH = '/relay/gemini';
export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta';
export const BYPASS_SIGNATURE = 'skip_thought_signature_validator';
export const KEEP_IMAGES = 3;
export const OLD_IMAGE = '[An earlier screenshot was here.]';
export const MAX_OUTPUT_TOKENS = 65_536;
export const DEFAULT_OUTPUT_TOKENS = 8_192;

export const MAX_WAIT_SECS = 65.0;
export const WAIT_STEP_CAP_SECS = 30.0;
export const SERVER_RETRIES = [2.0, 5.0] as const;
export const BAD_REPLY_RETRIES = 2;
export const MAX_CALLS = 4096;

export const THINKING_LEVELS = ['low', 'medium', 'high'] as const;
export type RelayThinkingLevel = (typeof THINKING_LEVELS)[number];
export const LITE_MIN_THINKING: RelayThinkingLevel = 'medium';

export const NAME_OK = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

const SCHEMA_KEYS = new Set<string>([
  'type',
  'description',
  'enum',
  'items',
  'properties',
  'required',
  'additionalProperties',
  'anyOf',
  'oneOf',
  'format',
  'minimum',
  'maximum',
  'minItems',
  'maxItems',
  'minLength',
  'maxLength',
  'title',
  'nullable',
  'prefixItems',
  '$ref',
  '$defs',
  'propertyOrdering',
]);

const BLOCKED_REASONS = new Set<string>([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
  'LANGUAGE',
]);

const BAD_CALL_REASONS = new Set<string>([
  'MALFORMED_FUNCTION_CALL',
  'UNEXPECTED_TOOL_CALL',
  'TOO_MANY_TOOL_CALLS',
  'MISSING_THOUGHT_SIGNATURE',
  'MALFORMED_RESPONSE',
]);

const CLI_IDENTITY = [
  'you are claude code',
  'you are a claude agent',
  'x-anthropic-billing-header',
] as const;

const IMAGE_EXT_MAP: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export interface RelayRoute {
  readonly key: string;
  readonly model: string;
  readonly thinking: RelayThinkingLevel;
}

export interface RelayEvent {
  kind: 'text' | 'tool' | 'end';
  text?: string;
  name?: string;
  args?: Record<string, unknown>;
  signature?: string;
  callId?: string;
  stop?: string;
  usage?: Record<string, number>;
}

export interface RelayHttpOptions {
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  geminiUrlOverride?: string;
  maxWaitSecs?: number;
  serverRetries?: readonly number[];
  badReplyRetries?: number;
}

export class RelayError extends Error {
  readonly status: number;
  readonly kind: string;
  readonly retryAfter: number | null;

  constructor(
    status: number,
    kind: string,
    message: string,
    options?: { retryAfter?: number | null }
  ) {
    super(message);
    this.name = 'RelayError';
    this.status = status;
    this.kind = kind;
    this.retryAfter = options?.retryAfter ?? null;
  }

  body(): { type: 'error'; error: { type: string; message: string } } {
    return {
      type: 'error',
      error: {
        type: this.kind,
        message: this.message,
      },
    };
  }
}

export class GoogleError {
  status: number;
  code = '';
  message = '';
  reasons: string[] = [];
  quotas: string[] = [];
  retryDelay: number | null = null;

  constructor(status: number) {
    this.status = status;
  }

  get daily(): boolean {
    const text = [...this.quotas, this.message].join(' ').toLowerCase();
    return text.includes('perday') || text.includes('per day');
  }

  get freeTier(): boolean {
    return (
      this.quotas.some((q) => q.toLowerCase().includes('freetier')) ||
      this.message.toLowerCase().includes('free_tier')
    );
  }
}

// ── Pure Browser/Node Crypto & Encoding Utilities ────────────────────────────

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteCount; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomTokenUrlSafe(byteCount = 32): string {
  const bytes = new Uint8Array(byteCount);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteCount; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += alphabet[bytes[i] & 63];
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

/**
 * Pure RFC-3174 SHA-1 hex digest for deterministic tool slugging without `node:crypto`.
 */
function sha1Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const ml = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(ml / 0x100000000), false);
  view.setUint32(paddedLength - 4, ml >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);

  const rotl = (n: number, bits: number) => ((n << bits) | (n >>> (32 - bits))) >>> 0;

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i++) {
      w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f = 0;
      let k = 0;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  return [h0, h1, h2, h3, h4].map((h) => h.toString(16).padStart(8, '0')).join('');
}

// ── Schema, Naming & Content Translation ─────────────────────────────────────

export function thinkingLevel(route: RelayRoute): RelayThinkingLevel {
  if (route.model.toLowerCase().includes('flash-lite') && route.thinking === 'low') {
    return LITE_MIN_THINKING;
  }
  return route.thinking;
}

export function geminiName(name: string): string {
  if (NAME_OK.test(name)) {
    return name;
  }
  const slug = name.replace(/[^A-Za-z0-9]/g, '').slice(0, 40) || 'tool';
  return `t${sha1Hex(name).slice(0, 12)}_${slug}`.slice(0, 64);
}

export function cleanSchema(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => cleanSchema(item));
  }
  if (!node || typeof node !== 'object') {
    return node;
  }
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(src)) {
    if (key === 'const') {
      if (!('enum' in out)) out.enum = [value];
    } else if (key === 'exclusiveMinimum' && typeof value === 'number') {
      if (!('minimum' in out)) out.minimum = value;
    } else if (key === 'exclusiveMaximum' && typeof value === 'number') {
      if (!('maximum' in out)) out.maximum = value;
    } else if (!SCHEMA_KEYS.has(key)) {
      continue;
    } else if ((key === 'properties' || key === '$defs') && value && typeof value === 'object' && !Array.isArray(value)) {
      const cleanedProps: Record<string, unknown> = {};
      for (const [propName, schema] of Object.entries(value as Record<string, unknown>)) {
        cleanedProps[propName] = cleanSchema(schema);
      }
      out[key] = cleanedProps;
    } else if (key === 'items' || key === 'additionalProperties') {
      out[key] = value && typeof value === 'object' && !Array.isArray(value) ? cleanSchema(value) : value;
    } else if ((key === 'anyOf' || key === 'oneOf' || key === 'prefixItems') && Array.isArray(value)) {
      out[key] = value.map((item) => cleanSchema(item));
    } else {
      out[key] = value;
    }
  }
  return out;
}

function toolSchema(raw: unknown): Record<string, unknown> {
  let schema = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (cleanSchema(raw) as Record<string, unknown>)
    : {};
  if (schema.type !== 'object') {
    schema = {
      type: 'object',
      properties: (schema.properties as Record<string, unknown> | undefined) || {},
    };
  }
  if (!schema.properties || typeof schema.properties !== 'object') {
    schema.properties = {};
  }
  return schema;
}

function systemText(system: unknown): string {
  let blocks: string[] = [];
  if (typeof system === 'string') {
    blocks = [system];
  } else if (Array.isArray(system)) {
    blocks = system
      .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object' && (b as Record<string, unknown>).type === 'text'))
      .map((b) => String(b.text || ''));
  }
  const kept = blocks.filter((text) => {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    return !CLI_IDENTITY.some((prefix) => lower.startsWith(prefix));
  });
  return kept.join('\n\n');
}

function imageCount(messages: unknown[]): number {
  let total = 0;
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    const content = (msg as Record<string, unknown>).content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const rec = block as Record<string, unknown>;
      if (rec.type === 'image') {
        total += 1;
      } else if (rec.type === 'tool_result' && Array.isArray(rec.content)) {
        for (const inner of rec.content) {
          if (inner && typeof inner === 'object' && (inner as Record<string, unknown>).type === 'image') {
            total += 1;
          }
        }
      }
    }
  }
  return total;
}

class ImageWindow {
  private readonly _skip: number;
  private _seen = 0;

  constructor(total: number, keep: number) {
    this._skip = Math.max(0, total - keep);
  }

  part(block: Record<string, unknown>): Record<string, unknown> | null {
    this._seen += 1;
    if (this._seen <= this._skip) {
      return { text: OLD_IMAGE };
    }
    const source =
      block.source && typeof block.source === 'object' ? (block.source as Record<string, unknown>) : {};
    if (source.type === 'base64' && source.data) {
      const mime = String(source.media_type || 'image/png');
      const ext = IMAGE_EXT_MAP[mime] || 'img';
      return {
        inlineData: {
          mimeType: mime,
          data: String(source.data),
          displayName: `image-${this._seen}.${ext}`,
        },
      };
    }
    if (source.type === 'url' && source.url) {
      return { text: `[Image: ${String(source.url)}]` };
    }
    return null;
  }
}

function resultParts(
  block: Record<string, unknown>,
  images: ImageWindow
): { text: string; pictures: Array<Record<string, unknown>> } {
  const content = block.content;
  if (typeof content === 'string') {
    return { text: content, pictures: [] };
  }
  const texts: string[] = [];
  const pictures: Array<Record<string, unknown>> = [];
  if (Array.isArray(content)) {
    for (const inner of content) {
      if (!inner || typeof inner !== 'object') continue;
      const rec = inner as Record<string, unknown>;
      if (rec.type === 'text') {
        const val = String(rec.text || '');
        if (val) texts.push(val);
      } else if (rec.type === 'image') {
        const p = images.part(rec);
        if (!p) continue;
        if ('text' in p) {
          texts.push(String(p.text));
        } else {
          pictures.push(p);
        }
      } else if (rec.type === 'document') {
        texts.push('[A document was attached here.]');
      }
    }
  }
  return { text: texts.join('\n'), pictures };
}

function documentPart(block: Record<string, unknown>): Record<string, unknown> | null {
  const source =
    block.source && typeof block.source === 'object' ? (block.source as Record<string, unknown>) : {};
  if (source.type === 'base64' && source.data) {
    return {
      inlineData: {
        mimeType: String(source.media_type || 'application/pdf'),
        data: String(source.data),
      },
    };
  }
  if (source.type === 'text' && source.data) {
    return { text: String(source.data) };
  }
  return null;
}

function foldTextsIntoLastAnswer(answers: Array<Record<string, unknown>>, texts: string[]): void {
  const joined = texts.filter(Boolean).join('\n\n');
  if (answers.length === 0 || !joined) return;
  const lastAnswer = answers[answers.length - 1];
  const fnResp = lastAnswer.functionResponse as Record<string, unknown>;
  const response = fnResp.response as Record<string, unknown>;
  const fieldName = 'error' in response ? 'error' : 'output';
  const prev = String(response[fieldName] || '');
  response[fieldName] = `${prev}\n\n${joined}`.trim();
}

export function estimateTokens(body: Record<string, unknown>): number {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const images = imageCount(messages);
  const subset = {
    system: body.system,
    messages: body.messages,
    tools: body.tools,
  };
  const serialized = JSON.stringify(subset) || '';
  let dataChars = 0;
  const dataMatches = serialized.matchAll(/"data":\s*"([^"]{200,})"/g);
  for (const m of dataMatches) {
    dataChars += m[1].length;
  }
  return Math.max(1, Math.floor((serialized.length - dataChars) / 4) + images * 1_100);
}

export function nameMap(body: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const tools = Array.isArray(body.tools) ? body.tools : [];
  for (const tool of tools) {
    if (tool && typeof tool === 'object' && (tool as Record<string, unknown>).name) {
      const original = String((tool as Record<string, unknown>).name);
      out[geminiName(original)] = original;
    }
  }
  return out;
}

// ── Error Parsing & Translation ──────────────────────────────────────────────

function parseDelaySecs(value: unknown): number | null {
  const match = /^\s*([\d.]+)s\s*$/.exec(String(value || ''));
  return match ? Number(match[1]) : null;
}

export function parseGoogleError(status: number, raw: string | Uint8Array): GoogleError {
  const error = new GoogleError(status);
  const rawStr = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawStr);
  } catch {
    error.message = rawStr.slice(0, 400);
    return error;
  }
  if (Array.isArray(parsed) && parsed.length > 0) {
    parsed = parsed[0];
  }
  const inner =
    parsed && typeof parsed === 'object' && (parsed as Record<string, unknown>).error &&
    typeof (parsed as Record<string, unknown>).error === 'object'
      ? ((parsed as Record<string, unknown>).error as Record<string, unknown>)
      : null;
  if (!inner) return error;

  error.code = String(inner.status || '');
  error.message = String(inner.message || '')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
    .slice(0, 600);

  const details = Array.isArray(inner.details) ? inner.details : [];
  for (const detail of details) {
    if (!detail || typeof detail !== 'object') continue;
    const rec = detail as Record<string, unknown>;
    const kind = String(rec['@type'] || '');
    if (kind.endsWith('ErrorInfo') && rec.reason) {
      error.reasons.push(String(rec.reason));
    } else if (kind.endsWith('QuotaFailure') && Array.isArray(rec.violations)) {
      for (const v of rec.violations) {
        if (v && typeof v === 'object' && (v as Record<string, unknown>).quotaId) {
          error.quotas.push(String((v as Record<string, unknown>).quotaId));
        }
      }
    } else if (kind.endsWith('RetryInfo')) {
      error.retryDelay = parseDelaySecs(rec.retryDelay);
    }
  }
  return error;
}

export function relayError(error: GoogleError, model: string): RelayError {
  const said = error.message || `HTTP ${error.status}`;
  if (error.status === 429) {
    if (error.daily) {
      const where = error.freeTier ? 'free daily limit' : 'daily limit';
      return new RelayError(
        400,
        'invalid_request_error',
        `Gemini's ${where} for ${model} is used up on this API key (Google: GenerateRequestsPerDay). ` +
          'It resets at midnight Pacific time. Until then PC tasks need another brain in Settings → AI Engine ' +
          '(Claude, OpenRouter, or a Gemini key on a paid Google project).'
      );
    }
    return new RelayError(
      429,
      'rate_limit_error',
      `Gemini is rate-limiting this API key right now (too many requests per minute). ${said}`,
      { retryAfter: error.retryDelay ?? 10.0 }
    );
  }
  if (
    error.reasons.includes('API_KEY_INVALID') ||
    said.toLowerCase().includes('api key not valid') ||
    ((error.status === 401 || error.status === 403) && said.toLowerCase().includes('key'))
  ) {
    return new RelayError(
      400,
      'invalid_request_error',
      `Google rejected the Gemini API key (API key not valid, deleted or blocked). Check it in Settings → AI Engine. ${said}`
    );
  }
  if (error.status === 404 || said.toLowerCase().includes('not found')) {
    return new RelayError(
      400,
      'invalid_request_error',
      `The Gemini model ${model} is not available on this API key (model_not_found). Choose another Gemini model in Settings → AI Engine. ${said}`
    );
  }
  if (error.status === 402) {
    return new RelayError(
      400,
      'invalid_request_error',
      `The Google project behind this Gemini key has no prepaid credit left (insufficient credits). Add credit in Google AI Studio, or use another brain. ${said}`
    );
  }
  if (error.status === 403) {
    return new RelayError(
      400,
      'invalid_request_error',
      `Google refused this Gemini API key (${error.code || 'PERMISSION_DENIED'}). ${said}`
    );
  }
  if (said.toLowerCase().includes('location is not supported')) {
    return new RelayError(
      400,
      'invalid_request_error',
      `Google's free Gemini API is not offered in this country or region. A paid Google project or another brain is needed. ${said}`
    );
  }
  if (error.status >= 500) {
    return new RelayError(
      529,
      'overloaded_error',
      `Google's Gemini service is busy or unavailable right now (overloaded). ${said}`
    );
  }
  return new RelayError(
    400,
    'invalid_request_error',
    `Gemini refused the request (${error.code || error.status}): ${said}`
  );
}

export function resolveGeminiUrl(override?: string): string {
  const cleaned = String(override || '').trim().replace(/\/+$/, '');
  if (cleaned.startsWith('http://127.0.0.1:') || cleaned.startsWith('http://localhost:')) {
    return cleaned;
  }
  return GEMINI_URL;
}

function formatSse(kind: string, data: Record<string, unknown>): string {
  return `event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`;
}

function newToolId(): string {
  return `toolu${randomHex(12)}`;
}

function newMessageId(): string {
  return `msg${randomHex(12)}`;
}

function extractUsage(meta: unknown): Record<string, number> {
  if (!meta || typeof meta !== 'object') return {};
  const rec = meta as Record<string, unknown>;
  const outTokens = Number(rec.candidatesTokenCount || 0) + Number(rec.thoughtsTokenCount || 0);
  return {
    input_tokens: Number(rec.promptTokenCount || 0),
    output_tokens: outTokens,
  };
}

// ── Main Relay Instance Class ────────────────────────────────────────────────

export class MyraaGeminiRelay {
  private _port = 0;
  private readonly _routes = new Map<string, RelayRoute>();
  private readonly _tickets = new Map<string, string>();
  private readonly _calls = new Map<string, { callId: string; signature: string }>();

  setPort(port: number): void {
    this._port = Math.trunc(port);
  }

  get port(): number {
    return this._port;
  }

  baseUrl(): string {
    if (!this._port) {
      throw new Error('Gemini relay: engine port is not set yet');
    }
    return `http://127.0.0.1:${this._port}${RELAY_PATH}`;
  }

  ticketFor(key: string, model: string, thinking = 'low'): string {
    if (!key) {
      throw new Error('Gemini relay: key is empty');
    }
    const level: RelayThinkingLevel = (THINKING_LEVELS as readonly string[]).includes(thinking)
      ? (thinking as RelayThinkingLevel)
      : 'low';
    const ident = `${key}\0${model}\0${level}`;
    let ticket = this._tickets.get(ident);
    if (!ticket) {
      ticket = `stonic-relay-${randomTokenUrlSafe(32)}`;
      this._tickets.set(ident, ticket);
      this._routes.set(ticket, { key, model, thinking: level });
    }
    return ticket;
  }

  routeFor(headers: Record<string, unknown> | Headers | null | undefined): RelayRoute | null {
    if (!headers) return null;
    const readHeader = (name: string): string => {
      if (typeof (headers as Headers).get === 'function') {
        return String((headers as Headers).get(name) || '');
      }
      const rec = headers as Record<string, unknown>;
      for (const [k, v] of Object.entries(rec)) {
        if (k.toLowerCase() === name.toLowerCase()) {
          return Array.isArray(v) ? String(v[0] || '') : String(v || '');
        }
      }
      return '';
    };

    let given = '';
    const auth = readHeader('authorization');
    if (auth.toLowerCase().startsWith('bearer ')) {
      given = auth.slice(7).trim();
    }
    if (!given) {
      given = readHeader('x-api-key').trim();
    }
    if (!given) return null;

    let matched: RelayRoute | null = null;
    for (const [ticket, route] of this._routes.entries()) {
      if (constantTimeEqual(ticket, given)) {
        matched = route;
      }
    }
    return matched;
  }

  forgetAll(): void {
    this._routes.clear();
    this._tickets.clear();
    this._calls.clear();
  }

  rememberCall(toolId: string, callId: string, signature: string): void {
    if (this._calls.has(toolId)) {
      this._calls.delete(toolId);
    }
    this._calls.set(toolId, { callId, signature });
    while (this._calls.size > MAX_CALLS) {
      const oldestKey = this._calls.keys().next().value;
      if (oldestKey !== undefined) {
        this._calls.delete(oldestKey);
      } else {
        break;
      }
    }
  }

  callIdFor(toolId: string): string {
    const known = this._calls.get(toolId);
    return known && known.callId ? known.callId : toolId;
  }

  signatureFor(toolId: string): string {
    return this._calls.get(toolId)?.signature || '';
  }

  buildContents(messages: unknown[], options: { keepImages?: number } = {}): Array<Record<string, unknown>> {
    const keepImages = options.keepImages ?? KEEP_IMAGES;
    const names = new Map<string, string>();
    for (const msg of messages) {
      if (
        msg &&
        typeof msg === 'object' &&
        (msg as Record<string, unknown>).role === 'assistant' &&
        Array.isArray((msg as Record<string, unknown>).content)
      ) {
        for (const block of (msg as Record<string, unknown>).content as unknown[]) {
          if (block && typeof block === 'object' && (block as Record<string, unknown>).type === 'tool_use') {
            const rec = block as Record<string, unknown>;
            names.set(String(rec.id || ''), geminiName(String(rec.name || '')));
          }
        }
      }
    }

    const images = new ImageWindow(imageCount(messages), keepImages);
    const turns: Array<{
      role: 'user' | 'model';
      answers: Array<Record<string, unknown>>;
      parts: Array<Record<string, unknown>>;
    }> = [];

    for (const msg of messages) {
      if (!msg || typeof msg !== 'object') continue;
      const msgRec = msg as Record<string, unknown>;
      const role: 'user' | 'model' = msgRec.role === 'assistant' ? 'model' : 'user';
      const content = msgRec.content;
      const answers: Array<Record<string, unknown>> = [];
      const parts: Array<Record<string, unknown>> = [];

      if (typeof content === 'string') {
        if (content) {
          parts.push({ text: content });
        }
      } else if (Array.isArray(content)) {
        let firstCall = true;
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          const rec = block as Record<string, unknown>;
          const kind = rec.type;
          if (kind === 'text') {
            if (rec.text) {
              parts.push({ text: String(rec.text) });
            }
          } else if (kind === 'image') {
            const part = images.part(rec);
            if (part) parts.push(part);
          } else if (kind === 'document') {
            const part = documentPart(rec);
            if (part) parts.push(part);
          } else if (kind === 'tool_use' && role === 'model') {
            const tid = String(rec.id || '');
            const call: Record<string, unknown> = {
              functionCall: {
                id: this.callIdFor(tid),
                name: geminiName(String(rec.name || '')),
                args: rec.input && typeof rec.input === 'object' && !Array.isArray(rec.input) ? rec.input : {},
              },
            };
            const sig = this.signatureFor(tid);
            if (sig) {
              call.thoughtSignature = sig;
            } else if (firstCall) {
              call.thoughtSignature = BYPASS_SIGNATURE;
            }
            firstCall = false;
            parts.push(call);
          } else if (kind === 'tool_result') {
            const { text, pictures } = resultParts(rec, images);
            const tid = String(rec.tool_use_id || '');
            const response: Record<string, unknown> = rec.is_error
              ? { error: text || 'The tool failed.' }
              : { output: text };
            const fnResp: Record<string, unknown> = {
              id: this.callIdFor(tid),
              name: names.get(tid) ?? 'tool',
              response,
            };
            if (pictures.length > 0) {
              pictures.forEach((picture, idx) => {
                const refKey = pictures.length === 1 ? 'image' : `image_${idx + 1}`;
                const inline = picture.inlineData as Record<string, unknown>;
                response[refKey] = { $ref: inline.displayName };
              });
              fnResp.parts = pictures;
            }
            answers.push({ functionResponse: fnResp });
          }
        }
      }

      if (answers.length === 0 && parts.length === 0) {
        continue;
      }
      const prevTurn = turns[turns.length - 1];
      if (prevTurn && prevTurn.role === role) {
        prevTurn.answers.push(...answers);
        prevTurn.parts.push(...parts);
      } else {
        turns.push({ role, answers, parts });
      }
    }

    const contents: Array<Record<string, unknown>> = [];
    for (const turn of turns) {
      let { answers, parts } = turn;
      if (answers.length > 0) {
        const textOnly = parts
          .filter((p) => Object.keys(p).length === 1 && typeof p.text === 'string')
          .map((p) => String(p.text));
        foldTextsIntoLastAnswer(answers, textOnly);
        parts = parts.filter((p) => !(Object.keys(p).length === 1 && typeof p.text === 'string'));
      }
      contents.push({ role: turn.role, parts: [...answers, ...parts] });
    }

    if (contents.length > 0 && contents[0].role !== 'user') {
      contents.unshift({ role: 'user', parts: [{ text: 'Continue.' }] });
    }
    if (contents.length > 0 && contents[contents.length - 1].role === 'model') {
      contents.push({ role: 'user', parts: [{ text: 'Continue.' }] });
    }
    return contents;
  }

  buildRequest(body: Record<string, unknown>, route: RelayRoute): Record<string, unknown> {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const payload: Record<string, unknown> = {
      contents: this.buildContents(messages),
    };

    const system = systemText(body.system);
    if (system) {
      payload.systemInstruction = { parts: [{ text: system }] };
    }

    const declarations: Array<Record<string, unknown>> = [];
    const tools = Array.isArray(body.tools) ? body.tools : [];
    for (const tool of tools) {
      if (!tool || typeof tool !== 'object') continue;
      const rec = tool as Record<string, unknown>;
      if (!rec.name) continue;
      if (rec.type !== undefined && rec.type !== null && rec.type !== 'custom') {
        continue;
      }
      declarations.push({
        name: geminiName(String(rec.name)),
        description: String(rec.description || '').slice(0, 8000),
        parametersJsonSchema: toolSchema(rec.input_schema),
      });
    }

    if (declarations.length > 0) {
      payload.tools = [{ functionDeclarations: declarations }];
    }

    const choice =
      body.tool_choice && typeof body.tool_choice === 'object'
        ? (body.tool_choice as Record<string, unknown>)
        : {};
    const choiceType = String(choice.type || '');
    const mode =
      choiceType === 'any' || choiceType === 'tool'
        ? 'ANY'
        : choiceType === 'none'
          ? 'NONE'
          : 'AUTO';
    const calling: Record<string, unknown> = { mode };
    if (choiceType === 'tool' && choice.name) {
      calling.allowedFunctionNames = [geminiName(String(choice.name))];
    }
    payload.toolConfig = { functionCallingConfig: calling };

    const rawMax = Number(body.max_tokens);
    const wanted = Number.isFinite(rawMax) && rawMax > 0 ? Math.trunc(rawMax) : DEFAULT_OUTPUT_TOKENS;
    const generation: Record<string, unknown> = {
      maxOutputTokens: Math.max(256, Math.min(wanted, MAX_OUTPUT_TOKENS)),
      thinkingConfig: { thinkingLevel: thinkingLevel(route) },
    };
    const stops = Array.isArray(body.stop_sequences)
      ? body.stop_sequences.map((s) => String(s)).filter(Boolean).slice(0, 5)
      : [];
    if (stops.length > 0) {
      generation.stopSequences = stops;
    }
    payload.generationConfig = generation;
    return payload;
  }

  private async _openStream(
    route: RelayRoute,
    payload: Record<string, unknown>,
    options: RelayHttpOptions = {}
  ): Promise<Response> {
    const fetchFn = options.fetchFn ?? fetch;
    const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const base = resolveGeminiUrl(options.geminiUrlOverride);
    const url = `${base}/models/${encodeURIComponent(route.model)}:streamGenerateContent?alt=sse`;
    const maxWaitSecs = options.maxWaitSecs ?? MAX_WAIT_SECS;
    const serverRetries = options.serverRetries ?? SERVER_RETRIES;

    let waited = 0;
    let serverTries = 0;

    while (true) {
      let response: Response;
      try {
        response = await fetchFn(url, {
          method: 'POST',
          headers: {
            'x-goog-api-key': route.key,
            'content-type': 'application/json',
          },
          body: JSON.stringify(payload),
        });
      } catch (err) {
        const name = err instanceof Error ? err.name : 'Error';
        if (name === 'AbortError' || name === 'TimeoutError') {
          throw new RelayError(
            529,
            'overloaded_error',
            "Google's Gemini service did not answer in time (timed out)."
          );
        }
        throw new RelayError(
          529,
          'overloaded_error',
          `Could not reach Google's Gemini service (connection error: ${name}). Check the internet connection.`
        );
      }

      if (response.status === 200) {
        return response;
      }

      const rawText = await response.text();
      const gErr = parseGoogleError(response.status, rawText);
      if (response.status === 429 && !gErr.daily) {
        const pause = Math.min(Math.max(gErr.retryDelay ?? 5.0, 1.0), WAIT_STEP_CAP_SECS);
        if (waited + pause <= maxWaitSecs) {
          await sleep(pause * 1000);
          waited += pause;
          continue;
        }
      }
      if (response.status >= 500 && serverTries < serverRetries.length) {
        await sleep(serverRetries[serverTries] * 1000);
        serverTries += 1;
        continue;
      }
      throw relayError(gErr, route.model);
    }
  }

  private async *_readSseChunks(response: Response): AsyncGenerator<Record<string, unknown>> {
    if (!response.body) {
      const text = await response.text();
      for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            yield parsed as Record<string, unknown>;
          }
        } catch {
          // ignore malformed SSE line
        }
      }
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx = buffer.indexOf('\n');
        while (nlIdx !== -1) {
          const line = buffer.slice(0, nlIdx).replace(/\r$/, '');
          buffer = buffer.slice(nlIdx + 1);
          if (line.startsWith('data:')) {
            const payload = line.slice(5).trim();
            if (payload && payload !== '[DONE]') {
              try {
                const parsed = JSON.parse(payload);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                  yield parsed as Record<string, unknown>;
                }
              } catch {
                // ignore malformed SSE line
              }
            }
          }
          nlIdx = buffer.indexOf('\n');
        }
      }
      buffer += decoder.decode();
      if (buffer.startsWith('data:')) {
        const payload = buffer.slice(5).trim();
        if (payload && payload !== '[DONE]') {
          try {
            const parsed = JSON.parse(payload);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              yield parsed as Record<string, unknown>;
            }
          } catch {
            // ignore trailing fragment
          }
        }
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // ignore reader cleanup error
      }
    }
  }

  async *events(
    route: RelayRoute,
    payload: Record<string, unknown>,
    names: Record<string, string>,
    options: RelayHttpOptions = {}
  ): AsyncGenerator<RelayEvent> {
    const maxBadRetries = options.badReplyRetries ?? BAD_REPLY_RETRIES;
    let saidText = false;

    for (let attempt = 0; attempt <= maxBadRetries; attempt++) {
      const response = await this._openStream(route, payload, options);
      let finish = '';
      let usage: Record<string, number> = {};
      let calls = 0;
      let produced = false;
      let blocked = '';

      for await (const chunk of this._readSseChunks(response)) {
        const chunkUsage = extractUsage(chunk.usageMetadata);
        if (Object.keys(chunkUsage).length > 0) {
          usage = chunkUsage;
        }
        const feedback =
          chunk.promptFeedback && typeof chunk.promptFeedback === 'object'
            ? (chunk.promptFeedback as Record<string, unknown>)
            : null;
        if (feedback?.blockReason) {
          blocked = String(feedback.blockReason);
        }

        const candidates = Array.isArray(chunk.candidates) ? chunk.candidates.slice(0, 1) : [];
        for (const candidate of candidates) {
          if (!candidate || typeof candidate !== 'object') continue;
          const candRec = candidate as Record<string, unknown>;
          if (candRec.finishReason) {
            finish = String(candRec.finishReason);
          }
          const content =
            candRec.content && typeof candRec.content === 'object'
              ? (candRec.content as Record<string, unknown>)
              : null;
          const parts = Array.isArray(content?.parts) ? (content!.parts as unknown[]) : [];
          for (const part of parts) {
            if (!part || typeof part !== 'object') continue;
            const partRec = part as Record<string, unknown>;
            if (partRec.thought) continue;
            const call =
              partRec.functionCall && typeof partRec.functionCall === 'object'
                ? (partRec.functionCall as Record<string, unknown>)
                : null;
            if (call && call.name) {
              calls += 1;
              produced = true;
              const rawName = String(call.name);
              yield {
                kind: 'tool',
                name: names[rawName] ?? rawName,
                args:
                  call.args && typeof call.args === 'object' && !Array.isArray(call.args)
                    ? (call.args as Record<string, unknown>)
                    : {},
                signature: String(partRec.thoughtSignature || ''),
                callId: String(call.id || ''),
              };
            } else if (partRec.text && !(saidText && attempt > 0)) {
              produced = true;
              saidText = true;
              yield { kind: 'text', text: String(partRec.text) };
            }
          }
        }
      }

      if (blocked || BLOCKED_REASONS.has(finish)) {
        const reason = blocked || finish;
        yield {
          kind: 'text',
          text: `\n\n(Google's safety filter stopped this reply: ${reason}.)`,
        };
        yield { kind: 'end', stop: 'end_turn', usage };
        return;
      }

      if (BAD_CALL_REASONS.has(finish) && calls === 0 && attempt < maxBadRetries) {
        continue;
      }
      if (!produced && !BAD_CALL_REASONS.has(finish) && attempt === 0) {
        continue;
      }
      if (BAD_CALL_REASONS.has(finish) && calls === 0) {
        yield {
          kind: 'text',
          text: '\n\n(Gemini could not form the next action. Ask again to continue.)',
        };
      }

      const stop = calls > 0 ? 'tool_use' : finish === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn';
      yield { kind: 'end', stop, usage };
      return;
    }
  }

  async *streamMessages(
    route: RelayRoute,
    body: Record<string, unknown>,
    first: RelayEvent | null,
    rest: AsyncGenerator<RelayEvent>
  ): AsyncGenerator<string> {
    yield formatSse('message_start', {
      type: 'message_start',
      message: {
        id: newMessageId(),
        type: 'message',
        role: 'assistant',
        model: String(body.model || route.model),
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: estimateTokens(body), output_tokens: 1 },
      },
    });

    let index = -1;
    let openText = false;

    const allEvents = async function* () {
      if (first !== null) yield first;
      for await (const ev of rest) {
        yield ev;
      }
    };

    try {
      for await (const event of allEvents()) {
        if (event.kind === 'text') {
          if (!openText) {
            index += 1;
            openText = true;
            yield formatSse('content_block_start', {
              type: 'content_block_start',
              index,
              content_block: { type: 'text', text: '' },
            });
          }
          yield formatSse('content_block_delta', {
            type: 'content_block_delta',
            index,
            delta: { type: 'text_delta', text: event.text || '' },
          });
        } else if (event.kind === 'tool') {
          if (openText) {
            yield formatSse('content_block_stop', { type: 'content_block_stop', index });
            openText = false;
          }
          index += 1;
          const tid = newToolId();
          if (event.signature || event.callId) {
            this.rememberCall(tid, event.callId || '', event.signature || '');
          }
          yield formatSse('content_block_start', {
            type: 'content_block_start',
            index,
            content_block: {
              type: 'tool_use',
              id: tid,
              name: event.name || '',
              input: {},
            },
          });
          yield formatSse('content_block_delta', {
            type: 'content_block_delta',
            index,
            delta: {
              type: 'input_json_delta',
              partial_json: JSON.stringify(event.args || {}),
            },
          });
          yield formatSse('content_block_stop', { type: 'content_block_stop', index });
        } else if (event.kind === 'end') {
          if (openText) {
            yield formatSse('content_block_stop', { type: 'content_block_stop', index });
            openText = false;
          }
          const usage: Record<string, number> = {
            output_tokens: event.usage?.output_tokens ?? 0,
          };
          if (event.usage?.input_tokens) {
            usage.input_tokens = event.usage.input_tokens;
          }
          yield formatSse('message_delta', {
            type: 'message_delta',
            delta: { stop_reason: event.stop || 'end_turn', stop_sequence: null },
            usage,
          });
          yield formatSse('message_stop', { type: 'message_stop' });
          return;
        }
      }
    } catch (err) {
      if (err instanceof RelayError) {
        yield formatSse('error', err.body());
      } else {
        const name = err instanceof Error ? err.name : 'Error';
        yield formatSse('error', {
          type: 'error',
          error: { type: 'api_error', message: `Gemini relay failed (${name}).` },
        });
      }
    }
  }

  async collectMessage(
    route: RelayRoute,
    body: Record<string, unknown>,
    first: RelayEvent | null,
    rest: AsyncGenerator<RelayEvent>
  ): Promise<Record<string, unknown>> {
    const content: Array<Record<string, unknown>> = [];
    let stop = 'end_turn';
    const usage: Record<string, number> = {
      input_tokens: estimateTokens(body),
      output_tokens: 0,
    };

    const allEvents = async function* () {
      if (first !== null) yield first;
      for await (const ev of rest) {
        yield ev;
      }
    };

    for await (const event of allEvents()) {
      if (event.kind === 'text') {
        const last = content[content.length - 1];
        if (last && last.type === 'text') {
          last.text = String(last.text || '') + (event.text || '');
        } else {
          content.push({ type: 'text', text: event.text || '' });
        }
      } else if (event.kind === 'tool') {
        const tid = newToolId();
        if (event.signature || event.callId) {
          this.rememberCall(tid, event.callId || '', event.signature || '');
        }
        content.push({
          type: 'tool_use',
          id: tid,
          name: event.name || '',
          input: event.args || {},
        });
      } else if (event.kind === 'end') {
        stop = event.stop || 'end_turn';
        if (event.usage) {
          for (const [k, v] of Object.entries(event.usage)) {
            if (v) usage[k] = v;
          }
        }
      }
    }

    return {
      id: newMessageId(),
      type: 'message',
      role: 'assistant',
      model: String(body.model || route.model),
      content,
      stop_reason: stop,
      stop_sequence: null,
      usage,
    };
  }

  async handleMessages(
    route: RelayRoute,
    body: Record<string, unknown>,
    options: RelayHttpOptions = {}
  ): Promise<
    | { kind: 'stream'; stream: AsyncGenerator<string> }
    | { kind: 'json'; data: Record<string, unknown> }
    | { kind: 'error'; error: RelayError }
  > {
    const payload = this.buildRequest(body, route);
    const stream = this.events(route, payload, nameMap(body), options);
    let first: RelayEvent | null = null;
    try {
      const next = await stream.next();
      if (!next.done) {
        first = next.value;
      }
    } catch (err) {
      if (err instanceof RelayError) {
        return { kind: 'error', error: err };
      }
      throw err;
    }

    if (body.stream) {
      return { kind: 'stream', stream: this.streamMessages(route, body, first, stream) };
    }
    return { kind: 'json', data: await this.collectMessage(route, body, first, stream) };
  }
}

export const defaultGeminiRelay = new MyraaGeminiRelay();
