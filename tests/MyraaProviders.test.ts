import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GEMINI_BRAIN_RE,
  NOTES,
  listModels,
  orderedModels,
  refused,
} from '../src/myraa/MyraaProviders';

function makeResponse(status: number, body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('listModels handles missing keys and unsupported providers', async () => {
  assert.deepEqual(await listModels('anthropic', ''), {
    ok: false,
    code: 'anthropic_key_missing',
    message: '',
  });
  assert.deepEqual(await listModels('gemini', ''), {
    ok: false,
    code: 'gemini_key_missing',
    message: '',
  });
  assert.deepEqual(await listModels('unknown_provider', 'secret'), {
    ok: false,
    code: 'bad_provider',
    message: 'unknown_provider',
  });
  assert.deepEqual(await listModels('unknown_provider', ''), {
    ok: false,
    code: 'bad_provider',
    message: 'unknown_provider',
  });
});

test('orderedModels puts featured models first in NOTES order with one-line notes', () => {
  const result = orderedModels('anthropic', [
    { id: 'claude-extra', label: 'Extra' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  ]);
  assert.deepEqual(result, [
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: NOTES.anthropic['claude-haiku-5-5'] },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: NOTES.anthropic['claude-opus-5-5'] },
    { id: 'claude-extra', label: 'Extra', note: '' },
  ]);
});

test('refused formats provider error codes, network code, and scrubs API keys', () => {
  const err = new Error('Invalid   key   sk-secret-12345\n  for request');
  assert.deepEqual(refused('anthropic', 'key_invalid', err, 'sk-secret-12345'), {
    ok: false,
    code: 'anthropic_key_invalid',
    message: 'Invalid key <key> for request',
  });
  assert.deepEqual(refused('groq', 'network', new Error('connect ETIMEDOUT')), {
    ok: false,
    code: 'network',
    message: 'connect ETIMEDOUT',
  });
});

