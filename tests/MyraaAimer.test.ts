import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AimError,
  MyraaAimerClient,
  createAimerFromSettings,
  explainStatus,
  parsePoint,
  promptFor,
} from '../src/myraa/MyraaAimer.ts';
import { MyraaConfigStore } from '../src/myraa/MyraaConfig.ts';
import { MyraaShot, type GrabbedImage, type MyraaHandsDriver, MyraaHands } from '../src/myraa/MyraaHands.ts';
import { MyraaScreenAutomation } from '../src/myraa/MyraaScreenAutomation.ts';

test('promptFor, parsePoint, and explainStatus preserve Agent S3 and OpenRouter error contracts', () => {
  assert.equal(
    promptFor('blue Save button'),
    'Query:blue Save button\nOutput only the coordinate of one point in your response.\n'
  );

  // Within screen and within 1.02 slack clamps neatly to width - 1 / height - 1
  assert.deepEqual(parsePoint('Point: (420.6, 180.2)', 1000, 500), [421, 180]);
  assert.deepEqual(parsePoint('1015, 505', 1000, 500), [999, 499]);

  // Outside 1.02 slack or < 2 numbers throws AimError('...', 'bad_answer')
  assert.throws(
    () => parsePoint('1050, 200', 1000, 500),
    (e: unknown) => e instanceof AimError && e.kind === 'bad_answer'
  );
  assert.throws(
    () => parsePoint('only one 42', 1000, 500),
    (e: unknown) => e instanceof AimError && e.kind === 'bad_answer'
  );

  assert.equal(explainStatus(402, 'Key spending limit reached').kind, 'key_limit');
  assert.equal(explainStatus(401, 'Unauthorized').kind, 'invalid_key');
  assert.equal(explainStatus(402, 'Insufficient credits').kind, 'no_credits');
  assert.equal(explainStatus(404, 'No endpoints found matching data policy').kind, 'model_unavailable');
  assert.equal(explainStatus(403, 'Forbidden').kind, 'forbidden');
  assert.equal(explainStatus(429, 'Rate limit').kind, 'rate_limit');
  assert.equal(explainStatus(503, 'Bad gateway').kind, 'unavailable');
  assert.equal(explainStatus(418, 'Teapot').kind, 'refused');
});

test('MyraaAimerClient validates keys, posts OpenRouter chat/completions, handles inline/network errors, and integrates with ScreenAutomation', async () => {
  const shot = new MyraaShot({ data: new Uint8Array([10, 20, 30]), width: 1036, height: 588 });

  const noKeyClient = new MyraaAimerClient({
    url: 'https://openrouter.ai/api/v1/',
    key: '',
    model: 'bytedance/ui-tars-1.5-7b',
  });
  assert.equal(noKeyClient.ready, false);
  assert.equal(noKeyClient.endpointUrl, 'https://openrouter.ai/api/v1/chat/completions');
  await assert.rejects(
    () => noKeyClient.locate('Save button', shot),
    (e: unknown) => e instanceof AimError && e.kind === 'no_key'
  );

  const requests: Array<{ url: string; auth: string | null; body: any }> = [];
  const store = new MyraaConfigStore();
  const settings = store.setAppConfig({
    mode: 'custom',
    brain: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
    character: { name: 'Myraa', gender: 'female', prompt: 'Helpful.' },
    keys: { anthropic: 'ant-1', openrouter: 'or-key-99' },
    screen: { aim: 'uitars' },
  });

  const client = createAimerFromSettings(settings, async (input, init) => {
    requests.push({
      url: String(input),
      auth: (init?.headers as Record<string, string>)?.Authorization ?? null,
      body: JSON.parse(String(init?.body || '{}')),
    });
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: 'Point: (518, 294)' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  });

  assert.equal(client.ready, true);
  const [px, py] = await client.locate('the green Send button', shot);
  assert.deepEqual([px, py], [518, 294]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(requests[0].auth, 'Bearer or-key-99');
  assert.equal(requests[0].body.model, 'bytedance/ui-tars-1.5-7b');
  assert.equal(requests[0].body.messages[0].content[0].image_url.detail, 'high');
  assert.ok(client.lastTelemetry !== null);

  // HTTP 200 inline error payload maps to explainStatus
  const inlineErrClient = new MyraaAimerClient({
    url: 'https://openrouter.ai/api/v1',
    key: 'or-key',
    model: 'bytedance/ui-tars-1.5-7b',
    fetchFn: async () =>
      new Response(
        JSON.stringify({ error: { code: 429, message: 'Too many requests' } }),
        { status: 200 }
      ),
  });
  await assert.rejects(
    () => inlineErrClient.locate('Save', shot),
    (e: unknown) => e instanceof AimError && e.kind === 'rate_limit'
  );

  // Malformed JSON and network rejection
  const badJsonClient = new MyraaAimerClient({
    url: 'https://openrouter.ai/api/v1',
    key: 'or-key',
    model: 'bytedance/ui-tars-1.5-7b',
    fetchFn: async () => new Response('not json', { status: 200 }),
  });
  await assert.rejects(
    () => badJsonClient.locate('Save', shot),
    (e: unknown) => e instanceof AimError && e.kind === 'bad_answer'
  );

  const networkFailClient = new MyraaAimerClient({
    url: 'https://openrouter.ai/api/v1',
    key: 'or-key',
    model: 'bytedance/ui-tars-1.5-7b',
    fetchFn: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  await assert.rejects(
    () => networkFailClient.locate('Save', shot),
    (e: unknown) => e instanceof AimError && e.kind === 'network'
  );

  // Timeout aborts via AbortController and raises AimError('...', 'timeout')
  const timeoutClient = new MyraaAimerClient({
    url: 'https://openrouter.ai/api/v1',
    key: 'or-key',
    model: 'bytedance/ui-tars-1.5-7b',
    timeoutSecs: 0.1,
    fetchFn: (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      }),
  });
  await assert.rejects(
    () => timeoutClient.locate('Save', shot),
    (e: unknown) => e instanceof AimError && e.kind === 'timeout'
  );

  // End-to-end with MyraaHands + MyraaScreenAutomation in 'uitars' mode
  const clicks: Array<[number, number]> = [];
  const driver: MyraaHandsDriver = {
    available: true,
    grabScreen: (): GrabbedImage => ({ data: new Uint8Array([1]), width: 1036, height: 588 }),
    getScreenSize: () => [1036, 588],
    getCursorFraction: () => [0.5, 0.5],
    moveAbsolute: (fx, fy) => {
      clicks.push([fx, fy]);
    },
    mouseButton: () => {},
    mouseScroll: () => {},
    keyEvent: () => {},
    unicodeBurst: () => {},
  };
  const hands = new MyraaHands({ driver, timingScale: 0 });
  const screen = new MyraaScreenAutomation({
    aim: 'uitars',
    hands,
    aimer: client,
    limits: { maxDim: 1366, aimMaxDim: 1036, jpegQuality: 85, settleMs: 0, betweenMs: 0, holdAfterMs: 0 },
  });
  const res = await screen.call('left_click', { target: 'the green Send button' });
  assert.equal(res.is_error, false);
  assert.ok((res.content[0] as { text: string }).text.includes('Clicked at (683, 384)'));
  assert.equal(clicks.length, 1);
  assert.ok(Math.abs(clicks[0][0] - 0.5) < 1e-6);
  assert.ok(Math.abs(clicks[0][1] - 0.5) < 1e-6);
});
