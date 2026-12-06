/**
 * MyraaBridge — Mapped from Stonic `bridge.py` (AppChannel & ToolBridge)
 *
 * Bidirectional communication bridge between `MyraaAgentEngine` / `MyraaAgentService`
 * and the Android/Web host application:
 *  1. `MyraaAppChannel` delivers outgoing engine events (`myraa-tool-call`,
 *     `myraa-activity`, `myraa-thinking`, `myraa-context`, `myraa-agent-session`,
 *     `myraa-life`, `myraa-job`, `myraa-floor`) over any attached UI/native sink
 *     without ever throwing when disconnected.
 *  2. `MyraaBridge` dispatches `myraa-tool-call` requests (`{ id, name, args }`)
 *     and awaits async `resolve(id, payload)` responses (e.g. from Web UI or
 *     `POST /api/myraa/tool-result`) with bounded timeout, result size clamping
 *     (`MAX_RESULT_CHARS`, `MAX_IMAGE_BASE64_CHARS`), and clean shutdown via `close()`.
 */

import type { MyraaBridgeChannel, MyraaToolBridge } from './MyraaAgentService';
import type { AppToolExecutor } from './MyraaAgentEngine';

export const MAX_RESULT_CHARS = 24_000;
export const MAX_IMAGE_BASE64_CHARS = 6_000_000;
export const DEFAULT_TOOL_TIMEOUT_MS = 90_000;

export type MyraaChannelSink = (data: Record<string, any>) => Promise<void> | void;

export interface MyraaChannelWorker {
  queueFrame?: (frame: { data: Record<string, any> } | Record<string, any>) => Promise<void> | void;
  queue_frame?: (frame: { data: Record<string, any> } | Record<string, any>) => Promise<void> | void;
  send?: (data: Record<string, any>) => Promise<boolean | void> | boolean | void;
}

export type MyraaChannelTarget = MyraaChannelSink | MyraaChannelWorker;

export interface MyraaToolResultPayload {
  ok?: boolean;
  text?: string;
  image?: {
    data?: string;
    mimeType?: string;
  } | null;
}

export interface MyraaToolCallResult {
  ok: boolean;
  text: string;
  image?: {
    data: string;
    mimeType: string;
  };
}

export interface MyraaToolBridgeOptions {
  timeoutMs?: number;
  timeoutSecs?: number;
  eventType?: 'myraa-tool-call' | 'stonic-tool-call';
}

