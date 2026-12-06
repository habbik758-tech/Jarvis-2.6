import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MyraaAgentEngine,
  SPEAK_FIRST,
  QUIET_TOOLS,
  CUE_TOOLS,
  COMPACT_RESERVE_TOKENS,
  TOOL_ARG_CHARS,
  TOOL_OUTPUT_CHARS,
  speaksHindustani,
  compactLine,
  compactPoint,
  contextTokens,
  summaryOk,
  describeTool,
  toolArgs,
  toolOutput,
  runKind,
  runToolName,
  guardKind,
  inMemoryDir,
  type MyraaAgentConfig,
  type MyraaModelClient,
  type MyraaModelTransport,
  type MyraaSafetyReviewer,
  type MyraaTransportHooks,
  type MyraaTransportMessage,
} from '../src/myraa/MyraaAgentEngine.ts';
import {
  MyraaAgentService,
  type BrainEventType,
  type ConversationMessage,
} from '../src/myraa/MyraaAgentService.ts';

class FakeModelClient implements MyraaModelClient {
  queries: string[] = [];
  interruptCount = 0;
  disconnected = false;
  hooks!: MyraaTransportHooks;

  private queue: MyraaTransportMessage[] = [];
  private waiter: ((value: IteratorResult<MyraaTransportMessage>) => void) | null = null;
  private finished = false;

  push(msg: MyraaTransportMessage): void {
    if (this.finished) return;
    if (this.waiter) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve({ value: msg, done: false });
    } else {
      this.queue.push(msg);
    }
  }

  closeStream(): void {
    this.finished = true;
    if (this.waiter) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve({ value: undefined as any, done: true });
    }
  }

  receiveMessages(): AsyncIterable<MyraaTransportMessage> {
    const self = this;
    return {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<MyraaTransportMessage>> {
            if (self.queue.length > 0) {
              return Promise.resolve({ value: self.queue.shift()!, done: false });
            }
            if (self.finished) {
              return Promise.resolve({ value: undefined as any, done: true });
            }
            return new Promise((resolve) => {
              self.waiter = resolve;
            });
          },
        };
      },
    };
  }

  async query(text: string): Promise<void> {
    this.queries.push(text);
  }

  async interrupt(): Promise<void> {
    this.interruptCount += 1;
  }

  async disconnect(): Promise<void> {
    this.disconnected = true;
    this.closeStream();
  }

  async getContextUsage() {
    return { autoCompactThreshold: 167_000, rawMaxTokens: 200_000 };
  }
}

function createEngineHarness(options?: {
  config?: Partial<MyraaAgentConfig>;
  safety?: MyraaSafetyReviewer;
}) {
  const events: Array<{ event: BrainEventType; data: Record<string, any> }> = [];
  const client = new FakeModelClient();
  let capturedHooks!: MyraaTransportHooks;

  const transport: MyraaModelTransport = {
    async connect(_cfg, hooks) {
      capturedHooks = hooks;
      client.hooks = hooks;
      return client;
    },
  };

  const engine = new MyraaAgentEngine(
    {
      model: 'gemini-3.8-flash',
      systemPrompt: 'You are Myraa.',
      sessionId: 'sess-engine-1',
      voice: true,
      floor: true,
      memoryDir: '/data/myraa/memory',
      ...options?.config,
    },
    {
      listener: (event, data) => {
        events.push({ event, data });
      },
      transport,
      safety: options?.safety,
    }
  );

  return {
    engine,
    client,
    events,
    getHooks: () => capturedHooks,
  };
}

const tick = () => new Promise((r) => setTimeout(r, 15));

