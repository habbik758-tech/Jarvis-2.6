/**
 * MyraaAimer — Mapped from Stonic `aim.py` (UI-TARS Visual Pointing Model Client)
 *
 * Translates natural-language UI descriptions ("the blue Save button at the bottom right")
 * into `(x, y)` coordinates in the exact dimensions of the supplied screenshot using
 * UI-TARS via OpenRouter's `/chat/completions` endpoint:
 *   - Enforces Agent S3 `generate_coords` prompt format (`Query:{description}\nOutput only the coordinate of one point in your response.\n`).
 *   - Parses numeric coordinates with `_SLACK = 1.02` out-of-bounds guard and clamps to `[0, width - 1]`.
 *   - Translates HTTP/API/inline-200 errors into structured `AimError` instances with card-recognized
 *     `kind` codes (`no_key`, `key_limit`, `invalid_key`, `no_credits`, `model_unavailable`,
 *     `forbidden`, `rate_limit`, `unavailable`, `timeout`, `network`, `bad_answer`, `refused`).
 *   - Never silently falls back on failure: stops and surfaces a clear reason to the brain.
 */

import {
  AimError,
  type MyraaAimer,
  type ScreenShot,
} from './MyraaScreenAutomation';
import type { MyraaSettings } from './MyraaConfig';

export { AimError } from './MyraaScreenAutomation';

export const AIM_OUTSIDE_SLACK = 1.02;

const NUMBER_RE = /\d+(?:\.\d+)?/g;

export type AimErrorKind =
  | 'no_key'
  | 'key_limit'
  | 'invalid_key'
  | 'no_credits'
  | 'model_unavailable'
  | 'forbidden'
  | 'rate_limit'
  | 'unavailable'
  | 'timeout'
  | 'network'
  | 'bad_answer'
  | 'refused'
  | 'aim_failed';

export function promptFor(description: string): string {
  return `Query:${description}\nOutput only the coordinate of one point in your response.\n`;
}

