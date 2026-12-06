/**
 * MyraaGeminiTts — Mapped from Stonic `tts_gemini.py`
 *
 * Directed Gemini speech synthesis:
 *   - Parses bracketed stage directions (`[soft and slow] Sir... [sigh] afsos hai.`)
 *     into `(style, spokenText)` segments with inline vocal tags (`<sigh>`, `<laugh>`,
 *     `<short pause>`, etc.), preserving paragraph boundaries and `[neutral]` resets.
 *   - Batches streamed sentences via `ReplyChunkAggregator`: first sentence emits
 *     immediately for low time-to-first-audio; subsequent sentences coalesce into
 *     larger chunks while never splitting sentences inside `[...]` direction tags.
 *   - Tracks per-(key, model) quota & rate-limit budgets (`SpeechBudget`, `SpeechLanes`),
 *     distinguishing per-minute rate limits, daily quotas, and auth errors.
 *   - Implements `KeySpeech`, `LiveSpeech` (fresh-session rotation to avoid Live input
 *     token snowballing), `ExpressiveSpeech` (transparent Standard fallback ONLY on
 *     quota/rate limits with one-time `"stonic-voice"` notice), and `GeminiDirectedTtsService`.
 */

import { createHash } from 'node:crypto';

export const SOUNDS = new Set<string>(
  (
    'argh, breath, heavy breath, exhales, cackle, cheer, chuckle, cough, cry, gasp, giggle, groan, growl, ' +
    'grunt, grr, hiss, laugh, moan, pant, pff, phew, scream, shout, shriek, sigh, sneeze, snicker, snort, sob, ' +
    'throat-clearing, tsk, whimper, whispers, yawn, short pause, long pause'
  ).split(', ')
);

const BRACKET_RE = /\[([^\[\]]*)\]/g;
const DIRECTION_RE = /^[A-Za-z][A-Za-z ,'-]{0,80}$/;
const BACK_TO_BASE = new Set(['', 'neutral', 'normal']);
const PARAGRAPH_START_RE = /^[ \t]*\n\s*\n/;
const PARAGRAPH_BREAK_RE = /\n\s*\n/;

export const RATE_WINDOW_SECS = 60.0;
export const DEFAULT_RETRY_SECS = 15.0;
export const DAILY_QUOTA_BLOCK_SECS = 30 * 60.0;
export const LIMIT_MEMORY_SECS = 5 * 60.0;
export const MAX_WAIT_SECS = 6.0;
export const STANDARD_INSTEAD_AFTER_SECS = 0.5;
export const LIMIT_CODES: Record<string, 'daily' | 'rate'> = {
  gemini_daily_quota: 'daily',
  gemini_rate_limit: 'rate',
};

export const LIVE_SESSION_MAX_AGE_SECS = 7 * 60;
export const LIVE_CONNECT_TIMEOUT_SECS = 15.0;
export const LIVE_ROTATE_AFTER_SECS = 1.5;

export const LIVE_MOUTH_INSTRUCTION =
  'You are the speaking voice of Stonic. Each message you receive is one line of a script, in two parts. ' +
  'DELIVERY says how the line is performed: the mood, pace and volume. LINE holds the words. ' +
  'Speak the LINE out loud exactly as written, word for word, in the language it is written in, ' +
  'performed the way DELIVERY describes. A word in angle brackets inside the LINE, such as <sigh> or ' +
  '<laugh>, is a sound you make at that spot. Hindi and Urdu lines are written in Roman letters; ' +
  'pronounce them the way a native Urdu and Hindi speaker does. Your whole reply is the spoken LINE.';

export function liveLine(text: string, style: string): string {
  return `DELIVERY: ${style}\nLINE: ${text}`;
}

export interface GeminiTtsRequest {
  model: string;
  contents: Array<{
    role: 'user';
    parts: Array<{
      text: string;
      speechMetadata?: { style: string };
    }>;
  }>;
  config: {
    responseModalities: ['AUDIO'];
    speechConfig: {
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName: string;
        };
      };
    };
  };
}

export function ttsRequest(options: {
  model: string;
  voice: string;
  text: string;
  style?: string;
}): GeminiTtsRequest {
  const part: { text: string; speechMetadata?: { style: string } } = { text: options.text };
  if (options.style) {
    part.speechMetadata = { style: options.style };
  }
  return {
    model: options.model,
    contents: [{ role: 'user', parts: [part] }],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: options.voice,
          },
        },
      },
    },
  };
}

