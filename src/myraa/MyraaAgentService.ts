/**
 * MyraaAgentService — Mapped from Stonic `agent_service.py` (ClaudeAgentLLMService)
 *
 * Bridges the voice/UI pipeline and the central agent brain:
 *  1. Collects complete user utterances synchronously without async race conditions,
 *     holding & coalescing multi-segment speech while the user is still speaking.
 *  2. Detects stop/cancel phrases (English, Hinglish, Devanagari) and backchannel
 *     acknowledgments ("hmm", "achha", "theek hai", "ji") so screen tasks aren't
 *     aborted by passive listener nods, while real commands cut in immediately.
 *  3. Recovers from noise-interrupted empty turns (`EMPTY_TURN_CUE`) by retrying
 *     the last unacknowledged user prompt up to `MAX_RETRIES`, unless the brain
 *     explicitly chose `<quiet>` via floor control.
 *  4. Buffers pre-live brain events (`held`) until `start()` completes, and forwards
 *     streaming text, tool activity, thinking, context usage, session, persona,
 *     background jobs, telemetry runs, and fatal errors over the Android/Web bridge.
 */

export const HOLD_MAX_MS = 10_000;
export const TURN_SETTLE_MS = 50;
export const SETTLE_WAIT_MS = 1_500;
export const MAX_RETRIES = 2;
export const FLOOR_POLL_INTERVAL_MS = 1_000;

export const DEFAULT_EMPTY_TURN_CUE = '__MYRAA_EMPTY_TURN__';
export const DEFAULT_CUT_IN_NOTE = '[CUT_IN: User interrupted ongoing screen work with a new instruction]';
export const DEFAULT_STOPPED_MID_NOTE = '[STOPPED_MID: User requested to stop ongoing screen work]';
export const DEFAULT_JOBS_RUNNING_TEMPLATE = '[JOBS_RUNNING: {jobs}]';

// English, Hinglish, and Hindi Devanagari stop phrases (must match the entire utterance)
const SOFT_FILLER =
  '(?:please|plz|bas|ok|okay|arey|are|yaar|abhi|now|stonic|myraa|jarvis|जरा|ज़रा|बस|अभी|प्लीज़|प्लीज)';
const STOP_CORE =
  'stop(?:\\s+(?:it|that|now|everything))?|cancel(?:\\s+(?:it|that))?|ruk(?:o|iye|iyega)?(?:\\s+ja(?:o|iye)?)?|ruk\\s+ja' +
  '|bas\\s+kar(?:o|do)?|rehne\\s+d(?:o|e|ijiye)|chhor(?:o|\\s+do)|band\\s+kar(?:o|do)?' +
  '|रुको|रुकिए|रुक\\s*जाओ|रुक\\s*जा|बस\\s*करो|रहने\\s*दो|छोड़ो|छोड़\\s*दो|बंद\\s*करो|स्टॉप|कैंसल';

const STOP_PHRASE_REGEX = new RegExp(
  `^[^\\p{L}\\p{N}]*(?:${SOFT_FILLER}[^\\p{L}\\p{N}]+)*(?:${STOP_CORE})(?:[^\\p{L}\\p{N}]+${SOFT_FILLER})*[^\\p{L}\\p{N}]*$`,
  'iu'
);

// Short acknowledgment backchannels (up to 3 words) that must NOT interrupt active work
const NOD_CORE =
  '(?:ok(?:ay)?|hmm+|hm+|a+c+hh?a+|theek(?:\\s+hai)?|thik(?:\\s+hai)?|ha+n|ji|yes|yeah|yep|right|good|nice|great|wah|shabash|अच्छा|ठीक(?:\\s+है)?|हाँ|हां|जी)';
const NOD_PHRASE_REGEX = new RegExp(
  `^[^\\p{L}\\p{N}]*${NOD_CORE}(?:[^\\p{L}\\p{N}]+${NOD_CORE}){0,2}[^\\p{L}\\p{N}]*$`,
  'iu'
);

export function isStopRequest(text: string): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  return STOP_PHRASE_REGEX.test(trimmed);
}

export function isBackchannel(text: string): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  return NOD_PHRASE_REGEX.test(trimmed);
}

export interface ConversationMessage {
  role: 'user' | 'assistant' | 'developer' | 'system';
  content: string | Array<{ type?: string; text?: string }>;
}

export function extractUserText(message: ConversationMessage | Record<string, any> | null | undefined): string {
  if (!message || typeof message !== 'object') return '';
  const content = (message as any).content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && typeof part === 'object' && part.type === 'text')
      .map((part) => String(part.text || ''))
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  return '';
}

