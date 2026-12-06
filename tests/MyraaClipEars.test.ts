import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ClipBuffer,
  ClipError,
  ClipSTTService,
  CloudClipTranscriber,
  DirectClipTranscriber,
  MAX_CLIP_SECS,
  SAMPLE_RATE,
  encodeClip,
  isClipSilent,
  pcmToWav,
  resamplePcm16,
  trimSilence,
  type ClipTranscriber,
  type ClipTurnListener,
} from '../src/myraa/MyraaClipEars.ts';

function makeTonePcm(seconds: number, amplitude = 2_000, rate = SAMPLE_RATE): Uint8Array {
  const count = Math.floor(seconds * rate);
  const out = new Uint8Array(count * 2);
  for (let i = 0; i < count; i += 1) {
    const val = Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / rate));
    const u = val < 0 ? val + 0x10000 : val;
    out[i * 2] = u & 0xff;
    out[i * 2 + 1] = (u >> 8) & 0xff;
  }
  return out;
}

function makeSilencePcm(seconds: number, rate = SAMPLE_RATE): Uint8Array {
  return new Uint8Array(Math.floor(seconds * rate) * 2);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

test('pcmToWav, encodeClip, trimSilence, resamplePcm16, and ClipBuffer preserve audio semantics', async () => {
  const tone = makeTonePcm(0.4, 3_000);
  const wav = pcmToWav(tone, SAMPLE_RATE);
  assert.equal(Buffer.from(wav.subarray(0, 4)).toString('ascii'), 'RIFF');
  assert.equal(Buffer.from(wav.subarray(8, 12)).toString('ascii'), 'WAVE');
  assert.equal(wav.byteLength, 44 + tone.byteLength);

  // Fallback to WAV when no Opus encoder or bad header
  const fallback = await encodeClip(tone, SAMPLE_RATE, () => new Uint8Array([1, 2, 3, 4]));
  assert.equal(fallback.mime, 'audio/wav');

  // Accepts valid OggS Opus bytes
  const oggBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02]);
  const opus = await encodeClip(tone, SAMPLE_RATE, () => oggBytes);
  assert.equal(opus.mime, 'audio/ogg');
  assert.deepEqual(opus.audio, oggBytes);

  // trimSilence removes outer silence (> 0.25s margin) while preserving inner speech + 0.5s pause
  const padded = concatBytes(
    makeSilencePcm(1.2),
    makeTonePcm(0.3, 4_000),
    makeSilencePcm(0.5),
    makeTonePcm(0.3, 4_000),
    makeSilencePcm(1.2)
  );
  const trimmed = trimSilence(padded, SAMPLE_RATE);
  assert.ok(trimmed.byteLength < padded.byteLength);
  // Speech (~1.1s) + margins (0.5s) -> around 1.6s, strictly more than inner speech (1.1s)
  const trimmedSecs = trimmed.byteLength / 2 / SAMPLE_RATE;
  assert.ok(trimmedSecs >= 1.4 && trimmedSecs <= 1.8);

  // Resample 48 kHz -> 16 kHz reduces sample count by 3x
  const hiRate = makeTonePcm(0.5, 2_500, 48_000);
  const resampled = resamplePcm16(hiRate, 48_000);
  assert.equal(resampled.byteLength, 16_000); // 0.5s * 16000 * 2 bytes

  // Silence detection & ClipBuffer max length cap
  assert.equal(isClipSilent(makeSilencePcm(0.5)), true);
  assert.equal(isClipSilent(tone), false);

  const clip = new ClipBuffer();
  clip.add(tone, SAMPLE_RATE);
  assert.equal(clip.silent(), false);
  assert.ok(Math.abs(clip.seconds - 0.4) < 0.01);
  assert.ok(MAX_CLIP_SECS === 125);
});

test('CloudClipTranscriber sends base64 payload, handles permanent denials and 404 unavailability', async () => {
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> = {};
  const cloud = new CloudClipTranscriber({
    url: 'https://cloud.stonic.test/',
    token: 'tok-123',
    fetchImpl: (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      if (url.endsWith('/health')) {
        return new Response('ok', { status: 200 });
      }
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ text: '  mujhe   kal   subah  ' }), { status: 200 });
    }) as typeof fetch,
  });

  await cloud.warm();
  const text = await cloud.transcribe(new Uint8Array([1, 2, 3]), 'audio/ogg', ['Usman', 'Myraa']);
  assert.equal(capturedUrl, 'https://cloud.stonic.test/v1/voice-beta/transcribe');
  assert.equal(capturedBody.mime, 'audio/ogg');
  assert.deepEqual(capturedBody.vocabulary, ['Usman', 'Myraa']);
  assert.equal(text, 'mujhe kal subah');

  // 402 -> permanent cloud_no_plan
  const noPlan = new CloudClipTranscriber({
    url: 'https://cloud.stonic.test',
    token: 'tok',
    fetchImpl: (async () =>
      new Response(JSON.stringify({ code: 'cloud_no_plan', message: 'Upgrade plan' }), { status: 402 })) as typeof fetch,
  });
  await assert.rejects(
    () => noPlan.transcribe(new Uint8Array([1]), 'audio/wav', []),
    (err: unknown) => err instanceof ClipError && err.code === 'cloud_no_plan' && err.permanent === true
  );

  // 404 -> non-permanent cloud_unavailable
  const missingRoute = new CloudClipTranscriber({
    url: 'https://cloud.stonic.test',
    token: 'tok',
    fetchImpl: (async () => new Response('Not found', { status: 404 })) as typeof fetch,
  });
  await assert.rejects(
    () => missingRoute.transcribe(new Uint8Array([1]), 'audio/wav', []),
    (err: unknown) => err instanceof ClipError && err.code === 'cloud_unavailable' && err.permanent === false
  );
});

