/**
 * MyraaVisual — Mapped from Stonic `visual.py`
 *
 * Visual Hub "drawer" harness sharing the user's configured brain route
 * (Stonic Cloud, Anthropic, OpenRouter Claude, or free Gemini key):
 *   - Tool-free single-turn writer (`tools: []`, `maxTurns: 1`, no disk persistence):
 *     even if a prompt asks for shell/file/screen actions, `denyVisualTool` rejects
 *     any tool invocation fail-closed.
 *   - Buffers streamed text tokens (`DELTA_FLUSH_SECS = 0.05s`) and emits structured
 *     `visual` host events (`started`, `delta`, `done`) over `MyraaHost`.
 *   - Supports pre-warming a spare client (`warm()` / `_warmNext()`) keyed by route
 *     digest (`routeKey`) with idle expiration (`SPARE_IDLE_SECS = 180s`), max
 *     concurrent runs (`MAX_RUNS = 2` evicting oldest), and clean cancellation.
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { MyraaHostEmitter } from './MyraaAgentService';
import {
  ConfigError,
  MyraaConfigStore,
  type MyraaSettings,
  agentThinking,
  openrouterClaude,
} from './MyraaConfig';

export const KINDS = new Set(['page']);
export const PURPOSE = 'visual';

export const MAX_SYSTEM_CHARS = 20_000;
export const MAX_PROMPT_CHARS = 160_000;
export const MAX_OUTPUT_TOKENS: Readonly<Record<string, number>> = { page: 16_000 };
export const RUN_TIMEOUT_SECS = 200.0;
export const MAX_RUNS = 2;
export const DELTA_FLUSH_SECS = 0.05;
export const SPARE_IDLE_SECS = 3 * 60;
export const ID_CHARS = 64;

export type VisualErrorCode =
  | ''
  | 'auth'
  | 'no_credit'
  | 'rate_limit'
  | 'blocked'
  | 'upstream'
  | 'empty'
  | 'timeout'
  | 'engine_failed';

const ASSISTANT_ERRORS: Readonly<Record<string, VisualErrorCode>> = {
  authentication_failed: 'auth',
  billing_error: 'no_credit',
  rate_limit: 'rate_limit',
  server_error: 'upstream',
  invalid_request: 'upstream',
};

const TEXT_ERRORS: ReadonlyArray<readonly [VisualErrorCode, readonly string[]]> = [
  [
    'blocked',
    [
      '402',
      'usage limit',
      'stonic_rate_limit',
      'plan_limit',
      'daily_limit',
      'monthly_limit',
      'insufficient_balance',
      'plan_unavailable',
    ],
  ],
  [
    'auth',
    [
      '401',
      'invalid x-api-key',
      'authentication',
      'api key not valid',
      'invalid_token',
      'permission_denied',
    ],
  ],
  ['no_credit', ['credit balance', 'billing']],
  ['rate_limit', ['429', 'rate_limit', 'rate limit', 'quota', 'resource_exhausted']],
];

export function clipVisualText(text: unknown, limit: number): string {
  const s = String(text ?? '');
  return s.length <= limit ? s : s.slice(0, limit);
}

function scrubVisualDetail(text: string, settings: MyraaSettings): string {
  let out = text;
  const secrets = [
    settings.keys.anthropic,
    settings.keys.openrouter,
    settings.keys.gemini,
    settings.keys.gemini_backup,
    settings.keys.groq,
    settings.cloud.token,
  ];
  for (const secret of secrets) {
    if (secret) {
      out = out.split(secret).join('<key>');
    }
  }
  return out;
}

export function validateVisualRunId(raw: unknown): string {
  const text = String(raw ?? '').trim();
  if (!text || text.length > ID_CHARS || !/^[A-Za-z0-9_-]+$/.test(text)) {
    throw new ConfigError('bad_request', 'run: chhota naam chahiye (harf, adad, - _)');
  }
  return text;
}

export function classifyVisualError(text: string, assistantError = ''): VisualErrorCode {
  const lowered = String(text ?? '').toLowerCase();
  for (const [code, hints] of TEXT_ERRORS) {
    if (hints.some((hint) => lowered.includes(hint))) {
      return code;
    }
  }
  if (assistantError) {
    return ASSISTANT_ERRORS[assistantError] ?? 'upstream';
  }
  return 'upstream';
}

export function routeMissing(settings: MyraaSettings): string {
  if (settings.isCloud) {
    return settings.cloud.brainProvider === 'anthropic' ? '' : 'cloud_no_agent';
  }
  const provider = settings.brain.provider;
  if (
    (provider !== 'anthropic' && provider !== 'openrouter' && provider !== 'gemini') ||
    (provider === 'openrouter' && !openrouterClaude(settings.brain.model))
  ) {
    return 'brain_not_claude';
  }
  return settings.keys.forBrain(provider) ? '' : `${provider}_key_missing`;
}

export function visualWorkspace(homeDir: string): string {
  const dir = path.join(homeDir || process.cwd(), 'visual');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function routeKey(settings: MyraaSettings, kind: string, system: string): string {
  const digest = createHash('sha256').update(system, 'utf-8').digest('hex').slice(0, 16);
  const cloud = settings.cloud;
  return JSON.stringify([
    kind,
    digest,
    settings.mode,
    settings.brain.provider,
    settings.brain.model,
    settings.keys.forBrain(settings.brain.provider),
    cloud.url,
    cloud.token,
    cloud.brainModel,
  ]);
}

export function denyVisualTool(name: string): { allowed: false; message: string } {
  void name;
  return {
    allowed: false,
    message: 'The Visual Hub drawer has no tools. Write the visual as text only.',
  };
}

export interface VisualClientOptions {
  model: string;
  kind: string;
  system: string;
  settings: MyraaSettings;
  maxOutputTokens: number;
  maxTurns: 1;
  tools: [];
  settingSources: [];
  includePartialMessages: true;
  noSessionPersistence: true;
  effort: 'low';
  thinking: { type: string } | null;
  cwd: string;
  canUseTool: (name: string) => { allowed: false; message: string };
}

export function optionsFor(
  settings: MyraaSettings,
  kind: string,
  system: string,
  cwd = ''
): VisualClientOptions {
  const model = settings.brain.model;
  return {
    model,
    kind,
    system,
    settings,
    maxOutputTokens: MAX_OUTPUT_TOKENS[kind] ?? 16_000,
    maxTurns: 1,
    tools: [],
    settingSources: [],
    includePartialMessages: true,
    noSessionPersistence: true,
    effort: 'low',
    thinking: agentThinking(model, 'low'),
    cwd,
    canUseTool: denyVisualTool,
  };
}

export type VisualStreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'message_delta'; stopReason?: string; outputTokens?: number }
  | { type: 'assistant'; text: string; error?: string }
  | { type: 'result'; isError?: boolean; errors?: string[]; result?: string; outputTokens?: number };

export interface VisualDrawerClient {
  query(prompt: string): Promise<void>;
  receiveResponse(): AsyncIterable<VisualStreamEvent>;
  interrupt?(): Promise<void> | void;
  disconnect?(): Promise<void> | void;
}

export type VisualClientFactory = (options: VisualClientOptions) => Promise<VisualDrawerClient>;

interface SpareClient {
  key: string;
  task: Promise<VisualDrawerClient>;
  madeMonoMs: number;
  settled: boolean;
}

interface VisualRun {
  id: string;
  kind: string;
  startedMonoMs: number;
  client: VisualDrawerClient | null;
  task: Promise<void> | null;
  stopped: boolean;
}

export interface MyraaVisualManagerOptions {
  configStore: MyraaConfigStore;
  host?: MyraaHostEmitter;
  clientFactory?: VisualClientFactory;
  homeDir?: string;
  deltaFlushMs?: number;
  runTimeoutMs?: number;
  spareIdleMs?: number;
  nowMonoMs?: () => number;
}

export class MyraaVisualManager {
  private readonly _configStore: MyraaConfigStore;
  private readonly _host?: MyraaHostEmitter;
  private readonly _clientFactory?: VisualClientFactory;
  private readonly _homeDir: string;
  private readonly _deltaFlushMs: number;
  private readonly _runTimeoutMs: number;
  private readonly _spareIdleMs: number;
  private readonly _nowMonoMs: () => number;

  private readonly _runs = new Map<string, VisualRun>();
  private _spare: SpareClient | null = null;
  private _spareTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: MyraaVisualManagerOptions) {
    this._configStore = options.configStore;
    this._host = options.host;
    this._clientFactory = options.clientFactory;
    this._homeDir = options.homeDir ?? '';
    this._deltaFlushMs = options.deltaFlushMs ?? DELTA_FLUSH_SECS * 1000;
    this._runTimeoutMs = options.runTimeoutMs ?? RUN_TIMEOUT_SECS * 1000;
    this._spareIdleMs = options.spareIdleMs ?? SPARE_IDLE_SECS * 1000;
    this._nowMonoMs = options.nowMonoMs ?? (() => performance.now());
  }

  private _emit(run: VisualRun, kind: string, fields: Record<string, unknown> = {}): void {
    this._host?.emit('visual', {
      run: run.id,
      kind,
      ...fields,
    });
  }

  private _parseRequest(payload: unknown): { kind: string; system: string; settings: MyraaSettings } {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new ConfigError('bad_request', 'JSON object chahiye');
    }
    const obj = payload as Record<string, unknown>;
    const kind = String(obj.kind ?? '');
    if (!KINDS.has(kind)) {
      throw new ConfigError('bad_request', `kind: ${Array.from(KINDS).sort().join(' | ')}`);
    }
    const system = String(obj.system ?? '').trim();
    if (!system || system.length > MAX_SYSTEM_CHARS) {
      throw new ConfigError('bad_request', `system: 1–${MAX_SYSTEM_CHARS} huroof`);
    }
    const settings = this._configStore.workSettings(obj.config);
    settings.brain.thinking = 'low';
    if (settings.isCloud) {
      settings.cloud.purpose = PURPOSE;
    }
    return { kind, system, settings };
  }

  private async _connect(settings: MyraaSettings, kind: string, system: string): Promise<VisualDrawerClient> {
    if (!this._clientFactory) {
      throw new Error('No visual client factory configured');
    }
    const cwd = this._homeDir ? visualWorkspace(this._homeDir) : '';
    return this._clientFactory(optionsFor(settings, kind, system, cwd));
  }

  private async _disconnect(client: VisualDrawerClient | null): Promise<void> {
    if (!client?.disconnect) return;
    try {
      await Promise.race([
        Promise.resolve(client.disconnect()),
        new Promise<void>((resolve) => setTimeout(resolve, 5000)),
      ]);
    } catch {
      // ignore disconnect cleanup error
    }
  }

  private async _dropSpare(): Promise<void> {
    const spare = this._spare;
    this._spare = null;
    if (this._spareTimer) {
      clearInterval(this._spareTimer);
      this._spareTimer = null;
    }
    if (!spare) return;
    try {
      const client = await spare.task;
      await this._disconnect(client);
    } catch {
      // warm-up failed before use; nothing to disconnect
    }
  }

  private _ensureSpareIdleTimer(): void {
    if (this._spareTimer || !this._spare) return;
    const checkEveryMs = Math.min(30_000, Math.max(50, Math.floor(this._spareIdleMs / 3)));
    this._spareTimer = setInterval(() => {
      if (!this._spare) {
        if (this._spareTimer) {
          clearInterval(this._spareTimer);
          this._spareTimer = null;
        }
        return;
      }
      if (this._nowMonoMs() - this._spare.madeMonoMs >= this._spareIdleMs) {
        void this._dropSpare();
      }
    }, checkEveryMs);
    if (typeof this._spareTimer.unref === 'function') {
      this._spareTimer.unref();
    }
  }

  private _warmNext(settings: MyraaSettings, kind: string, system: string): void {
    if (this._spare !== null) return;
    const key = routeKey(settings, kind, system);
    const spare: SpareClient = {
      key,
      madeMonoMs: this._nowMonoMs(),
      settled: false,
      task: this._connect(settings, kind, system),
    };
    spare.task.then(
      () => {
        spare.settled = true;
      },
      () => {
        spare.settled = true;
      }
    );
    this._spare = spare;
    this._ensureSpareIdleTimer();
  }

  private async _takeClient(
    settings: MyraaSettings,
    kind: string,
    system: string
  ): Promise<{ client: VisualDrawerClient; warm: boolean }> {
    const key = routeKey(settings, kind, system);
    const spare = this._spare;
    if (spare !== null && spare.key === key) {
      this._spare = null;
      if (this._spareTimer) {
        clearInterval(this._spareTimer);
        this._spareTimer = null;
      }
      try {
        const client = await spare.task;
        return { client, warm: true };
      } catch {
        // Spare failed to warm; connect a fresh client below
      }
    } else if (spare !== null) {
      await this._dropSpare();
    }
    const client = await this._connect(settings, kind, system);
    return { client, warm: false };
  }

  async warm(payload: unknown): Promise<{ ok: boolean; code?: string }> {
    const { kind, system, settings } = this._parseRequest(payload);
    const missing = routeMissing(settings);
    if (missing) {
      return { ok: false, code: missing };
    }
    this._warmNext(settings, kind, system);
    return { ok: true };
  }

  async run(payload: unknown): Promise<{ ok: boolean; code?: string; run?: string }> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new ConfigError('bad_request', 'JSON object chahiye');
    }
    const obj = payload as Record<string, unknown>;
    const runId = validateVisualRunId(obj.run);
    const { kind, system, settings } = this._parseRequest(obj);
    const rawPrompt = String(obj.prompt ?? '').trim();
    if (!rawPrompt) {
      throw new ConfigError('bad_request', 'prompt chahiye');
    }
    const prompt = clipVisualText(rawPrompt, MAX_PROMPT_CHARS);

    const missing = routeMissing(settings);
    if (missing) {
      return { ok: false, code: missing };
    }
    if (this._runs.has(runId)) {
      return { ok: false, code: 'duplicate' };
    }

    while (this._runs.size >= MAX_RUNS) {
      let oldest: VisualRun | null = null;
      for (const item of this._runs.values()) {
        if (!oldest || item.startedMonoMs < oldest.startedMonoMs) {
          oldest = item;
        }
      }
      if (!oldest) break;
      await this.stop(oldest.id);
      if (oldest.task) {
        await Promise.allSettled([oldest.task]);
      }
    }

    const current: VisualRun = {
      id: runId,
      kind,
      startedMonoMs: this._nowMonoMs(),
      client: null,
      task: null,
      stopped: false,
    };
    this._runs.set(runId, current);
    current.task = this._drive(current, settings, system, prompt);
    return { ok: true, run: runId };
  }

  private async _drive(
    current: VisualRun,
    settings: MyraaSettings,
    system: string,
    prompt: string
  ): Promise<void> {
    let client: VisualDrawerClient | null = null;
    let status: 'done' | 'failed' | 'stopped' = 'done';
    let error: VisualErrorCode = '';
    let detail = '';
    let outputTokens = 0;
    let stopReason = '';
    let chars = 0;
    let warm = false;
    const pending: string[] = [];
    let lastFlushMono = this._nowMonoMs();
    let firstAtMono = 0;

    const flush = () => {
      if (pending.length > 0) {
        this._emit(current, 'delta', { text: pending.join('') });
        pending.length = 0;
      }
      lastFlushMono = this._nowMonoMs();
    };

    try {
      const taken = await this._takeClient(settings, current.kind, system);
      client = taken.client;
      warm = taken.warm;
      current.client = client;

      if (current.stopped) {
        status = 'stopped';
        return;
      }

      this._emit(current, 'started', { warm });
      await client.query(prompt);

      let sawDelta = false;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        if (client?.interrupt) {
          void Promise.resolve(client.interrupt()).catch(() => {});
        }
      }, this._runTimeoutMs);

      try {
        for await (const msg of client.receiveResponse()) {
          if (current.stopped) {
            status = 'stopped';
            return;
          }
          if (timedOut) {
            status = 'failed';
            error = 'timeout';
            break;
          }

          if (msg.type === 'text_delta' && msg.text) {
            if (!firstAtMono) {
              firstAtMono = this._nowMonoMs();
            }
            sawDelta = true;
            chars += msg.text.length;
            pending.push(msg.text);
            if (this._nowMonoMs() - lastFlushMono >= this._deltaFlushMs) {
              flush();
            }
          } else if (msg.type === 'message_delta') {
            if (msg.stopReason) stopReason = msg.stopReason;
            if (typeof msg.outputTokens === 'number') outputTokens = msg.outputTokens;
          } else if (msg.type === 'assistant') {
            if (msg.error) {
              status = 'failed';
              error = classifyVisualError(msg.text, msg.error);
              detail = clipVisualText(scrubVisualDetail(msg.text, settings), 300);
            } else if (msg.text && !sawDelta) {
              if (!firstAtMono) {
                firstAtMono = this._nowMonoMs();
              }
              chars += msg.text.length;
              pending.push(msg.text);
              flush();
            }
          } else if (msg.type === 'result') {
            if (msg.isError && status !== 'failed') {
              const reason =
                (msg.errors && msg.errors.length > 0 ? msg.errors.join('; ') : '') ||
                String(msg.result || '');
              status = 'failed';
              error = classifyVisualError(reason);
              detail = clipVisualText(scrubVisualDetail(reason, settings), 300);
            }
            if (typeof msg.outputTokens === 'number') {
              outputTokens = msg.outputTokens;
            }
          }
        }
      } finally {
        clearTimeout(timer);
      }

      if (current.stopped) {
        status = 'stopped';
        return;
      }
      if (timedOut) {
        status = 'failed';
        error = 'timeout';
      }

      flush();
      if (status === 'done' && chars === 0) {
        status = 'failed';
        error = 'empty';
      }
    } catch (err: unknown) {
      if (current.stopped) {
        status = 'stopped';
      } else {
        const name = err instanceof Error ? err.name : 'Error';
        const msg = err instanceof Error ? err.message : String(err);
        const text = `${name}: ${msg}`;
        status = 'failed';
        error = client === null ? 'engine_failed' : classifyVisualError(text);
        detail = clipVisualText(scrubVisualDetail(text, settings), 300);
      }
    } finally {
      if (status !== 'stopped') {
        flush();
      }
      this._runs.delete(current.id);
      const ms = Math.max(0, Math.round(this._nowMonoMs() - current.startedMonoMs));
      const firstMs = firstAtMono ? Math.max(0, Math.round(firstAtMono - current.startedMonoMs)) : 0;
      this._emit(current, 'done', {
        status,
        error,
        detail,
        truncated: stopReason === 'max_tokens',
        output_tokens: outputTokens,
        ms,
        first_ms: firstMs,
        warm,
      });
      await this._disconnect(client);
      if (status === 'done') {
        this._warmNext(settings, current.kind, system);
      }
    }
  }

  async stop(runId: unknown): Promise<boolean> {
    const id = validateVisualRunId(runId);
    const current = this._runs.get(id);
    if (!current) return false;
    current.stopped = true;
    if (current.client?.interrupt) {
      try {
        await Promise.race([
          Promise.resolve(current.client.interrupt()),
          new Promise<void>((resolve) => setTimeout(resolve, 3000)),
        ]);
      } catch {
        // ignore interrupt error
      }
    }
    return true;
  }

  status(): { runs: Array<{ run: string; kind: string }>; warm: boolean } {
    return {
      runs: Array.from(this._runs.values()).map((item) => ({
        run: item.id,
        kind: item.kind,
      })),
      warm: this._spare !== null,
    };
  }

  async waitAll(): Promise<void> {
    const tasks = Array.from(this._runs.values())
      .map((item) => item.task)
      .filter((t): t is Promise<void> => t !== null);
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }

  async closeAll(): Promise<void> {
    for (const runId of Array.from(this._runs.keys())) {
      try {
        await this.stop(runId);
      } catch {
        // ignore
      }
    }
    await this.waitAll();
    await this._dropSpare();
  }
}
