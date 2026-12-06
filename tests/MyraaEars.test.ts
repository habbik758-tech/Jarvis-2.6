import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SeamlessGeminiSTTService,
  isPermanentError,
  isRateLimitedError,
  parseSeconds,
  pcmRms,
  type LiveServerMessage,
  type LiveSttSession,
} from '../src/myraa/MyraaEars.ts';

class FakeLiveSession implements LiveSttSession {
  readonly sentAudio: Uint8Array[] = [];
  streamEnds = 0;
  closed = false;
  failNextSend: Error | null = null;
  private readonly _queue: LiveServerMessage[] = [];
  private _waiter: ((val: IteratorResult<LiveServerMessage>) => void) | null = null;
  private _done = false;

  pushMessage(msg: LiveServerMessage): void {
    if (this._done) return;
    if (this._waiter) {
      const resolve = this._waiter;
      this._waiter = null;
      resolve({ value: msg, done: false });
      return;
    }
    this._queue.push(msg);
  }

  finishStream(): void {
    this._done = true;
    if (this._waiter) {
      const resolve = this._waiter;
      this._waiter = null;
      resolve({ value: undefined as unknown as LiveServerMessage, done: true });
    }
  }

  async sendRealtimeInput(payload: { audio?: { data: Uint8Array; mimeType: string }; audioStreamEnd?: boolean }): Promise<void> {
    if (this.failNextSend) {
      const err = this.failNextSend;
      this.failNextSend = null;
      throw err;
    }
    if (payload.audio) {
      this.sentAudio.push(payload.audio.data);
    }
    if (payload.audioStreamEnd) {
      this.streamEnds += 1;
    }
  }

  receive(): AsyncIterable<LiveServerMessage> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          if (this._queue.length > 0) {
            return Promise.resolve({ value: this._queue.shift()!, done: false });
          }
          if (this._done) {
            return Promise.resolve({ value: undefined as unknown as LiveServerMessage, done: true });
          }
          return new Promise<IteratorResult<LiveServerMessage>>((resolve) => {
            this._waiter = resolve;
          });
        },
      }),
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.finishStream();
  }
}

function pcmBytes(seconds: number, amplitude = 0): Uint8Array {
  const count = Math.floor(seconds * 16_000);
  const out = new Uint8Array(count * 2);
  if (amplitude === 0) return out;
  for (let i = 0; i < count; i += 1) {
    const val = Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / 16_000));
    const u = val < 0 ? val + 0x10000 : val;
    out[i * 2] = u & 0xff;
    out[i * 2 + 1] = (u >> 8) & 0xff;
  }
  return out;
}

test('parseSeconds, pcmRms, isPermanentError, and isRateLimitedError handle edge cases', () => {
  assert.equal(parseSeconds('59s'), 59);
  assert.equal(parseSeconds(' 1.5 s '), 1.5);
  assert.equal(parseSeconds(42), 42);
  assert.equal(parseSeconds(null), null);
  assert.equal(pcmRms(pcmBytes(0.05, 0)), 0);
  assert.ok(pcmRms(pcmBytes(0.05, 4_000)) > 2_000);

  assert.equal(isPermanentError('401 invalid API key', false), true);
  assert.equal(isPermanentError('cloud_no_plan', true), true);
  assert.equal(isPermanentError('socket reset', false), false);
  assert.equal(isRateLimitedError('429 concurrent session limit', false), true);
});