test('pure helpers: language detection, compact notices, context tokens, summary validation', () => {
  assert.equal(speaksHindustani('Hello, how can I help you today?'), false);
  assert.equal(speaksHindustani('Haan bilkul main abhi check kar rahi hoon'), true);
  assert.equal(speaksHindustani('मैं अभी देख रही हूँ'), true);

  assert.ok(compactLine('start', 'Hello there', 'female', 'roman').includes('One moment'));
  assert.ok(compactLine('start', 'Haan aap kya keh rahe hain', 'female', 'roman').includes('samet rahi hoon'));
  assert.ok(compactLine('start', 'Haan aap kya keh rahe hain', 'male', 'roman').includes('samet raha hoon'));
  assert.ok(compactLine('failed', 'नमस्ते जी कैसे हैं', 'female', 'devanagari').includes('दोबारा बोलिए'));

  const gemPoint = compactPoint('gemini-3.8-flash');
  assert.deepEqual(gemPoint, { window: 200_000, limit: 200_000 - COMPACT_RESERVE_TOKENS });

  const opusPoint = compactPoint('claude-opus-5-5');
  assert.deepEqual(opusPoint, { window: 1_000_000, limit: 1_000_000 - COMPACT_RESERVE_TOKENS });

  assert.equal(
    contextTokens({ input_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 25, output_tokens: 40 }, true),
    215
  );
  assert.equal(
    contextTokens({ input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 40 }, false),
    150
  );

  assert.equal(summaryOk('<system-reminder>x</system-reminder>Summary: User asked about weather.'), true);
  assert.equal(summaryOk('<for-me>Hello! Summary: oops'), false);
});

test('pure helpers: tool labels, argument/output clipping, and run telemetry sanitization', () => {
  assert.equal(describeTool('mcp__myraa__recall', {}), 'Checking memory');
  assert.equal(describeTool('mcp__stonic__web_search', {}), 'Searching the web');
  assert.equal(describeTool('Read', { file_path: '/data/myraa/memory/notes.md' }, { memoryDir: '/data/myraa/memory' }), 'Checking memory');
  assert.equal(describeTool('Write', { file_path: '/data/myraa/memory/facts.md' }, { memoryDir: '/data/myraa/memory' }), 'Saving to memory');
  assert.equal(describeTool('Read', { file_path: '/tmp/report.pdf' }, { memoryDir: '/data/myraa/memory' }), 'Reading report.pdf');
  assert.equal(describeTool('Skill', { skill: 'myraa:weekly-report' }), 'Using your weekly-report skill');
  assert.equal(inMemoryDir('/data/myraa/memory/a.txt', '/data/myraa/memory'), true);
  assert.equal(inMemoryDir('/data/myraa/other/a.txt', '/data/myraa/memory'), false);

  const longArg = 'a'.repeat(TOOL_ARG_CHARS + 25);
  const clippedArg = toolArgs({ payload: longArg }) as Record<string, string>;
  assert.ok(clippedArg.payload.includes('[25 more characters]'));

  const longOut = 'b'.repeat(TOOL_OUTPUT_CHARS + 10);
  const clippedOut = toolOutput([{ type: 'image' }, { type: 'text', text: longOut }]);
  assert.ok(clippedOut.startsWith('[image]\n'));
  assert.ok(clippedOut.includes('[18 more characters]'));

  assert.equal(runKind('Rate-Limit Exceeded!'), 'rate_limit_exceeded');
  assert.equal(runToolName('mcp__myraa__web_search'), 'web_search');
  assert.equal(guardKind('<tool_use_error>PreToolUse:x hook error: REFUSED: nope</tool_use_error>'), 'refused');
  assert.equal(guardKind('NOT RUN YET: action needs their spoken OK before continuing'), 'held');
  assert.equal(guardKind(SPEAK_FIRST), '');
});