export type BrainEventType =
  | 'text'
  | 'reply_start'
  | 'reply_end'
  | 'floor'
  | 'tool_start'
  | 'tool_end'
  | 'thinking'
  | 'context'
  | 'session'
  | 'life'
  | 'job_start'
  | 'job_end'
  | 'run'
  | 'turn_end'
  | 'error';

export type BrainListener = (event: BrainEventType, data: Record<string, any>) => Promise<void> | void;

export interface MyraaAgentBrain {
  readonly working: boolean;
  readonly doingWork: boolean;
  readonly onScreen: boolean;
  readonly closed: boolean;
  readonly jobs: string[];
  start(): Promise<void>;
  waitReady?(): Promise<void>;
  stop(options?: { touchHands?: boolean }): Promise<void>;
  say(text: string, options?: { note?: string; midJob?: boolean }): Promise<void>;
  retry(text: string): Promise<void>;
  cue(text: string): Promise<boolean>;
  interrupt(): Promise<void>;
  bargeIn(): Promise<void>;
  userSpeaking(speaking: boolean): void;
}

export interface MyraaBridgeChannel {
  send(payload: Record<string, any>): Promise<boolean | void> | boolean | void;
}

export interface MyraaToolBridge {
  close(): void;
}

export interface MyraaContextSignals {
  foregroundApp?: string;
  micActiveApps?: string[];
  timestamp?: number;
}

export interface MyraaFloorController {
  userSpeaking(speaking: boolean): void;
  botSpeaking(speaking: boolean): void;
  replyStarted(): void;
  stonicText(text: string): void;
  heard(signals: MyraaContextSignals | null): string;
  due(options: { busy: boolean }): string | null;
  withSignals(cue: string, signals: MyraaContextSignals | null): string;
  initiative(): void;
  decided(decision: string, why: string): void;
}

export interface MyraaHostEmitter {
  emit(event: string, data: Record<string, any>): void;
}

export interface MyraaContextStore {
  getMessages(): ConversationMessage[];
}

export type MyraaPipelineFrame =
  | { type: 'start' }
  | { type: 'end' }
  | { type: 'cancel' }
  | { type: 'interruption' }
  | { type: 'user_started_speaking' }
  | { type: 'user_stopped_speaking' }
  | { type: 'bot_started_speaking' }
  | { type: 'bot_stopped_speaking' }
  | { type: 'llm_context'; context: MyraaContextStore; speculation?: boolean };

export interface MyraaPipelineOutputSink {
  onReplyStart?: () => Promise<void> | void;
  onReplyText?: (text: string) => Promise<void> | void;
  onReplyEnd?: () => Promise<void> | void;
  onError?: (errorMsg: string) => Promise<void> | void;
}

export interface MyraaAgentServiceOptions {
  brainFactory: (listener: BrainListener) => MyraaAgentBrain;
  channel: MyraaBridgeChannel;
  bridge?: MyraaToolBridge | null;
  floor?: MyraaFloorController | null;
  host?: MyraaHostEmitter | null;
  outputSink?: MyraaPipelineOutputSink;
  readSignals?: () => Promise<MyraaContextSignals | null>;
  isOpeningCue?: (text: string) => boolean;
  emptyTurnCue?: string;
  cutInNote?: string;
  stoppedMidNote?: string;
  jobsRunningTemplate?: string;
  holdMaxMs?: number;
  turnSettleMs?: number;
  settleWaitMs?: number;
  maxRetries?: number;
  floorPollIntervalMs?: number;
}

