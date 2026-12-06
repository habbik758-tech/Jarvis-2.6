import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIO_IN_SAMPLE_RATE,
  MAX_BUFFERED_AUDIO_BYTES,
  MyraaVoiceSessionManager,
  SCHEDULE_TOOLS,
  bufferedAudioFrames,
  buildAgentConfig,
  buildClipSttConfig,
  buildLlmPlan,
  buildScreenTools,
  buildSpeakerConfig,
  buildSttConfig,
  buildUserTurnConfig,
  type MyraaPipelineWorker,
  type MyraaVoiceConnection,
} from '../src/myraa/MyraaVoicePipeline.ts';
import { MyraaConfigStore } from '../src/myraa/MyraaConfig.ts';
import type {
  MyraaModelClient,
  MyraaModelTransport,
  MyraaTransportMessage,
} from '../src/myraa/MyraaAgentEngine.ts';
import { DEFAULT_EMPTY_TURN_CUE } from '../src/myraa/MyraaAgentService.ts';

function customAgentPayload(overrides: Record<string, unknown> = {}) {
  return {
    mode: 'custom',
    voice: 'live',
    brain: { provider: 'anthropic', model: 'claude-sonnet-5-5', thinking: 'medium' },
    character: { id: 'myraa', name: 'Myraa', gender: 'female', prompt: 'Helpful.' },
    keys: { anthropic: 'sk-ant-1', gemini: 'gem-1', openrouter: '' },
    screen: { aim: 'claude' },
    ...overrides,
  };
}

test('pipeline builders construct STT, ClipSTT, Speaker, Turn, Screen, and LLM plans per settings', () => {
  const store = new MyraaConfigStore({ screenSupported: true });

  // 1. Agent + SmartTurn + Live + Screen
  const s1 = store.setAppConfig(customAgentPayload());
  const stt1 = buildSttConfig(s1);
  assert.equal(stt1.mode, 'live');
  assert.equal(stt1.cloud, false);
  assert.equal(stt1.gate?.enabled, true);
  assert.ok(stt1.adaptationPhrases.includes('Myraa'));

  const spk1 = buildSpeakerConfig(s1);
  assert.equal(spk1.engine, 'live');
  assert.equal(spk1.voice, 'Aoede');

  const turn1 = buildUserTurnConfig(s1);
  assert.equal(turn1.mode, 'smart_turn');
  assert.equal(turn1.stopStrategy, 'StonicTurnStopStrategy');
  assert.equal(turn1.emptyTurn.interruptedPrompt, DEFAULT_EMPTY_TURN_CUE);

  const screen1 = buildScreenTools(s1);
  assert.ok(screen1 !== null);
  assert.equal(screen1!.aim, 'claude');

  const llm1 = buildLlmPlan(s1, { resume: false });
  assert.equal(llm1.kind, 'agent');
  if (llm1.kind === 'agent') {
    for (const schedTool of SCHEDULE_TOOLS) {
      assert.ok(llm1.agentConfig.builtinTools?.includes(schedTool));
    }
  }

  // 2. Agent + PTT + ClipEars + UI-TARS (builds ScreenTools even when openrouter key missing!)
  const s2 = store.setAppConfig(
    customAgentPayload({
      listen: 'ptt',
      clip: true,
      screen: { aim: 'uitars' },
      voice: 'tts',
    })
  );
  assert.equal(s2.clipEars, true);
  const clip = buildClipSttConfig(s2);
  assert.equal(clip.mode, 'clip');
  const turn2 = buildUserTurnConfig(s2);
  assert.equal(turn2.mode, 'ptt');
  assert.equal(turn2.stopStrategy, 'PushToTalkStopStrategy');
  const spk2 = buildSpeakerConfig(s2);
  assert.equal(spk2.engine, 'expressive');
  const screen2 = buildScreenTools(s2);
  assert.equal(screen2?.aim, 'uitars');

  // 3. Non-agent Groq conversational plan
  const s3 = store.setAppConfig(
    customAgentPayload({
      brain: { provider: 'groq', model: 'gpt-oss-120b', thinking: 'high' },
      keys: { gemini: 'gem-1', groq: 'gsk-1' },
      screen: { aim: 'off' },
    })
  );
  assert.equal(s3.usesAgent, false);
  assert.equal(buildScreenTools(s3), null);
  const llm3 = buildLlmPlan(s3);
  assert.equal(llm3.kind, 'conversational');
  if (llm3.kind === 'conversational') {
    assert.equal(llm3.provider, 'groq');
    assert.equal(llm3.reasoningEffort, 'high');
    assert.equal(buildUserTurnConfig(s3).emptyTurn.interruptedPrompt, null);
  }

  // 4. Resume flips history out of initial systemPrompt and preserves freshSystemPrompt
  const s4 = store.setAppConfig(
    customAgentPayload({
      agent: {
        session: '550e8400-e29b-41d4-a716-446655440000',
        history: [{ role: 'user', text: 'Earlier message' }],
      },
    })
  );
  const resumedCfg = buildAgentConfig(s4, { resume: true });
  assert.equal(resumedCfg.resume, true);
  assert.equal(resumedCfg.systemPrompt.includes('Earlier message'), false);
  assert.ok(resumedCfg.freshSystemPrompt?.includes('Earlier message'));
});

