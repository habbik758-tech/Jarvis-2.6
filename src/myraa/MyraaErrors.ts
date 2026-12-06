/**
 * MyraaErrors — Mapped from Stonic `errors.py`
 *
 * Translates raw pipeline / provider exceptions and Pipecat-style `ErrorFrame`s
 * into stable, user-facing `stonic-error` payloads so the app displays localized
 * messages by stable error code instead of parsing raw English provider text:
 *   - Direct providers: `gemini_key_invalid`, `anthropic_no_credit`,
 *     `groq_rate_limit`, `gemini_daily_quota`, `anthropic_model_not_found`, `network`, ...
 *   - Stonic Cloud gateway: `cloud_signin`, `cloud_no_plan`, `cloud_limit`,
 *     `cloud_unavailable`.
 *   - Pre-coded messages from `tts_gemini.py` / `clip_ears.py`:
 *     `stonic:<code_with_underscores>: <detail>`.
 *   - Scrubs all API keys and Stonic Cloud tokens out of `detail` before emitting.
 */

import { CLOUD_PROVIDER, type MyraaSettings } from './MyraaConfig';

export enum ErrorCategory {
  AUTHENTICATION = 'authentication',
  AUTHORIZATION = 'authorization',
  RATE_LIMIT = 'rate_limit',
  QUOTA = 'quota',
  CONNECTIVITY = 'connectivity',
  SERVER = 'server',
  OTHER = 'other',
}

export type ErrorPart = 'ears' | 'voice' | 'brain' | 'session';

export const CODED = /stonic:([a-z_]+):\s*(.*)/s;

export const TEXT_HINTS: ReadonlyArray<readonly [string, readonly string[]]> = [
  // Stonic Cloud gateway phrases come first so words like "limit" / "quota"
  // inside gateway messages map to Cloud codes instead of provider hints.
  ['limit', ['usage limit reached', 'stonic_rate_limit', 'daily_limit', 'monthly_limit', 'plan_limit']],
  ['no_plan', ['insufficient_balance', 'stonic_billing', 'plan_unavailable', 'subscription']],
  ['signin', ['invalid_token', 'account_inactive', 'stonic_auth']],
  ['unavailable', ['prepayment credits', 'voice_beta_not_ready', 'upstream_not_configured', 'upstream_unavailable']],
  [
    'key_invalid',
    [
      'api key not valid',
      'api_key_invalid',
      'invalid x-api-key',
      'authentication_error',
      'invalid api key',
      'incorrect api key',
      'invalid_api_key',
      'unauthenticated',
      'no auth credentials found',
      'user not found',
    ],
  ],
  [
    'no_credit',
    [
      'credit balance is too low',
      'insufficient_quota',
      'insufficient credits',
      'payment required',
      'requires more credits',
      'free tier is not available',
      'set up billing',
      'paid tier',
      'billing to upgrade',
      'project-unavailable',
    ],
  ],
  ['daily_quota', ['perday', 'per day', 'per_day', 'daily limit']],
  ['rate_limit', ['resource_exhausted', 'rate_limit', 'rate limit', 'too many requests', 'quota']],
  [
    'model_not_found',
    ['not_found_error', 'model_not_found', 'is not found for api version', 'does not exist', 'unknown model'],
  ],
  ['overloaded', ['overloaded', 'unavailable', 'internal server error']],
  [
    'network',
    ['getaddrinfo', 'name resolution', 'connection error', 'connecterror', 'timed out', 'network is unreachable'],
  ],
];

const _CATEGORY_SUFFIX: Record<string, string> = {
  [ErrorCategory.AUTHENTICATION]: 'key_invalid',
  [ErrorCategory.AUTHORIZATION]: 'key_invalid',
  [ErrorCategory.RATE_LIMIT]: 'rate_limit',
  [ErrorCategory.QUOTA]: 'no_credit',
  [ErrorCategory.CONNECTIVITY]: 'network',
  [ErrorCategory.SERVER]: 'overloaded',
};

export const PERMANENT: ReadonlySet<string> = new Set([
  'key_invalid',
  'key_missing',
  'no_credit',
  'model_not_found',
  'daily_quota',
  'signin',
  'no_plan',
  'limit',
]);

const _CLOUD_ONLY: ReadonlySet<string> = new Set(['limit', 'no_plan', 'signin', 'unavailable']);

export const CATEGORY_OF_CODE: Readonly<Record<string, ErrorCategory>> = {
  key_invalid: ErrorCategory.AUTHENTICATION,
  key_missing: ErrorCategory.AUTHENTICATION,
  rate_limit: ErrorCategory.RATE_LIMIT,
  daily_quota: ErrorCategory.QUOTA,
};

export interface PipelineErrorProcessor {
  part?: string;
  kind?: string;
  serviceType?: string;
  constructor?: { name?: string };
}

export interface PipelineErrorFrame {
  error: unknown;
  category?: ErrorCategory | string | null;
  part?: ErrorPart;
  processor?: PipelineErrorProcessor | string | null;
}