function generateCallId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 14)}`;
}

/**
 * Outgoing channel to the Android/Web host UI.
 * Pipeline/UI mounts attach a sink or worker; sending while detached or during
 * teardown safely returns `false` instead of failing the agent turn.
 */
export class MyraaAppChannel implements MyraaBridgeChannel {
  private _target: MyraaChannelTarget | null = null;

  get attached(): boolean {
    return this._target !== null;
  }

  attach(target: MyraaChannelTarget | null): void {
    this._target = target;
  }

  detach(): void {
    this._target = null;
  }

  async send(data: Record<string, any>): Promise<boolean> {
    const target = this._target;
    if (!target) {
      return false;
    }
    try {
      if (typeof target === 'function') {
        await target(data);
        return true;
      }
      if (typeof target.queueFrame === 'function') {
        await target.queueFrame({ data });
        return true;
      }
      if (typeof target.queue_frame === 'function') {
        await target.queue_frame({ data });
        return true;
      }
      if (typeof target.send === 'function') {
        const res = await target.send(data);
        return res !== false;
      }
      return false;
    } catch {
      return false;
    }
  }
}

interface PendingCall {
  resolve: (result: MyraaToolCallResult) => void;
  timer: ReturnType<typeof setTimeout>;
  settled: boolean;
}

/**
 * Request/response tool execution bridge (`MyraaToolBridge`).
 * Can also be passed directly as `MyraaAgentEngineDependencies.callApp` via
 * `bridge.asAppExecutor()`.
 */
export class MyraaBridge implements MyraaToolBridge {
  private readonly _channel: MyraaAppChannel | MyraaBridgeChannel;
  private readonly _timeoutMs: number;
  private readonly _eventType: 'myraa-tool-call' | 'stonic-tool-call';
  private readonly _waiting = new Map<string, PendingCall>();

  constructor(
    channel: MyraaAppChannel | MyraaBridgeChannel,
    options?: MyraaToolBridgeOptions | number
  ) {
    this._channel = channel;
    if (typeof options === 'number') {
      this._timeoutMs = Math.max(1, Number.isFinite(options) ? options * 1000 : DEFAULT_TOOL_TIMEOUT_MS);
      this._eventType = 'myraa-tool-call';
    } else {
      const rawMs =
        options?.timeoutMs !== undefined
          ? options.timeoutMs
          : options?.timeoutSecs !== undefined
            ? options.timeoutSecs * 1000
            : DEFAULT_TOOL_TIMEOUT_MS;
      this._timeoutMs = Math.max(1, Number.isFinite(rawMs) ? rawMs : DEFAULT_TOOL_TIMEOUT_MS);
      this._eventType = options?.eventType ?? 'myraa-tool-call';
    }
  }

  get pendingCount(): number {
    return this._waiting.size;
  }

  asAppExecutor(): AppToolExecutor {
    return (name, args) => this.call(name, args);
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<MyraaToolCallResult> {
    const callId = generateCallId();

    return new Promise<MyraaToolCallResult>((resolvePromise) => {
      const cleanupAndResolve = (result: MyraaToolCallResult) => {
        const entry = this._waiting.get(callId);
        if (entry) {
          if (entry.settled) return;
          entry.settled = true;
          clearTimeout(entry.timer);
          this._waiting.delete(callId);
        }
        resolvePromise(result);
      };

      const timeoutSecs = Math.round(this._timeoutMs / 1000);
      const timer = setTimeout(() => {
        cleanupAndResolve({
          ok: false,
          text: `${name} did not answer in time (${timeoutSecs}s). Do not retry it right now; tell them it did not work.`,
        });
      }, this._timeoutMs);

      this._waiting.set(callId, {
        resolve: cleanupAndResolve,
        timer,
        settled: false,
      });

      Promise.resolve()
        .then(() =>
          this._channel.send({
            type: this._eventType,
            id: callId,
            name,
            args,
          })
        )
        .then((sent) => {
          // Only treat explicit `false` return as disconnected (plain void sinks return `undefined`)
          if (sent === false) {
            cleanupAndResolve({
              ok: false,
              text: `${name} could not run: the Myraa app is not connected right now.`,
            });
          }
        })
        .catch(() => {
          cleanupAndResolve({
            ok: false,
            text: `${name} could not run: the Myraa app is not connected right now.`,
          });
        });
    });
  }

  resolve(callId: string, payload: MyraaToolResultPayload): boolean {
    const entry = this._waiting.get(String(callId || ''));
    if (!entry || entry.settled) {
      return false;
    }

    const result: MyraaToolCallResult = {
      ok: Boolean(payload?.ok),
      text: String(payload?.text ?? '').slice(0, MAX_RESULT_CHARS),
    };

    const image = payload?.image;
    if (
      image &&
      typeof image === 'object' &&
      typeof image.data === 'string' &&
      image.data.length > 0 &&
      image.data.length <= MAX_IMAGE_BASE64_CHARS
    ) {
      result.image = {
        data: image.data,
        mimeType: String(image.mimeType || 'image/jpeg').slice(0, 40),
      };
    }

    entry.resolve(result);
    return true;
  }

  close(): void {
    const entries = Array.from(this._waiting.values());
    for (const entry of entries) {
      entry.resolve({
        ok: false,
        text: 'The conversation ended before this finished.',
      });
    }
    this._waiting.clear();
  }
}

export const AppChannel = MyraaAppChannel;
export const ToolBridge = MyraaBridge;
