import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AppChannel,
  MyraaAppChannel,
  MyraaBridge,
  ToolBridge,
  MAX_RESULT_CHARS,
  MAX_IMAGE_BASE64_CHARS,
} from '../src/myraa/MyraaBridge.ts';
import { MyraaAgentService } from '../src/myraa/MyraaAgentService.ts';
import {
  MyraaAgentEngine,
  type MyraaModelClient,
  type MyraaTransportHooks,
} from '../src/myraa/MyraaAgentEngine.ts';

test('MyraaAppChannel returns false when detached or sink throws, and true when attached', async () => {
  const channel = new MyraaAppChannel();
  assert.equal(channel.attached, false);
  assert.equal(await channel.send({ type: 'myraa-activity', state: 'idle' }), false);

  const delivered: Array<Record<string, any>> = [];
  channel.attach((data) => {
    delivered.push(data);
  });
  assert.equal(channel.attached, true);
  assert.equal(await channel.send({ type: 'myraa-activity', state: 'working' }), true);
  assert.equal(delivered.length, 1);

  channel.attach(() => {
    throw new Error('socket closed');
  });
  assert.equal(await channel.send({ type: 'myraa-activity', state: 'idle' }), false);

  channel.detach();
  assert.equal(channel.attached, false);
});

test('MyraaBridge returns disconnected error immediately when channel is not attached', async () => {
  const channel = new MyraaAppChannel();
  const bridge = new MyraaBridge(channel, { timeoutMs: 5_000 });

  const result = await bridge.call('web_search', { query: 'Delhi weather' });
  assert.equal(result.ok, false);
  assert.ok(result.text.includes('not connected right now'));
  assert.equal(bridge.pendingCount, 0);
});

