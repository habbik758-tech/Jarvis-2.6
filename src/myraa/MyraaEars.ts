/**
 * MyraaEars — Mapped from Stonic `ears.py`
 *
 * Seamless live Gemini STT (`SeamlessGeminiSTTService`) designed to span beyond
 * Google's ~10 minute Live transcription WebSocket ceiling without cutting off
 * user speech or leaking silence tokens:
 *   - Proactive 7-minute standby line rotation + `go_away` deadline tracking.
 *   - 4 switch modes: `quiet` (0.5s preroll), `pause` (sentence gap, 0.1s preroll,
 *     retains old finals), `replay` (continuous long utterance replayed from 45s ring),
 *     and `split` (inter-word RMS energy dip).
 *   - Break-before-make fallback (`_swapInPlace`) when provider limits concurrent lines.
 *   - Unfinished-interim watchdog (`NUDGE_AFTER_SECS = 1.0`, `STALL_AFTER_SECS = 2.5`).
 *   - Silence gate (`SpeechGate` / `GateSettings`) sending only active speech + preroll
 *     plus `10s` idle `0.1s` silence pings to prevent Google 1008 idle disconnects.
 */

import { isPermanent as isPermanentByErrors, isRateLimited as isRateLimitedByErrors } from './MyraaErrors';
import { classifyGoogleError } from './MyraaGeminiTts';

export const ROTATE_AFTER_SECS = 7 * 60;
export const FORCE_AFTER_SECS = 9 * 60;
export const HARD_AFTER_SECS = 9 * 60 + 15;
export const GO_AWAY_MARGIN_SECS = 10.0;
export const GO_AWAY_DEFAULT_SECS = 30.0;

export const QUIET_SECS = 0.6;
export const PREROLL_SECS = 0.5;
export const PAUSE_PREROLL_SECS = 0.1;
export const FINAL_WAIT_SECS = 4.0;
export const REPLAY_MAX_SECS = 30.0;
export const RING_SECS = 45.0;

export const IDLE_PING_SECS = 10.0;
export const PING_AUDIO_SECS = 0.1;
export const RETIRE_GRACE_SECS = 2.0;
export const RETIRE_MAX_SECS = 8.0;
export const STANDBY_RETRY_SECS = 5.0;
export const STANDBY_MAX_AGE_SECS = 4 * 60;
export const CONNECT_TIMEOUT_SECS = 15.0;
export const RECOVER_DELAYS_SECS = [0.0, 0.5, 1.0, 2.0, 4.0, 8.0] as const;

export const REPLAY_CHUNK_SECS = 0.1;
export const GAP_FLOOR_RMS = 200.0;
export const GAP_SPEECH_RATIO = 0.2;
export const SPLIT_WAIT_SECS = 10.0;
export const NUDGE_AFTER_SECS = 1.0;
export const STALL_AFTER_SECS = 2.5;
export const STALL_COOLDOWN_SECS = 30.0;
export const TICK_SECS = 0.2;

export function parseSeconds(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const match = String(value).match(/^\s*([0-9]+(?:\.[0-9]+)?)\s*s?\s*$/);
  return match ? Number(match[1]) : null;
}

export function pcmRms(audio: Uint8Array): number {
  const usable = Math.floor(audio.byteLength / 2) * 2;
  if (usable < 2) return 0;
  let sumSq = 0;
  const count = usable / 2;
  for (let i = 0; i < count; i += 1) {
    const lo = audio[i * 2];
    const hi = audio[i * 2 + 1];
    const raw = lo | (hi << 8);
    const sample = raw >= 0x8000 ? raw - 0x10000 : raw;
    sumSq += sample * sample;
  }
  return Math.sqrt(sumSq / count);
}

export function shortErrorText(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? '');
  return raw.replace(/\s+/g, ' ').trim().slice(0, 300) || 'Error';
}

export function isPermanentError(text: string, cloud = false): boolean {
  if (isPermanentByErrors(text, { cloud })) {
    return true;
  }
  const low = text.toLowerCase();
  if (cloud && (low.includes('cloud_signin') || low.includes('cloud_no_plan') || low.includes('cloud_limit'))) {
    return true;
  }
  if (low.includes('401') || low.includes('403') || (cloud && low.includes('402'))) {
    return true;
  }
  const kind = classifyGoogleError(text);
  return kind === 'auth' || kind === 'daily';
}

export function isRateLimitedError(text: string, cloud = false): boolean {
  if (isRateLimitedByErrors(text, { cloud })) {
    return true;
  }
  const low = text.toLowerCase();
  if (low.includes('429') || low.includes('concurrent') || low.includes('session limit')) {
    return true;
  }
  return !cloud && classifyGoogleError(text) === 'rate';
}

