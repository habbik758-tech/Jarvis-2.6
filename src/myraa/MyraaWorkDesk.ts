/**
 * MyraaWorkDesk — Mapped from Stonic `work.py` (Classic Voice Task Desk & Manager)
 *
 * Bridges the Classic conversational voice layer (Gemini Live / Web & Android voice)
 * to `MyraaAgentEngine` (`voice: false`, `persist: false`):
 *   - Maintains one persistent `Desk` per conversation (`desk_id`), preserving task context
 *     across sequential requests while re-routing mid-task instructions via `midJob: true`.
 *   - Enforces the 3 safety/UX guards against repeated voice dispatches:
 *       1. Duplicate / nudge filtering (`addsNothing`) so "keep going" doesn't re-trigger actions.
 *       2. Pre-start cancellation (`_stopAsked` / `STOPPED_BEFORE_START`) when stopped while booting.
 *       3. Clean stop settling (`_stopping` / `STOP_SETTLE_MS`) + restart guard (`RESTART_GUARD_MS`)
 *          unless `intent === 'resume'`.
 *   - Synthesizes `followup` and `notice` runs for post-step late additions or background jobs,
 *     emits structured `"work"` & `"run"` host events, and reclaims idle desks after 15 minutes.
 */

import {
  MyraaAgentEngine,
  type MyraaAgentConfig,
  type MyraaModelTransport,
  type MyraaSafetyReviewer,
  type MyraaScreenToolsAdapter,
} from './MyraaAgentEngine';
import type { BrainEventType, BrainListener, MyraaAgentBrain, MyraaHostEmitter } from './MyraaAgentService';
import {
  ConfigError,
  MyraaConfigStore,
  type MyraaSettings,
  agentThinking,
  workMissing,
  workSystemPrompt,
} from './MyraaConfig';

export const IDLE_CLOSE_SECS = 15 * 60;
export const IDLE_CLOSE_MS = IDLE_CLOSE_SECS * 1000;
export const IDLE_POLL_MS = 60_000;
export const MAX_REPORT_CHARS = 6_000;
export const MAX_TASK_CHARS = 8_000;
export const MAX_LABEL_CHARS = 160;
export const DESK_MAX_CHARS = 64;
export const STOP_SETTLE_MS = 10_000;
export const FOLLOWUP_MS = 30_000;
export const RESTART_GUARD_MS = 30_000;

export const STOPPED_BEFORE_START = 'Stopped before it started — nothing was done on the device.';
export const WORK_INTENTS = new Set(['task', 'update', 'resume'] as const);
export type WorkIntent = 'task' | 'update' | 'resume';

const WORD_RE = /[a-z0-9']+/g;
const NUDGE_WORDS = new Set(
  (
    'continue continuing keep keeping going go ahead carry on proceed resume finish finishing complete ' +
    'please pls now just quickly fast faster hurry up still again same task work job it this that ' +
    'the a an and to with in on of for do doing make sure ok okay yes yeah sure'
  ).split(' ')
);
const CONTINUE_WORDS = new Set('continue continuing keep carry proceed resume finish go'.split(' '));
const CHANGE_WORDS = new Set(
  "no not don't dont never instead only except without but rather actually other another different stop cancel undo".split(
    ' '
  )
);

export class WorkConfigError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'WorkConfigError';
    this.code = code;
  }
}

export interface MyraaWorkSettings {
  mode?: string;
  provider?: string;
  model: string;
  thinking?: string;
  apiKey?: string;
  cloudUrl?: string;
  cloudToken?: string;
  cloudBrainModel?: string;
  cloudBrainProvider?: 'openai' | 'anthropic';
  isCloud?: boolean;
  screenAim?: string;
  usesScreen?: boolean;
  groqKey?: string;
  openrouterKey?: string;
  aimUrl?: string;
  aimModel?: string;
  aimTimeoutSecs?: number;
  skillsQualified?: string[];
  skillsVersion?: string;
  skillsEnabled?: boolean;
  skillsPlugin?: string;
  systemPrompt?: string;
  cwd?: string;
  builtinTools?: string[];
  maxSteps?: number;
  memoryDir?: string;
}