test('bufferedAudioFrames splits PCM16 into 20ms even chunks and caps at 20s', () => {
  assert.deepEqual(bufferedAudioFrames(new Uint8Array(0), AUDIO_IN_SAMPLE_RATE), []);
  assert.deepEqual(bufferedAudioFrames(new Uint8Array(640), 0), []);

  // 16kHz * 20ms * 2 bytes = 640 bytes/chunk; 1301 bytes -> [640, 640, 20] (drops trailing odd byte)
  const pcm = new Uint8Array(1301);
  const frames = bufferedAudioFrames(pcm, 16_000);
  assert.equal(frames.length, 3);
  assert.equal(frames[0].audio.length, 640);
  assert.equal(frames[1].audio.length, 640);
  assert.equal(frames[2].audio.length, 20);

  // Over MAX_BUFFERED_AUDIO_BYTES is clamped cleanly
  const oversized = new Uint8Array(MAX_BUFFERED_AUDIO_BYTES + 2000);
  const capped = bufferedAudioFrames(oversized, AUDIO_IN_SAMPLE_RATE);
  const totalBytes = capped.reduce((s, f) => s + f.audio.length, 0);
  assert.equal(totalBytes, MAX_BUFFERED_AUDIO_BYTES);
});

test('MyraaVoiceSessionManager handles missing config/keys, session lifecycle, tool routing, idle guards, and connect-race recovery', async () => {
  const store = new MyraaConfigStore({ screenSupported: false });
  const mgr = new MyraaVoiceSessionManager({
    configStore: store,
    connectGraceMs: 20,
    connectWatchMs: 200,
    connectPollMs: 5,
  });

  let disconnected = 0;
  const conn: MyraaVoiceConnection = {
    isConnected: () => false,
    connect: () => {},
    disconnect: () => {
      disconnected += 1;
    },
  };

  // 1. Fails cleanly when no config has been set
  const noCfg = await mgr.runSession(conn, async () => {});
  assert.equal(noCfg.started, false);
  assert.equal(noCfg.reason, 'no_config');
  assert.equal(disconnected, 1);

  // 2. Fails cleanly when keys are missing
  mgr.configReceived();
  store.setAppConfig(customAgentPayload({ keys: {} }));
  const noKeys = await mgr.runSession(conn, async () => {});
  assert.equal(noKeys.started, false);
  assert.ok(noKeys.reason?.startsWith('missing_keys:'));

  // 3. Full active session with transport, bridge, PTT, latency, and idle guard
  const clientMessages: Array<{ prompt: string }> = [];
  const transport: MyraaModelTransport = {
    async connect(): Promise<MyraaModelClient> {
      const queue: MyraaTransportMessage[] = [];
      let waiter: ((value: IteratorResult<MyraaTransportMessage>) => void) | null = null;
      let closed = false;

      const push = (msg: MyraaTransportMessage) => {
        if (closed) return;
        if (waiter) {
          const resolve = waiter;
          waiter = null;
          resolve({ value: msg, done: false });
        } else {
          queue.push(msg);
        }
      };

      return {
        receiveMessages() {
          return {
            [Symbol.asyncIterator]() {
              return {
                next(): Promise<IteratorResult<MyraaTransportMessage>> {
                  if (queue.length > 0) {
                    return Promise.resolve({ value: queue.shift()!, done: false });
                  }
                  if (closed) {
                    return Promise.resolve({ value: undefined as any, done: true });
                  }
                  return new Promise((resolve) => {
                    waiter = resolve;
                  });
                },
              };
            },
          };
        },
        async query(prompt) {
          clientMessages.push({ prompt });
          push({ kind: 'assistant', content: [{ type: 'text', text: 'Hello Aarav!' }] });
          push({ kind: 'result', subtype: 'success', total_cost_usd: 0.001 });
        },
        async interrupt() {},
        async disconnect() {
          closed = true;
          if (waiter) {
            const resolve = waiter;
            waiter = null;
            resolve({ value: undefined as any, done: true });
          }
        },
      };
    },
  };

  const sinkFrames: Array<Record<string, unknown>> = [];
  const activeMgr = new MyraaVoiceSessionManager({
    configStore: store,
    transport,
    connectGraceMs: 15,
    connectWatchMs: 200,
    connectPollMs: 5,
    channelSinkFactory: () => (data) => {
      sinkFrames.push(data);
    },
  });

  store.setAppConfig(
    customAgentPayload({
      listen: 'ptt',
      clip: true,
      agent: {
        greet: true,
        tools: [{ name: 'recall', description: 'Check memory', parameters: { type: 'OBJECT' } }],
      },
    })
  );

  let reconnectCalls = 0;
  let connectedFlag = true;
  const raceConn: MyraaVoiceConnection = {
    isConnected: () => connectedFlag,
    connect: () => {
      reconnectCalls += 1;
    },
    disconnect: () => {
      connectedFlag = false;
    },
  };

  let capturedWorker: MyraaPipelineWorker | null = null;
  const result = await activeMgr.runSession(raceConn, async (runtime, hooks) => {
    capturedWorker = runtime.worker;
    assert.equal(runtime.worker.idleTimeoutSecs, null); // clipEars disables silence timeout

    // Wait briefly so connect-race watcher triggers connect() once before onClientConnected
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(reconnectCalls, 1);

    await hooks.onClientConnected();
    assert.ok(clientMessages.length >= 1); // greeting cue triggered brain query

    // Tool result resolves across active session bridge
    const callPromise = runtime.bridge!.call('recall', { q: 'name' });
    await Promise.resolve();
    const pendingCallMsg = sinkFrames.find((f) => f.type === 'myraa-tool-call') as { id: string } | undefined;
    assert.ok(pendingCallMsg);
    assert.equal(activeMgr.resolveTool(pendingCallMsg!.id, { ok: true, text: 'Aarav' }), true);
    const toolRes = await callPromise;
    assert.equal(toolRes.ok, true);
    assert.equal(toolRes.text, 'Aarav');

    // Public status snapshot reflects active session & latency
    await hooks.onLatencyMeasured(0.42);
    const active = activeMgr.activeSessions();
    assert.equal(active.length, 1);
    const snap = active[0].publicSnapshot();
    assert.equal(snap.turns, 1);
    assert.equal(snap.last_latency_ms, 420);

    // Push-to-talk start + end turn framing
    const pttOk = await activeMgr.manualTurn('start', new Uint8Array(640), 16_000);
    assert.equal(pttOk, true);
    assert.equal(await activeMgr.manualTurn('end'), true);

    // Idle timeout emits stonic-idle when no jobs/reminders active
    await hooks.onIdleTimeout();
    assert.ok(sinkFrames.some((f) => f.type === 'stonic-idle'));
  });

  assert.equal(result.started, true);
  assert.ok(capturedWorker !== null);
  assert.equal(activeMgr.activeSessions().length, 0);
});