export interface GateSettings {
  enabled: boolean;
  confidence: number;
  minVolume: number;
  startSecs: number;
  hangoverSecs: number;
  prerollSecs: number;
}

export function defaultGateSettings(overrides: Partial<GateSettings> = {}): GateSettings {
  return {
    enabled: overrides.enabled ?? true,
    confidence: overrides.confidence ?? 0.5,
    minVolume: overrides.minVolume ?? 0.35,
    startSecs: overrides.startSecs ?? 0.06,
    hangoverSecs: overrides.hangoverSecs ?? 0.8,
    prerollSecs: overrides.prerollSecs ?? 1.0,
  };
}

export interface VadGateAnalyzer {
  prepare?(sampleRate: number): Promise<void> | void;
  voice(audio: Uint8Array): boolean;
}

export class SpeechGate {
  readonly settings: GateSettings;
  private _ready = false;
  private _analyzer: VadGateAnalyzer | null = null;
  private _hangoverLeft = 0;

  constructor(settings: GateSettings, analyzer?: VadGateAnalyzer) {
    this.settings = settings;
    if (analyzer) {
      this._analyzer = analyzer;
    }
  }

  async prepare(sampleRate: number): Promise<void> {
    if (this._analyzer?.prepare) {
      await this._analyzer.prepare(sampleRate);
    }
    if (!this._analyzer) {
      // Pure JS energy+hangover speech gate fallback when native Silero ONNX isn't attached
      const minRms = Math.max(80, this.settings.minVolume * 600);
      const stepFrames = Math.max(1, Math.round(this.settings.hangoverSecs / 0.032));
      this._analyzer = {
        voice: (audio: Uint8Array) => {
          const rms = pcmRms(audio);
          if (rms >= minRms) {
            this._hangoverLeft = stepFrames;
            return true;
          }
          if (this._hangoverLeft > 0) {
            this._hangoverLeft -= 1;
            return true;
          }
          return false;
        },
      };
    }
    this._ready = true;
  }

  get ready(): boolean {
    return this._ready && this._analyzer !== null;
  }

  voice(audio: Uint8Array): boolean {
    if (!this._analyzer) {
      throw new Error('SpeechGate is not prepared');
    }
    return this._analyzer.voice(audio);
  }
}

export interface LiveServerMessage {
  goAway?: { timeLeft?: unknown; time_left?: unknown } | null;
  go_away?: { timeLeft?: unknown; time_left?: unknown } | null;
  serverContent?: {
    interimInputTranscription?: { text?: string } | null;
    interim_input_transcription?: { text?: string } | null;
    inputTranscription?: { text?: string } | null;
    input_transcription?: { text?: string } | null;
  } | null;
  server_content?: {
    interimInputTranscription?: { text?: string } | null;
    interim_input_transcription?: { text?: string } | null;
    inputTranscription?: { text?: string } | null;
    input_transcription?: { text?: string } | null;
  } | null;
}

export interface LiveSttSession {
  sendRealtimeInput(payload: {
    audio?: { data: Uint8Array; mimeType: string };
    audioStreamEnd?: boolean;
  }): Promise<void>;
  receive(): AsyncIterable<LiveServerMessage>;
  close(): Promise<void> | void;
}

export type LiveSttConnector = () => Promise<LiveSttSession>;

export interface LiveLineState {
  number: number;
  session: LiveSttSession;
  openedAt: number;
  lastSent: number;
  responsibleFrom: number;
  task: Promise<void> | null;
  deadline: number | null;
  openText: boolean;
  openSince: number;
  lastOutputAt: number;
  lastFinalAt: number;
  nudgedAt: number;
  retiredAt: number;
  keepFinals: boolean;
  dead: boolean;
  closed: boolean;
}

export interface SeamlessEarsStats {
  lines: number;
  switches: number;
  recoveries: number;
  replayed_secs: number;
  nudges: number;
  stalls: number;
  heard_secs: number;
  sent_secs: number;
  gate_opens: number;
}

export type EarsInputFrame =
  | { type: 'vad_user_started_speaking'; startSecs?: number }
  | { type: 'vad_user_stopped_speaking' }
  | { type: 'input_audio_raw'; audio: Uint8Array; sampleRate?: number };

export interface SeamlessGeminiSTTServiceOptions {
  connectLine: LiveSttConnector;
  sampleRate?: number;
  cloud?: boolean;
  gate?: Partial<GateSettings> | null;
  gateAnalyzer?: VadGateAnalyzer;
  now?: () => number;
  onInterim?: (text: string, message: LiveServerMessage) => Promise<void> | void;
  onFinal?: (text: string, message: LiveServerMessage) => Promise<void> | void;
  onConnected?: () => Promise<void> | void;
  onDisconnected?: () => Promise<void> | void;
  onError?: (err: { message: string; permanent: boolean; error?: unknown }) => Promise<void> | void;
}