export interface DeskPublicStatus {
  desk: string;
  open: boolean;
  busy: boolean;
  task: string;
  steps: number;
  jobs: string[];
  starting: boolean;
  stopping: boolean;
}

export interface WorkSubmitResult {
  ok: boolean;
  task?: string;
  joined?: boolean;
  duplicate?: boolean;
  code?: string;
}

export interface WorkSubmitPayload {
  desk: unknown;
  task?: unknown;
  text: unknown;
  config?: MyraaWorkSettings | Record<string, unknown>;
  intent?: unknown;
}

export type WorkBrainFactory = (
  deskId: string,
  settings: MyraaWorkSettings,
  listener: BrainListener
) => MyraaAgentBrain;

export interface MyraaWorkDependencies {
  host?: MyraaHostEmitter;
  brainFactory?: WorkBrainFactory;
  transport?: MyraaModelTransport;
  transportFactory?: (settings: MyraaWorkSettings, deskId: string) => MyraaModelTransport;
  agentWorkspace?: () => string;
  screenFactory?: (settings: MyraaWorkSettings) => MyraaScreenToolsAdapter | null;
  safety?: MyraaSafetyReviewer | null;
  validateSettings?: (settings: MyraaWorkSettings) => string | null;
  configStore?: MyraaConfigStore;
  strictConfig?: boolean;
  nowMs?: () => number;
  idleCloseMs?: number;
  idlePollMs?: number;
  stopSettleMs?: number;
  followupMs?: number;
  restartGuardMs?: number;
}

export function clipWorkText(text: unknown, limit: number): string {
  const clean = String(text ?? '').trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

function scrubWorkErrorDetail(text: unknown): string {
  return String(text ?? '')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{16,}|gsk_[A-Za-z0-9_-]{12,})\b/g, '[redacted-key]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]');
}

function extractWords(text: string): string[] {
  return String(text || '').toLowerCase().match(WORD_RE) || [];
}

function stemWord(word: string): string {
  for (const suffix of ['ing', 'ed', 's']) {
    if (word.length > suffix.length + 2 && word.endsWith(suffix)) {
      return word.slice(0, -suffix.length);
    }
  }
  return word;
}

function sameWordArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Checks whether an incoming command adds nothing new compared to prior commands
 * in the same task (exact repeat or nudge like "keep going please").
 */
export function addsNothing(text: string, said: string[]): boolean {
  const words = extractWords(text);
  if (words.length === 0) return true;
  if (said.some((earlier) => sameWordArray(words, extractWords(earlier)))) return true;
  if (words.some((w) => CHANGE_WORDS.has(w))) return false;

  const content = new Set<string>();
  for (const w of words) {
    if (!NUDGE_WORDS.has(w)) content.add(stemWord(w));
  }
  if (content.size === 0) return true;
  if (!words.some((w) => CONTINUE_WORDS.has(w))) return false;

  const known = new Set<string>();
  for (const earlier of said) {
    for (const w of extractWords(earlier)) {
      known.add(stemWord(w));
    }
  }
  for (const c of content) {
    if (!known.has(c)) return false;
  }
  return true;
}

export function routeKey(settings: MyraaWorkSettings): string {
  return JSON.stringify([
    settings.mode || '',
    settings.provider || '',
    settings.model || '',
    settings.thinking || '',
    settings.apiKey || '',
    settings.cloudUrl || '',
    settings.cloudToken || '',
    settings.cloudBrainModel || '',
    settings.screenAim || '',
    (settings.skillsQualified || []).join(','),
    settings.skillsVersion || '',
  ]);
}

function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
  }
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function validateDeskId(raw: unknown): string {
  const text = String(raw ?? '').trim();
  if (!text || text.length > DESK_MAX_CHARS || !/^[a-zA-Z0-9_-]+$/.test(text)) {
    throw new WorkConfigError('bad_request', 'desk: short identifier required (letters, digits, - or _)');
  }
  return text;
}