test('anthropicModels fetches /v1/models, orders featured models, and maps errors', async () => {
  const seen: Array<{ url: string; headers: HeadersInit | undefined }> = [];
  const res = await listModels('anthropic', 'ant-test-key', {
    fetchImpl: async (input, init) => {
      seen.push({ url: String(input), headers: init?.headers });
      return makeResponse(200, {
        data: [
          { id: 'claude-legacy-2', display_name: '' },
          { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' },
          { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' },
        ],
      });
    },
  });

  assert.equal(seen[0].url, 'https://api.anthropic.com/v1/models?limit=100');
  assert.equal((seen[0].headers as Record<string, string>)['x-api-key'], 'ant-test-key');
  assert.equal((seen[0].headers as Record<string, string>)['anthropic-version'], '2023-06-01');
  assert.deepEqual(res, {
    ok: true,
    models: [
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Fastest' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Balanced' },
      { id: 'claude-legacy-2', label: 'claude-legacy-2', note: '' },
    ],
  });

  const authFail = await listModels('anthropic', 'bad-key', {
    fetchImpl: async () => makeResponse(401, { error: { message: 'invalid x-api-key' } }),
  });
  assert.deepEqual(authFail, {
    ok: false,
    code: 'anthropic_key_invalid',
    message: 'invalid x-api-key',
  });

  const rateFail = await listModels('anthropic', 'rate-key', {
    fetchImpl: async () => makeResponse(429, { error: { message: 'Too many requests' } }),
  });
  assert.equal(rateFail.ok, false);
  if (!rateFail.ok) assert.equal(rateFail.code, 'anthropic_rate_limit');

  const netFail = await listModels('anthropic', 'net-key', {
    fetchImpl: async () => {
      throw new Error('fetch failed');
    },
  });
  assert.equal(netFail.ok, false);
  if (!netFail.ok) assert.equal(netFail.code, 'network');
});

test('geminiModels filters brain models via regex + generateContent and checks ears/voice', async () => {
  assert.equal(GEMINI_BRAIN_RE.test('gemini-3.8-flash'), true);
  assert.equal(GEMINI_BRAIN_RE.test('gemini-3.5-flash-lite'), true);
  assert.equal(GEMINI_BRAIN_RE.test('gemini-3.1-pro-preview'), true);
  assert.equal(GEMINI_BRAIN_RE.test('gemini-flash-latest'), true);
  assert.equal(GEMINI_BRAIN_RE.test('gemini-3.8-flash-tts'), false);
  assert.equal(GEMINI_BRAIN_RE.test('gemini-3.5-transcribe-live'), false);

  const mockModels = [
    { name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', supportedActions: ['generateContent'] },
    { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite', supportedActions: ['generateContent'] },
    { name: 'models/gemini-3.1-pro-preview', displayName: 'Gemini 3.1 Pro Preview', supportedActions: ['generateContent'] },
    { name: 'models/gemini-flash-latest', displayName: 'Gemini Flash Latest', supportedActions: ['generateContent'] },
    { name: 'models/gemini-3.8-flash-tts', displayName: 'Gemini 3.8 Flash TTS', supportedActions: ['generateContent'] },
    { name: 'models/gemini-3.5-transcribe-live', displayName: 'Transcribe Live', supportedActions: ['bidiGenerateContent'] },
    { name: 'models/gemini-pro-no-gen', displayName: 'No Gen', supportedActions: ['embedContent'] },
  ];

  const res = await listModels('gemini', 'gem-key', {
    geminiClientFactory: () => ({
      models: {
        list: async () => ({
          async *[Symbol.asyncIterator]() {
            for (const m of mockModels) yield m;
          },
        }),
      },
    }),
  });

  assert.deepEqual(res, {
    ok: true,
    models: [
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', note: 'Recommended for free keys' },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', note: 'Smarter, low free limit' },
      { id: 'gemini-flash-latest', label: 'Gemini Flash Latest', note: '' },
      { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview', note: '' },
    ],
    ears: true,
    voice: true,
  });

  const dailyErr = await listModels('gemini', 'gem-key', {
    geminiClientFactory: () => ({
      models: {
        list: async () => {
          const e: any = new Error('Quota exceeded for quota metric per day');
          e.status = 429;
          throw e;
        },
      },
    }),
  });
  assert.equal(dailyErr.ok, false);
  if (!dailyErr.ok) assert.equal(dailyErr.code, 'gemini_daily_quota');

  const authErr = await listModels('gemini', 'bad-key', {
    geminiClientFactory: () => ({
      models: {
        list: async () => {
          const e: any = new Error('API key not valid');
          e.status = 400;
          throw e;
        },
      },
    }),
  });
  assert.equal(authErr.ok, false);
  if (!authErr.ok) assert.equal(authErr.code, 'gemini_key_invalid');
});

test('groqModels excludes non-brain models, sorts, and orders featured entries', async () => {
  const res = await listModels('groq', 'groq-key', {
    fetchImpl: async () =>
      makeResponse(200, {
        data: [
          { id: 'whisper-large-v3' },
          { id: 'qwen-3-32b' },
          { id: 'playai-tts' },
          { id: 'llama-guard-3-8b' },
          { id: 'llama-3.3-70b-versatile' },
          { id: 'openai/gpt-oss-120b' },
          { id: 'compound-beta' },
        ],
      }),
  });

  assert.deepEqual(res, {
    ok: true,
    models: [
      { id: 'openai/gpt-oss-120b', label: 'openai/gpt-oss-120b', note: 'Recommended' },
      { id: 'llama-3.3-70b-versatile', label: 'llama-3.3-70b-versatile', note: 'Fast' },
      { id: 'qwen-3-32b', label: 'qwen-3-32b', note: '' },
    ],
  });
});

test('openrouterModels checks /key first, filters Claude text models, strips Anthropic prefix, and maps 402', async () => {
  const urls: string[] = [];
  const res = await listModels('openrouter', 'or-key', {
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/key')) {
        return makeResponse(200, { data: { label: 'test' } });
      }
      return makeResponse(200, {
        data: [
          { id: 'openai/gpt-5', name: 'OpenAI: GPT-5', architecture: { output_modalities: ['text'] } },
          { id: 'anthropic/claude-sonnet-5.5:batch', name: 'Anthropic: Claude Sonnet 5.5 Batch', architecture: { output_modalities: ['text'] } },
          { id: 'anthropic/claude-opus-5.5', name: 'Anthropic: Claude Opus 5.5', architecture: { output_modalities: ['text'] } },
          { id: 'anthropic/claude-haiku-5.5', name: 'Anthropic: Claude Haiku 5.5', architecture: { output_modalities: ['text'] } },
          { id: 'anthropic/claude-4-vision-only', name: 'Anthropic: Vision', architecture: { output_modalities: ['image'] } },
          { id: 'anthropic/claude-beta', name: 'Anthropic: Claude Beta', architecture: { output_modalities: ['text'] } },
        ],
      });
    },
  });

  assert.deepEqual(urls, [
    'https://openrouter.ai/api/v1/key',
    'https://openrouter.ai/api/v1/models',
  ]);
  assert.deepEqual(res, {
    ok: true,
    models: [
      { id: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5', note: 'Recommended' },
      { id: 'anthropic/claude-opus-5.5', label: 'Claude Opus 5.5', note: 'Smartest' },
      { id: 'anthropic/claude-beta', label: 'Claude Beta', note: '' },
    ],
  });

  const noCredit = await listModels('openrouter', 'or-key', {
    fetchImpl: async () => makeResponse(402, { error: { message: 'Insufficient credits' } }),
  });
  assert.deepEqual(noCredit, {
    ok: false,
    code: 'openrouter_no_credit',
    message: 'Insufficient credits',
  });
});
