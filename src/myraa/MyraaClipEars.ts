/**
 * MyraaClipEars — Mapped from Stonic `clip_ears.py`
 *
 * Push-to-talk ears: records the entire turn's PCM16 audio clip between
 * `proposed_user_started_speaking` and `proposed_user_stopped_speaking`,
 * waits `GRACE_SECS` for trailing WebRTC/mic audio, trims leading/trailing
 * silence (keeping `TRIM_MARGIN_SECS` padding), encodes Opus (when an Opus
 * encoder is attached) or WAV (`pcmToWav`), and performs one-shot verbatim
 * transcription via `CloudClipTranscriber` or `DirectClipTranscriber`
 * (`gemini-3.5-transcribe`).
 */

import { GoogleGenAI } from '@google/genai';
import { describeDenial } from './MyraaCloud';
import { classifyGoogleError } from './MyraaGeminiTts';

export const TRANSCRIBE_PATH = '/v1/voice-beta/transcribe';
export const SAMPLE_RATE = 16_000;

export const GRACE_SECS = 0.12;
export const MAX_CLIP_SECS = 125.0;
export const MIN_CLIP_SECS = 0.2;
export const SILENT_PEAK = 50;

export const TIMEOUT_SECS = 15.0;
export const CONNECT_TIMEOUT_SECS = 8.0;
export const REWARM_AFTER_SECS = 60.0;
export const KEEP_ALIVE_SECS = 300.0;

export const TRIM_MARGIN_SECS = 0.25;
export const TRIM_FRAME_SECS = 0.02;
export const TRIM_RELATIVE = 0.02;
export const TRIM_FLOOR_RMS = 120.0;

export const PERMANENT_CLOUD_CODES = new Set(['cloud_signin', 'cloud_no_plan', 'cloud_limit']);

export class ClipError extends Error {
  readonly code: string;
  readonly detail: string;
  readonly permanent: boolean;

  constructor(code: string, detail = '', options?: { permanent?: boolean }) {
    super(detail || code);
    this.name = 'ClipError';
    this.code = code;
    this.detail = detail;
    this.permanent = Boolean(options?.permanent);
  }
}

export interface ClipTranscriber {
  warm(): Promise<void>;
  transcribe(audio: Uint8Array, mime: string, vocabulary: string[]): Promise<string>;
  close(): Promise<void>;
}

export interface ClipTurnListener {
  clipPending(): void;
  clipDone(heard: boolean): Promise<void> | void;
}

export type OpusEncoderFn = (pcm: Uint8Array, sampleRate: number) => Promise<Uint8Array> | Uint8Array;

export interface CloudDenialInfo {
  code: string;
  message: string;
}

export function describeCloudDenial(status: number, body: unknown): CloudDenialInfo {
  const err = describeDenial(status, body as Uint8Array | string | Record<string, unknown> | null | undefined);
  return { code: err.code, message: err.message };
}

export function classifyDirectClipError(error: unknown): { code: string; permanent: boolean; detail: string } {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error || 'Unknown error');
  const kind = classifyGoogleError(error);
  if (kind === 'auth') {
    return { code: 'gemini_key', permanent: true, detail: detail.slice(0, 300) };
  }
  if (kind === 'daily') {
    return { code: 'gemini_daily_quota', permanent: true, detail: detail.slice(0, 300) };
  }
  if (kind === 'rate') {
    return { code: 'gemini_rate_limit', permanent: false, detail: detail.slice(0, 300) };
  }
  return { code: 'network', permanent: false, detail: detail.slice(0, 300) };
}

// ── Audio Shape Helpers ──────────────────────────────────────────────────────

export function pcmToWav(pcm: Uint8Array, rate = SAMPLE_RATE): Uint8Array {
  const dataLen = pcm.byteLength;
  const buf = new ArrayBuffer(44 + dataLen);
  const view = new DataView(buf);
  const out = new Uint8Array(buf);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataLen, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); // byteRate = rate * channels * 2
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // bitsPerSample
  writeAscii(36, 'data');
  view.setUint32(40, dataLen, true);
  out.set(pcm, 44);
  return out;
}

export async function encodeClip(
  pcm: Uint8Array,
  rate = SAMPLE_RATE,
  opusEncoder?: OpusEncoderFn
): Promise<{ audio: Uint8Array; mime: string }> {
  if (opusEncoder) {
    try {
      const encoded = await opusEncoder(pcm, rate);
      if (
        encoded.byteLength >= 4 &&
        encoded[0] === 0x4f &&
        encoded[1] === 0x67 &&
        encoded[2] === 0x67 &&
        encoded[3] === 0x53
      ) {
        return { audio: encoded, mime: 'audio/ogg' };
      }
    } catch {
      // Fall back cleanly to WAV when Opus encoding fails
    }
  }
  return { audio: pcmToWav(pcm, rate), mime: 'audio/wav' };
}