export function fromMyraaSettings(settings: MyraaSettings): MyraaWorkSettings {
  return {
    mode: settings.mode,
    provider: settings.brain.provider,
    model: settings.brain.model,
    thinking: settings.brain.thinking,
    apiKey: settings.keys.forBrain(settings.brain.provider),
    cloudUrl: settings.cloud.url,
    cloudToken: settings.cloud.token,
    cloudBrainModel: settings.cloud.brainModel,
    cloudBrainProvider: settings.cloud.brainProvider,
    isCloud: settings.isCloud,
    screenAim: settings.screenPointing,
    usesScreen: settings.usesScreen,
    groqKey: settings.keys.groq,
    openrouterKey: settings.keys.openrouter,
    aimUrl: settings.screenLimits.aimUrl,
    aimModel: settings.screenLimits.aimModel,
    aimTimeoutSecs: settings.screenLimits.aimTimeoutSecs,
    skillsQualified: [...settings.skills.qualified],
    skillsVersion: settings.skills.version,
    skillsEnabled: settings.skills.on,
    skillsPlugin: settings.skills.plugin,
    systemPrompt: workSystemPrompt(settings),
    builtinTools: [...settings.agentLimits.tools],
    maxSteps: settings.agentLimits.maxSteps,
    memoryDir: settings.agent.memoryDir,
  };
}

function isFullAppWorkConfig(rawConfig: unknown): boolean {
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) return false;
  const cfg = rawConfig as Record<string, unknown>;
  return 'keys' in cfg || 'brain' in cfg || 'cloud' in cfg || cfg.mode === 'cloud' || cfg.mode === 'custom';
}

export function normalizeWorkSettings(rawConfig: unknown): MyraaWorkSettings {
  const cfg = rawConfig && typeof rawConfig === 'object' ? (rawConfig as Record<string, unknown>) : {};
  const skills = Array.isArray(cfg.skillsQualified) ? cfg.skillsQualified.map(String) : [];
  const screenAim = cfg.screenAim ? String(cfg.screenAim) : 'claude';
  return {
    mode: cfg.mode ? String(cfg.mode) : 'classic',
    provider: cfg.provider ? String(cfg.provider) : 'gemini',
    model: cfg.model ? String(cfg.model) : 'gemini-3.8-flash',
    thinking: cfg.thinking ? String(cfg.thinking) : 'low',
    apiKey: cfg.apiKey ? String(cfg.apiKey) : '',
    cloudUrl: cfg.cloudUrl ? String(cfg.cloudUrl) : '',
    cloudToken: cfg.cloudToken ? String(cfg.cloudToken) : '',
    cloudBrainModel: cfg.cloudBrainModel ? String(cfg.cloudBrainModel) : '',
    cloudBrainProvider: cfg.cloudBrainProvider === 'anthropic' ? 'anthropic' : 'openai',
    isCloud: Boolean(cfg.isCloud),
    screenAim,
    usesScreen: cfg.usesScreen !== undefined ? Boolean(cfg.usesScreen) : screenAim !== 'off',
    groqKey: cfg.groqKey ? String(cfg.groqKey) : '',
    openrouterKey: cfg.openrouterKey ? String(cfg.openrouterKey) : '',
    aimUrl: cfg.aimUrl ? String(cfg.aimUrl) : '',
    aimModel: cfg.aimModel ? String(cfg.aimModel) : '',
    aimTimeoutSecs: typeof cfg.aimTimeoutSecs === 'number' ? cfg.aimTimeoutSecs : undefined,
    skillsQualified: skills,
    skillsVersion: cfg.skillsVersion ? String(cfg.skillsVersion) : '',
    skillsEnabled: Boolean(cfg.skillsEnabled),
    skillsPlugin: cfg.skillsPlugin ? String(cfg.skillsPlugin) : '',
    systemPrompt: cfg.systemPrompt ? String(cfg.systemPrompt) : 'You are MYRAA AI, a helpful personal device assistant.',
    cwd: cfg.cwd ? String(cfg.cwd) : undefined,
    builtinTools: Array.isArray(cfg.builtinTools) ? cfg.builtinTools.map(String) : undefined,
    maxSteps: typeof cfg.maxSteps === 'number' ? cfg.maxSteps : 40,
    memoryDir: cfg.memoryDir ? String(cfg.memoryDir) : '',
  };
}

export class MyraaDesk {
  readonly id: string;
  brain: MyraaAgentBrain | null = null;