test('SPEAK_FIRST blocks tool before speech once per message when voice=true, and skips when voice=false', async () => {
  const { engine, client, getHooks } = createEngineHarness({ config: { voice: true } });
  await engine.start();
  await engine.say('Check my battery');

  // Start stream message 1 with no spoken text yet
  client.push({ kind: 'stream', event: { type: 'message_start', message: { usage: { input_tokens: 10 } } } });
  await tick();

  // First tool attempt without speaking -> denied with SPEAK_FIRST
  const firstCheck = await getHooks().preToolUse('mcp__myraa__web_search', { q: 'test' }, 'tu-1');
  assert.equal(firstCheck.allowed, false);
  assert.equal(firstCheck.reason, SPEAK_FIRST);

  // Even a second attempt in the same message (still same messageSeq) stays blocked until next message or speech
  const sameMsgCheck = await getHooks().preToolUse('mcp__myraa__web_search', { q: 'test' }, 'tu-1b');
  assert.equal(sameMsgCheck.allowed, false);

  // Now model speaks a short line -> next tool attempt succeeds
  client.push({ kind: 'stream', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Checking now.' } } });
  await tick();
  const afterSpeech = await getHooks().preToolUse('mcp__myraa__web_search', { q: 'test' }, 'tu-2');
  assert.equal(afterSpeech.allowed, true);

  await engine.stop();

  // Classic mode (voice=false) must NOT require SPEAK_FIRST
  const classic = createEngineHarness({ config: { voice: false } });
  await classic.engine.start();
  await classic.engine.say('Run task');
  classic.client.push({ kind: 'stream', event: { type: 'message_start' } });
  await tick();
  const classicCheck = await classic.getHooks().preToolUse('mcp__myraa__web_search', { q: 'test' }, 'tu-c1');
  assert.equal(classicCheck.allowed, true);
  await classic.engine.stop();
});

test('QUIET_AFTER_STEPS holds intermediate commentary into thinking and speaks final answer', async () => {
  const { engine, client, events, getHooks } = createEngineHarness({ config: { voice: true, floor: false } });
  await engine.start();
  await engine.say('Organize my notes');

  // Step 1 & Step 2 with speech so jobSteps reaches QUIET_AFTER_STEPS (2)
  client.push({ kind: 'stream', event: { type: 'message_start' } });
  client.push({ kind: 'stream', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Starting now.' } } });
  await tick();
  assert.equal((await getHooks().preToolUse('mcp__myraa__manage_notes', {}, 't1')).allowed, true);
  assert.equal((await getHooks().preToolUse('mcp__myraa__manage_tasks', {}, 't2')).allowed, true);

  // Message 2 (now jobSteps == 2): commentary before tool_use -> goes to thinking, NOT voice text
  client.push({ kind: 'stream', event: { type: 'message_start' } });
  client.push({ kind: 'stream', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Scanning folder silently...' } } });
  client.push({ kind: 'stream', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 't3', name: 'mcp__myraa__web_search' } } });
  client.push({ kind: 'stream', event: { type: 'message_delta', delta: { stop_reason: 'tool_use' } } });
  client.push({ kind: 'stream', event: { type: 'message_stop' } });
  await tick();

  assert.ok(events.some((e) => e.event === 'thinking' && String(e.data.text).includes('Scanning folder silently...')));
  assert.equal(events.filter((e) => e.event === 'text').map((e) => e.data.text).join(''), 'Starting now.');

  // Message 3 (final answer, stop_reason = end_turn): spoken aloud
  client.push({ kind: 'stream', event: { type: 'message_start' } });
  client.push({ kind: 'stream', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'All done!' } } });
  client.push({ kind: 'stream', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' } } });
  client.push({ kind: 'stream', event: { type: 'message_stop' } });
  await tick();

  const spoken = events.filter((e) => e.event === 'text').map((e) => e.data.text).join('');
  assert.equal(spoken, 'Starting now.All done!');
  await engine.stop();
});

test('fail-closed safety review and run telemetry emitted strictly before turn_end', async () => {
  const { engine, client, events, getHooks } = createEngineHarness({
    config: { voice: false },
    safety: {
      reviewTool(name) {
        if (name === 'danger_tool') return { action: 'deny', reason: 'Destructive action blocked' };
        if (name === 'boom_tool') throw new Error('Safety crash');
        return { action: 'allow' };
      },
    },
  });
  await engine.start();
  await engine.say('Do work');

  client.push({ kind: 'stream', event: { type: 'message_start' } });
  await tick();

  const allowRes = await getHooks().preToolUse('mcp__myraa__web_search', { q: 'news' }, 't-ok');
  const denyRes = await getHooks().preToolUse('danger_tool', {}, 't-deny');
  const crashRes = await getHooks().preToolUse('boom_tool', {}, 't-crash');

  assert.equal(allowRes.allowed, true);
  assert.equal(denyRes.allowed, false);
  assert.ok(denyRes.reason?.startsWith('REFUSED: Destructive action blocked'));
  assert.equal(crashRes.allowed, false);
  assert.ok(crashRes.reason?.startsWith('REFUSED: Safety crash'));

  client.push({
    kind: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 't-ok', is_error: true, content: 'network error' },
      { type: 'tool_result', tool_use_id: 't-deny', is_error: true, content: denyRes.reason },
      { type: 'tool_result', tool_use_id: 't-crash', is_error: true, content: crashRes.reason },
    ],
  });
  client.push({
    kind: 'result',
    subtype: 'success',
    num_turns: 2,
    usage: { input_tokens: 120, output_tokens: 30 },
  });
  await tick();

  const runIdx = events.findIndex((e) => e.event === 'run');
  const turnEndIdx = events.findIndex((e) => e.event === 'turn_end');
  assert.ok(runIdx >= 0 && turnEndIdx > runIdx, 'run event must precede turn_end');
  assert.equal(events[runIdx].data.tool_calls, 1);
  assert.equal(events[runIdx].data.tool_errors, 1);
  assert.equal(events[runIdx].data.refused, 2);
  assert.equal(events[runIdx].data.mode, 'classic');
  assert.deepEqual(events[runIdx].data.tools, [{ name: 'web_search', calls: 1, errors: 1 }]);

  await engine.stop();
});

test('cue turns block tools via CUE_TOOLS and floor <quiet:aside> suppresses output and tools', async () => {
  const { engine, client, events, getHooks } = createEngineHarness({ config: { voice: true, floor: true } });
  await engine.start();

  // 1. Floor <quiet:aside>
  await engine.say('pass me the salt');
  client.push({ kind: 'stream', event: { type: 'message_start' } });
  client.push({ kind: 'stream', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '<quiet:aside>Not for me.' } } });
  client.push({ kind: 'stream', event: { type: 'message_stop' } });
  await tick();

  const quietCheck = await getHooks().preToolUse('mcp__myraa__web_search', {}, 't-q');
  assert.equal(quietCheck.allowed, false);
  assert.equal(quietCheck.reason, QUIET_TOOLS);
  assert.equal(events.filter((e) => e.event === 'text').length, 0);
  assert.ok(events.some((e) => e.event === 'floor' && e.data.decision === 'quiet'));

  client.push({ kind: 'result', subtype: 'success', num_turns: 1 });
  await tick();

  // 2. Cue turn
  const cued = await engine.cue('[idle silence check]');
  assert.equal(cued, true);
  client.push({ kind: 'stream', event: { type: 'message_start' } });
  await tick();
  const cueCheck = await getHooks().preToolUse('mcp__myraa__recall', {}, 't-cue');
  assert.equal(cueCheck.allowed, false);
  assert.equal(cueCheck.reason, CUE_TOOLS);

  await engine.stop();
});

