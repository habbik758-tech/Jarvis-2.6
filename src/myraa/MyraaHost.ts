/**
 * MyraaHost — Mapped from Stonic `host.py`
 *
 * Engine-to-app status & event reporter: emits one JSON line per event to stdout
 * (e.g. `{"event":"ready","port":51234}` or `{"event":"screen","phase":"start"}`).
 *
 * App / host process managers (such as `electron/services/voice-beta-manager.js`)
 * read engine stdout line by line, ignoring non-JSON library logs, so every
 * emitted host notification is guaranteed to be a single JSON line followed by `\n`.
 * Broken pipe / closed stream errors are swallowed safely.
 */

import type { MyraaHostEmitter } from './MyraaAgentService';

export interface HostLineWriter {
  write(chunk: string): boolean | void;
}

export interface HostEventRecord {
  event: string;
  data: Record<string, unknown>;
  timestamp: string;
}

export type HostEventListener = (record: HostEventRecord) => void;

export interface MyraaHostOptions {
  /** Custom line writer; defaults to `process.stdout` when available. */
  writer?: HostLineWriter | null;
  /** Whether to write NDJSON lines to stdout/writer (default: true). */
  writeStdout?: boolean;
  /** Maximum in-memory ring buffer size for recent events (default: 200). */
  maxHistory?: number;
}

function defaultStdoutWriter(): HostLineWriter | null {
  if (typeof process !== 'undefined' && process.stdout && typeof process.stdout.write === 'function') {
    return {
      write(chunk: string) {
        return process.stdout.write(chunk);
      },
    };
  }
  return null;
}

/**
 * Serializes `{ event, ...fields }` onto a single JSON line without ASCII escaping
 * (`ensure_ascii=False` parity) and handles circular/non-JSON values safely.
 */
export function formatHostEventLine(event: string, fields: Record<string, unknown> = {}): string {
  const payload: Record<string, unknown> = { event, ...fields };
  const seen = new WeakSet<object>();
  const line = JSON.stringify(payload, (_key, value) => {
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'object' && value !== null) {
      if (seen.has(value)) return '[Circular]';
      seen.add(value);
    }
    return value;
  });
  return line.replace(/[\r\n]+/g, ' ');
}

export class MyraaHost implements MyraaHostEmitter {
  private readonly _writer: HostLineWriter | null;
  private readonly _writeStdout: boolean;
  private readonly _maxHistory: number;
  private readonly _history: HostEventRecord[] = [];
  private readonly _listeners = new Set<HostEventListener>();
  private _writing = false;
  private readonly _pendingLines: string[] = [];

  constructor(options: MyraaHostOptions = {}) {
    this._writer = options.writer === undefined ? defaultStdoutWriter() : options.writer;
    this._writeStdout = options.writeStdout ?? true;
    this._maxHistory = Math.max(0, options.maxHistory ?? 200);
  }

  /**
   * Emits a single-line JSON event to stdout (if enabled) and notifies subscribers.
   * Never throws on broken pipes / closed stdout (`OSError`/`EPIPE` parity).
   */
  emit(event: string, fields: Record<string, unknown> = {}): void {
    const cleanEvent = String(event || '');
    const data = fields && typeof fields === 'object' ? { ...fields } : {};

    if (this._maxHistory > 0) {
      const record: HostEventRecord = {
        event: cleanEvent,
        data,
        timestamp: new Date().toISOString(),
      };
      this._history.push(record);
      if (this._history.length > this._maxHistory) {
        this._history.shift();
      }
      for (const listener of this._listeners) {
        try {
          listener(record);
        } catch {
          // Listener failures must not break host emission
        }
      }
    } else {
      const record: HostEventRecord = {
        event: cleanEvent,
        data,
        timestamp: new Date().toISOString(),
      };
      for (const listener of this._listeners) {
        try {
          listener(record);
        } catch {
          // Listener failures must not break host emission
        }
      }
    }

    if (!this._writeStdout || !this._writer) return;

    let line: string;
    try {
      line = formatHostEventLine(cleanEvent, data);
    } catch {
      return;
    }

    this._pendingLines.push(line + '\n');
    this._flushQueue();
  }

  private _flushQueue(): void {
    if (this._writing || !this._writer) return;
    this._writing = true;
    try {
      while (this._pendingLines.length > 0) {
        const nextLine = this._pendingLines.shift()!;
        try {
          this._writer.write(nextLine);
        } catch {
          // Pipe closed / app exited: nobody left listening
        }
      }
    } finally {
      this._writing = false;
    }
  }

  events(): HostEventRecord[] {
    return this._history.map((r) => ({ ...r, data: { ...r.data } }));
  }

  clear(): void {
    this._history.length = 0;
  }

  subscribe(listener: HostEventListener): () => void {
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }
}

export const defaultHost = new MyraaHost();

/**
 * Module-level `emit(event, fields)` matching Stonic `host.py`'s `host.emit(...)`.
 */
export function emit(event: string, fields: Record<string, unknown> = {}): void {
  defaultHost.emit(event, fields);
}
