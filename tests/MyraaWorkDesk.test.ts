import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MyraaWorkManager,
  STOPPED_BEFORE_START,
  WorkConfigError,
  addsNothing,
  routeKey,
  normalizeWorkSettings,
} from '../src/myraa/MyraaWorkDesk.ts';
import {
  MyraaAgentEngine,
  type MyraaModelClient,
  type MyraaModelTransport,
  type MyraaTransportMessage,
} from '../src/myraa/MyraaAgentEngine.ts';
import type { BrainEventType, BrainListener, MyraaAgentBrain } from '../src/myraa/MyraaAgentService.ts';

class FakeWorkBrain implements MyraaAgentBrain {
  working = false;
  closed = false;
  onScreen = false;
  jobs: string[] = [];
  queries: Array<{ text: string; midJob: boolean }> = [];
  interruptCount = 0;
  stopCount = 0;
  readyGate: Promise<void> = Promise.resolve();

  private readonly listener: BrainListener;

  constructor(listener: BrainListener) {
    this.listener = listener;
  }

  get doingWork(): boolean {
    return this.working;
  }

  async waitReady(): Promise<void> {
    await this.readyGate;
  }

  async start(): Promise<void> {}

  async stop(): Promise<void> {
    this.closed = true;
    this.working = false;
    this.stopCount += 1;
  }

  async say(text: string, options?: { note?: string; midJob?: boolean }): Promise<void> {
    this.working = true;
    this.queries.push({ text, midJob: Boolean(options?.midJob) });
  }

  async retry(): Promise<void> {}
  async cue(): Promise<boolean> {
    return false;
  }
  async bargeIn(): Promise<void> {}
  userSpeaking(): void {}

  async interrupt(): Promise<void> {
    this.interruptCount += 1;
  }

  async emit(event: BrainEventType, data: Record<string, any> = {}): Promise<void> {
    if (event === 'turn_end') {
      this.working = false;
    }
    await this.listener(event, data);
  }
}

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

test('addsNothing filters duplicates, nudges, and stemmed repeats while letting modifications through', () => {
  const said = ['Check my Downloads folder and archive PDFs'];

  assert.equal(addsNothing('   ', said), true);
  assert.equal(addsNothing('Check my Downloads folder and archive PDFs!', said), true);
  assert.equal(addsNothing('Please continue doing that quickly', said), true);
  assert.equal(addsNothing('Keep checking the downloads folder please', said), true);

  // Explicit change/negation words always count as new information
  assert.equal(addsNothing('No, stop and only archive invoices instead', said), false);
  // New noun/verb without continue or with unseen terms passes through
  assert.equal(addsNothing('Rename them by year too', said), false);
  assert.equal(addsNothing('Send summary email to boss', said), false);

  const r1 = routeKey(normalizeWorkSettings({ model: 'gemini-3.8-flash', skillsQualified: ['a'] }));
  const r2 = routeKey(normalizeWorkSettings({ model: 'gemini-3.8-flash', skillsQualified: ['a', 'b'] }));
  assert.notEqual(r1, r2);
});