interface RingEntry {
  at: number;
  audio: Uint8Array;
  wanted: boolean;
}

export class SeamlessGeminiSTTService {
  private readonly _connectLine: LiveSttConnector;
  private readonly _cloud: boolean;
  readonly gateSettings: GateSettings;
  private _gate: SpeechGate | null = null;
  private readonly _gateAnalyzer?: VadGateAnalyzer;
  private _gateOpen = false;
  private readonly _now: () => number;
  readonly sampleRate: number;

  private readonly _onInterim?: SeamlessGeminiSTTServiceOptions['onInterim'];
  private readonly _onFinal?: SeamlessGeminiSTTServiceOptions['onFinal'];
  private readonly _onConnected?: SeamlessGeminiSTTServiceOptions['onConnected'];
  private readonly _onDisconnected?: SeamlessGeminiSTTServiceOptions['onDisconnected'];
  private readonly _onError?: SeamlessGeminiSTTServiceOptions['onError'];

  // Tunable thresholds (tests can tighten these cleanly)
  rotateAfterSecs = ROTATE_AFTER_SECS;
  forceAfterSecs = FORCE_AFTER_SECS;
  hardAfterSecs = HARD_AFTER_SECS;
  goAwayMarginSecs = GO_AWAY_MARGIN_SECS;
  quietSecs = QUIET_SECS;
  prerollSecs = PREROLL_SECS;
  finalWaitSecs = FINAL_WAIT_SECS;
  replayMaxSecs = REPLAY_MAX_SECS;
  ringSecs = RING_SECS;
  idlePingSecs = IDLE_PING_SECS;
  retireGraceSecs = RETIRE_GRACE_SECS;
  retireMaxSecs = RETIRE_MAX_SECS;
  standbyRetrySecs = STANDBY_RETRY_SECS;
  connectTimeoutSecs = CONNECT_TIMEOUT_SECS;
  recoverDelaysSecs: number[] = [...RECOVER_DELAYS_SECS];
  splitWaitSecs = SPLIT_WAIT_SECS;
  nudgeAfterSecs = NUDGE_AFTER_SECS;
  stallAfterSecs = STALL_AFTER_SECS;
  stallCooldownSecs = STALL_COOLDOWN_SECS;
  tickSecs = TICK_SECS;

  private _line: LiveLineState | null = null;
  private _standby: LiveLineState | null = null;
  private _retiring: LiveLineState[] = [];
  private _lineCount = 0;
  private _lockChain: Promise<void> = Promise.resolve();
  private _supervisorTimer: ReturnType<typeof setInterval> | null = null;
  private _tickInFlight = false;
  private _opening: Promise<void> | null = null;
  private _recovering: Promise<void> | null = null;
  private readonly _helpers = new Set<Promise<void>>();
  private _recoverFrom = 0;
  private _standbyRetryAt = 0;
  private _rotateRequested = false;
  private _breakFirst = false;
  private _pauseDue = false;
  private _splitDue: number | null = null;
  private _closing = false;
  private _stallRecoveredAt = Number.NEGATIVE_INFINITY;

  private readonly _ring: RingEntry[] = [];
  private _speaking = false;
  private _uttStart = 0;
  private readonly _uttStarts: number[] = [];
  private _quietSince = 0;
  private _speechLevel = 0;

  readonly stats: SeamlessEarsStats = {
    lines: 0,
    switches: 0,
    recoveries: 0,
    replayed_secs: 0,
    nudges: 0,
    stalls: 0,
    heard_secs: 0,
    sent_secs: 0,
    gate_opens: 0,
  };

  constructor(options: SeamlessGeminiSTTServiceOptions) {
    this._connectLine = options.connectLine;
    this._cloud = Boolean(options.cloud);
    this.sampleRate = options.sampleRate ?? 16_000;
    this.gateSettings = options.gate
      ? defaultGateSettings(options.gate)
      : defaultGateSettings({ enabled: false });
    this._gateAnalyzer = options.gateAnalyzer;
    this._now = options.now ?? (() => performance.now() / 1000);
    this._onInterim = options.onInterim;
    this._onFinal = options.onFinal;
    this._onConnected = options.onConnected;
    this._onDisconnected = options.onDisconnected;
    this._onError = options.onError;
  }

  get activeLine(): LiveLineState | null {
    return this._line;
  }

  get standbyLine(): LiveLineState | null {
    return this._standby;
  }