export function audioFromChunk(chunk: any): Uint8Array[] {
  const out: Uint8Array[] = [];
  const candidate = chunk?.candidates?.[0];
  const parts = candidate?.content?.parts;
  if (!Array.isArray(parts)) return out;
  for (const part of parts) {
    const data = part?.inlineData?.data ?? part?.inline_data?.data;
    if (!data) continue;
    if (typeof data === 'string') {
      out.push(new Uint8Array(Buffer.from(data, 'base64')));
    } else if (data instanceof Uint8Array) {
      out.push(data);
    } else if (ArrayBuffer.isView(data)) {
      out.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    }
  }
  return out;
}

export function startsParagraph(text: string): boolean {
  return PARAGRAPH_START_RE.test(text);
}

export function soundTag(name: string): string | null {
  const lower = String(name || '').trim().toLowerCase();
  if (!lower) return null;
  const stem = lower.endsWith('ing') ? lower.slice(0, -3) : lower;
  const candidates = [
    lower,
    lower.endsWith('s') ? lower.slice(0, -1) : lower,
    stem,
    `${stem}e`,
    `short ${lower}`,
  ];
  for (const candidate of candidates) {
    if (SOUNDS.has(candidate)) {
      return candidate;
    }
  }
  const words = lower.split(/\s+/);
  return words.length === 2 ? soundTag(words[1]) : null;
}

function hasAlphaNum(line: string): boolean {
  return /[\p{L}\p{N}]/u.test(line);
}

export function splitDirections(
  text: string,
  style: string,
  base = ''
): { segments: Array<[string, string]>; style: string } {
  const segments: Array<[string, string]> = [];
  let currentStyle = style;
  let spoken = '';

  const flush = () => {
    const line = spoken.replace(/[\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
    spoken = '';
    if (hasAlphaNum(line)) {
      segments.push([currentStyle, line]);
    }
  };

  let position = 0;
  BRACKET_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BRACKET_RE.exec(text)) !== null) {
    spoken += text.slice(position, match.index);
    position = match.index + match[0].length;
    const inner = match[1].trim();
    const sound = soundTag(inner);
    if (sound) {
      spoken += `<${sound}>`;
    } else if (!inner || DIRECTION_RE.test(inner)) {
      flush();
      currentStyle = BACK_TO_BASE.has(inner.toLowerCase()) ? base : inner;
    } else {
      spoken += ` ${inner} `;
    }
  }
  spoken += text.slice(position);
  flush();
  return { segments, style: currentStyle };
}

export function splitReply(
  text: string,
  style: string,
  base = ''
): { segments: Array<[string, string]>; style: string } {
  const segments: Array<[string, string]> = [];
  let currentStyle = style;
  const paragraphs = text.split(PARAGRAPH_BREAK_RE);
  for (let index = 0; index < paragraphs.length; index++) {
    if (index > 0) {
      currentStyle = base;
    }
    const res = splitDirections(paragraphs[index], currentStyle, base);
    currentStyle = res.style;
    for (const [partStyle, spoken] of res.segments) {
      if (segments.length > 0 && segments[segments.length - 1][0] === partStyle) {
        segments[segments.length - 1] = [partStyle, `${segments[segments.length - 1][1]} ${spoken}`];
      } else {
        segments.push([partStyle, spoken]);
      }
    }
  }
  return { segments, style: currentStyle };
}

// ── Reply Chunk Aggregator ───────────────────────────────────────────────────

export interface ReplyChunkAggregatorOptions {
  minChars: number;
  nextMinChars: number;
  maxHoldSecs: number;
  nowMs?: () => number;
}

export class ReplyChunkAggregator {
  private readonly _minChars: number;
  private readonly _nextMinChars: number;
  private readonly _maxHoldSecs: number;
  private readonly _nowMs: () => number;
  private _sent = 0;
  private _held = '';
  private _heldSinceMs = 0;
  private _buffer = '';

  constructor(options: ReplyChunkAggregatorOptions) {
    this._minChars = options.minChars;
    this._nextMinChars = options.nextMinChars;
    this._maxHoldSecs = options.maxHoldSecs;
    this._nowMs = options.nowMs ?? (() => Date.now());
  }

  get text(): string {
    return `${this._held}${this._buffer}`.trim();
  }