  private readonly _deps: Required<
    Pick<MyraaWorkDependencies, 'nowMs' | 'idleCloseMs' | 'idlePollMs' | 'stopSettleMs' | 'followupMs' | 'restartGuardMs'>
  > &
    MyraaWorkDependencies;

  private _route: string | null = null;
  private _task = '';
  private _origin = 'task';
  private _runOrigin = '';
  private _steps = 0;
  private _text: string[] = [];
  private _before: string[] = [];
  private _error = '';
  private _errorKind = '';
  private _jobs = new Map<string, string>();
  private _said: string[] = [];
  private _added: Array<[string, number]> = [];
  private _stopAsked = false;
  private _stopping = false;
  private _isSettled = true;
  private _settledWaiters: Array<() => void> = [];
  private _lateAdds: { atMs: number; items: string[] } | null = null;
  private _stopped: { atMs: number; said: string[] } | null = null;
  private _lastActivityMs: number;
  private _idleTimer: ReturnType<typeof setInterval> | null = null;
  private _lockChain: Promise<void> = Promise.resolve();
  private _free = false;

  constructor(deskId: string, deps: MyraaWorkDependencies = {}) {
    this.id = deskId;
    this._deps = {
      ...deps,
      nowMs: deps.nowMs ?? (() => Date.now()),
      idleCloseMs: deps.idleCloseMs ?? IDLE_CLOSE_MS,
      idlePollMs: deps.idlePollMs ?? IDLE_POLL_MS,
      stopSettleMs: deps.stopSettleMs ?? STOP_SETTLE_MS,
      followupMs: deps.followupMs ?? FOLLOWUP_MS,
      restartGuardMs: deps.restartGuardMs ?? RESTART_GUARD_MS,
    };
    this._lastActivityMs = this._deps.nowMs();
  }

  get busy(): boolean {
    return Boolean(this.brain !== null && !this.brain.closed && (this.brain.working || this._task));
  }

  private get _brainWorking(): boolean {
    return Boolean(this.brain !== null && !this.brain.closed && this.brain.working);
  }

  publicStatus(): DeskPublicStatus {
    return {
      desk: this.id,
      open: this.brain !== null && !this.brain.closed,
      busy: this.busy,
      task: this._task,
      steps: this._steps,
      jobs: Array.from(this._jobs.values()),
      starting: Boolean(this._task) && !this._brainWorking && !this._stopAsked,
      stopping: this._stopping || this._stopAsked,
    };
  }

  private _withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this._lockChain.then(fn, fn);
    this._lockChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private _emit(kind: string, fields: Record<string, unknown> = {}): void {
    this._deps.host?.emit('work', { desk: this.id, kind, ...fields });
  }

  private _markUnsettled(): void {
    this._isSettled = false;
  }