function readInt16Sample(pcm: Uint8Array, sampleIndex: number): number {
  const byteIdx = sampleIndex * 2;
  const lo = pcm[byteIdx];
  const hi = pcm[byteIdx + 1];
  const raw = lo | (hi << 8);
  return raw >= 0x8000 ? raw - 0x10000 : raw;
}

function writeInt16Sample(out: Uint8Array, sampleIndex: number, value: number): void {
  const clamped = Math.max(-32768, Math.min(32767, Math.round(value)));
  const unsigned = clamped < 0 ? clamped + 0x10000 : clamped;
  const byteIdx = sampleIndex * 2;
  out[byteIdx] = unsigned & 0xff;
  out[byteIdx + 1] = (unsigned >> 8) & 0xff;
}

export function trimSilence(pcm: Uint8Array, rate = SAMPLE_RATE): Uint8Array {
  const sampleCount = Math.floor(pcm.byteLength / 2);
  const step = Math.max(1, Math.floor(rate * TRIM_FRAME_SECS));
  const frameCount = Math.floor(sampleCount / step);
  if (frameCount < 3) {
    return pcm;
  }

  const rms = new Float64Array(frameCount);
  let maxRms = 0;
  for (let f = 0; f < frameCount; f += 1) {
    let sumSq = 0;
    const base = f * step;
    for (let i = 0; i < step; i += 1) {
      const s = readInt16Sample(pcm, base + i);
      sumSq += s * s;
    }
    const val = Math.sqrt(sumSq / step);
    rms[f] = val;
    if (val > maxRms) maxRms = val;
  }

  const threshold = Math.max(TRIM_FLOOR_RMS, maxRms * TRIM_RELATIVE);
  let firstLoud = -1;
  let lastLoud = -1;
  for (let f = 0; f < frameCount; f += 1) {
    if (rms[f] >= threshold) {
      if (firstLoud === -1) firstLoud = f;
      lastLoud = f;
    }
  }
  if (firstLoud === -1) {
    return pcm;
  }

  const margin = Math.floor(TRIM_MARGIN_SECS / TRIM_FRAME_SECS);
  const firstFrame = Math.max(0, firstLoud - margin);
  const lastFrame = Math.min(frameCount, lastLoud + 1 + margin);
  const startByte = firstFrame * step * 2;
  const endByte = lastFrame >= frameCount ? pcm.byteLength : lastFrame * step * 2;
  return pcm.slice(startByte, endByte);
}

export function resamplePcm16(pcm: Uint8Array, rate: number): Uint8Array {
  if (rate === SAMPLE_RATE || pcm.byteLength < 2 || rate <= 0) {
    return pcm;
  }
  const inCount = Math.floor(pcm.byteLength / 2);
  if (inCount <= 1) {
    return pcm;
  }
  const outCount = Math.max(1, Math.floor((inCount * SAMPLE_RATE) / rate));
  const out = new Uint8Array(outCount * 2);
  for (let i = 0; i < outCount; i += 1) {
    const pos = outCount === 1 ? 0 : (i * (inCount - 1)) / (outCount - 1);
    const idx0 = Math.floor(pos);
    const idx1 = Math.min(inCount - 1, idx0 + 1);
    const frac = pos - idx0;
    const s0 = readInt16Sample(pcm, idx0);
    const s1 = readInt16Sample(pcm, idx1);
    writeInt16Sample(out, i, s0 + (s1 - s0) * frac);
  }
  return out;
}

export function isClipSilent(pcm: Uint8Array): boolean {
  const sampleCount = Math.floor(pcm.byteLength / 2);
  if (sampleCount === 0) return true;
  let peak = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const abs = Math.abs(readInt16Sample(pcm, i));
    if (abs > peak) peak = abs;
    if (peak >= SILENT_PEAK) return false;
  }
  return peak < SILENT_PEAK;
}

export class ClipBuffer {
  readonly startedMs: number;
  endingMs: number | null = null;
  private readonly _chunks: Uint8Array[] = [];
  private _byteLength = 0;
  private readonly _maxBytes = Math.floor(MAX_CLIP_SECS * SAMPLE_RATE) * 2;

  constructor(startedMs = performance.now()) {
    this.startedMs = startedMs;
  }