test('busy desk deduplicates nudges, forwards real mid-job updates, tracks steps/jobs/run origin, and creates followup tasks', async () => {
  const hostEvents: Array<{ event: string; data: Record<string, any> }> = [];
  const brains: FakeWorkBrain[] = [];

  const manager = new MyraaWorkManager({
    host: {
      emit(event, data) {
        hostEvents.push({ event, data });
      },
    },
    brainFactory: (_deskId, _settings, listener) => {
      const b = new FakeWorkBrain(listener);
      brains.push(b);
      return b;
    },
    followupMs: 5_000,
  });

  const startRes = await manager.submit({
    desk: 'classic_1',
    task: 't-100',
    text: 'Check my downloads folder',
    config: { model: 'gemini-3.8-flash', provider: 'anthropic', isCloud: true },
  });
  assert.deepEqual(startRes, { ok: true, task: 't-100', joined: false });
  await tick();

  const brain = brains[0];
  assert.equal(brain.queries.length, 1);

  // Duplicate nudge while busy -> NOT sent to brain
  const dupRes = await manager.submit({
    desk: 'classic_1',
    task: 't-101',
    text: 'Keep going please',
  });
  assert.deepEqual(dupRes, { ok: true, task: 't-100', joined: true, duplicate: true });
  assert.equal(brain.queries.length, 1);

  // Simulate step 1
  await brain.emit('text', { text: 'Opening folder first.' });
  await brain.emit('tool_start', { id: 'tool-1', tool: 'Bash', label: 'Listing downloads' });
  await brain.emit('job_start', { id: 'job-1', label: 'Scanning files' });
  await brain.emit('tool_end', { id: 'tool-1', ok: true });

  // Meaningful mid-job addition AT step 1 (after last step)
  const updateRes = await manager.submit({
    desk: 'classic_1',
    task: 't-102',
    text: 'Also sort them by month',
  });
  assert.deepEqual(updateRes, { ok: true, task: 't-100', joined: true });
  assert.equal(brain.queries.length, 2);
  assert.equal(brain.queries[1].midJob, true);

  await brain.emit('job_end', { id: 'job-1', status: 'completed', label: 'Scanning files' });
  await brain.emit('text', { text: 'Listed 12 files.' });
  await brain.emit('run', { tool_calls: 1, mode: 'classic' });
  await brain.emit('turn_end', { aborted: false, cost_usd: 0.02 });

  const doneEvent = hostEvents.find((e) => e.event === 'work' && e.data.kind === 'done');
  assert.equal(doneEvent?.data.status, 'completed');
  assert.equal(doneEvent?.data.report, 'Listed 12 files.');
  assert.equal(doneEvent?.data.steps, 1);
  assert.equal(doneEvent?.data.cost_usd, 0.02);

  const runEvent = hostEvents.find((e) => e.event === 'run');
  assert.equal(runEvent?.data.origin, 'task');

  // Because 'Also sort them by month' arrived at step == final steps (1), a spontaneous reply becomes origin='followup'
  await brain.emit('reply_start');
  await brain.emit('text', { text: 'Sorted all 12 files by month.' });
  await brain.emit('run', { tool_calls: 0 });
  await brain.emit('turn_end', { aborted: false });

  const followupDone = hostEvents.filter((e) => e.event === 'work' && e.data.kind === 'done')[1];
  assert.equal(followupDone.data.origin, 'followup');
  assert.equal(followupDone.data.report, 'Sorted all 12 files by month.');

  await manager.closeAll();
});

