/**
 * MyraaCloud — Mapped from Stonic `cloud.py`
 *
 * Stonic Cloud gateway adapter for Speech (`POST /v1/voice-beta/speech`),
 * Live listening (`WS /v1/voice-beta/listen/...`), and unified gateway denial
 * mapping (`describeDenial` -> `SpeechUnavailable`).
 */

import type { HttpOptions } from '@google/genai';
import { SpeechUnavailable, type SpeechSpeaker } from './MyraaGeminiTts';

export const SPEECH_PATH = '/v1/voice-beta/speech';
export const LISTEN_PATH = '/v1/voice-beta/listen';

export const CONNECT_TIMEOUT_SECS = 10.0;
export const READ_TIMEOUT_SECS = 30.0;
export const KEEP_ALIVE_SECS = 300.0;

export function describeDenial(
  status: number,
  body?: Uint8Array | string | Record<string, unknown> | null
): SpeechUnavailable {
  let message = '';
  let resetsAt = '';

  try {
    let parsed: Record<string, unknown> | null = null;
    if (body instanceof Uint8Array) {
      const decoded = Buffer.from(body).toString('utf-8').trim();
      parsed = decoded ? (JSON.parse(decoded) as Record<string, unknown>) : {};
    } else if (typeof body === 'string') {
      const trimmed = body.trim();
      parsed = trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : {};
    } else if (body && typeof body === 'object') {
      parsed = body;
    }

    const errorField = parsed?.error;
    if (errorField && typeof errorField === 'object' && !Array.isArray(errorField)) {
      const errObj = errorField as Record<string, unknown>;
      message = String(errObj.message ?? '');
      resetsAt = String(errObj.resets_at ?? '');
    } else if (errorField !== undefined && errorField !== null) {
      message = String(errorField);
    } else if (parsed && (parsed.message || parsed.detail || parsed.code)) {
      message = String(parsed.message ?? parsed.detail ?? parsed.code ?? '');
      resetsAt = String(parsed.resets_at ?? '');
    }
  } catch {
    message = '';
  }

  const detail = message.replace(/\s+/g, ' ').trim().slice(0, 200);

  if (status === 401 || status === 403) {
    return new SpeechUnavailable('cloud_signin', detail || 'Stonic Cloud did not accept this sign-in.');
  }
  if (status === 402) {
    return new SpeechUnavailable('cloud_no_plan', detail || 'No active Stonic Cloud plan.');
  }
  if (status === 429) {
    if (message === 'too_many_requests' || message === 'queue_timeout') {
      return new SpeechUnavailable('cloud_unavailable', 'Too many requests at once.');
    }
    return new SpeechUnavailable('cloud_limit', resetsAt ? `resets_at=${resetsAt}` : detail);
  }
  if (status === 422) {
    return new SpeechUnavailable('cloud_voice_rejected', 'The voice model would not speak this line.');
  }
  return new SpeechUnavailable('cloud_unavailable', detail || `Stonic Cloud returned ${status}.`);
}

export interface CloudSpeechOptions {
  url: string;
  token: string;
  voice: string;
  fetchImpl?: typeof fetch;
  connectTimeoutSecs?: number;
  readTimeoutSecs?: number;
}

export class CloudSpeech implements SpeechSpeaker {
  private readonly _baseUrl: string;
  private readonly _token: string;
  private readonly _voice: string;
  private readonly _fetch: typeof fetch;
  private readonly _connectTimeoutMs: number;
  private readonly _readTimeoutMs: number;
  private readonly _controllers = new Set<AbortController>();
  private _closed = false;

  constructor(options: CloudSpeechOptions) {
    this._baseUrl = options.url.replace(/\/+$/, '');
    this._token = options.token;
    this._voice = options.voice;
    this._fetch = options.fetchImpl ?? fetch;
    this._connectTimeoutMs = Math.max(100, (options.connectTimeoutSecs ?? CONNECT_TIMEOUT_SECS) * 1000);
    this._readTimeoutMs = Math.max(100, (options.readTimeoutSecs ?? READ_TIMEOUT_SECS) * 1000);
  }