  get gateActive(): boolean {
    return this.gateSettings.enabled && this._gate !== null && this._gate.ready;
  }

  get gateOpen(): boolean {
    return this._gateOpen;
  }

  private _withLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this._lockChain.then(fn, fn);
    this._lockChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  async connect(): Promise<void> {
    if (this._line !== null || this._supervisorTimer !== null) {
      return;
    }
    this._closing = false;
    this._quietSince = this._now();
    await this._prepareGate();
    const line = await this._openLine();
    this._activate(line);
    if (this._onConnected) {
      await this._onConnected();
    }
    this._supervisorTimer = setInterval(() => {
      if (this._tickInFlight || this._closing) return;
      this._tickInFlight = true;
      void this.tick().finally(() => {
        this._tickInFlight = false;
      });
    }, Math.max(10, Math.round(this.tickSecs * 1000)));
    this._supervisorTimer.unref?.();
  }

  async disconnect(): Promise<void> {
    this._closing = true;
    if (this._supervisorTimer !== null) {
      clearInterval(this._supervisorTimer);
      this._supervisorTimer = null;
    }
    const pendingTasks = [this._opening, this._recovering].filter(Boolean) as Promise<void>[];
    this._opening = null;
    this._recovering = null;
    if (pendingTasks.length > 0) {
      await Promise.allSettled(pendingTasks);
    }
    if (this._helpers.size > 0) {
      await Promise.allSettled(Array.from(this._helpers));
    }

    const lines = [this._line, this._standby, ...this._retiring].filter(
      (l): l is LiveLineState => l !== null
    );
    const hadLine = this._line !== null;
    this._line = null;
    this._standby = null;
    this._retiring = [];
    for (const line of lines) {
      await this._closeLine(line);
    }
    this._ring.length = 0;
    this._gateOpen = false;
    if (hadLine && this._onDisconnected) {
      await this._onDisconnected();
    }
  }

  async reconnect(): Promise<void> {
    if (this._closing) return;
    if (this._line === null && this._recovering === null) {
      await this.connect();
      return;
    }
    this._rotateRequested = true;
    const standby = this._standby;
    this._standby = null;
    if (standby) {
      await this._closeLine(standby);
    }
  }

  // ── Frames & Audio ─────────────────────────────────────────────────────────

  async processFrame(frame: EarsInputFrame): Promise<void> {
    if (frame.type === 'vad_user_started_speaking') {
      this._vadStarted(Number(frame.startSecs || 0));
    } else if (frame.type === 'vad_user_stopped_speaking') {
      this._vadStopped();
    } else if (frame.type === 'input_audio_raw') {
      await this.sendAudio(frame.audio);
    }
  }

  private _vadStarted(startSecs: number): void {
    this._speaking = true;
    this._uttStart = this._now() - startSecs;
    this._uttStarts.push(this._uttStart);
    if (this._uttStarts.length > 20) {
      this._uttStarts.shift();
    }
  }

  private _vadStopped(): void {
    this._speaking = false;
    this._quietSince = this._now();
  }

  async sendAudio(audio: Uint8Array): Promise<void> {
    const now = this._now();
    this.stats.heard_secs += this._secs(audio);
    const wanted = this._wanted(audio);
    const entry = this._remember(now, audio, wanted);
    const gap = this._isGap(pcmRms(audio));

    if (this._splitDue !== null && (gap || now >= this._splitDue)) {
      const standby = this._standby;
      if (standby && !standby.dead) {
        await this._switch(standby, 'split');
      } else {
        this._splitDue = null;
      }
    }

    if (!wanted) {
      if (this._gateOpen) {
        this._gateOpen = false;
        await this._sendFinalizationSignal();
      }
      return;
    }

    let preroll: Uint8Array[] = [];
    if (!this._gateOpen) {
      this._gateOpen = true;
      if (this.gateActive) {
        this.stats.gate_opens += 1;
        preroll = this._takePreroll(now, entry);
      }
    }

    let failed: { line: LiveLineState; error: unknown } | null = null;
    await this._withLock(async () => {
      const line = this._line;
      if (!line || line.dead) return;
      try {
        for (const piece of [...preroll, audio]) {
          await line.session.sendRealtimeInput({ audio: this._blob(piece) });
          this.stats.sent_secs += this._secs(piece);
        }
        line.lastSent = now;
      } catch (error) {
        failed = { line, error };
      }
    });

    if (failed) {
      const f = failed as { line: LiveLineState; error: unknown };
      await this._lineLost(f.line, f.error);
    }
  }

  // ── Silence Gate ───────────────────────────────────────────────────────────