  add(audio: Uint8Array, rate = SAMPLE_RATE): void {
    if (!audio || audio.byteLength === 0 || this._byteLength >= this._maxBytes) {
      return;
    }
    const resampled = resamplePcm16(audio, rate);
    const remaining = this._maxBytes - this._byteLength;
    const slice = resampled.byteLength <= remaining ? resampled : resampled.subarray(0, remaining);
    this._chunks.push(slice);
    this._byteLength += slice.byteLength;
  }

  get byteLength(): number {
    return this._byteLength;
  }

  get seconds(): number {
    return this._byteLength / 2 / SAMPLE_RATE;
  }

  toUint8Array(): Uint8Array {
    if (this._chunks.length === 1) return this._chunks[0];
    const out = new Uint8Array(this._byteLength);
    let offset = 0;
    for (const chunk of this._chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }

  silent(): boolean {
    if (this._byteLength === 0) return true;
    for (const chunk of this._chunks) {
      if (!isClipSilent(chunk)) return false;
    }
    return true;
  }
}

// ── Transcribers: Cloud Gateway & Direct Gemini ──────────────────────────────

export interface CloudClipTranscriberOptions {
  url: string;
  token: string;
  timeoutSecs?: number;
  fetchImpl?: typeof fetch;
}

export class CloudClipTranscriber implements ClipTranscriber {
  private readonly _baseUrl: string;
  private readonly _token: string;
  private readonly _timeoutMs: number;
  private readonly _fetch: typeof fetch;
  private _warmController: AbortController | null = null;
  private _closed = false;

  constructor(options: CloudClipTranscriberOptions) {
    this._baseUrl = options.url.replace(/\/+$/, '');
    this._token = options.token;
    this._timeoutMs = Math.max(100, (options.timeoutSecs ?? TIMEOUT_SECS) * 1000);
    this._fetch = options.fetchImpl ?? fetch;
  }

  async warm(): Promise<void> {
    if (this._closed) return;
    const controller = new AbortController();
    this._warmController = controller;
    const timer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_SECS * 1000);
    try {
      await this._fetch(`${this._baseUrl}/health`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this._token}` },
        signal: controller.signal,
      });
    } catch {
      // Non-fatal connection pre-warm
    } finally {
      clearTimeout(timer);
      if (this._warmController === controller) {
        this._warmController = null;
      }
    }
  }

  async transcribe(audio: Uint8Array, mime: string, vocabulary: string[]): Promise<string> {
    if (this._closed) {
      throw new ClipError('network', 'Transcriber closed');
    }
    const payload: Record<string, unknown> = {
      audio: Buffer.from(audio).toString('base64'),
      mime,
    };
    if (vocabulary.length > 0) {
      payload.vocabulary = vocabulary;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this._timeoutMs);
    let response: Response;
    try {
      response = await this._fetch(`${this._baseUrl}${TRANSCRIBE_PATH}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this._token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (error) {
      const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      throw new ClipError('network', msg.slice(0, 200));
    } finally {
      clearTimeout(timer);
    }

    if (response.status !== 200) {
      if (response.status === 404) {
        throw new ClipError('cloud_unavailable', 'Stonic Cloud does not have push-to-talk transcription yet.');
      }
      const rawBody = await response.text().catch(() => '');
      const denial = describeCloudDenial(response.status, rawBody);
      throw new ClipError(denial.code, denial.message, {
        permanent: PERMANENT_CLOUD_CODES.has(denial.code),
      });
    }

    let data: Record<string, unknown>;
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new ClipError('cloud_unavailable', 'Stonic Cloud returned an unreadable transcript.');
    }
    return String(data?.text ?? '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .join(' ');
  }

  async close(): Promise<void> {
    this._closed = true;
    this._warmController?.abort();
    this._warmController = null;
  }
}

export interface DirectClipTranscriberOptions {
  apiKey: string;
  model: string;
  languages: string[];
  timeoutSecs?: number;
  client?: {
    models: {
      generateContent: (req: any) => Promise<any>;
    };
  };
}

export class DirectClipTranscriber implements ClipTranscriber {
  private readonly _model: string;
  private readonly _languages: string[];
  private readonly _timeoutMs: number;
  private readonly _client: {
    models: {
      generateContent: (req: any) => Promise<any>;
    };
  };

  constructor(options: DirectClipTranscriberOptions) {
    this._model = options.model;
    this._languages = [...options.languages];
    this._timeoutMs = Math.max(100, (options.timeoutSecs ?? TIMEOUT_SECS) * 1000);
    this._client =
      options.client ??
      new GoogleGenAI({
        apiKey: options.apiKey,
        apiVersion: 'v1beta',
        httpOptions: { timeout: this._timeoutMs },
      });
  }

  async warm(): Promise<void> {
    // Direct SDK establishes connection on demand
  }

