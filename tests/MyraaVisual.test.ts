import test from 'node:test';
import assert from 'node:assert/strict';
import { MyraaConfigStore, ConfigError } from '../src/myraa/MyraaConfig';
import { MyraaHost } from '../src/myraa/MyraaHost';
import {
  DELTA_FLUSH_SECS,
  KINDS,
  MAX_OUTPUT_TOKENS,
  MAX_PROMPT_CHARS,
  MAX_RUNS,
  MAX_SYSTEM_CHARS,
  MyraaVisualManager,
  PURPOSE,
  RUN_TIMEOUT_SECS,
  SPARE_IDLE_SECS,
  classifyVisualError,
  denyVisualTool,
  optionsFor,
  routeMissing,
  validateVisualRunId,
  type VisualDrawerClient,
  type VisualStreamEvent,
} from '../src/myraa/MyraaVisual';

function makeStore() {
  return new MyraaConfigStore({ platform: 'linux', homeDir: '/tmp/myraa-test', screenSupported: false });
}

function makeConfig(overrides: Record<string, unknown> = {}) {
  return {
    mode: 'custom',
    brain: { provider: 'anthropic', model: 'claude-haiku-5-5', thinking: 'high' },
    keys: { anthropic: 'ant-secret-key' },
    agent: { enabled: false }, // agent_off must NOT block Visual Hub
    ...overrides,
  };
}

test('MyraaVisual constants, error classifier, tool denial, and routeMissing match Stonic visual.py', () => {
  assert.equal(PURPOSE, 'visual');
  assert.equal(KINDS.has('page'), true);
  assert.equal(MAX_SYSTEM_CHARS, 20_000);
  assert.equal(MAX_PROMPT_CHARS, 160_000);
  assert.equal(MAX_OUTPUT_TOKENS.page, 16_000);
  assert.equal(RUN_TIMEOUT_SECS, 200.0);
  assert.equal(MAX_RUNS, 2);
  assert.equal(DELTA_FLUSH_SECS, 0.05);
  assert.equal(SPARE_IDLE_SECS, 180);

  assert.equal(classifyVisualError('HTTP 402 daily_limit reached'), 'blocked');
  assert.equal(classifyVisualError('401 invalid x-api-key'), 'auth');
  assert.equal(classifyVisualError('credit balance too low'), 'no_credit');
  assert.equal(classifyVisualError('429 rate_limit exceeded'), 'rate_limit');
  assert.equal(classifyVisualError('something weird', 'billing_error'), 'no_credit');
  assert.equal(classifyVisualError('unknown error'), 'upstream');

  assert.deepEqual(denyVisualTool('Shell'), {
    allowed: false,
    message: 'The Visual Hub drawer has no tools. Write the visual as text only.',
  });

  assert.equal(validateVisualRunId('vis_01-a'), 'vis_01-a');
  assert.throws(() => validateVisualRunId('bad id!'), ConfigError);
  assert.throws(() => validateVisualRunId(''), ConfigError);

  const store = makeStore();
  // agent_off does not block Visual Hub
  const byokSettings = store.workSettings(makeConfig());
  assert.equal(routeMissing(byokSettings), '');

  const cloudBad = store.workSettings({
    mode: 'cloud',
    cloud: { url: 'https://cloud.example', token: 'tok', brain_provider: 'openai', brain_model: 'gpt-5' },
  });
  assert.equal(routeMissing(cloudBad), 'cloud_no_agent');

  const cloudGood = store.workSettings({
    mode: 'cloud',
    cloud: { url: 'https://cloud.example', token: 'tok', brain_provider: 'anthropic', brain_model: 'claude-haiku-5-5' },
  });
  assert.equal(routeMissing(cloudGood), '');

  const groqSettings = store.workSettings(
    makeConfig({ brain: { provider: 'groq', model: 'llama-3.3-70b-versatile' } })
  );
  assert.equal(routeMissing(groqSettings), 'brain_not_claude');

  const opts = optionsFor(byokSettings, 'page', 'You are a visual designer.');
  assert.deepEqual(opts.tools, []);
  assert.deepEqual(opts.settingSources, []);
  assert.equal(opts.maxTurns, 1);
  assert.equal(opts.effort, 'low');
  assert.equal(opts.noSessionPersistence, true);
  assert.equal(opts.maxOutputTokens, 16_000);
});