  async check(): Promise<void> {
    if (this._closed) return;
    const controller = new AbortController();
    this._controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), this._connectTimeoutMs);
    try {
      await this._fetch(`${this._baseUrl}/health`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this._token}` },
        signal: controller.signal,
      });
    } catch {
      // Non-fatal connection warm failure; surfaced cleanly if first speech request fails
    } finally {
      clearTimeout(timer);
      this._controllers.delete(controller);
    }
  }

  async newReply(): Promise<void> {
    return;
  }

  async *speak(text: string, style = ''): AsyncGenerator<Uint8Array, void, void> {
    if (this._closed) {
      throw new SpeechUnavailable('cloud_unavailable', 'CloudSpeech client closed.');
    }

    const payload: Record<string, unknown> = {
      text,
      voice: this._voice,
    };
    if (style) {
      payload.style = style;
    }

    const controller = new AbortController();
    this._controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), this._readTimeoutMs);

    try {
      let response: Response;
      try {
        response = await this._fetch(`${this._baseUrl}${SPEECH_PATH}`, {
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
        throw new SpeechUnavailable('cloud_unavailable', msg.slice(0, 200));
      }

      if (response.status !== 200) {
        const body = new Uint8Array(await response.arrayBuffer().catch(() => new ArrayBuffer(0)));
        throw describeDenial(response.status, body);
      }

      let gotAudio = false;
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              gotAudio = true;
              yield value;
            }
          }
        } catch (error) {
          if (error instanceof SpeechUnavailable) throw error;
          const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
          throw new SpeechUnavailable('cloud_unavailable', msg.slice(0, 200));
        } finally {
          reader.releaseLock();
        }
      } else {
        const buf = new Uint8Array(await response.arrayBuffer().catch(() => new ArrayBuffer(0)));
        if (buf.byteLength > 0) {
          gotAudio = true;
          yield buf;
        }
      }

      if (!gotAudio) {
        throw new SpeechUnavailable('cloud_voice_failed', 'Stonic Cloud returned no audio for this line.');
      }
    } finally {
      clearTimeout(timer);
      this._controllers.delete(controller);
    }
  }

  async close(): Promise<void> {
    this._closed = true;
    for (const controller of Array.from(this._controllers)) {
      try {
        controller.abort();
      } catch {
        // ignore abort errors during teardown
      }
    }
    this._controllers.clear();
  }
}

export function listenHttpOptions(url: string): HttpOptions {
  const clean = url.replace(/\/+$/, '');
  return { baseUrl: `${clean}${LISTEN_PATH}` };
}

export function listenWebsocketUrl(url: string): string {
  const clean = url.replace(/\/+$/, '');
  if (clean.startsWith('http://')) {
    return `ws://${clean.slice('http://'.length)}${LISTEN_PATH}`;
  }
  if (clean.startsWith('https://')) {
    return `wss://${clean.slice('https://'.length)}${LISTEN_PATH}`;
  }
  return `${clean}${LISTEN_PATH}`;
}

export function allowPlainGateway(stt: unknown, url: string): void {
  if (!url.startsWith('http://') || !stt || typeof stt !== 'object') {
    return;
  }
  const target = stt as {
    _client?: { _api_client?: { _websocket_base_url?: () => string; _websocket_ssl_ctx?: unknown } };
    apiClient?: { websocketBaseUrl?: string | (() => string) };
  };
  const wsUrl = listenWebsocketUrl(url);
  const apiClient = target._client?._api_client;
  if (apiClient) {
    apiClient._websocket_base_url = () => wsUrl;
    apiClient._websocket_ssl_ctx = {};
  }
  if (target.apiClient) {
    target.apiClient.websocketBaseUrl = wsUrl;
  }
}