test('pre-start cancel, restart guard, intent=resume override, and route-change brain reset work properly', async () => {
  let now = 10_000;
  const hostEvents: Array<{ event: string; data: Record<string, any> }> = [];
  const brains: FakeWorkBrain[] = [];
  let releaseBoot!: () => void;

  const manager = new MyraaWorkManager({
    nowMs: () => now,
    host: {
      emit(event, data) {
        hostEvents.push({ event, data });
      },
    },
    brainFactory: (_deskId, _settings, listener) => {
      const b = new FakeWorkBrain(listener);
      if (brains.length === 0) {
        b.readyGate = new Promise((r) => {
          releaseBoot = r;
        });
      }
      brains.push(b);
      return b;
    },
  });

  // 1. Submit while brain is still booting
  await manager.submit({
    desk: 'desk_guard',
    task: 't-boot',
    text: 'Delete old invoices',
    config: { model: 'gemini-3.8-flash' },
  });
  assert.equal(manager.status('desk_guard').starting, true);

  // Stop BEFORE waitReady finishes
  const stopped = await manager.stop('desk_guard');
  assert.equal(stopped, true);
  assert.equal(manager.status('desk_guard').stopping, true);

  // Now brain finishes booting -> sees _stopAsked, never calls brain.say(), finishes with STOPPED_BEFORE_START
  releaseBoot();
  await tick();
  assert.equal(brains[0].queries.length, 0);
  const preStopDone = hostEvents.find((e) => e.event === 'work' && e.data.kind === 'done');
  assert.equal(preStopDone?.data.status, 'stopped');
  assert.equal(preStopDone?.data.report, STOPPED_BEFORE_START);

  // 2. Gemini echoes same command immediately after user stopped -> blocked by stopped_by_user
  const echoBlocked = await manager.submit({
    desk: 'desk_guard',
    task: 't-echo',
    text: 'Delete old invoices',
    config: { model: 'gemini-3.8-flash' },
  });
  assert.deepEqual(echoBlocked, { ok: false, code: 'stopped_by_user' });

  // 3. Explicit intent='resume' bypasses stopped_by_user, AND changed route replaces idle brain
  const resumed = await manager.submit({
    desk: 'desk_guard',
    task: 't-resume',
    text: 'Delete old invoices',
    intent: 'resume',
    config: { model: 'claude-opus-4-6', provider: 'anthropic', isCloud: true },
  });
  assert.deepEqual(resumed, { ok: true, task: 't-resume', joined: false });
  await tick();
  assert.equal(brains.length, 2);
  assert.equal(brains[0].closed, true);
  assert.equal(brains[1].queries[0].text, 'Delete old invoices');

  await manager.closeAll();
});

test('idle reaper closes inactive desk and manager validates desk IDs', async () => {
  let now = 1_000;
  const brains: FakeWorkBrain[] = [];
  const manager = new MyraaWorkManager({
    nowMs: () => now,
    idleCloseMs: 50,
    idlePollMs: 15,
    brainFactory: (_deskId, _settings, listener) => {
      const b = new FakeWorkBrain(listener);
      brains.push(b);
      return b;
    },
  });

  await assert.rejects(
    () => manager.submit({ desk: 'bad desk!', text: 'hi' }),
    (err: any) => err instanceof WorkConfigError && err.code === 'bad_request'
  );
  await assert.rejects(
    () => manager.submit({ desk: 'valid_desk', text: '   ' }),
    (err: any) => err instanceof WorkConfigError && err.code === 'bad_request'
  );

  await manager.submit({ desk: 'idle_desk', text: 'Quick check' });
  await tick();
  await brains[0].emit('turn_end', { aborted: false });
  assert.equal(manager.status('idle_desk').open, true);

  // Advance virtual clock beyond idleCloseMs so idle poll closes brain
  now += 200;
  await tick(40);
  assert.equal(brains[0].closed, true);
  assert.equal(manager.status('idle_desk').open, false);

  await manager.closeAll();
});