test('MyraaBridge executes call/resolve round-trip, clamps oversized results/images, and rejects unknown or duplicate resolve', async () => {
  const channel = new MyraaAppChannel();
  const bridge = new MyraaBridge(channel, { timeoutMs: 5_000 });

  const sentPayloads: Array<Record<string, any>> = [];
  channel.attach((data) => {
    sentPayloads.push(data);
  });

  // Unknown id returns false
  assert.equal(bridge.resolve('missing-id', { ok: true, text: 'hi' }), false);

  // 1. Valid call with oversized text & oversized mimeType + valid image
  const p1 = bridge.call('take_screenshot', { display: 0 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentPayloads.length, 1);
  assert.equal(sentPayloads[0].type, 'myraa-tool-call');
  assert.equal(sentPayloads[0].name, 'take_screenshot');
  const callId1 = sentPayloads[0].id as string;
  assert.equal(bridge.pendingCount, 1);

  const longText = 'x'.repeat(MAX_RESULT_CHARS + 500);
  const accepted = bridge.resolve(callId1, {
    ok: true,
    text: longText,
    image: {
      data: 'abc123',
      mimeType: 'image/png; charset=something-very-long-beyond-40-chars',
    },
  });
  assert.equal(accepted, true);
  // Duplicate resolve must return false
  assert.equal(bridge.resolve(callId1, { ok: false, text: 'late' }), false);

  const res1 = await p1;
  assert.equal(res1.ok, true);
  assert.equal(res1.text.length, MAX_RESULT_CHARS);
  assert.deepEqual(res1.image, {
    data: 'abc123',
    mimeType: 'image/png; charset=something-very-long-b',
  });
  assert.equal(bridge.pendingCount, 0);

  // 2. Oversized image base64 is dropped for safety
  const p2 = bridge.call('look_at_camera', {});
  await new Promise((r) => setTimeout(r, 10));
  const callId2 = sentPayloads[1].id as string;
  bridge.resolve(callId2, {
    ok: true,
    text: 'frame ready',
    image: { data: 'z'.repeat(MAX_IMAGE_BASE64_CHARS + 1), mimeType: 'image/jpeg' },
  });
  const res2 = await p2;
  assert.equal(res2.ok, true);
  assert.equal(res2.text, 'frame ready');
  assert.equal(res2.image, undefined);
});

test('MyraaBridge times out cleanly and close() settles all pending calls', async () => {
  const channel = new MyraaAppChannel();
  channel.attach(() => {});

  // Timeout check
  const fastBridge = new MyraaBridge(channel, { timeoutMs: 25 });
  const timedOut = await fastBridge.call('recall', { q: 'birthday' });
  assert.equal(timedOut.ok, false);
  assert.ok(timedOut.text.includes('did not answer in time'));
  assert.equal(fastBridge.pendingCount, 0);

  // Close check settles all inflight requests
  const bridge = new MyraaBridge(channel, { timeoutMs: 5_000 });
  const callA = bridge.call('manage_notes', { action: 'list' });
  const callB = bridge.call('manage_tasks', { action: 'list' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(bridge.pendingCount, 2);

  bridge.close();
  assert.equal(bridge.pendingCount, 0);

  const [resA, resB] = await Promise.all([callA, callB]);
  assert.equal(resA.ok, false);
  assert.equal(resA.text, 'The conversation ended before this finished.');
  assert.equal(resB.ok, false);
  assert.equal(resB.text, 'The conversation ended before this finished.');
});

test('MyraaAppChannel + MyraaBridge integrate end-to-end with MyraaAgentService and MyraaAgentEngine', async () => {
  const channel = new MyraaAppChannel();
  const bridge = new MyraaBridge(channel, { timeoutMs: 2_000 });
  const channelFeed: Array<Record<string, any>> = [];

  channel.attach((payload) => {
    channelFeed.push(payload);
    if (payload.type === 'myraa-tool-call' && payload.name === 'manage_notes') {
      setTimeout(() => {
        bridge.resolve(payload.id, {
          ok: true,
          text: `Saved note: ${payload.args?.text}`,
        });
      }, 5);
    }
  });

  let capturedHooks!: MyraaTransportHooks;
  const fakeClient: MyraaModelClient = {
    async *receiveMessages() {},
    async query() {},
    async interrupt() {},
    async disconnect() {},
  };

  const service = new MyraaAgentService({
    channel,
    bridge,
    brainFactory: (listener) =>
      new MyraaAgentEngine(
        {
          model: 'gemini-3.8-flash',
          systemPrompt: 'You are Myraa.',
          appTools: [{ name: 'manage_notes', description: 'Notes', schema: {} }],
        },
        {
          listener,
          callApp: bridge.asAppExecutor(),
          transport: {
            async connect(_cfg, hooks) {
              capturedHooks = hooks;
              return fakeClient;
            },
          },
        }
      ),
  });

  await service.start();
  const toolResult = await capturedHooks.executeAppTool!('manage_notes', { text: 'Buy milk' });
  assert.equal(toolResult.ok, true);
  assert.equal(toolResult.text, 'Saved note: Buy milk');
  assert.ok(channelFeed.some((e) => e.type === 'myraa-tool-call' && e.name === 'manage_notes'));

  // Stopping service closes the bridge
  const inflight = bridge.call('web_search', { q: 'test' });
  await new Promise((r) => setTimeout(r, 10));
  await service.stop();
  const closedRes = await inflight;
  assert.equal(closedRes.ok, false);
  assert.equal(closedRes.text, 'The conversation ended before this finished.');
});

test('AppChannel worker queueFrame target and ToolBridge stonic-tool-call / timeoutSecs options work', async () => {
  const channel = new AppChannel();
  const bridge = new ToolBridge(channel, { timeoutSecs: 2, eventType: 'stonic-tool-call' });
  const frames: Array<{ data: Record<string, any> }> = [];

  channel.attach({
    async queueFrame(frame) {
      const payload = frame as { data: Record<string, any> };
      frames.push(payload);
      if (payload.data.type === 'stonic-tool-call') {
        setTimeout(() => {
          bridge.resolve(payload.data.id, { ok: true, text: 'worker ok' });
        }, 5);
      }
    },
  });

  const res = await bridge.call('recall', { q: 'plan' });
  assert.equal(res.ok, true);
  assert.equal(res.text, 'worker ok');
  assert.equal(frames[0].data.type, 'stonic-tool-call');
});
