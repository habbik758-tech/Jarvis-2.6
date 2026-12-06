import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ExpressiveSpeech,
  GeminiDirectedTtsService,
  KeySpeech,
  LiveSpeech,
  ReplyChunkAggregator,
  SpeechBudget,
  SpeechLanes,
  SpeechUnavailable,
  classifyGoogleError,
  clearSpeechBudgets,
  liveLine,
  retrySecs,
  soundTag,
  splitDirections,
  splitReply,
  startsParagraph,
  ttsRequest,
} from '../src/myraa/MyraaGeminiTts.ts';

test('soundTag, splitDirections, splitReply, and ttsRequest parse stage directions and vocal tags', () => {
  assert.equal(soundTag('laughs'), 'laugh');
  assert.equal(soundTag('Sigh'), 'sigh');
  assert.equal(soundTag('pause'), 'short pause');
  assert.equal(soundTag('soft chuckle'), 'chuckle');
  assert.equal(soundTag('out of breath'), null);

  const dir = splitDirections(
    '[soft and slow] Sir... [sigh] afsos hai. [steady] Main yahin hoon.',
    '',
    'warm'
  );
  assert.deepEqual(dir.segments, [
    ['soft and slow', 'Sir... <sigh> afsos hai.'],
    ['steady', 'Main yahin hoon.'],
  ]);
  assert.equal(dir.style, 'steady');

  // [neutral] resets back to base style, [1, 2, 3] stays spoken text, and adjacent same-style paragraphs coalesce
  const reply = splitReply(
    '[bright] Hello [neutral] doston [1, 2, 3].\n\nNaya paragraph [laugh] shuru!',
    'carry',
    'warm'
  );
  assert.deepEqual(reply.segments, [
    ['bright', 'Hello'],
    ['warm', 'doston 1, 2, 3 . Naya paragraph <laugh> shuru!'],
  ]);

  // Paragraph break resets an active non-base style back to base
  const paraReset = splitReply('[bright] Pehla.\n\nDoosra.', '', 'warm');
  assert.deepEqual(paraReset.segments, [
    ['bright', 'Pehla.'],
    ['warm', 'Doosra.'],
  ]);
  assert.equal(startsParagraph('\n\nNext para'), true);
  assert.equal(startsParagraph('Same para'), false);

  const req = ttsRequest({ model: 'gemini-3.8-flash-tts', voice: 'Aoede', text: 'Namaste', style: 'warm' });
  assert.equal(req.contents[0].parts[0].speechMetadata?.style, 'warm');
  assert.equal(liveLine('Namaste', 'warm'), 'DELIVERY: warm\nLINE: Namaste');
});

test('ReplyChunkAggregator emits first sentence immediately, skips dots inside [...], and batches followups', () => {
  let now = 1000;
  const agg = new ReplyChunkAggregator({
    minChars: 40,
    nextMinChars: 80,
    maxHoldSecs: 1.0,
    nowMs: () => now,
  });

  // Period inside [tired... then brighter] must not split sentence
  const first = agg.aggregate('[tired... then brighter] Pehla jumla ready hai. Dusra jumla');
  assert.deepEqual(first, ['[tired... then brighter] Pehla jumla ready hai.']);

  // Short second sentence held until minChars (40) or maxHoldSecs (1.0)
  const second = agg.aggregate(' chhota hai. ');
  assert.deepEqual(second, []);

  now += 1200;
  const third = agg.aggregate('Teesra jumla abhi aaya hai. Chautha');
  assert.equal(third.length, 1);
  assert.ok(third[0].includes('Dusra jumla chhota hai.'));

  const tail = agg.flush();
  assert.equal(tail, 'Chautha');
});