  /**
   * Splits completed sentences outside `[...]` brackets while leaving any incomplete
   * tail in `_buffer`.
   */
  private _drainCompleteSentences(): string[] {
    const out: string[] = [];
    let bracketDepth = 0;
    let start = 0;
    const buf = this._buffer;

    for (let i = 0; i < buf.length; i++) {
      const ch = buf[i];
      if (ch === '[') {
        bracketDepth += 1;
        continue;
      }
      if (ch === ']') {
        if (bracketDepth > 0) bracketDepth -= 1;
        continue;
      }
      if (bracketDepth > 0) continue;

      if (ch === '.' || ch === '!' || ch === '?' || ch === '।') {
        // Avoid splitting ellipses (`...`) mid-dots; emit at end of punctuation run followed by whitespace or paragraph break
        let end = i + 1;
        while (end < buf.length && (buf[end] === '.' || buf[end] === '!' || buf[end] === '?')) {
          end += 1;
        }
        const next = buf[end];
        if (next === ' ' || next === '\t' || next === '\n' || next === '\r') {
          const sentence = buf.slice(start, end);
          // Preserve leading paragraph break `\n\n` if present at sentence start
          const cleaned = sentence.startsWith('\n')
            ? '\n\n' + sentence.replace(/^\n+/, '').trim()
            : sentence.trim();
          if (cleaned) out.push(cleaned);
          // Consume single separating space, preserving paragraph breaks (`\n\n`) for the next sentence
          let nextStart = end;
          if (buf[nextStart] === ' ' || buf[nextStart] === '\t') {
            nextStart += 1;
          }
          start = nextStart;
          i = nextStart - 1;
        }
      }
    }

    this._buffer = buf.slice(start);
    return out;
  }

  aggregate(chunk: string): string[] {
    if (!chunk) return [];
    this._buffer += chunk;
    const ready: string[] = [];
    const sentences = this._drainCompleteSentences();

    for (const sentence of sentences) {
      if (this._sent === 0) {
        this._sent = 1;
        ready.push(sentence);
        continue;
      }
      if (!this._held) {
        this._heldSinceMs = this._nowMs();
      }
      const joiner = !this._held || sentence.startsWith('\n') ? '' : ' ';
      this._held += `${joiner}${sentence}`;
      const target = this._sent === 1 ? this._minChars : this._nextMinChars;
      if (this._held.length >= target) {
        ready.push(this._release());
      }
    }

    if (this._held && (this._nowMs() - this._heldSinceMs) / 1000 >= this._maxHoldSecs) {
      ready.push(this._release());
    }

    return ready;
  }

  private _release(): string {
    const held = this._held;
    this._held = '';
    this._sent += 1;
    return held;
  }

  flush(): string | null {
    const held = this._held;
    this._held = '';
    const rawTail = this._buffer;
    this._buffer = '';
    this._sent = 0;

    const tail = rawTail.startsWith('\n') ? '\n\n' + rawTail.replace(/^\n+/, '').trim() : rawTail.trim();
    const joiner = !held || !tail || tail.startsWith('\n') ? '' : ' ';
    const combined = `${held}${joiner}${tail}`;
    return combined.trim() ? combined : null;
  }

  handleInterruption(): void {
    this._held = '';
    this._buffer = '';
    this._sent = 0;
  }

  reset(): void {
    this._held = '';
    this._buffer = '';
    this._sent = 0;
  }
}

// ── Quota, Errors & Routing Lanes ────────────────────────────────────────────

export type GoogleErrorKind = 'rate' | 'daily' | 'auth' | 'other';

export class SpeechUnavailable extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'SpeechUnavailable';
    this.code = code;
  }
}

function statusCodeOf(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const obj = error as Record<string, unknown>;
  for (const name of ['code', 'statusCode', 'status_code', 'status']) {
    const val = obj[name];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  }
  return null;
}

export function classifyGoogleError(error: unknown): GoogleErrorKind {
  const text = String(error instanceof Error ? error.message : error || '').toLowerCase();
  const code = statusCodeOf(error);
  if (code === 429 || text.includes('resource_exhausted') || text.includes('quota')) {
    return text.includes('per_day') || text.includes('perday') || text.includes('per day') ? 'daily' : 'rate';
  }
  if (
    code === 401 ||
    code === 403 ||
    text.includes('api key not valid') ||
    text.includes('api_key_invalid') ||
    text.includes('permission_denied')
  ) {
    return 'auth';
  }
  return 'other';
}

