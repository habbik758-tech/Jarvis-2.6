import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MyraaAgentService,
  isStopRequest,
  isBackchannel,
  extractUserText,
  DEFAULT_EMPTY_TURN_CUE,
  DEFAULT_CUT_IN_NOTE,
  DEFAULT_STOPPED_MID_NOTE,
  type BrainEventType,
  type BrainListener,
  type MyraaAgentBrain,
  type MyraaFloorController,
  type ConversationMessage,
} from '../src/myraa/MyraaAgentService.ts';

class MockBrain implements MyraaAgentBrain {
  working = false;
  doingWork = false;
  onScreen = false;
  closed = false;
  jobs: string[] = [];

  started = false;
  stoppedCount = 0;
  lastTouchHands: boolean | undefined;
  interruptCount = 0;
  bargeInCount = 0;
  said: Array<{ text: string; note: string; midJob: boolean }> = [];
  retried: string[] = [];
  cued: string[] = [];
  cueResult = true;
  userSpeakingStates: boolean[] = [];
  listener: BrainListener;

  constructor(listener: BrainListener) {
    this.listener = listener;
  }

  async start(): Promise<void> {
    this.started = true;
  }

  async stop(options?: { touchHands?: boolean }): Promise<void> {
    this.stoppedCount += 1;
    this.lastTouchHands = options?.touchHands;
    this.closed = true;
  }

  async say(text: string, options?: { note?: string; midJob?: boolean }): Promise<void> {
    this.said.push({
      text,
      note: options?.note ?? '',
      midJob: Boolean(options?.midJob),
    });
  }

  async retry(text: string): Promise<void> {
    this.retried.push(text);
  }

  async cue(text: string): Promise<boolean> {
    this.cued.push(text);
    return this.cueResult;
  }

  async interrupt(): Promise<void> {
    this.interruptCount += 1;
    this.working = false;
  }

  async bargeIn(): Promise<void> {
    this.bargeInCount += 1;
  }

  userSpeaking(speaking: boolean): void {
    this.userSpeakingStates.push(speaking);
  }
}

function createHarness(options?: {
  floor?: MyraaFloorController | null;
  isOpeningCue?: (t: string) => boolean;
}) {
  let brain!: MockBrain;
  const channelEvents: Array<Record<string, any>> = [];
  const hostEvents: Array<{ event: string; data: Record<string, any> }> = [];
  const texts: string[] = [];
  const errors: string[] = [];
  let replyStarts = 0;
  let replyEnds = 0;
  let bridgeClosed = false;

  const service = new MyraaAgentService({
    brainFactory: (listener) => {
      brain = new MockBrain(listener);
      return brain;
    },
    channel: {
      send: (payload) => {
        channelEvents.push(payload);
      },
    },
    bridge: {
      close: () => {
        bridgeClosed = true;
      },
    },
    floor: options?.floor ?? null,
    host: {
      emit: (event, data) => {
        hostEvents.push({ event, data });
      },
    },
    outputSink: {
      onReplyStart: () => {
        replyStarts += 1;
      },
      onReplyText: (t) => {
        texts.push(t);
      },
      onReplyEnd: () => {
        replyEnds += 1;
      },
      onError: (msg) => {
        errors.push(msg);
      },
    },
    isOpeningCue: options?.isOpeningCue,
    turnSettleMs: 5,
    settleWaitMs: 60,
    holdMaxMs: 200,
  });

  return {
    service,
    brain,
    channelEvents,
    hostEvents,
    texts,
    errors,
    getStats: () => ({ replyStarts, replyEnds, bridgeClosed }),
  };
}

test('isStopRequest recognizes English, Hinglish, and Devanagari stop phrases only when standalone', () => {
  assert.equal(isStopRequest('stop'), true);
  assert.equal(isStopRequest('please ruk jao abhi'), true);
  assert.equal(isStopRequest('bas karo yaar'), true);
  assert.equal(isStopRequest('रुक जाओ'), true);
  assert.equal(isStopRequest('जरा बंद करो'), true);
  // Longer contextual phrases containing "stop" must go to the agent, not trigger instant stop
  assert.equal(isStopRequest('stop sign ki tasveer dhoondo'), false);
  assert.equal(isStopRequest('can you stop at the store later?'), false);
});

test('isBackchannel recognizes passive acknowledgments without false positives', () => {
  assert.equal(isBackchannel('hmm'), true);
  assert.equal(isBackchannel('achha theek hai'), true);
  assert.equal(isBackchannel('haan ji'), true);
  assert.equal(isBackchannel('जी ठीक है'), true);
  assert.equal(isBackchannel('haan ab chrome kholo'), false);
});

test('extractUserText handles string and multimodal array content', () => {
  assert.equal(extractUserText({ role: 'user', content: '  namaste  ' }), 'namaste');
  assert.equal(
    extractUserText({
      role: 'user',
      content: [
        { type: 'image_url', text: 'ignored' },
        { type: 'text', text: 'hello' },
        { type: 'text', text: 'myraa' },
      ],
    }),
    'hello myraa'
  );
});