test('MyraaVisualManager warms spare client, streams deltas, emits done, and warms next spare', async () => {
  const store = makeStore();
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  const host = new MyraaHost({ writer: { write: () => {} } });
  host.subscribe((rec) => events.push({ event: rec.event, data: rec.data }));

  let connects = 0;
  let disconnects = 0;
  const manager = new MyraaVisualManager({
    configStore: store,
    host,
    deltaFlushMs: 0,
    clientFactory: async (opts) => {
      connects += 1;
      assert.equal(opts.settings.brain.thinking, 'low');
      assert.deepEqual(opts.tools, []);
      let prompt = '';
      const client: VisualDrawerClient = {
        async query(p) {
          prompt = p;
        },
        async *receiveResponse(): AsyncIterable<VisualStreamEvent> {
          yield { type: 'text_delta', text: '<html>' };
          yield { type: 'text_delta', text: `<body>${prompt}</body></html>` };
          yield { type: 'message_delta', stopReason: 'end_turn', outputTokens: 42 };
          yield { type: 'result', outputTokens: 42 };
        },
        async disconnect() {
          disconnects += 1;
        },
      };
      return client;
    },
  });

  const warmRes = await manager.warm({
    kind: 'page',
    system: 'Design clean HTML.',
    config: makeConfig(),
  });
  assert.deepEqual(warmRes, { ok: true });
  assert.equal(manager.status().warm, true);

  const runRes = await manager.run({
    run: 'vis-1',
    kind: 'page',
    system: 'Design clean HTML.',
    prompt: 'Hello Visual',
    config: makeConfig(),
  });
  assert.deepEqual(runRes, { ok: true, run: 'vis-1' });
  await manager.waitAll();

  assert.equal(connects, 2); // 1 spare used for vis-1 + 1 warmed for next visual
  assert.equal(disconnects, 1);
  assert.equal(manager.status().warm, true);

  const visualEvents = events.filter((e) => e.event === 'visual').map((e) => e.data);
  assert.equal(visualEvents[0].kind, 'started');
  assert.equal(visualEvents[0].warm, true);
  const deltas = visualEvents.filter((d) => d.kind === 'delta').map((d) => d.text).join('');
  assert.equal(deltas, '<html><body>Hello Visual</body></html>');
  const done = visualEvents.find((d) => d.kind === 'done');
  assert.ok(done);
  assert.equal(done.status, 'done');
  assert.equal(done.output_tokens, 42);
  assert.equal(done.truncated, false);
  assert.equal(done.warm, true);

  await manager.closeAll();
  assert.equal(manager.status().warm, false);
  assert.equal(disconnects, 2);
});

test('MyraaVisualManager enforces MAX_RUNS eviction, duplicate rejection, empty/error states, and stop', async () => {
  const store = makeStore();
  const events: Array<Record<string, unknown>> = [];
  const host = new MyraaHost({ writer: { write: () => {} } });
  host.subscribe((rec) => {
    if (rec.event === 'visual') events.push(rec.data);
  });

  const releaseHooks: Array<() => void> = [];
  const manager = new MyraaVisualManager({
    configStore: store,
    host,
    deltaFlushMs: 0,
    clientFactory: async () => {
      let interrupted = false;
      const gate = new Promise<void>((resolve) => releaseHooks.push(resolve));
      return {
        async query() {},
        async *receiveResponse(): AsyncIterable<VisualStreamEvent> {
          await gate;
          if (!interrupted) {
            yield { type: 'assistant', text: '<div>ok</div>' };
          }
        },
        async interrupt() {
          interrupted = true;
          releaseHooks.forEach((fn) => fn());
        },
      };
    },
  });

  const basePayload = (run: string) => ({
    run,
    kind: 'page',
    system: 'Design HTML.',
    prompt: 'Draw card',
    config: makeConfig(),
  });

  assert.deepEqual(await manager.run(basePayload('r1')), { ok: true, run: 'r1' });
  assert.deepEqual(await manager.run(basePayload('r1')), { ok: false, code: 'duplicate' });
  assert.deepEqual(await manager.run(basePayload('r2')), { ok: true, run: 'r2' });
  assert.equal(manager.status().runs.length, 2);

  // Starting r3 evicts oldest (r1)
  assert.deepEqual(await manager.run(basePayload('r3')), { ok: true, run: 'r3' });
  assert.equal(manager.status().runs.some((r) => r.run === 'r1'), false);
  assert.equal(events.some((d) => d.run === 'r1' && d.kind === 'done' && d.status === 'stopped'), true);

  await manager.closeAll();
});

test('MyraaVisualManager scrubs secrets on failure and reports empty error when no text arrives', async () => {
  const store = makeStore();
  const events: Array<Record<string, unknown>> = [];
  const host = new MyraaHost({ writer: { write: () => {} } });
  host.subscribe((rec) => {
    if (rec.event === 'visual') events.push(rec.data);
  });

  let mode: 'empty' | 'error' = 'empty';
  const manager = new MyraaVisualManager({
    configStore: store,
    host,
    clientFactory: async () => ({
      async query() {},
      async *receiveResponse(): AsyncIterable<VisualStreamEvent> {
        if (mode === 'error') {
          throw new Error('401 invalid x-api-key ant-secret-key');
        }
      },
    }),
  });

  await manager.run({
    run: 'empty-1',
    kind: 'page',
    system: 'Design HTML.',
    prompt: 'Draw',
    config: makeConfig(),
  });
  await manager.waitAll();

  const emptyDone = events.find((e) => e.run === 'empty-1' && e.kind === 'done');
  assert.equal(emptyDone?.status, 'failed');
  assert.equal(emptyDone?.error, 'empty');

  mode = 'error';
  await manager.run({
    run: 'err-1',
    kind: 'page',
    system: 'Design HTML.',
    prompt: 'Draw',
    config: makeConfig(),
  });
  await manager.waitAll();

  const errDone = events.find((e) => e.run === 'err-1' && e.kind === 'done');
  assert.equal(errDone?.status, 'failed');
  assert.equal(errDone?.error, 'auth');
  assert.equal(String(errDone?.detail || '').includes('ant-secret-key'), false);
  assert.equal(String(errDone?.detail || '').includes('<key>'), true);

  await manager.closeAll();
});