const RETRY_IN_RE = /retry in (?:(\d+)h)?(?:(\d+)m)?([\d.]+)s/i;
const RETRY_DELAY_RE = /retrydelay\W{0,8}([\d.]+)s/i;
const QUOTA_LIMIT_RE = /limit:\s*(\d+)/i;

export function retrySecs(error: unknown): number | null {
  const text = String(error instanceof Error ? error.message : error || '');
  const m = text.match(RETRY_IN_RE);
  if (m) {
    const hours = Number(m[1] || 0);
    const minutes = Number(m[2] || 0);
    const seconds = Number(m[3] || 0);
    return hours * 3600 + minutes * 60 + seconds + 0.5;
  }
  const d = text.match(RETRY_DELAY_RE);
  return d ? Number(d[1]) + 0.5 : null;
}

export class SpeechBudget {
  readonly started: number[] = [];
  limit: number | null = null;
  limitAt = 0;
  dailyLimit: number | null = null;
  blockedUntil = 0;

  waitSecs(nowSecs: number): number {
    while (this.started.length > 0 && nowSecs - this.started[0] >= RATE_WINDOW_SECS) {
      this.started.shift();
    }
    if (this.limit !== null && nowSecs - this.limitAt >= LIMIT_MEMORY_SECS) {
      this.limit = null;
    }
    let wait = Math.max(0, this.blockedUntil - nowSecs);
    if (this.limit !== null && this.started.length >= this.limit) {
      wait = Math.max(wait, this.started[0] + RATE_WINDOW_SECS - nowSecs);
    }
    return wait;
  }

  hitLimit(error: unknown, nowSecs: number, daily: boolean): void {
    const text = String(error instanceof Error ? error.message : error || '');
    const told = text.match(QUOTA_LIMIT_RE);
    if (daily) {
      this.dailyLimit = told ? Number(told[1]) : null;
      this.blockedUntil = nowSecs + (retrySecs(error) ?? DAILY_QUOTA_BLOCK_SECS);
      return;
    }
    this.limit = Math.max(1, told ? Number(told[1]) : this.started.length - 1);
    this.limitAt = nowSecs;
    this.blockedUntil = nowSecs + (retrySecs(error) ?? DEFAULT_RETRY_SECS);
  }
}

const budgets = new Map<string, SpeechBudget>();

export function getSpeechBudget(key: string, model: string): SpeechBudget {
  const fingerprint = createHash('sha256').update(key).digest('hex').slice(0, 16);
  const mapKey = `${fingerprint}:${model}`;
  let b = budgets.get(mapKey);
  if (!b) {
    b = new SpeechBudget();
    budgets.set(mapKey, b);
  }
  return b;
}

export function clearSpeechBudgets(): void {
  budgets.clear();
}

export interface SpeechGenaiClient {
  getModel?(model: string): Promise<unknown>;
  generateContentStream(request: GeminiTtsRequest): AsyncIterable<any> | Promise<AsyncIterable<any>>;
  close?(): Promise<void> | void;
}

export interface SpeechLane {
  name: string;
  keyName: string;
  client: SpeechGenaiClient;
  model: string;
  budget: SpeechBudget;
}

export interface SpeechLanesOptions {
  keys: Array<[string, string]>;
  models: string[];
  makeClient?: (key: string) => SpeechGenaiClient;
  nowSecs?: () => number;
  sleepMs?: (ms: number) => Promise<void>;
}

export class SpeechLanes {
  private readonly _clients = new Map<string, SpeechGenaiClient>();
  private readonly _dead = new Map<string, string>();
  private readonly _lanes: SpeechLane[] = [];
  private readonly _nowSecs: () => number;
  private readonly _sleepMs: (ms: number) => Promise<void>;