  async transcribe(audio: Uint8Array, mime: string, vocabulary: string[]): Promise<string> {
    const audioTranscriptionConfig: Record<string, unknown> = {};
    if (this._languages.length > 0) {
      audioTranscriptionConfig.languageCodes = this._languages;
    }
    if (vocabulary.length > 0) {
      audioTranscriptionConfig.customVocabulary = vocabulary;
    }

    let response: any;
    try {
      response = await this._client.models.generateContent({
        model: this._model,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: mime,
                  data: Buffer.from(audio).toString('base64'),
                },
              },
            ],
          },
        ],
        config: {
          audioTranscriptionConfig,
        },
      });
    } catch (error) {
      const classified = classifyDirectClipError(error);
      throw new ClipError(classified.code, classified.detail, { permanent: classified.permanent });
    }

    const parts: string[] = [];
    const candidate = response?.candidates?.[0];
    const candidateParts = candidate?.content?.parts;
    if (Array.isArray(candidateParts)) {
      for (const part of candidateParts) {
        if (typeof part?.text === 'string' && part.text.trim()) {
          parts.push(part.text);
        }
      }
    } else if (typeof response?.text === 'string' && response.text.trim()) {
      parts.push(response.text);
    }
    return parts.join(' ').trim().split(/\s+/).filter(Boolean).join(' ');
  }

  async close(): Promise<void> {
    // No persistent socket to tear down on REST SDK client
  }
}

// ── Push-to-Talk ClipSTTService ──────────────────────────────────────────────

export type ClipInputFrame =
  | { type: 'proposed_user_started_speaking' }
  | { type: 'proposed_user_stopped_speaking' }
  | { type: 'input_audio_raw'; audio: Uint8Array; sampleRate?: number };

export interface TranscriptionFrame {
  type: 'transcription';
  text: string;
  userId: string;
  timestamp: string;
  finalized: true;
}

export interface ClipSTTServiceOptions {
  transcriber: ClipTranscriber;
  vocabulary?: string[] | null;
  turnListener?: ClipTurnListener | null;
  notify?: ((data: Record<string, unknown>) => Promise<void> | void) | null;
  onTranscription?: ((frame: TranscriptionFrame) => Promise<void> | void) | null;
  onError?: ((message: string) => Promise<void> | void) | null;
  opusEncoder?: OpusEncoderFn;
  userId?: string;
  graceSecs?: number;
  timeoutSecs?: number;
  nowMonoSecs?: () => number;
}

export class ClipSTTService {
  private readonly _transcriber: ClipTranscriber;
  private readonly _vocabulary: string[];
  private readonly _turnListener: ClipTurnListener | null;
  private readonly _notify: ((data: Record<string, unknown>) => Promise<void> | void) | null;
  private readonly _onTranscription: ((frame: TranscriptionFrame) => Promise<void> | void) | null;
  private readonly _onError: ((message: string) => Promise<void> | void) | null;
  private readonly _opusEncoder?: OpusEncoderFn;
  private readonly _userId: string;
  private readonly _graceSecs: number;
  private readonly _timeoutSecs: number;
  private readonly _nowMonoSecs: () => number;

  private _clip: ClipBuffer | null = null;
  private _lockChain: Promise<void> = Promise.resolve();
  private readonly _jobs = new Set<Promise<void>>();
  private _cancelled = false;
  private _lastCallMono = 0;
  clipsDone = 0;

  constructor(options: ClipSTTServiceOptions) {
    this._transcriber = options.transcriber;
    this._vocabulary = (options.vocabulary ?? [])
      .map((w) => String(w).trim())
      .filter(Boolean)
      .slice(0, 24);
    this._turnListener = options.turnListener ?? null;
    this._notify = options.notify ?? null;
    this._onTranscription = options.onTranscription ?? null;
    this._onError = options.onError ?? null;
    this._opusEncoder = options.opusEncoder;
    this._userId = options.userId ?? 'user';
    this._graceSecs = options.graceSecs ?? GRACE_SECS;
    this._timeoutSecs = options.timeoutSecs ?? TIMEOUT_SECS;
    this._nowMonoSecs = options.nowMonoSecs ?? (() => performance.now() / 1000);
  }

  get hasActiveClip(): boolean {
    return this._clip !== null;
  }

  async start(): Promise<void> {
    this._cancelled = false;
    this._spawn(this._warm());
  }

  async stop(): Promise<void> {
    await this._dropJobs();
    await this._transcriber.close();
  }

  async cancel(): Promise<void> {
    await this._dropJobs();
    await this._transcriber.close();
  }