test('classifyGoogleError, retrySecs, SpeechBudget, and SpeechLanes route across backup keys and enforce quotas', async () => {
  clearSpeechBudgets();

  const rateErr = new Error('429 RESOURCE_EXHAUSTED: Please retry in 12.5s. limit: 10');
  const dailyErr = new Error(
    '429 RESOURCE_EXHAUSTED: generate_requests_per_model_per_day Please retry in 2h1m1.0s. limit: 100'
  );
  const authErr = new Error('403 PERMISSION_DENIED: API key not valid');

  assert.equal(classifyGoogleError(rateErr), 'rate');
  assert.equal(classifyGoogleError(dailyErr), 'daily');
  assert.equal(classifyGoogleError(authErr), 'auth');
  assert.equal(retrySecs(rateErr), 13.0);
  assert.equal(retrySecs(dailyErr), 2 * 3600 + 60 + 1.5);

  const budget = new SpeechBudget();
  budget.started.push(100, 101);
  budget.hitLimit(rateErr, 102, false);
  assert.equal(budget.limit, 10);
  assert.ok(budget.waitSecs(102) >= 12.5);

  // SpeechLanes falls back from primary key (rate limited) to backup key
  const calls: string[] = [];
  const lanes = new SpeechLanes({
    keys: [
      ['key', 'k1-test'],
      ['backup', 'k2-test'],
    ],
    models: ['gemini-3.8-flash-tts'],
    makeClient: (key) => ({
      async *generateContentStream(req) {
        calls.push(`${key}:${req.model}`);
        if (key === 'k1-test') {
          throw rateErr;
        }
        yield {
          candidates: [
            {
              content: {
                parts: [{ inlineData: { data: Buffer.from([1, 2, 3, 4]).toString('base64') } }],
              },
            },
          ],
        };
      },
    }),
  });

  const chunks: Uint8Array[] = [];
  for await (const audio of lanes.synthesize((model) => ttsRequest({ model, voice: 'Aoede', text: 'Hi' }))) {
    chunks.push(audio);
  }
  assert.deepEqual(calls, ['k1-test:gemini-3.8-flash-tts', 'k2-test:gemini-3.8-flash-tts']);
  assert.equal(chunks.length, 1);
  assert.deepEqual(Array.from(chunks[0]), [1, 2, 3, 4]);
});

test('ExpressiveSpeech switches to Standard LiveSpeech on quota limit with one-time notify and GeminiDirectedTtsService emits frames', async () => {
  clearSpeechBudgets();
  const notifications: Array<{ type: string; voice: string; why: string }> = [];
  const liveLines: string[] = [];

  const lanes = new SpeechLanes({
    keys: [['key', 'k-exp-test']],
    models: ['gemini-3.8-flash-tts'],
    makeClient: () => ({
      async *generateContentStream() {
        throw new Error('429 RESOURCE_EXHAUSTED: generate_requests_per_model_per_day limit: 100');
      },
    }),
  });

  const keySpeaker = new KeySpeech({ lanes, voice: 'Aoede' });
  const expressive = new ExpressiveSpeech({
    key: keySpeaker,
    notify: (msg) => {
      notifications.push(msg);
    },
    makeStandard: () =>
      new LiveSpeech({
        model: 'gemini-3.8-live',
        voice: 'Aoede',
        rotateAfterMs: 50,
        connect: async () => ({
          async sendLine(prompt) {
            liveLines.push(prompt);
          },
          async *receive() {
            yield { data: new Uint8Array([10, 20, 30, 40]), turnComplete: true };
          },
          close() {},
        }),
      }),
  });

  const service = new GeminiDirectedTtsService({
    speaker: expressive,
    style: 'warm',
    chunkMinChars: 120,
    chunkNextMinChars: 240,
    chunkMaxHoldSecs: 1.0,
    chunkSize: 4,
  });

  await service.onTurnContextCreated();
  const frames: Array<{ type: string; style?: string; spoken?: string; len?: number }> = [];
  for await (const f of service.pushText('[soft and slow] Hello dost.')) {
    frames.push({ type: f.type, style: f.style, spoken: f.spoken, len: f.audio?.length });
  }
  for await (const f of service.flush()) {
    frames.push({ type: f.type, style: f.style, spoken: f.spoken, len: f.audio?.length });
  }

  assert.equal(notifications.length, 1);
  assert.deepEqual(notifications[0], { type: 'stonic-voice', voice: 'standard', why: 'daily' });
  assert.deepEqual(liveLines, ['DELIVERY: soft and slow\nLINE: Hello dost.']);
  assert.deepEqual(frames, [{ type: 'audio', style: 'soft and slow', spoken: 'Hello dost.', len: 4 }]);

  await service.close();
  assert.throws(() => new SpeechLanes({ keys: [], models: ['gemini-3.8-flash-tts'] }), SpeechUnavailable);
});