  constructor(options: SpeechLanesOptions) {
    this._nowSecs = options.nowSecs ?? (() => Date.now() / 1000);
    this._sleepMs = options.sleepMs ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const makeClient =
      options.makeClient ??
      (() => {
        throw new SpeechUnavailable('gemini_client_missing', 'Speech client factory not configured');
      });

    const keyOf = new Map<string, string>();
    const seenKeys = new Set<string>();
    for (const [name, key] of options.keys) {
      if (key && !seenKeys.has(key)) {
        seenKeys.add(key);
        keyOf.set(name, key);
      }
    }

    for (const [name, key] of keyOf.entries()) {
      this._clients.set(name, makeClient(key));
    }

    const uniqueModels = Array.from(new Set(options.models.filter(Boolean)));
    for (const [keyName, client] of this._clients.entries()) {
      const rawKey = keyOf.get(keyName)!;
      uniqueModels.forEach((model, index) => {
        const laneName = index === 0 ? keyName : `${keyName}/alt`;
        this._lanes.push({
          name: laneName,
          keyName,
          client,
          model,
          budget: getSpeechBudget(rawKey, model),
        });
      });
    }

    if (this._lanes.length === 0) {
      throw new SpeechUnavailable('gemini_key_missing', 'Gemini key nahi hai');
    }
  }

  get primary(): SpeechLane {
    return this._lanes[0];
  }

  blockedSecs(): number {
    const now = this._nowSecs();
    const waits = this._lanes
      .filter((lane) => !this._dead.has(lane.keyName))
      .map((lane) => lane.budget.waitSecs(now));
    return waits.length > 0 ? Math.min(...waits) : 0.0;
  }

  async checkKey(): Promise<void> {
    const lane = this.primary;
    if (!lane.client.getModel) return;
    try {
      await lane.client.getModel(lane.model);
    } catch (error) {
      if (classifyGoogleError(error) === 'auth') {
        const detail = String(error instanceof Error ? error.message : error || '').slice(0, 200);
        this._dead.set(lane.keyName, detail);
        if (this._lanes.every((other) => this._dead.has(other.keyName))) {
          throw new SpeechUnavailable('gemini_key_invalid', detail);
        }
      }
    }
  }

  async *synthesize(
    build: (model: string) => GeminiTtsRequest,
    maxWait = MAX_WAIT_SECS
  ): AsyncGenerator<Uint8Array, void, void> {
    const skipped = new Set<string>();
    const reasons: string[] = [];
    const deadline = this._nowSecs() + maxWait;

    while (true) {
      const now = this._nowSecs();
      const openLanes = this._lanes.filter(
        (lane) => !skipped.has(lane.name) && !this._dead.has(lane.keyName)
      );
      if (openLanes.length === 0) {
        throw this._giveUp(reasons);
      }

      let bestLane = openLanes[0];
      let bestWait = bestLane.budget.waitSecs(now);
      for (let i = 1; i < openLanes.length; i++) {
        const w = openLanes[i].budget.waitSecs(now);
        if (w < bestWait) {
          bestWait = w;
          bestLane = openLanes[i];
        }
      }

      if (bestWait > 0) {
        if (now + bestWait > deadline) {
          throw this._giveUp(reasons.length > 0 ? reasons : ['rate'], bestWait);
        }
        await this._sleepMs((bestWait + 0.05) * 1000);
        continue;
      }

      bestLane.budget.started.push(now);
      let started = false;
      try {
        const stream = await bestLane.client.generateContentStream(build(bestLane.model));
        for await (const chunk of stream) {
          for (const audio of audioFromChunk(chunk)) {
            started = true;
            yield audio;
          }
        }
      } catch (error) {
        if (started) throw error;
        const kind = classifyGoogleError(error);
        reasons.push(kind);
        if (kind === 'rate' || kind === 'daily') {
          bestLane.budget.hitLimit(error, this._nowSecs(), kind === 'daily');
        } else if (kind === 'auth') {
          this._dead.set(
            bestLane.keyName,
            String(error instanceof Error ? error.message : error || '').slice(0, 200)
          );
        } else {
          skipped.add(bestLane.name);
        }
        continue;
      }

      if (started) return;
      skipped.add(bestLane.name);
      reasons.push('silent');
    }
  }

  private _giveUp(reasons: string[], wait = 0): SpeechUnavailable {
    if (this._dead.size > 0 && this._lanes.every((lane) => this._dead.has(lane.keyName))) {
      const firstDead = this._dead.values().next().value as string;
      return new SpeechUnavailable('gemini_key_invalid', firstDead);
    }
    const model = this.primary.model;
    if (reasons.includes('daily') || wait > RATE_WINDOW_SECS * 2) {
      const limit = this._lanes.find((l) => l.budget.dailyLimit !== null)?.budget.dailyLimit ?? null;
      const told = limit !== null ? ` (${limit} requests per day)` : '';
      return new SpeechUnavailable('gemini_daily_quota', `${model} reached this key's daily limit${told}.`);
    }
    if (reasons.includes('rate')) {
      const limit = this._lanes.find((l) => l.budget.limit !== null)?.budget.limit ?? null;
      const told = limit !== null ? ` (${limit} requests per minute)` : '';
      const again = wait > 0 ? ` It opens again in ${Math.ceil(wait)} s.` : '';
      return new SpeechUnavailable(
        'gemini_rate_limit',
        `${model} reached this key's per-minute limit${told}.${again}`
      );
    }
    return new SpeechUnavailable('gemini_voice_failed', `${model} returned no audio for this line.`);
  }