  private async _prepareGate(): Promise<void> {
    if (!this.gateSettings.enabled || (this._gate && this._gate.ready)) {
      return;
    }
    const gate = new SpeechGate(this.gateSettings, this._gateAnalyzer);
    try {
      await gate.prepare(this.sampleRate);
      this._gate = gate;
    } catch {
      this._gate = null;
    }
  }

  private _wanted(audio: Uint8Array): boolean {
    if (!this.gateActive) return true;
    try {
      const voice = this._gate!.voice(audio);
      return voice || this._speaking;
    } catch {
      this._gate = null;
      return true;
    }
  }

  private _takePreroll(now: number, current: RingEntry): Uint8Array[] {
    const start = now - this.gateSettings.prerollSecs;
    const pieces: Uint8Array[] = [];
    for (const entry of this._ring) {
      if (entry === current || entry.at < start || entry.wanted) continue;
      entry.wanted = true;
      pieces.push(entry.audio);
    }
    return pieces;
  }

  private _secs(audio: Uint8Array): number {
    return audio.byteLength / (2 * (this.sampleRate || 16_000));
  }

  private async _sendFinalizationSignal(): Promise<void> {
    let activeLine: LiveLineState | null = null;
    let failed: { line: LiveLineState; error: unknown } | null = null;

    await this._withLock(async () => {
      const line = this._line;
      if (!line || line.dead) return;
      activeLine = line;
      try {
        await line.session.sendRealtimeInput({ audioStreamEnd: true });
      } catch (error) {
        failed = { line, error };
      }
    });

    if (failed) {
      const f = failed as { line: LiveLineState; error: unknown };
      await this._lineLost(f.line, f.error);
      return;
    }
    if (!this._pauseDue || this._closing || !activeLine) {
      return;
    }
    if (this._breakFirst) {
      await this._swapInPlace(activeLine, this._now(), 'pause');
      return;
    }
    const standby = this._standby;
    if (standby && !standby.dead) {
      await this._switch(standby, 'pause');
    }
  }

  // ── Lines & Receive Loop ───────────────────────────────────────────────────

  private _blob(audio: Uint8Array): { data: Uint8Array; mimeType: string } {
    return { data: audio, mimeType: `audio/pcm;rate=${this.sampleRate || 16_000}` };
  }