type InboxEntry = { kind: 'line'; text: string } | { kind: 'empty'; text: '' };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export class MyraaAgentService {
  private readonly _brain: MyraaAgentBrain;
  private readonly _channel: MyraaBridgeChannel;
  private readonly _bridge: MyraaToolBridge | null;
  private readonly _floor: MyraaFloorController | null;
  private readonly _host: MyraaHostEmitter | null;
  private readonly _outputSink: MyraaPipelineOutputSink;
  private readonly _readSignals?: () => Promise<MyraaContextSignals | null>;
  private readonly _isOpeningCue: (text: string) => boolean;
  private readonly _emptyTurnCue: string;
  private readonly _cutInNote: string;
  private readonly _stoppedMidNote: string;
  private readonly _jobsRunningTemplate: string;
  private readonly _holdMaxMs: number;
  private readonly _turnSettleMs: number;
  private readonly _settleWaitMs: number;
  private readonly _maxRetries: number;
  private readonly _floorPollIntervalMs: number;

  private _context: MyraaContextStore | null = null;
  private _seen = 0;
  private _inbox: InboxEntry[] = [];
  private _handing: Promise<void> | null = null;

  private _userTurn = false;
  private _turnOverWaiters: Array<() => void> = [];

  private _owed: string | null = null;
  private _retries = 0;

  private _brainBoot: Promise<void> | null = null;
  // Events received before `start()` / `_goLive()` are buffered in order so session/error metadata is never dropped
  private _held: Array<{ event: BrainEventType; data: Record<string, any> }> | null = [];

  private _floorTimer: ReturnType<typeof setInterval> | null = null;
  private _stopped = false;

  constructor(options: MyraaAgentServiceOptions) {
    this._channel = options.channel;
    this._bridge = options.bridge ?? null;
    this._floor = options.floor ?? null;
    this._host = options.host ?? null;
    this._outputSink = options.outputSink ?? {};
    this._readSignals = options.readSignals;
    this._isOpeningCue = options.isOpeningCue ?? (() => false);
    this._emptyTurnCue = options.emptyTurnCue ?? DEFAULT_EMPTY_TURN_CUE;
    this._cutInNote = options.cutInNote ?? DEFAULT_CUT_IN_NOTE;
    this._stoppedMidNote = options.stoppedMidNote ?? DEFAULT_STOPPED_MID_NOTE;
    this._jobsRunningTemplate = options.jobsRunningTemplate ?? DEFAULT_JOBS_RUNNING_TEMPLATE;
    this._holdMaxMs = options.holdMaxMs ?? HOLD_MAX_MS;
    this._turnSettleMs = options.turnSettleMs ?? TURN_SETTLE_MS;
    this._settleWaitMs = options.settleWaitMs ?? SETTLE_WAIT_MS;
    this._maxRetries = options.maxRetries ?? MAX_RETRIES;
    this._floorPollIntervalMs = options.floorPollIntervalMs ?? FLOOR_POLL_INTERVAL_MS;

    this._brain = options.brainFactory((event, data) => this._onBrain(event, data));
  }

  get brain(): MyraaAgentBrain {
    return this._brain;
  }

  get floor(): MyraaFloorController | null {
    return this._floor;
  }

  watchContext(context: MyraaContextStore): void {
    this._context = context;
  }

  startBrain(): void {
    if (this._brainBoot === null) {
      this._brainBoot = this._brain.start();
    }
  }

  async start(): Promise<void> {
    this._stopped = false;
    await this._goLive();
    if (this._floor !== null && this._floorTimer === null) {
      this._floorTimer = setInterval(() => {
        void this._pollFloorOnce();
      }, this._floorPollIntervalMs);
    }
  }

  private async _goLive(): Promise<void> {
    const held = this._held;
    while (held && held.length > 0) {
      const next = held.shift()!;
      await this._deliver(next.event, next.data);
    }
    this._held = null;
    this.startBrain();
  }

  async discard(): Promise<void> {
    if (this._bridge !== null) {
      this._bridge.close();
    }
    if (!this._brain.closed) {
      await this._brain.stop({ touchHands: false });
    }
  }

  async stop(): Promise<void> {
    await this._shutdown();
  }

  async cancel(): Promise<void> {
    await this._shutdown();
  }

  private async _shutdown(): Promise<void> {
    this._stopped = true;
    if (this._floorTimer !== null) {
      clearInterval(this._floorTimer);
      this._floorTimer = null;
    }
    this._inbox = [];
    this._resolveTurnOverWaiters();
    if (this._bridge !== null) {
      this._bridge.close();
    }
    await this._brain.stop();
  }

  async processFrame(frame: MyraaPipelineFrame): Promise<void> {
    switch (frame.type) {
      case 'start':
        await this.start();
        return;
      case 'end':
        await this.stop();
        return;
      case 'cancel':
        await this.cancel();
        return;
      case 'interruption':
        this._kick();
        await this._brain.bargeIn();
        return;
      case 'llm_context':
        if (frame.speculation) return;
        this._collect(frame.context);
        this._kick();
        if (this._handing !== null) {
          await this._handing;
        }
        return;
      case 'user_started_speaking':
        this._userTurn = true;
        if (this._floor !== null) this._floor.userSpeaking(true);
        this._brain.userSpeaking(true);
        return;
      case 'user_stopped_speaking':
        this._userTurn = false;
        this._resolveTurnOverWaiters();
        if (this._floor !== null) this._floor.userSpeaking(false);
        this._brain.userSpeaking(false);
        this._kick();
        return;
      case 'bot_started_speaking':
        if (this._floor !== null) this._floor.botSpeaking(true);
        return;
      case 'bot_stopped_speaking':
        if (this._floor !== null) this._floor.botSpeaking(false);
        return;
    }
  }

  private _collect(context?: MyraaContextStore): void {
    const ctx = this._context ?? context;
    if (!ctx) return;
    const messages = ctx.getMessages();
    if (messages.length < this._seen) {
      this._seen = Math.max(0, messages.length - 1);
    }
    for (const message of messages.slice(this._seen)) {
      if (!message || typeof message !== 'object') continue;
      if (message.role === 'user') {
        const text = extractUserText(message);
        if (text) {
          this._inbox.push({ kind: 'line', text });
        }
      } else if (message.role === 'developer' && message.content === this._emptyTurnCue) {
        this._inbox.push({ kind: 'empty', text: '' });
      }
    }
    this._seen = messages.length;
  }

  private _kick(): void {
    this._collect();
    if (this._inbox.length > 0 && this._handing === null && !this._stopped) {
      const task = this._drain().finally(() => {
        if (this._handing === task) {
          this._handing = null;
        }
        if (this._inbox.length > 0 && !this._stopped) {
          this._kick();
        }
      });
      this._handing = task;
    }
  }

  private async _drain(): Promise<void> {
    let heldSince: number | null = null;
    while (this._inbox.length > 0 && !this._stopped) {
      const patient = heldSince === null || Date.now() - heldSince < this._holdMaxMs;
      if (this._userTurn && patient) {
        heldSince = heldSince ?? Date.now();
        await this._waitTurnEnd(this._holdMaxMs - (Date.now() - heldSince));
        continue;
      }
      const entry = this._inbox.shift()!;
      if (entry.kind === 'empty') {
        await this._answerUnheard();
        continue;
      }
      let text = entry.text;
      while (
        !this._isOpeningCue(text) &&
        this._inbox.length > 0 &&
        this._inbox[0].kind === 'line' &&
        !this._isOpeningCue(this._inbox[0].text)
      ) {
        text = `${text} ${this._inbox.shift()!.text}`;
      }
      if (await this._give(text, patient)) {
        heldSince = null;
      } else {
        heldSince = heldSince ?? Date.now();
      }
    }
  }

  private _resolveTurnOverWaiters(): void {
    const waiters = this._turnOverWaiters.splice(0);
    for (const resolve of waiters) {
      resolve();
    }
  }

  private async _waitTurnEnd(timeoutMs: number): Promise<void> {
    if (this._userTurn) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, Math.max(0, timeoutMs));
        this._turnOverWaiters.push(done);
      });
    }
    if (this._turnSettleMs > 0) {
      await delay(this._turnSettleMs);
    }
    this._collect();
  }

  private async _give(text: string, patient: boolean): Promise<boolean> {
    this._brain.userSpeaking(false);
    let note = '';
    const midJob = this._brain.doingWork;
    const moment = await this._moment(text);

    if (this._userTurn && patient) {
      this._inbox.unshift({ kind: 'line', text });
      return false;
    }

    if (this._brain.working && isStopRequest(text)) {
      if (this._brain.onScreen) {
        note = this._stoppedMidNote;
      }
      await this._brain.interrupt();
    } else if (isStopRequest(text) && this._brain.jobs.length > 0) {
      // Nothing active in foreground; background job status note is added below
    } else if (this._brain.onScreen && !isBackchannel(text)) {
      await this._brain.interrupt();
      note = this._cutInNote;
    }

    if (isStopRequest(text) && this._brain.jobs.length > 0) {
      const jobsText = this._jobsRunningTemplate.replace('{jobs}', this._brain.jobs.join('; '));
      note = [note, jobsText].filter(Boolean).join('\n\n');
    }

    const fullNote = [moment, note].filter(Boolean).join('\n\n');
    await this._brain.say(text, { note: fullNote, midJob });
    this._owed = text;
    this._retries = 0;
    return true;
  }

  private async _answerUnheard(): Promise<void> {
    const line = this._owed;
    if (line === null || this._retries >= this._maxRetries) {
      return;
    }
    const deadline = Date.now() + this._settleWaitMs;
    while (this._brain.working && Date.now() < deadline && !this._stopped) {
      await delay(50);
    }
    if (this._brain.working || this._userTurn || this._stopped) {
      return;
    }
    this._retries += 1;
    await this._brain.retry(line);
  }

  private async _moment(text: string): Promise<string> {
    if (this._floor === null || this._isOpeningCue(text)) {
      return '';
    }
    return this._floor.heard(await this._signals());
  }

  private async _signals(): Promise<MyraaContextSignals | null> {
    if (!this._readSignals) return null;
    try {
      return await this._readSignals();
    } catch {
      return null;
    }
  }

  async _pollFloorOnce(): Promise<void> {
    const floor = this._floor;
    if (!floor || this._stopped) return;
    try {
      this._kick();
      const cue = floor.due({ busy: this._brain.working || this._inbox.length > 0 });
      if (cue === null) return;
      const enrichedCue = floor.withSignals(cue, await this._signals());
      if (await this._brain.cue(enrichedCue)) {
        this._owed = null;
      } else {
        floor.decided('quiet', 'other');
      }
    } catch {
      // Keep floor monitor non-fatal
    }
  }

  async awarenessCue(text: string): Promise<boolean> {
    if (this._inbox.length > 0) {
      return false;
    }
    if (this._floor !== null) {
      this._floor.initiative();
    }
    const sent = await this._brain.cue(text);
    if (sent) {
      this._owed = null;
    }
    return sent;
  }

  private async _onFloor(data: Record<string, any>): Promise<void> {
    const kind = String(data.decision ?? '');
    const why = String(data.why ?? '');
    if (this._floor !== null) {
      this._floor.decided(kind, why);
    }
    if (kind === 'quiet' && !data.cue) {
      this._owed = null;
      await this._channel.send({ type: 'myraa-floor', state: 'quiet', why });
    }
  }

  private async _onBrain(event: BrainEventType, data: Record<string, any>): Promise<void> {
    if (this._held !== null) {
      this._held.push({ event, data });
      return;
    }
    await this._deliver(event, data);
  }

  private async _deliver(event: BrainEventType, data: Record<string, any>): Promise<void> {
    switch (event) {
      case 'text':
        if (this._floor !== null) this._floor.stonicText(String(data.text ?? ''));
        await this._outputSink.onReplyText?.(String(data.text ?? ''));
        return;
      case 'reply_start':
        if (this._floor !== null) this._floor.replyStarted();
        await this._outputSink.onReplyStart?.();
        return;
      case 'floor':
        await this._onFloor(data);
        return;
      case 'reply_end':
        await this._outputSink.onReplyEnd?.();
        return;
      case 'tool_start':
        await this._channel.send({
          type: 'myraa-activity',
          state: 'working',
          id: data.id,
          tool: data.tool,
          label: data.label,
          args: data.args,
        });
        return;
      case 'tool_end':
        await this._channel.send({
          type: 'myraa-activity',
          state: 'step_done',
          id: data.id,
          ok: data.ok,
          output: data.output ?? '',
          ms: data.ms,
        });
        return;
      case 'thinking':
        await this._channel.send({ type: 'myraa-thinking', text: data.text });
        return;
      case 'context':
        await this._channel.send({
          type: 'myraa-context',
          used: data.used ?? 0,
          limit: data.limit ?? 0,
          window: data.window ?? 0,
          compacting: Boolean(data.compacting),
          compacted: Boolean(data.compacted),
          summarized: Boolean(data.summarized),
          compact_failed: Boolean(data.compact_failed),
        });
        return;
      case 'session':
        await this._channel.send({
          type: 'myraa-agent-session',
          id: data.id,
          resumed: Boolean(data.resumed),
        });
        return;
      case 'life':
        await this._channel.send({
          type: 'myraa-life',
          character: data.character ?? '',
          name: data.name ?? '',
        });
        return;
      case 'job_start':
      case 'job_end': {
        await this._channel.send({
          type: 'myraa-job',
          event: event === 'job_start' ? 'start' : 'end',
          id: data.id ?? '',
          label: data.label ?? '',
          status: data.status ?? 'running',
        });
        const jobs = this._brain.jobs;
        await this._channel.send({
          type: 'myraa-activity',
          state: 'background',
          count: jobs.length,
          label: jobs.length > 0 ? jobs[jobs.length - 1] : '',
        });
        return;
      }
      case 'run':
        this._host?.emit('run', data);
        return;
      case 'turn_end':
        await this._channel.send({
          type: 'myraa-activity',
          state: 'idle',
          aborted: data.aborted,
          steps: data.steps,
        });
        return;
      case 'error': {
        let detail = String(data.detail ?? 'agent error');
        if (data.fatal) {
          detail = `myraa:engine_agent_failed: ${detail}`;
        }
        await this._outputSink.onError?.(detail);
        return;
      }
    }
  }
}