  async close(): Promise<void> {
    for (const client of this._clients.values()) {
      try {
        await client.close?.();
      } catch {
        // ignore
      }
    }
  }
}

// ── Speakers ─────────────────────────────────────────────────────────────────

export interface SpeechSpeaker {
  check(): Promise<void>;
  newReply(): Promise<void>;
  speak(text: string, style: string, maxWait?: number): AsyncGenerator<Uint8Array, void, void>;
  close(): Promise<void>;
}

export class KeySpeech implements SpeechSpeaker {
  private readonly _lanes: SpeechLanes;
  private readonly _voice: string;

  constructor(options: { lanes: SpeechLanes; voice: string }) {
    this._lanes = options.lanes;
    this._voice = options.voice;
  }

  async check(): Promise<void> {
    await this._lanes.checkKey();
  }

  async newReply(): Promise<void> {
    return;
  }

  blockedSecs(): number {
    return this._lanes.blockedSecs();
  }

  speak(text: string, style: string, maxWait = MAX_WAIT_SECS): AsyncGenerator<Uint8Array, void, void> {
    return this._lanes.synthesize(
      (model) => ttsRequest({ model, voice: this._voice, text, style }),
      maxWait
    );
  }

  async close(): Promise<void> {
    await this._lanes.close();
  }
}

export interface LiveSpeechSession {
  sendLine(prompt: string): Promise<void>;
  receive(): AsyncIterable<{ data?: Uint8Array; turnComplete?: boolean }>;
  close(): Promise<void> | void;
}

export interface LiveSpeechOptions {
  model: string;
  voice: string;
  connect: (config: { model: string; voice: string; systemInstruction: string }) => Promise<LiveSpeechSession>;
  nowSecs?: () => number;
  rotateAfterMs?: number;
}

