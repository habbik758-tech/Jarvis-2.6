import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CloudSpeech,
  LISTEN_PATH,
  SPEECH_PATH,
  allowPlainGateway,
  describeDenial,
  listenHttpOptions,
  listenWebsocketUrl,
} from '../src/myraa/MyraaCloud.ts';
import { SpeechUnavailable } from '../src/myraa/MyraaGeminiTts.ts';

test('describeDenial maps gateway HTTP status codes and error bodies to SpeechUnavailable codes', () => {
  const s401 = describeDenial(401, JSON.stringify({ error: { message: 'Token invalid' } }));
  assert.ok(s401 instanceof SpeechUnavailable);
  assert.equal(s401.code, 'cloud_signin');
  assert.equal(s401.message, 'Token invalid');

  const s402 = describeDenial(402, Buffer.from(JSON.stringify({ error: { message: 'Subscribe first' } })));
  assert.equal(s402.code, 'cloud_no_plan');
  assert.equal(s402.message, 'Subscribe first');

  const s429Busy = describeDenial(429, JSON.stringify({ error: { message: 'too_many_requests' } }));
  assert.equal(s429Busy.code, 'cloud_unavailable');
  assert.equal(s429Busy.message, 'Too many requests at once.');

  const s429Queue = describeDenial(429, JSON.stringify({ error: { message: 'queue_timeout' } }));
  assert.equal(s429Queue.code, 'cloud_unavailable');

  const s429Quota = describeDenial(
    429,
    JSON.stringify({ error: { message: 'Daily quota hit', resets_at: '2026-12-06T00:00:00Z' } })
  );
  assert.equal(s429Quota.code, 'cloud_limit');
  assert.equal(s429Quota.message, 'resets_at=2026-12-06T00:00:00Z');

  const s422 = describeDenial(422, new Uint8Array());
  assert.equal(s422.code, 'cloud_voice_rejected');

  const s503 = describeDenial(503, 'not-json');
  assert.equal(s503.code, 'cloud_unavailable');
  assert.equal(s503.message, 'Stonic Cloud returned 503.');
});

test('CloudSpeech streams audio chunks, warms via /health, and throws SpeechUnavailable on empty/error responses', async () => {
  const requests: Array<{ url: string; method?: string; body?: string; auth?: string }> = [];
  const speech = new CloudSpeech({
    url: 'https://cloud.stonic.test/',
    token: 'dev-tok',
    voice: 'Puck',
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      requests.push({
        url,
        method: init?.method,
        body: typeof init?.body === 'string' ? init.body : undefined,
        auth: headers?.Authorization,
      });
      if (url.endsWith('/health')) {
        return new Response('ok', { status: 200 });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.enqueue(new Uint8Array([4, 5]));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    }) as typeof fetch,
  });

  await speech.check();
  await speech.newReply();
  const chunks: Uint8Array[] = [];
  for await (const chunk of speech.speak('Salam', 'warm')) {
    chunks.push(chunk);
  }
  assert.equal(requests[0].url, 'https://cloud.stonic.test/health');
  assert.equal(requests[1].url, `https://cloud.stonic.test${SPEECH_PATH}`);
  assert.equal(requests[1].auth, 'Bearer dev-tok');
  assert.deepEqual(JSON.parse(requests[1].body || '{}'), {
    text: 'Salam',
    voice: 'Puck',
    style: 'warm',
  });
  assert.deepEqual(
    chunks.map((c) => Array.from(c)),
    [[1, 2, 3], [4, 5]]
  );
  await speech.close();

  // Empty stream throws cloud_voice_failed
  const emptySpeech = new CloudSpeech({
    url: 'https://cloud.stonic.test',
    token: 'tok',
    voice: 'Kore',
    fetchImpl: (async () => new Response(new Uint8Array(0), { status: 200 })) as typeof fetch,
  });
  await assert.rejects(async () => {
    for await (const _chunk of emptySpeech.speak('Hi', '')) {
      // no-op
    }
  }, (err: unknown) => err instanceof SpeechUnavailable && err.code === 'cloud_voice_failed');

  // 402 denial propagates cloud_no_plan
  const noPlanSpeech = new CloudSpeech({
    url: 'https://cloud.stonic.test',
    token: 'tok',
    voice: 'Kore',
    fetchImpl: (async () =>
      new Response(JSON.stringify({ error: { message: 'Plan required' } }), { status: 402 })) as typeof fetch,
  });
  await assert.rejects(async () => {
    for await (const _chunk of noPlanSpeech.speak('Hi', '')) {
      // no-op
    }
  }, (err: unknown) => err instanceof SpeechUnavailable && err.code === 'cloud_no_plan');
});

test('listenHttpOptions, listenWebsocketUrl, and allowPlainGateway configure HTTPS and dev HTTP gateways cleanly', () => {
  assert.deepEqual(listenHttpOptions('https://cloud.stonic.ai/'), {
    baseUrl: `https://cloud.stonic.ai${LISTEN_PATH}`,
  });
  assert.equal(listenWebsocketUrl('https://cloud.stonic.ai'), `wss://cloud.stonic.ai${LISTEN_PATH}`);
  assert.equal(listenWebsocketUrl('http://127.0.0.1:8787/'), `ws://127.0.0.1:8787${LISTEN_PATH}`);

  const prodStt = { _client: { _api_client: { _websocket_ssl_ctx: 'tls' as unknown } } };
  allowPlainGateway(prodStt, 'https://cloud.stonic.ai');
  assert.equal(prodStt._client._api_client._websocket_ssl_ctx, 'tls');

  const devStt: {
    _client: { _api_client: { _websocket_base_url?: () => string; _websocket_ssl_ctx?: unknown } };
  } = { _client: { _api_client: {} } };
  allowPlainGateway(devStt, 'http://localhost:8787');
  assert.equal(devStt._client._api_client._websocket_base_url?.(), `ws://localhost:8787${LISTEN_PATH}`);
  assert.deepEqual(devStt._client._api_client._websocket_ssl_ctx, {});
});