export interface DescribedError {
  type: 'stonic-error';
  code: string;
  part: ErrorPart;
  provider: string;
  permanent: boolean;
  fatal: boolean;
  detail: string;
}

function normalizeCloudFlag(cloudOrOptions: boolean | { cloud?: boolean } = false): boolean {
  if (typeof cloudOrOptions === 'boolean') return cloudOrOptions;
  return Boolean(cloudOrOptions?.cloud);
}

function normalizeCategory(category?: ErrorCategory | string | null): string | null {
  if (!category) return null;
  return String(category).trim().toLowerCase();
}

export function _part(frame: PipelineErrorFrame, settings: MyraaSettings): [ErrorPart, string] {
  const google = settings.isCloud ? CLOUD_PROVIDER : 'gemini';

  if (frame.part === 'ears') return ['ears', google];
  if (frame.part === 'voice') return ['voice', google];
  if (frame.part === 'brain') return ['brain', settings.brain.provider];
  if (frame.part === 'session') return ['session', ''];

  const proc = frame.processor;
  const tag =
    typeof proc === 'string'
      ? proc
      : proc && typeof proc === 'object'
        ? `${proc.part ?? ''} ${proc.kind ?? ''} ${proc.serviceType ?? ''} ${proc.constructor?.name ?? ''}`
        : '';
  const low = tag.toLowerCase();

  if (/\bstt\b|sttservice|seamlessgeministt|clipstt|ears/.test(low)) {
    return ['ears', google];
  }
  if (/\btts\b|ttsservice|geminidirectedtts|voice|speaker/.test(low)) {
    return ['voice', google];
  }
  if (/\bllm\b|llmservice|agentservice|brain/.test(low)) {
    return ['brain', settings.brain.provider];
  }
  return ['session', ''];
}

export function _suffix(text: string, category: ErrorCategory | string | null = null, cloud = false): string {
  const lowered = String(text ?? '').toLowerCase();
  for (const [suffix, hints] of TEXT_HINTS) {
    if (_CLOUD_ONLY.has(suffix) && !cloud) {
      continue;
    }
    if (hints.some((hint) => lowered.includes(hint))) {
      return suffix;
    }
  }
  const cat = normalizeCategory(category);
  return cat && cat in _CATEGORY_SUFFIX ? _CATEGORY_SUFFIX[cat] : 'failed';
}

/**
 * Returns true if retrying is futile (wrong key, plan limit, out of credits, etc.).
 */
export function isPermanent(text: string, cloudOrOptions: boolean | { cloud?: boolean } = false): boolean {
  const cloud = normalizeCloudFlag(cloudOrOptions);
  return PERMANENT.has(_suffix(text, null, cloud));
}

/**
 * Builds an app error code from provider error text (e.g. `"gemini_key_invalid"`, `"network"`).
 */
export function codeFor(
  text: string,
  provider: string,
  cloudOrOptions: boolean | { cloud?: boolean } = false
): string {
  const cloud = normalizeCloudFlag(cloudOrOptions);
  const suffix = _suffix(text, null, cloud);
  return suffix === 'network' ? 'network' : `${provider}_${suffix}`;
}

/**
 * Returns true when provider hit per-minute / concurrent rate limits.
 */
export function isRateLimited(text: string, cloudOrOptions: boolean | { cloud?: boolean } = false): boolean {
  const cloud = normalizeCloudFlag(cloudOrOptions);
  return _suffix(text, null, cloud) === 'rate_limit';
}

/**
 * Strips API keys and Stonic Cloud tokens from provider messages and limits length to 300 chars.
 */
export function scrub(text: string, settings: MyraaSettings): string {
  let out = String(text ?? '');
  const secrets = [
    settings.keys.gemini,
    settings.keys.gemini_backup,
    settings.keys.anthropic,
    settings.keys.groq,
    settings.keys.openrouter,
    settings.cloud.token,
  ];
  for (const key of secrets) {
    if (key) {
      out = out.split(key).join('<key>');
    }
  }
  return out.split(/\s+/).filter(Boolean).join(' ').slice(0, 300);
}

/**
 * Converts a raw pipeline error frame into an app-consumable `stonic-error` dictionary.
 */
export function describe(frame: PipelineErrorFrame, settings: MyraaSettings): DescribedError {
  const text = String(frame.error ?? '');
  const [part, provider] = _part(frame, settings);
  const coded = CODED.exec(text);

  let code: string;
  let suffix: string;
  let detail: string;

  if (coded) {
    code = coded[1];
    detail = coded[2];
    const underscoreIdx = code.indexOf('_');
    suffix = underscoreIdx !== -1 ? code.slice(underscoreIdx + 1) : code;
  } else {
    suffix = _suffix(text, frame.category ?? null, settings.isCloud);
    code = suffix === 'network' ? 'network' : provider ? `${provider}_${suffix}` : `session_${suffix}`;
    detail = text;
  }

  return {
    type: 'stonic-error',
    code,
    part,
    provider,
    permanent: PERMANENT.has(suffix),
    fatal: part === 'ears' || code.startsWith('engine_'),
    detail: scrub(detail, settings),
  };
}