export function parsePoint(text: string, width: number, height: number): [number, number] {
  const matches = String(text ?? '').match(NUMBER_RE);
  if (!matches || matches.length < 2) {
    throw new AimError(
      'The pointing model did not return a position. Describe the element differently and try again.',
      'bad_answer'
    );
  }
  const x = Number(matches[0]);
  const y = Number(matches[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new AimError(
      'The pointing model did not return a position. Describe the element differently and try again.',
      'bad_answer'
    );
  }
  if (x > width * AIM_OUTSIDE_SLACK || y > height * AIM_OUTSIDE_SLACK) {
    throw new AimError(
      'The pointing model returned a position outside the screen. Describe the element differently and try again.',
      'bad_answer'
    );
  }
  return [
    Math.max(0, Math.min(Math.round(x), Math.max(0, width - 1))),
    Math.max(0, Math.min(Math.round(y), Math.max(0, height - 1))),
  ];
}

export function explainStatus(status: number, body: string): AimError {
  const text = String(body || '').toLowerCase();
  if (
    text.includes('key limit exceeded') ||
    text.includes('limit exceeded for this key') ||
    text.includes('key spending limit')
  ) {
    return new AimError(
      "The OpenRouter API key has reached the spending limit set on it. Raise the key's limit on openrouter.ai, or use another key.",
      'key_limit'
    );
  }
  if (status === 401) {
    return new AimError(
      'OpenRouter rejected the API key saved in Beta settings (wrong, deleted or disabled). A working OpenRouter key is needed there.',
      'invalid_key'
    );
  }
  if (status === 402) {
    return new AimError(
      'The OpenRouter key is fine, but the OpenRouter account has no credits left. Credits are added on openrouter.ai.',
      'no_credits'
    );
  }
  if (
    text.includes('no endpoints found') ||
    text.includes('data policy') ||
    text.includes('no allowed providers')
  ) {
    return new AimError(
      "OpenRouter has no provider for the pointing model with this account's privacy settings. It is allowed on openrouter.ai under Settings, Privacy.",
      'model_unavailable'
    );
  }
  if (status === 403) {
    return new AimError(
      'OpenRouter refused the request (a guardrail or privacy setting on the account, or the key lacks permission).',
      'forbidden'
    );
  }
  if (status === 429) {
    return new AimError(
      'OpenRouter is rate-limiting this key right now. Nothing is wrong with the key; it works again in a minute.',
      'rate_limit'
    );
  }
  if (status >= 500) {
    return new AimError('OpenRouter did not answer. It usually works again in a moment.', 'unavailable');
  }
  return new AimError(`The pointing model refused the request (HTTP ${status}).`, 'refused');
}

export interface MyraaAimerOptions {
  url: string;
  key: string;
  model: string;
  timeoutSecs?: number;
  fetchFn?: typeof fetch;
}

export interface MyraaAimerTelemetry {
  description: string;
  point: [number, number];
  width: number;
  height: number;
  elapsedMs: number;
}

export class MyraaAimerClient implements MyraaAimer {
  private readonly _url: string;
  private readonly _key: string;
  private readonly _model: string;
  private readonly _timeoutMs: number;
  private readonly _fetch: typeof fetch;
  private _activeControllers = new Set<AbortController>();
  private _closed = false;

  lastTelemetry: MyraaAimerTelemetry | null = null;

  constructor(options: MyraaAimerOptions) {
    this._url = `${String(options.url || '').replace(/\/+$/, '')}/chat/completions`;
    this._key = String(options.key || '');
    this._model = String(options.model || '');
    this._timeoutMs = Math.max(100, (options.timeoutSecs ?? 20.0) * 1000);
    this._fetch = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  get ready(): boolean {
    return Boolean(this._key);
  }

  get endpointUrl(): string {
    return this._url;
  }

  close(): void {
    this._closed = true;
    for (const ctrl of this._activeControllers) {
      ctrl.abort();
    }
    this._activeControllers.clear();
  }

  async locate(description: string, shot: ScreenShot): Promise<[number, number]> {
    if (!this._key) {
      throw new AimError(
        'Screen control is set to UI-TARS, and there is no OpenRouter API key in Beta settings. They can paste one there, or switch Screen control to Claude.',
        'no_key'
      );
    }
    if (this._closed) {
      throw new AimError('The pointing client was closed.', 'unavailable');
    }

    const body = {
      model: this._model,
      temperature: 0,
      max_tokens: 128,
      stream: false,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image_url',
              image_url: {
                url: `data:${shot.mime};base64,${shot.b64()}`,
                detail: 'high',
              },
            },
            {
              type: 'text',
              text: promptFor(description),
            },
          ],
        },
      ],
    };

    const controller = new AbortController();
    this._activeControllers.add(controller);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this._timeoutMs);

    const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let response: Response;
    try {
      response = await this._fetch(this._url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this._key}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err: any) {
      if (timedOut || err?.name === 'TimeoutError' || (err?.name === 'AbortError' && timedOut)) {
        throw new AimError(
          'The pointing model took too long to answer. It usually works on a second try.',
          'timeout'
        );
      }
      throw new AimError(
        `The pointing model could not be reached (${err?.name || 'FetchError'}). Check the internet connection.`,
        'network'
      );
    } finally {
      clearTimeout(timer);
      this._activeControllers.delete(controller);
    }

    const rawText = await response.text();
    if (response.status !== 200) {
      throw explainStatus(response.status, rawText.slice(0, 2000));
    }

    let data: any;
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new AimError('The pointing model sent an answer that could not be read.', 'bad_answer');
    }

    if (data && typeof data === 'object' && data.error && typeof data.error === 'object') {
      const code = typeof data.error.code === 'number' ? data.error.code : 502;
      throw explainStatus(code, String(data.error.message || ''));
    }

    const rawContent = data?.choices?.[0]?.message?.content;
    if (typeof rawContent !== 'string' && !rawContent) {
      throw new AimError('The pointing model sent an empty answer.', 'bad_answer');
    }
    const answer = String(rawContent || '');
    const point = parsePoint(answer, shot.width, shot.height);
    const finished = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.lastTelemetry = {
      description,
      point,
      width: shot.width,
      height: shot.height,
      elapsedMs: Math.round(finished - started),
    };
    return point;
  }
}

export { MyraaAimerClient as Aimer };

/** Builds a `MyraaAimerClient` wired to `settings.screenLimits` and `settings.keys.openrouter`. */
export function createAimerFromSettings(
  settings: MyraaSettings,
  fetchFn?: typeof fetch
): MyraaAimerClient {
  return new MyraaAimerClient({
    url: settings.screenLimits.aimUrl,
    key: settings.keys.openrouter,
    model: settings.screenLimits.aimModel,
    timeoutSecs: settings.screenLimits.aimTimeoutSecs,
    fetchFn,
  });
}