  private _markSettled(): void {
    this._isSettled = true;
    const waiters = this._settledWaiters;
    this._settledWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private _waitSettled(): Promise<void> {
    if (this._isSettled) return Promise.resolve();
    return new Promise((resolve) => {
      this._settledWaiters.push(resolve);
    });
  }

  async submit(
    settings: MyraaWorkSettings,
    text: string,
    taskId: string,
    intent: WorkIntent = 'task'
  ): Promise<WorkSubmitResult> {
    return this._withLock(async () => {
      this._lastActivityMs = this._deps.nowMs();

      if (this._task && this._stopping) {
        await this._awaitStopped();
      }

      const route = routeKey(settings);
      let brain = this.brain;
      if (brain !== null && (brain.closed || (route !== this._route && !this.busy))) {
        await this._closeBrain();
        brain = null;
      }

      if (brain !== null && this.busy && !this._stopAsked) {
        if (addsNothing(text, this._said)) {
          return { ok: true, task: this._task, joined: true, duplicate: true };
        }
        this._said.push(text);
        this._added.push([text, this._steps]);
        await brain.say(text, { midJob: true });
        return { ok: true, task: this._task, joined: true };
      }

      const stopped = this._task && this._stopAsked ? this._said : this._recentlyStopped();
      if (intent !== 'resume' && stopped && addsNothing(text, stopped)) {
        return { ok: false, code: 'stopped_by_user' };
      }

      if (this._task && this._stopAsked) {
        this._finish('stopped', STOPPED_BEFORE_START);
      }
      if (intent === 'resume') {
        this._stopped = null;
      }

      if (brain === null) {
        brain = this._newBrain(settings);
        this.brain = brain;
        this._route = route;
        void Promise.resolve(brain.start()).catch((err: any) => {
          void this._onEvent('error', {
            detail: `${err?.name || 'Error'}: ${err?.message || err}`,
            fatal: true,
          });
        });
      }

      this._begin(taskId, 'task');
      this._said = [text];
      this._emit('started', { task: taskId, text: clipWorkText(text, 300) });
      void this._send(brain, text, taskId);
      this._watchIdle();
      return { ok: true, task: taskId, joined: false };
    });
  }

  private _recentlyStopped(): string[] | null {
    const last = this._stopped;
    if (last && this._deps.nowMs() - last.atMs <= this._deps.restartGuardMs) {
      return last.said;
    }
    return null;
  }

  private async _awaitStopped(): Promise<void> {
    if (this._isSettled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      this._waitSettled().then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), this._deps.stopSettleMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (timedOut) {
      await this._closeBrain();
    }
  }

  private async _send(brain: MyraaAgentBrain, text: string, taskId: string): Promise<void> {
    try {
      await brain.waitReady?.();
      if (this._task !== taskId) {
        return;
      }
      if (this._stopAsked) {
        this._finish('stopped', STOPPED_BEFORE_START);
        return;
      }
      await brain.say(text);
    } catch (err: any) {
      await this._onEvent('error', {
        detail: `${err?.name || 'Error'}: ${err?.message || err}`,
        fatal: true,
      });
    }
  }

  private _newBrain(settings: MyraaWorkSettings): MyraaAgentBrain {
    this._free = !settings.isCloud && (settings.provider || 'gemini') === 'gemini';
    const listener: BrainListener = (event, data = {}) => this._onEvent(event, data);

    if (this._deps.brainFactory) {
      return this._deps.brainFactory(this.id, settings, listener);
    }

    const transport = this._deps.transportFactory
      ? this._deps.transportFactory(settings, this.id)
      : this._deps.transport;

    if (!transport) {
      throw new WorkConfigError(
        'missing_transport',
        'No MyraaModelTransport or brainFactory configured for MyraaDesk.'
      );
    }

    const effort = settings.thinking || 'low';
    const config: MyraaAgentConfig = {
      model: settings.model,
      systemPrompt: settings.systemPrompt || 'You are MYRAA AI, a helpful personal device assistant.',
      cwd: settings.cwd ?? this._deps.agentWorkspace?.(),
      effort,
      thinking: agentThinking(settings.model, effort),
      builtinTools: settings.builtinTools,
      maxTurns: settings.maxSteps ?? 40,
      voice: false,
      persist: false,
      memoryDir: settings.memoryDir,
      skillsPlugin: settings.skillsEnabled ? settings.skillsPlugin : '',
      skills: settings.skillsQualified,
    };

    return new MyraaAgentEngine(config, {
      listener,
      transport,
      screen: this._deps.screenFactory ? this._deps.screenFactory(settings) : null,
      safety: this._deps.safety,
    });
  }

  private _begin(taskId: string, origin: string): void {
    this._task = taskId;
    this._origin = origin;
    this._runOrigin = origin;
    this._steps = 0;
    this._text = [];
    this._before = [];
    this._error = '';
    this._errorKind = '';
    this._said = [];
    this._added = [];
    this._stopAsked = false;
    this._stopping = false;
    this._lateAdds = null;
    this._markUnsettled();
  }

  async stop(): Promise<boolean> {
    const brain = this.brain;
    if (brain === null || brain.closed) return false;
    if (brain.working) {
      this._stopping = Boolean(this._task);
      await brain.interrupt();
      return true;
    }
    if (this._task) {
      this._stopAsked = true;
      return true;
    }
    return false;
  }

  async close(): Promise<void> {
    if (this._idleTimer) {
      clearInterval(this._idleTimer);
      this._idleTimer = null;
    }
    await this._withLock(async () => {
      await this._closeBrain();
    });
  }

  private async _closeBrain(): Promise<void> {
    const brain = this.brain;
    this.brain = null;
    this._route = null;
    if (brain !== null) {
      if (this._task) {
        this._finish('stopped', 'The work stopped because the desk closed.');
      }
      await brain.stop();
    }
  }

  private async _onEvent(event: BrainEventType, data: Record<string, any> = {}): Promise<void> {
    this._lastActivityMs = this._deps.nowMs();

    if ((event === 'tool_start' || event === 'text' || event === 'reply_start') && !this._task) {
      const late = this._lateAdds;
      this._lateAdds = null;
      let origin = 'notice';
      let text = '';
      if (late && this._deps.nowMs() - late.atMs <= this._deps.followupMs) {
        origin = 'followup';
        text = late.items.join(' / ');
      }
      this._begin(generateId(origin), origin);
      this._said = text ? [text] : [];
      this._emit('started', { task: this._task, origin, text: clipWorkText(text, 300) });
    }

    if (event === 'tool_start' && this._stopping && this.brain !== null) {
      void this.brain.interrupt();
    }

    if (event === 'tool_start') {
      this._steps += 1;
      if (this._text.length > 0) {
        this._before = this._text;
        this._text = [];
      }
      this._emit('step', {
        task: this._task,
        step: this._steps,
        label: clipWorkText(data.label, MAX_LABEL_CHARS),
        tool: String(data.tool || ''),
      });
    } else if (event === 'tool_end') {
      if (data.ok === false) {
        this._emit('step_failed', {
          task: this._task,
          step: this._steps,
          output: clipWorkText(data.output, 400),
        });
      }
    } else if (event === 'text') {
      this._text.push(String(data.text || ''));
    } else if (event === 'job_start') {
      const id = String(data.id || '');
      const label = clipWorkText(data.label, MAX_LABEL_CHARS);
      this._jobs.set(id, label);
      this._emit('job', {
        task: this._task,
        status: 'started',
        label,
        running: this._jobs.size,
      });
    } else if (event === 'job_end') {
      const id = String(data.id || '');
      this._jobs.delete(id);
      this._emit('job', {
        task: this._task,
        status: String(data.status || ''),
        label: clipWorkText(data.label, MAX_LABEL_CHARS),
        running: this._jobs.size,
      });
    } else if (event === 'error') {
      this._error = clipWorkText(scrubWorkErrorDetail(data.detail), 600);
      this._errorKind = String(data.kind || data.subtype || '');
      if (data.fatal) {
        if (this._task) {
          this._finish('failed', '');
        }
        const brain = this.brain;
        this.brain = null;
        this._route = null;
        if (brain !== null) {
          void brain.stop();
        }
      }
    } else if (event === 'run') {
      this._deps.host?.emit('run', { ...data, origin: this._runOrigin || 'notice' });
      this._runOrigin = '';
    } else if (event === 'turn_end') {
      this._runOrigin = '';
      const aborted = Boolean(data.aborted);
      const status = aborted ? 'stopped' : this._error ? 'failed' : 'completed';
      this._finish(status, '', this._free ? undefined : data.cost_usd);
    }
  }

  private _finish(status: 'completed' | 'stopped' | 'failed', fallback: string, cost?: unknown): void {
    if (!this._task) return;
    const report = this._text.join('').trim() || this._before.join('').trim() || fallback;
    const payload: Record<string, unknown> = {
      task: this._task,
      origin: this._origin,
      status,
      report: clipWorkText(report, MAX_REPORT_CHARS),
      steps: this._steps,
      jobs: Array.from(this._jobs.values()),
    };
    if (this._error) {
      payload.error = this._error;
      payload.error_kind = this._errorKind;
    }
    if (typeof cost === 'number' && Number.isFinite(cost)) {
      payload.cost_usd = cost;
    }

    this._emit('done', payload);

    const late = this._added.filter(([, atStep]) => atStep >= this._steps).map(([text]) => text);
    this._stopped = status === 'stopped' && this._said.length > 0 ? { atMs: this._deps.nowMs(), said: [...this._said] } : null;

    this._task = '';
    this._text = [];
    this._before = [];
    this._error = '';
    this._errorKind = '';
    this._said = [];
    this._added = [];
    this._stopAsked = false;
    this._stopping = false;
    this._lateAdds = late.length > 0 && status === 'completed' ? { atMs: this._deps.nowMs(), items: late } : null;
    this._markSettled();
  }

  private _watchIdle(): void {
    if (this._idleTimer) return;
    this._idleTimer = setInterval(() => {
      void this._checkIdle();
    }, this._deps.idlePollMs);
    if (typeof (this._idleTimer as { unref?: () => void }).unref === 'function') {
      (this._idleTimer as { unref: () => void }).unref();
    }
  }

  private async _checkIdle(): Promise<void> {
    const brain = this.brain;
    if (brain === null || brain.closed) {
      if (this._idleTimer) {
        clearInterval(this._idleTimer);
        this._idleTimer = null;
      }
      return;
    }
    if (this.busy || this._jobs.size > 0) return;
    if (this._deps.nowMs() - this._lastActivityMs >= this._deps.idleCloseMs) {
      await this._withLock(async () => {
        if (!this.busy && this._jobs.size === 0) {
          await this._closeBrain();
        }
      });
      if (this._idleTimer) {
        clearInterval(this._idleTimer);
        this._idleTimer = null;
      }
    }
  }
}

export class MyraaWorkManager {
  private readonly _desks = new Map<string, MyraaDesk>();
  private readonly _deps: MyraaWorkDependencies;