test('pre-start brain events are buffered in order and flushed on start()', async () => {
  const { service, brain, channelEvents, hostEvents, errors, getStats } = createHarness();

  await brain.listener('session', { id: 'sess-1', resumed: true });
  await brain.listener('life', { character: 'myraa', name: 'Myraa' });
  await brain.listener('run', { steps: 3, tools: ['camera'] });
  await brain.listener('error', { detail: 'boot fail', fatal: true });

  assert.equal(channelEvents.length, 0);
  assert.equal(errors.length, 0);

  await service.start();
  assert.equal(brain.started, true);
  assert.deepEqual(
    channelEvents.map((e) => e.type),
    ['myraa-agent-session', 'myraa-life']
  );
  assert.equal(hostEvents.length, 1);
  assert.equal(errors[0], 'myraa:engine_agent_failed: boot fail');
  assert.equal(getStats().bridgeClosed, false);

  await service.stop();
});

test('coalesces split user turns while speaking and ignores speculative frames', async () => {
  const { service, brain } = createHarness();
  await service.start();

  const messages: ConversationMessage[] = [{ role: 'user', content: 'mera kal ka' }];
  const context = { getMessages: () => messages };
  service.watchContext(context);

  // Speculative frame must be ignored
  await service.processFrame({ type: 'llm_context', context, speculation: true });
  assert.equal(brain.said.length, 0);

  // User is actively speaking -> first chunk is held until turn ends
  await service.processFrame({ type: 'user_started_speaking' });
  const pendingFirstFrame = service.processFrame({ type: 'llm_context', context });
  await new Promise((r) => setTimeout(r, 20));
  messages.push({ role: 'user', content: 'schedule check karo' });
  await service.processFrame({ type: 'user_stopped_speaking' });
  await pendingFirstFrame;
  await service.processFrame({ type: 'llm_context', context });

  assert.equal(brain.said.length, 1);
  assert.equal(brain.said[0].text, 'mera kal ka schedule check karo');

  await service.stop();
});

test('backchannel does not interrupt screen work, whereas real speech triggers CUT_IN and stop triggers STOPPED_MID', async () => {
  const { service, brain } = createHarness();
  await service.start();

  const messages: ConversationMessage[] = [];
  const context = { getMessages: () => messages };
  service.watchContext(context);

  brain.working = true;
  brain.doingWork = true;
  brain.onScreen = true;
  brain.jobs = ['downloading report'];

  // 1. Backchannel should NOT interrupt screen work
  messages.push({ role: 'user', content: 'achha theek hai' });
  await service.processFrame({ type: 'llm_context', context });
  assert.equal(brain.interruptCount, 0);
  assert.equal(brain.said[0].note, '');
  assert.equal(brain.said[0].midJob, true);

  // 2. Real instruction cuts in and interrupts screen work
  messages.push({ role: 'user', content: 'nahi dusra tab kholo' });
  await service.processFrame({ type: 'llm_context', context });
  assert.equal(brain.interruptCount, 1);
  assert.ok(brain.said[1].note.includes(DEFAULT_CUT_IN_NOTE));

  // 3. Stop request while working on screen includes STOPPED_MID + running jobs
  brain.working = true;
  brain.onScreen = true;
  messages.push({ role: 'user', content: 'ruk jao please' });
  await service.processFrame({ type: 'llm_context', context });
  assert.equal(brain.interruptCount, 2);
  assert.ok(brain.said[2].note.includes(DEFAULT_STOPPED_MID_NOTE));
  assert.ok(brain.said[2].note.includes('downloading report'));

  await service.stop();
});

test('empty noise turns retry last owed prompt up to MAX_RETRIES unless brain chose quiet', async () => {
  const { service, brain, channelEvents } = createHarness();
  await service.start();

  const messages: ConversationMessage[] = [{ role: 'user', content: 'weather batao' }];
  const context = { getMessages: () => messages };
  service.watchContext(context);

  await service.processFrame({ type: 'llm_context', context });
  assert.equal(brain.said.length, 1);

  // Noise cut #1 and #2 -> retried twice; #3 exceeds MAX_RETRIES (2)
  messages.push({ role: 'developer', content: DEFAULT_EMPTY_TURN_CUE });
  await service.processFrame({ type: 'llm_context', context });
  messages.push({ role: 'developer', content: DEFAULT_EMPTY_TURN_CUE });
  await service.processFrame({ type: 'llm_context', context });
  messages.push({ role: 'developer', content: DEFAULT_EMPTY_TURN_CUE });
  await service.processFrame({ type: 'llm_context', context });

  assert.deepEqual(brain.retried, ['weather batao', 'weather batao']);

  // New user prompt followed by floor quiet decision must clear _owed so noise won't retry
  messages.push({ role: 'user', content: 'side background chatter' });
  await service.processFrame({ type: 'llm_context', context });
  await brain.listener('floor', { decision: 'quiet', why: 'bystander', cue: false });
  assert.ok(channelEvents.some((e) => e.type === 'myraa-floor' && e.state === 'quiet'));

  messages.push({ role: 'developer', content: DEFAULT_EMPTY_TURN_CUE });
  await service.processFrame({ type: 'llm_context', context });
  assert.equal(brain.retried.length, 2);

  await service.stop();
});

test('discard() closes bridge and stops brain with touchHands=false when not yet closed', async () => {
  const { service, brain, getStats } = createHarness();
  await service.discard();
  assert.equal(getStats().bridgeClosed, true);
  assert.equal(brain.stoppedCount, 1);
  assert.equal(brain.lastTouchHands, false);
});