  processAudioFrame(audio: Uint8Array, sampleRate = SAMPLE_RATE): void {
    const clip = this._clip;
    if (clip && audio && audio.byteLength > 0) {
      clip.add(audio, sampleRate || SAMPLE_RATE);
    }
  }

  processFrame(frame: ClipInputFrame, direction: 'downstream' | 'upstream' = 'downstream'): void {
    if (direction !== 'downstream') return;
    if (frame.type === 'proposed_user_started_speaking') {
      this._begin();
    } else if (frame.type === 'proposed_user_stopped_speaking') {
      this._end();
    } else if (frame.type === 'input_audio_raw') {
      this.processAudioFrame(frame.audio, frame.sampleRate);
    }
  }

  private _begin(): void {
    const current = this._clip;
    if (current && current.endingMs === null) {
      return; // duplicate start while turn already open
    }
    const now = this._nowMonoSecs();
    this._clip = new ClipBuffer(now * 1000);
    if (now - this._lastCallMono > REWARM_AFTER_SECS) {
      this._lastCallMono = now;
      this._spawn(this._warm());
    }
  }

  private _end(): void {
    const clip = this._clip;
    if (!clip || clip.endingMs !== null) {
      return;
    }
    clip.endingMs = this._nowMonoSecs() * 1000;
    if (this._turnListener) {
      this._turnListener.clipPending();
    }
    this._spawn(this._finish(clip));
  }

  private _withLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this._lockChain.then(fn, fn);
    this._lockChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private async _finish(clip: ClipBuffer): Promise<void> {
    let activeClip: ClipBuffer | null = clip;
    let heard = false;
    try {
      if (this._graceSecs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this._graceSecs * 1000));
      }
      if (this._cancelled) return;
      if (this._clip === activeClip) {
        this._clip = null;
      }

      await this._withLock(async () => {
        if (this._cancelled || !activeClip) return;
        const text = await this._transcribe(activeClip);
        heard = Boolean(text);
        if (this._turnListener) {
          await this._turnListener.clipDone(heard);
          activeClip = null;
        }
        if (text && this._onTranscription) {
          await this._onTranscription({
            type: 'transcription',
            text,
            userId: this._userId,
            timestamp: new Date().toISOString(),
            finalized: true,
          });
        }
      });
    } finally {
      if (activeClip !== null && this._turnListener && !this._cancelled) {
        try {
          await this._turnListener.clipDone(heard);
        } catch {
          // ignore cleanup listener failure
        }
      }
    }
  }

  private async _transcribe(clip: ClipBuffer): Promise<string> {
    const seconds = clip.seconds;
    if (seconds < MIN_CLIP_SECS || clip.silent()) {
      return '';
    }
    const pcm = trimSilence(clip.toUint8Array());
    const { audio, mime } = await encodeClip(pcm, SAMPLE_RATE, this._opusEncoder);

    for (const attempt of [1, 2] as const) {
      if (this._cancelled) return '';
      let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
      try {
        this._lastCallMono = this._nowMonoSecs();
        const text = await Promise.race([
          this._transcriber.transcribe(audio, mime, this._vocabulary),
          new Promise<string>((_, reject) => {
            timeoutHandle = setTimeout(() => {
              reject(new ClipError('network', 'transcription timed out'));
            }, this._timeoutSecs * 1000);
          }),
        ]);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        this.clipsDone += 1;
        return text;
      } catch (err) {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        const failure =
          err instanceof ClipError
            ? err
            : new ClipError('network', err instanceof Error ? err.message : String(err));

        if (failure.permanent) {
          if (this._onError) {
            await this._onError(`stonic:${failure.code}: ${failure.detail}`);
          }
          return '';
        }
        if (attempt === 1) {
          continue;
        }
        await this._tell({ type: 'stonic-unheard', code: failure.code });
        return '';
      }
    }
    return '';
  }

  private async _tell(data: Record<string, unknown>): Promise<void> {
    if (!this._notify) return;
    try {
      await this._notify(data);
    } catch {
      // Non-fatal UI notification failure
    }
  }

  private async _warm(): Promise<void> {
    this._lastCallMono = this._nowMonoSecs();
    try {
      await this._transcriber.warm();
    } catch {
      // Non-fatal warm failure
    }
  }

  private _spawn(promise: Promise<void>): void {
    const tracked = promise.catch(() => undefined).finally(() => {
      this._jobs.delete(tracked);
    });
    this._jobs.add(tracked);
  }

  private async _dropJobs(): Promise<void> {
    this._cancelled = true;
    this._clip = null;
    if (this._jobs.size > 0) {
      await Promise.allSettled(Array.from(this._jobs));
    }
    this._jobs.clear();
  }
}