test('MyraaWorkManager runs end-to-end with real MyraaAgentEngine (voice=false, persist=false)', async () => {
  const hostEvents: Array<{ event: string; data: Record<string, any> }> = [];
  const queue: MyraaTransportMessage[] = [];
  let waiter: ((r: IteratorResult<MyraaTransportMessage>) => void) | null = null;
  let capturedVoice: boolean | undefined;

  const client: MyraaModelClient = {
    receiveMessages() {
      return {
        [Symbol.asyncIterator]() {
          return {
            next() {
              if (queue.length > 0) return Promise.resolve({ value: queue.shift()!, done: false });
              return new Promise((resolve) => {
                waiter = resolve;
              });
            },
          };
        },
      };
    },
    async query(text: string) {
      assert.equal(text, 'Summarize README');
    },
    async interrupt() {},
    async disconnect() {},
  };

  const push = (msg: MyraaTransportMessage) => {
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve({ value: msg, done: false });
    } else {
      queue.push(msg);
    }
  };

  const transport: MyraaModelTransport = {
    async connect(cfg) {
      capturedVoice = cfg.voice;
      assert.equal(cfg.persist, false);
      return client;
    },
  };

  const manager = new MyraaWorkManager({
    host: {
      emit(event, data) {
        hostEvents.push({ event, data });
      },
    },
    transport,
  });

  const sub = await manager.submit({
    desk: 'e2e_desk',
    task: 'task-e2e',
    text: 'Summarize README',
    config: { model: 'gemini-3.8-flash', provider: 'gemini', isCloud: false },
  });
  assert.equal(sub.ok, true);
  await tick();
  assert.equal(capturedVoice, false);

  push({ kind: 'stream', event: { type: 'message_start', message: { usage: { input_tokens: 50 } } } });
  push({ kind: 'stream', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Done summarizing README.' } } });
  push({ kind: 'stream', event: { type: 'message_stop' } });
  push({ kind: 'result', subtype: 'success', num_turns: 1, total_cost_usd: 0.05 });
  await tick();

  const done = hostEvents.find((e) => e.event === 'work' && e.data.kind === 'done');
  assert.equal(done?.data.status, 'completed');
  assert.equal(done?.data.report, 'Done summarizing README.');
  // Free non-cloud Gemini omits estimated cost_usd from work done payload
  assert.equal('cost_usd' in (done?.data || {}), false);

  await manager.closeAll();
});

test('mid-job stop settling, restop guard, stopSettle timeout, and desk close work cleanly', async () => {
  const hostEvents: Array<{ event: string; data: Record<string, any> }> = [];
  const brains: FakeWorkBrain[] = [];

  const manager = new MyraaWorkManager({
    stopSettleMs: 30,
    host: {
      emit(event, data) {
        hostEvents.push({ event, data });
      },
    },
    brainFactory: (_deskId, _settings, listener) => {
      const b = new FakeWorkBrain(listener);
      brains.push(b);
      return b;
    },
  });

  await manager.submit({ desk: 'stop_desk', task: 't-stop', text: 'Organize project folders' });
  await tick();
  assert.equal(brains[0].working, true);

  // Mid-job stop calls interrupt and marks stopping=true
  const stopped = await manager.stop('stop_desk');
  assert.equal(stopped, true);
  assert.equal(brains[0].interruptCount, 1);
  assert.equal(manager.status('stop_desk').stopping, true);

  // Another tool_start arriving while stopping triggers restop interrupt
  await brains[0].emit('tool_start', { id: 'tool-late', tool: 'Bash', label: 'Late step' });
  assert.equal(brains[0].interruptCount, 2);

  // New submit while stopping waits up to stopSettleMs, closes hung brain, and launches fresh brain
  const nextRes = await manager.submit({ desk: 'stop_desk', task: 't-next', text: 'Create summary note' });
  assert.deepEqual(nextRes, { ok: true, task: 't-next', joined: false });
  assert.equal(brains[0].closed, true);
  assert.equal(brains.length, 2);
  assert.equal(manager.listStatuses().length, 1);

  // Closing active desk stops running task cleanly and clears status
  const closed = await manager.close('stop_desk');
  assert.equal(closed, true);
  assert.equal(brains[1].closed, true);
  const closeDone = hostEvents.filter((e) => e.event === 'work' && e.data.kind === 'done').pop();
  assert.equal(closeDone?.data.status, 'stopped');
  assert.match(String(closeDone?.data.report), /desk closed/i);
  assert.equal(manager.listStatuses().length, 0);

  await manager.closeAll();
});

test('fallback _before report, step_failed, error scrubbing, fatal error teardown, and notice origin', async () => {
  let now = 5_000;
  const hostEvents: Array<{ event: string; data: Record<string, any> }> = [];
  const brains: FakeWorkBrain[] = [];

  const manager = new MyraaWorkManager({
    nowMs: () => now,
    followupMs: 100,
    host: {
      emit(event, data) {
        hostEvents.push({ event, data });
      },
    },
    brainFactory: (_deskId, _settings, listener) => {
      const b = new FakeWorkBrain(listener);
      brains.push(b);
      return b;
    },
  });

  await manager.submit({ desk: 'err_desk', task: 't-err', text: 'Upload diagnostics' });
  await tick();

  // Text emitted before a tool call is preserved in _before when post-tool text is empty
  await brains[0].emit('text', { text: 'Initial diagnostics gathered.' });
  await brains[0].emit('tool_start', { id: 'tool-1', tool: 'Bash', label: 'Uploading' });
  await brains[0].emit('tool_end', { id: 'tool-1', ok: false, output: 'connection refused' });
  await brains[0].emit('error', {
    detail: 'Failed using key sk-secret1234567890abcdef and Bearer tok_abcdef123456',
    kind: 'auth_error',
    fatal: false,
  });
  await brains[0].emit('turn_end', { aborted: false });

  const stepFailed = hostEvents.find((e) => e.event === 'work' && e.data.kind === 'step_failed');
  assert.equal(stepFailed?.data.step, 1);
  assert.equal(stepFailed?.data.output, 'connection refused');

  const errDone = hostEvents.find((e) => e.event === 'work' && e.data.kind === 'done');
  assert.equal(errDone?.data.status, 'failed');
  assert.equal(errDone?.data.report, 'Initial diagnostics gathered.');
  assert.equal(errDone?.data.error_kind, 'auth_error');
  assert.equal(String(errDone?.data.error).includes('sk-secret'), false);
  assert.equal(String(errDone?.data.error).includes('tok_abcdef'), false);

  // Spontaneous notice run without active task + fatal error resets brain
  now += 500;
  await brains[0].emit('text', { text: 'Background job finished.' });
  await brains[0].emit('run', { tool_calls: 0 });
  await brains[0].emit('error', { detail: 'Process crashed', kind: 'fatal_exit', fatal: true });

  const noticeStart = hostEvents.filter((e) => e.event === 'work' && e.data.kind === 'started').pop();
  assert.equal(noticeStart?.data.origin, 'notice');
  const noticeRun = hostEvents.find((e) => e.event === 'run');
  assert.equal(noticeRun?.data.origin, 'notice');
  const fatalDone = hostEvents.filter((e) => e.event === 'work' && e.data.kind === 'done').pop();
  assert.equal(fatalDone?.data.status, 'failed');
  assert.equal(brains[0].closed, true);
  assert.equal(manager.status('err_desk').open, false);

  await manager.closeAll();
});

test('transportFactory, agentWorkspace, and agentThinking propagate into MyraaAgentEngine', async () => {
  let capturedCfg: { cwd?: string; thinking?: Record<string, unknown> | null; builtinTools?: string[] } | undefined;

  const client: MyraaModelClient = {
    receiveMessages() {
      return {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              return new Promise<IteratorResult<MyraaTransportMessage>>(() => {});
            },
          };
        },
      };
    },
    async query() {},
    async interrupt() {},
    async disconnect() {},
  };

  const manager = new MyraaWorkManager({
    agentWorkspace: () => '/tmp/myraa-workspace',
    transportFactory: () => ({
      async connect(cfg) {
        capturedCfg = {
          cwd: cfg.cwd,
          thinking: cfg.thinking,
          builtinTools: cfg.builtinTools,
        };
        return client;
      },
    }),
  });

  await manager.submit({
    desk: 'cfg_desk',
    text: 'List files',
    config: {
      mode: 'custom',
      brain: { provider: 'anthropic', model: 'claude-haiku-5-5', thinking: 'low' },
      keys: { anthropic: 'anth-test-key' },
    },
  });
  await tick();

  assert.equal(capturedCfg?.cwd, '/tmp/myraa-workspace');
  assert.deepEqual(capturedCfg?.thinking, { type: 'disabled' });
  assert.ok(Array.isArray(capturedCfg?.builtinTools) && capturedCfg!.builtinTools!.includes('Shell'));

  await manager.closeAll();
});