  constructor(deps: MyraaWorkDependencies = {}) {
    this._deps = deps;
  }

  async submit(payload: unknown): Promise<WorkSubmitResult> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new WorkConfigError('bad_request', 'JSON object required');
    }
    const raw = payload as Record<string, unknown>;
    const deskId = validateDeskId(raw.desk);
    const text = clipWorkText(raw.text, MAX_TASK_CHARS);
    if (!text) {
      throw new WorkConfigError('bad_request', 'text required');
    }
    const taskId = String(raw.task || '').trim().slice(0, 64) || generateId('task');
    let settings: MyraaWorkSettings;

    if (this._deps.strictConfig || isFullAppWorkConfig(raw.config)) {
      const store = this._deps.configStore ?? new MyraaConfigStore();
      let parsed: MyraaSettings;
      try {
        parsed = store.workSettings(raw.config);
      } catch (err) {
        if (err instanceof ConfigError) {
          throw new WorkConfigError(err.code, err.message);
        }
        throw err;
      }
      const missing = workMissing(parsed);
      if (missing) {
        return { ok: false, code: missing };
      }
      settings = fromMyraaSettings(parsed);
    } else {
      settings = normalizeWorkSettings(raw.config);
    }

    if (this._deps.validateSettings) {
      const missing = this._deps.validateSettings(settings);
      if (missing) {
        return { ok: false, code: missing };
      }
    }