export class LiveSpeech implements SpeechSpeaker {
  private readonly _options: LiveSpeechOptions;
  private readonly _nowSecs: () => number;
  private readonly _rotateAfterMs: number;
  private _session: LiveSpeechSession | null = null;
  private _openedAt = 0;
  private _used = false;
  private _connecting: Promise<LiveSpeechSession> | null = null;
  private _rotateTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: LiveSpeechOptions) {
    this._options = options;
    this._nowSecs = options.nowSecs ?? (() => Date.now() / 1000);
    this._rotateAfterMs = options.rotateAfterMs ?? LIVE_ROTATE_AFTER_SECS * 1000;
  }

  static unavailable(error: unknown): SpeechUnavailable {
    if (error instanceof SpeechUnavailable) return error;
    const raw = String(error instanceof Error ? error.message : error || '').replace(/\s+/g, ' ').trim();
    const detail = raw.slice(0, 200) || (error instanceof Error ? error.name : 'Error');
    const kind = classifyGoogleError(error);
    if (kind === 'auth') return new SpeechUnavailable('gemini_key_invalid', detail);
    if (kind === 'daily') return new SpeechUnavailable('gemini_daily_quota', detail);
    if (kind === 'rate') return new SpeechUnavailable('gemini_rate_limit', detail);
    return new SpeechUnavailable('gemini_voice_failed', detail);
  }

  async check(): Promise<void> {
    try {
      await this._ready();
    } catch (error) {
      throw LiveSpeech.unavailable(error);
    }
  }

  async newReply(): Promise<void> {
    if (this._used) {
      void this._reconnect();
    }
  }

  private async _closeSession(): Promise<void> {
    const session = this._session;
    this._session = null;
    if (session) {
      try {
        await session.close();
      } catch {
        // ignore
      }
    }
  }

  private _cancelRotation(): void {
    if (this._rotateTimer !== null) {
      clearTimeout(this._rotateTimer);
      this._rotateTimer = null;
    }
  }

  private _rotateSoon(): void {
    this._cancelRotation();
    this._rotateTimer = setTimeout(() => {
      this._rotateTimer = null;
      void this._reconnect();
    }, this._rotateAfterMs);
  }

  private _reconnect(): Promise<LiveSpeechSession> {
    this._cancelRotation();
    if (this._connecting) return this._connecting;
    this._session = null;
    this._connecting = (async () => {
      await this._closeSession();
      const session = await this._options.connect({
        model: this._options.model,
        voice: this._options.voice,
        systemInstruction: LIVE_MOUTH_INSTRUCTION,
      });
      this._session = session;
      this._openedAt = this._nowSecs();
      this._used = false;
      return session;
    })().finally(() => {
      this._connecting = null;
    });
    return this._connecting;
  }

  private async _ready(): Promise<LiveSpeechSession> {
    const expired =
      this._session !== null && this._nowSecs() - this._openedAt > LIVE_SESSION_MAX_AGE_SECS;
    if (this._session === null || expired) {
      return this._reconnect();
    }
    return this._session;
  }

  async *speak(text: string, style: string): AsyncGenerator<Uint8Array, void, void> {
    this._cancelRotation();
    let finished = false;
    try {
      let session: LiveSpeechSession;
      try {
        session = await this._ready();
        this._used = true;
        await session.sendLine(liveLine(text, style));
      } catch (error) {
        throw LiveSpeech.unavailable(error);
      }
      let gotAudio = false;
      for await (const msg of session.receive()) {
        if (msg.data && msg.data.length > 0) {
          gotAudio = true;
          yield msg.data;
        }
        if (msg.turnComplete) {
          finished = true;
          break;
        }
      }
      if (!gotAudio) {
        throw new SpeechUnavailable(
          'gemini_voice_failed',
          `${this._options.model} returned no audio for this line.`
        );
      }
    } finally {
      if (finished && this._nowSecs() - this._openedAt <= LIVE_SESSION_MAX_AGE_SECS) {
        this._rotateSoon();
      } else {
        void this._reconnect();
      }
    }
  }

  async close(): Promise<void> {
    this._cancelRotation();
    this._connecting = null;
    await this._closeSession();
  }
}

export type ExpressiveNotifyFn = (payload: {
  type: 'stonic-voice';
  voice: 'standard';
  why: 'rate' | 'daily';
}) => Promise<void> | void;

export class ExpressiveSpeech implements SpeechSpeaker {
  private readonly _key: KeySpeech;
  private readonly _makeStandard: () => SpeechSpeaker;
  private readonly _notify?: ExpressiveNotifyFn;
  private _standard: SpeechSpeaker | null = null;
  private _told: '' | 'rate' | 'daily' = '';

  constructor(options: {
    key: KeySpeech;
    makeStandard: () => SpeechSpeaker;
    notify?: ExpressiveNotifyFn;
  }) {
    this._key = options.key;
    this._makeStandard = options.makeStandard;
    this._notify = options.notify;
  }

  private _standardSpeaker(): SpeechSpeaker {
    if (!this._standard) {
      this._standard = this._makeStandard();
    }
    return this._standard;
  }

  async check(): Promise<void> {
    await this._key.check();
    if (this._key.blockedSecs() > RATE_WINDOW_SECS * 2) {
      await this._standardSpeaker().check();
    }
  }

  async newReply(): Promise<void> {
    await this._key.newReply();
    if (this._standard) {
      await this._standard.newReply();
    }
  }

  private async _tell(why: 'rate' | 'daily'): Promise<void> {
    if (this._told === why || this._told === 'daily') return;
    this._told = why;
    if (this._notify) {
      try {
        await this._notify({ type: 'stonic-voice', voice: 'standard', why });
      } catch {
        // Notification failure must not block voice output
      }
    }
  }

  async *speak(text: string, style: string): AsyncGenerator<Uint8Array, void, void> {
    let started = false;
    let fallbackWhy: 'rate' | 'daily' | null = null;
    try {
      for await (const audio of this._key.speak(text, style, STANDARD_INSTEAD_AFTER_SECS)) {
        started = true;
        yield audio;
      }
      return;
    } catch (error) {
      if (started || !(error instanceof SpeechUnavailable) || !(error.code in LIMIT_CODES)) {
        throw error;
      }
      fallbackWhy = LIMIT_CODES[error.code];
    }

    await this._tell(fallbackWhy);
    for await (const audio of this._standardSpeaker().speak(text, style)) {
      yield audio;
    }
  }