test('SeamlessGeminiSTTService rotates cleanly at standby + quiet and replays only gated speech', async () => {
  let clock = 100.0;
  const sessions: FakeLiveSession[] = [];
  const finals: string[] = [];

  const ears = new SeamlessGeminiSTTService({
    now: () => clock,
    sampleRate: 16_000,
    gate: { enabled: true, prerollSecs: 0.4, hangoverSecs: 0.1 },
    gateAnalyzer: {
      voice: (audio) => pcmRms(audio) > 300,
    },
    connectLine: async () => {
      const s = new FakeLiveSession();
      sessions.push(s);
      return s;
    },
    onFinal: (text) => {
      finals.push(text);
    },
  });
  ears.rotateAfterSecs = 10;
  ears.quietSecs = 0.5;
  ears.prerollSecs = 0.2;
  ears.idlePingSecs = 8;
  ears.tickSecs = 100; // drive tick() manually

  try {
    await ears.connect();
    assert.equal(ears.stats.lines, 1);
    assert.equal(ears.gateActive, true);

    // Silence blocked by gate (no audio sent to Google)
    await ears.sendAudio(pcmBytes(0.1, 0));
    assert.equal(sessions[0].sentAudio.length, 0);

    // Speech opens gate -> preroll + live audio sent
    clock += 0.2;
    await ears.processFrame({ type: 'vad_user_started_speaking' });
    await ears.sendAudio(pcmBytes(0.1, 3_000));
    assert.ok(ears.gateOpen);
    assert.equal(ears.stats.gate_opens, 1);
    assert.ok(sessions[0].sentAudio.length >= 2); // preroll + speech

    // Silence closes gate and triggers audioStreamEnd
    clock += 0.2;
    await ears.processFrame({ type: 'vad_user_stopped_speaking' });
    await ears.sendAudio(pcmBytes(0.1, 0));
    assert.equal(ears.gateOpen, false);
    assert.equal(sessions[0].streamEnds, 1);

    // Advance clock past rotateAfterSecs + idlePingSecs -> standby opens on tick 1, switches on tick 2
    clock += 11.0;
    await ears.tick();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(sessions.length, 2); // standby opened!

    // Switch in quiet mode -> line 2 active, line 1 retiring
    await ears.tick();
    assert.equal(ears.stats.switches, 1);
    assert.equal(ears.activeLine?.number, 2);

    // Final transcript arrives on line 2
    sessions[1].pushMessage({
      serverContent: { inputTranscription: { text: 'naya jumla' } },
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(finals, ['naya jumla']);

    // Advance past idlePingSecs -> idle ping sent on active line
    clock += 9.0;
    const sentBeforePing = sessions[1].sentAudio.length;
    await ears.tick();
    assert.equal(sessions[1].sentAudio.length, sentBeforePing + 1);
  } finally {
    await ears.disconnect();
  }
});

test('SeamlessGeminiSTTService nudges unfinished interim, recovers on stall, and triggers break-first on rate limit', async () => {
  let clock = 10.0;
  const sessions: FakeLiveSession[] = [];
  const errorsCaught: Array<{ message: string; permanent: boolean }> = [];

  let failConcurrentOnce = false;
  let permanent401 = false;
  const ears = new SeamlessGeminiSTTService({
    now: () => clock,
    sampleRate: 16_000,
    connectLine: async () => {
      if (permanent401) {
        throw new Error('401 API key invalid');
      }
      if (failConcurrentOnce && sessions.some((s) => !s.closed)) {
        failConcurrentOnce = false;
        throw new Error('429 concurrent session limit');
      }
      const s = new FakeLiveSession();
      sessions.push(s);
      return s;
    },
    onError: (err) => {
      errorsCaught.push(err);
    },
  });
  ears.nudgeAfterSecs = 1.0;
  ears.stallAfterSecs = 2.5;
  ears.retireGraceSecs = 1.0;
  ears.recoverDelaysSecs = [0.0];
  ears.tickSecs = 100;

  try {
    await ears.connect();
    await ears.processFrame({ type: 'vad_user_started_speaking' });
    await ears.sendAudio(pcmBytes(0.2, 3_000));
    await ears.processFrame({ type: 'vad_user_stopped_speaking' });

    // Interim arrives, then user stops and line stalls
    sessions[0].pushMessage({
      serverContent: { interimInputTranscription: { text: 'adhoora' } },
    });
    await new Promise((r) => setTimeout(r, 10));

    // After 1.2s quiet -> nudge sends audioStreamEnd
    clock += 1.2;
    await ears.tick();
    assert.equal(ears.stats.nudges, 1);

    // After another 2.6s -> stall recovery replaces line 1 with line 2 and replays speech
    clock += 2.6;
    await ears.tick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ears.stats.stalls, 1);
    assert.equal(ears.stats.recoveries, 1);
    assert.equal(ears.activeLine?.number, 2);
    assert.ok(ears.stats.replayed_secs > 0);

    // go_away + 429 on standby triggers break-first swap-in-place -> line 2 retires and closes after grace, line 3 opens
    failConcurrentOnce = true;
    sessions[1].pushMessage({ goAway: { timeLeft: '3s' } });
    await new Promise((r) => setTimeout(r, 10));
    await ears.tick(); // standby fails with 429 -> _breakFirst = true, hard triggers _swapInPlace
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(ears.activeLine?.number, 3);
    assert.equal(ears.stats.recoveries, 2);

    // Advance past retireGraceSecs so retired line 2 closes cleanly
    clock += 2.0;
    await ears.tick();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(sessions[1].closed, true);

    // Mid-run permanent 401 on active line triggers onError
    permanent401 = true;
    sessions[2].failNextSend = new Error('401 API key invalid');
    await ears.sendAudio(pcmBytes(0.1, 3_000));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(errorsCaught.length, 1);
    assert.equal(errorsCaught[0].permanent, true);
  } finally {
    await ears.disconnect();
  }
});