    const rawIntent = String(raw.intent || 'task');
    const intent: WorkIntent = WORK_INTENTS.has(rawIntent as WorkIntent) ? (rawIntent as WorkIntent) : 'task';

    let desk = this._desks.get(deskId);
    if (!desk) {
      desk = new MyraaDesk(deskId, this._deps);
      this._desks.set(deskId, desk);
    }
    return desk.submit(settings, text, taskId, intent);
  }

  async stop(deskIdRaw: unknown): Promise<boolean> {
    const desk = this._desks.get(validateDeskId(deskIdRaw));
    return desk ? desk.stop() : false;
  }

  async close(deskIdRaw: unknown): Promise<boolean> {
    const id = validateDeskId(deskIdRaw);
    const desk = this._desks.get(id);
    if (!desk) return false;
    this._desks.delete(id);
    await desk.close();
    return true;
  }

  status(deskIdRaw: unknown): DeskPublicStatus {
    const id = validateDeskId(deskIdRaw);
    const desk = this._desks.get(id);
    return desk
      ? desk.publicStatus()
      : {
          desk: id,
          open: false,
          busy: false,
          task: '',
          steps: 0,
          jobs: [],
          starting: false,
          stopping: false,
        };
  }

  listStatuses(): DeskPublicStatus[] {
    return Array.from(this._desks.values()).map((desk) => desk.publicStatus());
  }

  async closeAll(): Promise<void> {
    const entries = Array.from(this._desks.entries());
    this._desks.clear();
    for (const [, desk] of entries) {
      await desk.close();
    }
  }
}