  async close(): Promise<void> {
    await this._key.close();
    if (this._standard) {
      await this._standard.close();
    }
  }
}

// ── Directed TTS Service ─────────────────────────────────────────────────────

export interface DirectedTtsFrame {
  type: 'audio' | 'error';
  audio?: Uint8Array;
  sampleRate?: number;
  style?: string;
  spoken?: string;
  error?: string;
  contextId?: string;
}

export class GeminiDirectedTtsService {
  private readonly _speaker: SpeechSpeaker;
  private readonly _baseStyle: string;
  private readonly _aggregator: ReplyChunkAggregator;
  private readonly _sampleRate: number;
  private readonly _chunkSize: number;
  private _style: string;

  constructor(options: {
    speaker: SpeechSpeaker;
    style?: string;
    chunkMinChars?: number;
    chunkNextMinChars?: number;
    chunkMaxHoldSecs?: number;
    sampleRate?: number;
    chunkSize?: number;
    nowMs?: () => number;
  }) {
    this._speaker = options.speaker;
    this._baseStyle = (options.style || '').trim();
    this._style = this._baseStyle;
    this._sampleRate = options.sampleRate ?? 24_000;
    this._chunkSize = options.chunkSize || this._sampleRate;
    this._aggregator = new ReplyChunkAggregator({
      minChars: options.chunkMinChars ?? 220,
      nextMinChars: options.chunkNextMinChars ?? 400,
      maxHoldSecs: options.chunkMaxHoldSecs ?? 1.0,
      nowMs: options.nowMs,
    });
  }

  get currentStyle(): string {
    return this._style;
  }

  async check(): Promise<string | null> {
    try {
      await this._speaker.check();
      return null;
    } catch (error) {
      if (error instanceof SpeechUnavailable) {
        return `stonic:${error.code}: ${error.message}`;
      }
      return `Voice error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  async onTurnContextCreated(): Promise<void> {
    this._style = this._baseStyle;
    this._aggregator.reset();
    await this._speaker.newReply();
  }

  async *pushText(delta: string, contextId?: string): AsyncGenerator<DirectedTtsFrame, void, void> {
    for (const chunk of this._aggregator.aggregate(delta)) {
      yield* this.synthesizeChunk(chunk, contextId);
    }
  }

  async *flush(contextId?: string): AsyncGenerator<DirectedTtsFrame, void, void> {
    const tail = this._aggregator.flush();
    if (tail) {
      yield* this.synthesizeChunk(tail, contextId);
    }
  }

  async *synthesizeChunk(text: string, contextId?: string): AsyncGenerator<DirectedTtsFrame, void, void> {
    if (startsParagraph(text)) {
      this._style = this._baseStyle;
    }
    const split = splitReply(text, this._style, this._baseStyle);
    this._style = split.style;

    try {
      for (const [style, spoken] of split.segments) {
        let buffer = new Uint8Array(0);
        for await (const audio of this._speaker.speak(spoken, style)) {
          const combined = new Uint8Array(buffer.length + audio.length);
          combined.set(buffer, 0);
          combined.set(audio, buffer.length);
          buffer = combined;

          while (buffer.length >= this._chunkSize) {
            const piece = buffer.slice(0, this._chunkSize);
            buffer = buffer.slice(this._chunkSize);
            yield {
              type: 'audio',
              audio: piece,
              sampleRate: this._sampleRate,
              style,
              spoken,
              contextId,
            };
          }
        }
        const evenLen = buffer.length - (buffer.length % 2);
        if (evenLen > 0) {
          yield {
            type: 'audio',
            audio: buffer.slice(0, evenLen),
            sampleRate: this._sampleRate,
            style,
            spoken,
            contextId,
          };
        }
      }
    } catch (error) {
      if (error instanceof SpeechUnavailable) {
        yield { type: 'error', error: `stonic:${error.code}: ${error.message}`, contextId };
      } else {
        yield {
          type: 'error',
          error: `Voice error: ${error instanceof Error ? error.message : String(error)}`,
          contextId,
        };
      }
    }
  }

  handleInterruption(): void {
    this._aggregator.handleInterruption();
  }

  async close(): Promise<void> {
    await this._speaker.close();
  }
}