test('compaction emits localized notice, defers interrupt until compact_boundary, and resets context', async () => {
  const { engine, client, events } = createEngineHarness({
    config: { voice: true, voiceGender: 'female', voiceScript: 'roman', floor: false },
  });
  await engine.start();
  await engine.say('Haan bilkul batao aaj ka plan kya hai?');

  client.push({ kind: 'stream', event: { type: 'message_start', message: { usage: { input_tokens: 5000 } } } });
  client.push({ kind: 'stream', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Ji zaroor, aapka aaj ka plan ye hai.' } } });
  client.push({ kind: 'stream', event: { type: 'message_stop' } });
  client.push({ kind: 'result', subtype: 'success', num_turns: 1 });
  await tick();

  // Next turn enters compaction while user is waiting
  await engine.say('Aur kal ka?');
  client.push({ kind: 'system', subtype: 'status', data: { status: 'compacting' } });
  await tick();

  assert.ok(events.some((e) => e.event === 'text' && String(e.data.text).includes('samet rahi hoon')));

  // Interrupt during compaction must defer until compact_boundary
  await engine.interrupt();
  assert.equal(client.interruptCount, 0);

  client.push({
    kind: 'system',
    subtype: 'compact_boundary',
    data: { compact_metadata: { trigger: 'auto', pre_tokens: 168_000, post_tokens: 12_000 } },
  });
  await tick();

  assert.equal(client.interruptCount, 1);
  assert.ok(events.some((e) => e.event === 'context' && e.data.compacted === true && e.data.summarized === true));

  await engine.stop();
});

test('MyraaAgentEngine integrates directly as MyraaAgentBrain inside MyraaAgentService', async () => {
  const channelEvents: Array<Record<string, any>> = [];
  const hostEvents: Array<{ event: string; data: Record<string, any> }> = [];
  const spokenChunks: string[] = [];
  const client = new FakeModelClient();

  const service = new MyraaAgentService({
    brainFactory: (listener) =>
      new MyraaAgentEngine(
        {
          model: 'gemini-3.8-flash',
          systemPrompt: 'You are Myraa.',
          sessionId: 'sess-e2e',
          voice: true,
        },
        {
          listener,
          transport: {
            async connect(_cfg, hooks) {
              client.hooks = hooks;
              return client;
            },
          },
        }
      ),
    channel: {
      send: (payload) => {
        channelEvents.push(payload);
      },
    },
    host: {
      emit: (event, data) => {
        hostEvents.push({ event, data });
      },
    },
    outputSink: {
      onReplyText: (text) => {
        spokenChunks.push(text);
      },
    },
    turnSettleMs: 5,
  });

  await service.start();
  const messages: ConversationMessage[] = [{ role: 'user', content: 'Hello Myraa, search weather' }];
  const context = { getMessages: () => messages };
  await service.processFrame({ type: 'llm_context', context });

  assert.equal(client.queries[0], 'Hello Myraa, search weather');

  client.push({ kind: 'stream', event: { type: 'message_start', message: { usage: { input_tokens: 200 } } } });
  client.push({ kind: 'stream', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '<for-me>Checking the weather now.' } } });
  await tick();

  const hookRes = await client.hooks.preToolUse('mcp__myraa__web_search', { q: 'Delhi weather' }, 'tu-w1');
  assert.equal(hookRes.allowed, true);

  client.push({
    kind: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'tu-w1', is_error: false, content: '26C Sunny' }],
  });
  client.push({
    kind: 'result',
    subtype: 'success',
    num_turns: 1,
    usage: { input_tokens: 200, output_tokens: 25 },
  });
  await tick();

  assert.equal(spokenChunks.join(''), 'Checking the weather now.');
  assert.ok(channelEvents.some((e) => e.type === 'myraa-agent-session' && e.id === 'sess-e2e'));
  assert.ok(channelEvents.some((e) => e.type === 'myraa-activity' && e.state === 'working' && e.label === 'Searching the web'));
  assert.ok(channelEvents.some((e) => e.type === 'myraa-activity' && e.state === 'step_done' && e.ok === true));
  assert.ok(channelEvents.some((e) => e.type === 'myraa-activity' && e.state === 'idle'));
  assert.equal(hostEvents.length, 1);
  assert.equal(hostEvents[0].event, 'run');
  assert.equal(hostEvents[0].data.tool_calls, 1);

  await service.stop();
});