test('DirectClipTranscriber configures languageCodes/customVocabulary and classifies auth errors permanently', async () => {
  let capturedReq: any = null;
  const direct = new DirectClipTranscriber({
    apiKey: 'gem-key',
    model: 'gemini-3.5-transcribe',
    languages: ['ur-PK', 'en-US'],
    client: {
      models: {
        async generateContent(req) {
          capturedReq = req;
          return { candidates: [{ content: { parts: [{ text: 'hello   duniya' }] } }] };
        },
      },
    },
  });

  const transcript = await direct.transcribe(new Uint8Array([9, 8, 7]), 'audio/wav', ['Jarvis']);
  assert.equal(transcript, 'hello duniya');
  assert.equal(capturedReq.model, 'gemini-3.5-transcribe');
  assert.deepEqual(capturedReq.config.audioTranscriptionConfig.languageCodes, ['ur-PK', 'en-US']);
  assert.deepEqual(capturedReq.config.audioTranscriptionConfig.customVocabulary, ['Jarvis']);

  const badKey = new DirectClipTranscriber({
    apiKey: 'bad',
    model: 'gemini-3.5-transcribe',
    languages: ['en-US'],
    client: {
      models: {
        async generateContent() {
          throw Object.assign(new Error('API key not valid'), { status: 401 });
        },
      },
    },
  });
  await assert.rejects(
    () => badKey.transcribe(new Uint8Array([1]), 'audio/wav', []),
    (err: unknown) => err instanceof ClipError && err.code === 'gemini_key' && err.permanent === true
  );
});

test('ClipSTTService coordinates turn listener, retries transient errors, emits stonic-unheard, and surfaces permanent errors', async () => {
  const events: string[] = [];
  const emittedTexts: string[] = [];
  const notifyPayloads: Array<Record<string, unknown>> = [];
  const errorsList: string[] = [];

  let mode: 'retry_then_succeed' | 'always_transient' | 'permanent' = 'retry_then_succeed';
  let calls = 0;

  const transcriber: ClipTranscriber = {
    async warm() {},
    async transcribe() {
      calls += 1;
      if (mode === 'retry_then_succeed') {
        if (calls === 1) throw new ClipError('network', 'blip');
        return 'ek cup chai';
      }
      if (mode === 'always_transient') {
        throw new ClipError('network', 'offline');
      }
      throw new ClipError('cloud_no_plan', 'plan expired', { permanent: true });
    },
    async close() {},
  };

  const turnListener: ClipTurnListener = {
    clipPending() {
      events.push('pending');
    },
    clipDone(heard) {
      events.push(`done:${heard}`);
    },
  };

  const stt = new ClipSTTService({
    transcriber,
    turnListener,
    graceSecs: 0.005,
    timeoutSecs: 1,
    notify: (data) => {
      notifyPayloads.push(data);
    },
    onTranscription: (frame) => {
      events.push(`tx:${frame.text}`);
      emittedTexts.push(frame.text);
    },
    onError: (msg) => {
      errorsList.push(msg);
    },
  });

  await stt.start();

  // 1. Silent clip is skipped without calling transcriber, while notifying clipDone(false)
  stt.processFrame({ type: 'proposed_user_started_speaking' });
  stt.processFrame({ type: 'input_audio_raw', audio: makeSilencePcm(0.4) });
  stt.processFrame({ type: 'proposed_user_stopped_speaking' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls, 0);
  assert.deepEqual(events, ['pending', 'done:false']);

  // 2. Spoken clip retries once on transient error and triggers clipDone(true) BEFORE transcription
  events.length = 0;
  stt.processFrame({ type: 'proposed_user_started_speaking' });
  stt.processFrame({ type: 'input_audio_raw', audio: makeTonePcm(0.5, 4_000) });
  stt.processFrame({ type: 'proposed_user_stopped_speaking' });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls, 2);
  assert.equal(stt.clipsDone, 1);
  assert.deepEqual(events, ['pending', 'done:true', 'tx:ek cup chai']);
  assert.deepEqual(emittedTexts, ['ek cup chai']);

  // 3. Two consecutive transient failures notify stonic-unheard instead of erroring
  mode = 'always_transient';
  stt.processFrame({ type: 'proposed_user_started_speaking' });
  stt.processFrame({ type: 'input_audio_raw', audio: makeTonePcm(0.5, 4_000) });
  stt.processFrame({ type: 'proposed_user_stopped_speaking' });
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(notifyPayloads, [{ type: 'stonic-unheard', code: 'network' }]);
  assert.equal(errorsList.length, 0);

  // 4. Permanent error emits stonic:<code>: <detail> without retrying
  mode = 'permanent';
  const prevCalls = calls;
  stt.processFrame({ type: 'proposed_user_started_speaking' });
  stt.processFrame({ type: 'input_audio_raw', audio: makeTonePcm(0.5, 4_000) });
  stt.processFrame({ type: 'proposed_user_stopped_speaking' });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls, prevCalls + 1);
  assert.deepEqual(errorsList, ['stonic:cloud_no_plan: plan expired']);

  await stt.stop();
});