  private async _openLine(): Promise<LiveLineState> {
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const session = await Promise.race([
      this._connectLine(),
      new Promise<LiveSttSession>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new Error('Live connect timed out'));
        }, this.connectTimeoutSecs * 1000);
      }),
    ]).finally(() => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    });

    const now = this._now();
    this._lineCount += 1;
    this.stats.lines += 1;
    const line: LiveLineState = {
      number: this._lineCount,
      session,
      openedAt: now,
      lastSent: now,
      responsibleFrom: now,
      task: null,
      deadline: null,
      openText: false,
      openSince: 0,
      lastOutputAt: 0,
      lastFinalAt: 0,
      nudgedAt: 0,
      retiredAt: 0,
      keepFinals: false,
      dead: false,
      closed: false,
    };
    line.task = this._listen(line);
    return line;
  }

  private _activate(line: LiveLineState): void {
    this._line = line;
    this._pauseDue = false;
    this._splitDue = null;
    this._rotateRequested = false;
  }

  private async _closeLine(line: LiveLineState): Promise<void> {
    if (line.closed) return;
    line.closed = true;
    try {
      await line.session.close();
    } catch {
      // ignore teardown error
    }
    if (line.task) {
      await Promise.race([
        line.task.catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 250)),
      ]);
    }
  }

  private _closeLater(line: LiveLineState): void {
    const p = this._closeLine(line)
      .catch(() => undefined)
      .finally(() => {
        this._helpers.delete(p);
      });
    this._helpers.add(p);
  }

  private async _listen(line: LiveLineState): Promise<void> {
    try {
      while (!line.closed) {
        let got = false;
        for await (const message of line.session.receive()) {
          if (line.closed) break;
          got = true;
          await this._onMessage(line, message);
        }
        if (line.closed) break;
        if (!got) {
          throw new Error('Live receive khali lauta');
        }
      }
    } catch (error) {
      if (!line.closed) {
        await this._lineLost(line, error);
      }
    }
  }

  private async _onMessage(line: LiveLineState, message: LiveServerMessage): Promise<void> {
    const now = this._now();
    const goAway = message.goAway ?? message.go_away;
    if (goAway) {
      const left = parseSeconds(goAway.timeLeft ?? goAway.time_left);
      line.deadline = now + (left !== null ? left : GO_AWAY_DEFAULT_SECS);
    }

    const content = message.serverContent ?? message.server_content;
    if (!content) return;

    const interim = content.interimInputTranscription ?? content.interim_input_transcription;
    if (interim?.text) {
      if (!line.openText) {
        line.openSince = now;
      }
      line.openText = true;
      line.lastOutputAt = now;
      if (line === this._line && this._onInterim) {
        await this._onInterim(interim.text, message);
      }
    }

    const final = content.inputTranscription ?? content.input_transcription;
    if (final?.text) {
      line.openText = false;
      line.openSince = 0;
      line.lastOutputAt = now;
      line.lastFinalAt = now;
      if ((line === this._line || (line.keepFinals && this._retiring.includes(line))) && this._onFinal) {
        await this._onFinal(final.text, message);
      }
    }
  }

  private async _lineLost(line: LiveLineState, error: unknown): Promise<void> {
    if (line.dead || line.closed || this._closing) return;
    line.dead = true;
    const text = shortErrorText(error);

    if (line !== this._line) {
      if (line === this._standby) {
        this._standby = null;
        this._standbyRetryAt = this._now() + this.standbyRetrySecs;
      }
      const idx = this._retiring.indexOf(line);
      if (idx !== -1) this._retiring.splice(idx, 1);
      this._closeLater(line);
      return;
    }

    const now = this._now();
    const replayFrom = this._replayPoint(line, now);
    this._line = null;
    this._closeLater(line);

    if (isPermanentError(text, this._cloud)) {
      await this._giveUp(text, error);
      return;
    }
    this._startRecovery(replayFrom);
  }

  private _replayPoint(line: LiveLineState, now: number): number {
    let start = now - this.prerollSecs;
    if (this._speaking) {
      start = Math.min(start, this._uttStart - this.prerollSecs);
    }
    if (line.openText && line.openSince) {
      start = Math.min(start, Math.max(line.openSince - 1.5, line.lastFinalAt));
    }
    const answered = Math.max(line.lastOutputAt, line.responsibleFrom);
    for (const began of this._uttStarts) {
      if (began > answered) {
        start = Math.min(start, began - this.prerollSecs);
        break;
      }
    }
    return Math.max(start, line.responsibleFrom, now - this.ringSecs);
  }

  private _startRecovery(replayFrom: number): void {
    if (this._recovering !== null) {
      this._recoverFrom = Math.min(this._recoverFrom, replayFrom);
      return;
    }
    this._recoverFrom = replayFrom;
    const task = this._recover().finally(() => {
      if (this._recovering === task) {
        this._recovering = null;
      }
    });
    this._recovering = task;
  }

  private async _recover(): Promise<void> {
    let lastError = 'line nahi jur saki';
    let lastException: unknown = undefined;

    for (const delay of this.recoverDelaysSecs) {
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay * 1000));
      }
      if (this._closing) return;

      let line = this._standby && !this._standby.dead ? this._standby : null;
      this._standby = null;
      if (!line) {
        try {
          line = await this._openLine();
        } catch (error) {
          lastError = shortErrorText(error);
          lastException = error;
          if (isPermanentError(lastError, this._cloud)) {
            await this._giveUp(lastError, error);
            return;
          }
          continue;
        }
      }

      if (this._closing) {
        await this._closeLine(line);
        return;
      }

      let failure: unknown = null;
      await this._withLock(async () => {
        this._activate(line!);
        line!.responsibleFrom = this._recoverFrom;
        try {
          const replayed = await this._replay(line!, this._recoverFrom);
          if (!this._speaking && replayed > 0) {
            await line!.session.sendRealtimeInput({ audioStreamEnd: true });
          }
        } catch (error) {
          failure = error;
          line!.dead = true;
          this._line = null;
        }
      });

      if (failure !== null) {
        lastError = shortErrorText(failure);
        lastException = failure;
        this._closeLater(line);
        continue;
      }

      this.stats.recoveries += 1;
      return;
    }

    await this._giveUp(lastError, lastException);
  }

  private async _giveUp(text: string, error?: unknown): Promise<void> {
    this._line = null;
    if (this._onError) {
      await this._onError({
        message: `connection error: ${text}`,
        permanent: true,
        error,
      });
    }
  }

  private async _replay(line: LiveLineState, start: number | null): Promise<number> {
    if (start === null) return 0;
    const wantedChunks = this._ring
      .filter((entry) => entry.at >= start && entry.wanted)
      .map((entry) => entry.audio);
    if (wantedChunks.length === 0) return 0;

    const totalLen = wantedChunks.reduce((acc, c) => acc + c.byteLength, 0);
    const audio = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of wantedChunks) {
      audio.set(c, offset);
      offset += c.byteLength;
    }

    const rate = this.sampleRate || 16_000;
    const step = Math.max(2, Math.floor(rate * REPLAY_CHUNK_SECS) * 2);
    for (let i = 0; i < audio.byteLength; i += step) {
      const piece = audio.subarray(i, Math.min(audio.byteLength, i + step));
      await line.session.sendRealtimeInput({ audio: this._blob(piece) });
      this.stats.sent_secs += this._secs(piece);
    }

    line.lastSent = this._now();
    const seconds = audio.byteLength / (rate * 2);
    this.stats.replayed_secs += seconds;
    return seconds;
  }

  private _remember(now: number, audio: Uint8Array, wanted = true): RingEntry {
    const entry: RingEntry = { at: now, audio, wanted };
    this._ring.push(entry);
    const oldest = now - this.ringSecs;
    while (this._ring.length > 0 && this._ring[0].at < oldest) {
      this._ring.shift();
    }
    return entry;
  }

  private _isGap(level: number): boolean {
    if (this._speaking && level > GAP_FLOOR_RMS) {
      this._speechLevel = this._speechLevel ? 0.9 * this._speechLevel + 0.1 * level : level;
    }
    return level < Math.max(GAP_FLOOR_RMS, GAP_SPEECH_RATIO * this._speechLevel);
  }

  // ── Rotation & Watchdog Tick ───────────────────────────────────────────────

  async tick(): Promise<void> {
    const now = this._now();
    await this._tidyRetiring(now);
    await this._pingIdle(now);

    const line = this._line;
    if (!line || line.dead || this._closing) return;
    if (this._recovering !== null) return;
    if (await this._watchUnfinished(line, now)) return;

    const age = now - line.openedAt;
    if (!(this._rotateRequested || age >= this.rotateAfterSecs || line.deadline !== null)) {
      return;
    }

    const left = line.deadline !== null ? line.deadline - now : null;
    const force = age >= this.forceAfterSecs || (left !== null && left <= this.goAwayMarginSecs);
    const hard = age >= this.hardAfterSecs || (left !== null && left <= 4.0);
    const quiet = this._quiet(line, now);

    if (force && !this._pauseDue) {
      this._pauseDue = true;
    }

    if (this._breakFirst) {
      if (quiet) {
        await this._swapInPlace(line, now, 'quiet');
      } else if (hard) {
        await this._swapInPlace(line, now, 'hard');
      }
      return;
    }

    const standby = this._standby;
    if (!standby || standby.dead) {
      this._standby = null;
      this._ensureStandby(now);
      if (hard) {
        await this._swapInPlace(line, now, 'hard');
      }
      return;
    }

    if (quiet) {
      await this._switch(standby, 'quiet');
    } else if (!hard || this._splitDue !== null) {
      return;
    } else if (this._speaking) {
      if (this._replayOk(line, now)) {
        await this._switch(standby, 'replay');
      } else {
        let deadline = now + this.splitWaitSecs;
        if (left !== null) {
          deadline = Math.min(deadline, now + Math.max(0, left - 3.0));
        }
        this._splitDue = deadline;
      }
    } else {
      await this._switch(standby, 'quiet', { keepOldFinals: true });
    }
  }

  private async _watchUnfinished(line: LiveLineState, now: number): Promise<boolean> {
    if (!line.openText || this._speaking) return false;

    if (line.nudgedAt <= line.lastOutputAt) {
      if (now - Math.max(line.lastOutputAt, this._quietSince) < this.nudgeAfterSecs) {
        return false;
      }
      let failed: unknown = null;
      await this._withLock(async () => {
        if (this._line !== line || line.dead) return;
        try {
          await line.session.sendRealtimeInput({ audioStreamEnd: true });
          line.nudgedAt = now;
        } catch (error) {
          failed = error;
        }
      });
      if (failed !== null) {
        await this._lineLost(line, failed);
        return true;
      }
      this.stats.nudges += 1;
      return false;
    }

    if (now - line.nudgedAt < this.stallAfterSecs) return false;
    if (now - this._stallRecoveredAt < this.stallCooldownSecs) return false;

    this._stallRecoveredAt = now;
    this.stats.stalls += 1;
    await this._lineLost(line, 'jumla poora nahi likha gaya (line atki)');
    return true;
  }

  private _quiet(line: LiveLineState, now: number): boolean {
    if (this._speaking || now - this._quietSince < this.quietSecs) return false;
    return !(line.openText && now - line.lastOutputAt < this.finalWaitSecs);
  }

  private _replayOk(line: LiveLineState, now: number): boolean {
    const start = this._uttStart - this.prerollSecs;
    if (now - start > Math.min(this.replayMaxSecs, this.ringSecs - 1.0)) return false;
    if (start < line.responsibleFrom) return false;
    if (line.lastFinalAt >= start) return false;
    return !(line.openText && line.openSince < start);
  }

  private _ensureStandby(now: number): void {
    if (this._opening !== null) return;
    if (now < this._standbyRetryAt) return;
    const task = this._prepareStandby().finally(() => {
      if (this._opening === task) {
        this._opening = null;
      }
    });
    this._opening = task;
  }

  private async _prepareStandby(): Promise<void> {
    let line: LiveLineState;
    try {
      line = await this._openLine();
    } catch (error) {
      const text = shortErrorText(error);
      this._standbyRetryAt = this._now() + this.standbyRetrySecs;
      if (isRateLimitedError(text, this._cloud)) {
        this._breakFirst = true;
      }
      return;
    }

    if (this._closing) {
      await this._closeLine(line);
      return;
    }
    this._standby = line;
  }

  private async _switch(
    nextLine: LiveLineState,
    mode: 'quiet' | 'pause' | 'replay' | 'split',
    options?: { keepOldFinals?: boolean }
  ): Promise<void> {
    let failure: unknown = null;
    await this._withLock(async () => {
      const old = this._line;
      if (!old || old === nextLine || nextLine.dead || old.dead) return;

      const now = this._now();
      let start: number | null;
      let keep: boolean;
      if (mode === 'quiet') {
        start = now - this.prerollSecs;
        keep = Boolean(options?.keepOldFinals) || old.openText;
      } else if (mode === 'pause') {
        start = now - PAUSE_PREROLL_SECS;
        keep = true;
      } else if (mode === 'replay') {
        start = this._uttStart - this.prerollSecs;
        keep = false;
      } else {
        start = null;
        keep = true;
      }

      this._activate(nextLine);
      nextLine.responsibleFrom = start !== null ? start : now;
      if (this._standby === nextLine) {
        this._standby = null;
      }
      old.retiredAt = now;
      old.keepFinals = keep;
      this._retiring.push(old);

      try {
        await this._replay(nextLine, start);
      } catch (error) {
        failure = error;
      }

      try {
        await old.session.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // old line is retiring
      }
    });

    if (failure !== null) {
      await this._lineLost(nextLine, failure);
      return;
    }
    this.stats.switches += 1;
  }

  private async _swapInPlace(
    line: LiveLineState,
    now: number,
    mode: 'quiet' | 'pause' | 'hard'
  ): Promise<void> {
    let replayFrom = now - this.prerollSecs;
    let keep = line.openText;

    await this._withLock(async () => {
      if (this._line !== line || line.dead) return;
      if (mode === 'pause') {
        replayFrom = now - PAUSE_PREROLL_SECS;
        keep = true;
      } else if (mode === 'hard' && this._speaking && this._replayOk(line, now)) {
        replayFrom = this._uttStart - this.prerollSecs;
        keep = false;
      } else if (mode === 'hard' && this._speaking) {
        replayFrom = now;
        keep = true;
      }

      this._line = null;
      this._pauseDue = false;
      this._splitDue = null;
      this._rotateRequested = false;
      line.retiredAt = now;
      line.keepFinals = keep;
      this._retiring.push(line);

      try {
        await line.session.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // ignore retiring flush failure
      }
    });

    this._startRecovery(Math.max(replayFrom, now - this.ringSecs));
  }

  private async _tidyRetiring(now: number): Promise<void> {
    for (const line of [...this._retiring]) {
      const settled = !line.openText && now - Math.max(line.retiredAt, line.lastOutputAt) >= this.retireGraceSecs;
      if (!line.keepFinals || line.dead || settled || now - line.retiredAt >= this.retireMaxSecs) {
        const idx = this._retiring.indexOf(line);
        if (idx !== -1) this._retiring.splice(idx, 1);
        this._closeLater(line);
      }
    }

    const standby = this._standby;
    if (standby && !standby.dead && now - standby.openedAt >= STANDBY_MAX_AGE_SECS) {
      this._standby = null;
      this._closeLater(standby);
    }
  }

  private async _pingIdle(now: number): Promise<void> {
    const rate = this.sampleRate;
    if (!rate) return;
    const silence = new Uint8Array(Math.floor(rate * PING_AUDIO_SECS) * 2);

    for (const line of [this._line, this._standby]) {
      if (!line || line.dead || now - line.lastSent < this.idlePingSecs) continue;
      let failed: unknown = null;
      await this._withLock(async () => {
        if (line.dead) return;
        try {
          await line.session.sendRealtimeInput({ audio: this._blob(silence) });
          line.lastSent = now;
          this.stats.sent_secs += PING_AUDIO_SECS;
        } catch (error) {
          failed = error;
        }
      });
      if (failed !== null) {
        await this._lineLost(line, failed);
      }
    }
  }
}
