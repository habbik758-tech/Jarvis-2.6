import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BYPASS_SIGNATURE,
  KEEP_IMAGES,
  LITE_MIN_THINKING,
  MyraaGeminiRelay,
  OLD_IMAGE,
  RELAY_PATH,
  RelayError,
  cleanSchema,
  estimateTokens,
  geminiName,
  parseGoogleError,
  relayError,
  resolveGeminiUrl,
  thinkingLevel,
} from '../src/myraa/MyraaGeminiRelay.ts';

function sseResponse(events: unknown[], status = 200): Response {
  const payload = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(payload, {
    status,
    headers: { 'content-type': 'text/event-stream' },
  });
}

test('ticketFor, routeFor, baseUrl, and thinkingLevel enforce key isolation and Flash-Lite floor', () => {
  const relay = new MyraaGeminiRelay();
  assert.throws(() => relay.baseUrl(), /port/i);
  assert.throws(() => relay.ticketFor('', 'gemini-3-flash'), /empty/i);

  relay.setPort(3000);
  assert.equal(relay.baseUrl(), `http://127.0.0.1:3000${RELAY_PATH}`);

  const t1 = relay.ticketFor('secret-gem-key', 'gemini-3.5-flash-lite', 'low');
  const t2 = relay.ticketFor('secret-gem-key', 'gemini-3.5-flash-lite', 'low');
  assert.equal(t1, t2);
  assert.ok(t1.startsWith('stonic-relay-'));
  assert.equal(t1.includes('secret-gem-key'), false);

  const viaBearer = relay.routeFor({ authorization: `Bearer ${t1}` });
  assert.equal(viaBearer?.key, 'secret-gem-key');
  assert.equal(thinkingLevel(viaBearer!), LITE_MIN_THINKING);

  const viaHeader = relay.routeFor({ 'X-API-Key': t1 });
  assert.equal(viaHeader?.model, 'gemini-3.5-flash-lite');

  assert.equal(relay.routeFor({ authorization: 'Bearer wrong-token' }), null);

  relay.forgetAll();
  assert.equal(relay.routeFor({ authorization: `Bearer ${t1}` }), null);
});

test('geminiName, cleanSchema, and estimateTokens follow Gemini API constraints', () => {
  assert.equal(geminiName('PowerShell'), 'PowerShell');
  assert.equal(geminiName('mcp__computer__left_click'), 'mcp__computer__left_click');

  const odd = geminiName('bad.tool:name/with$chars');
  assert.match(odd, /^[A-Za-z][A-Za-z0-9_]{0,63}$/);
  assert.equal(odd, geminiName('bad.tool:name/with$chars'));

  const cleaned = cleanSchema({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    default: {},
    properties: {
      count: { type: 'integer', exclusiveMinimum: 0, exclusiveMaximum: 10, examples: [3] },
      kind: { const: 'tap' },
    },
    required: ['count'],
  }) as Record<string, any>;

  assert.equal('$schema' in cleaned, false);
  assert.equal('default' in cleaned, false);
  assert.equal(cleaned.properties.count.minimum, 0);
  assert.equal(cleaned.properties.count.maximum, 10);
  assert.equal('examples' in cleaned.properties.count, false);
  assert.deepEqual(cleaned.properties.kind, { enum: ['tap'] });

  const hugeBase64 = 'A'.repeat(4000);
  const tokens = estimateTokens({
    system: 'Be helpful.',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Look at this' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: hugeBase64 } },
        ],
      },
    ],
  });
  // Huge base64 string must not be billed as 1000 text tokens — counted once via 1100 image budget
  assert.ok(tokens >= 1100 && tokens < 1300);
});

test('buildRequest prunes old images, preserves thought signatures, folds reminders, and filters server tools', () => {
  const relay = new MyraaGeminiRelay();
  relay.rememberCall('toolu_known', 'gem_call_42', 'sig_abc123');
  const route = { key: 'k', model: 'gemini-3-pro', thinking: 'high' as const };

  const messages = [
    {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'img1' } },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'img2' } },
      ],
    },
    {
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 'toolu_known', name: 'Read', input: { path: 'a.txt' } },
        { type: 'tool_use', id: 'toolu_unknown', name: 'Write', input: { path: 'b.txt' } },
      ],
    },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_known',
          content: [
            { type: 'text', text: 'line 1' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'img3' } },
            { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'img4' } },
          ],
        },
        {
          type: 'tool_result',
          tool_use_id: 'toolu_unknown',
          is_error: true,
          content: 'Permission denied',
        },
        { type: 'text', text: 'Reminder: keep replies brief.' },
      ],
    },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'Partial model prefill' }],
    },
  ];

  const payload = relay.buildRequest(
    {
      system: [
        { type: 'text', text: 'You are Claude Code, Anthropic official CLI.' },
        { type: 'text', text: 'You are Myraa, voice-first assistant.' },
      ],
      messages,
      tools: [
        { name: 'Read', description: 'Read file', input_schema: { type: 'object' } },
        { name: 'web_search', type: 'web_search_20250305' },
      ],
      max_tokens: 120_000,
      stop_sequences: ['STOP'],
    },
    route
  ) as Record<string, any>;

  assert.deepEqual(payload.systemInstruction, { parts: [{ text: 'You are Myraa, voice-first assistant.' }] });
  assert.equal(payload.tools[0].functionDeclarations.length, 1);
  assert.equal(payload.tools[0].functionDeclarations[0].name, 'Read');
  assert.equal(payload.generationConfig.maxOutputTokens, 65_536);
  assert.equal('temperature' in payload.generationConfig, false);

  const contents = payload.contents as Array<Record<string, any>>;
  // Total 4 images, keep 3 -> first image replaced with OLD_IMAGE
  assert.equal(contents[0].parts[0].text, OLD_IMAGE);
  assert.equal(contents[0].parts[1].inlineData.displayName, 'image-2.jpg');

  // Known call keeps Gemini callId + signature; first unknown call gets BYPASS_SIGNATURE if it were first
  assert.equal(contents[1].parts[0].functionCall.id, 'gem_call_42');
  assert.equal(contents[1].parts[0].thoughtSignature, 'sig_abc123');
  assert.equal(contents[1].parts[1].functionCall.id, 'toolu_unknown');

  // Tool results match original tool names and keep multimodal parts; reminder folded into last error response
  const fn0 = contents[2].parts[0].functionResponse;
  assert.equal(fn0.name, 'Read');
  assert.equal(fn0.response.image_1.$ref, 'image-3.png');
  assert.equal(fn0.parts.length, 2);

  const fn1 = contents[2].parts[1].functionResponse;
  assert.equal(fn1.name, 'Write');
  assert.ok(fn1.response.error.includes('Permission denied'));
  assert.ok(fn1.response.error.includes('Reminder: keep replies brief.'));

  // Trailing model turn gets Continue. user suffix so Gemini never rejects prefill
  assert.equal(contents[contents.length - 1].role, 'user');
  assert.equal(contents[contents.length - 1].parts[0].text, 'Continue.');

  // Unknown first call receives BYPASS_SIGNATURE
  const freshContents = relay.buildContents([
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'brand_new', name: 'Read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'brand_new', content: 'ok' }] },
  ]);
  assert.equal((freshContents[1].parts as any)[0].thoughtSignature, BYPASS_SIGNATURE);
});

test('parseGoogleError, relayError, and resolveGeminiUrl classify errors and enforce localhost override safety', () => {
  const dailyErr = parseGoogleError(
    429,
    JSON.stringify({
      error: {
        status: 'RESOURCE_EXHAUSTED',
        message: 'Quota exceeded',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
          },
        ],
      },
    })
  );
  assert.equal(dailyErr.daily, true);
  assert.equal(dailyErr.freeTier, true);
  const dailyMapped = relayError(dailyErr, 'gemini-3.5-flash-lite');
  assert.equal(dailyMapped.status, 400);
  assert.ok(dailyMapped.message.includes('free daily limit'));

  const rpmErr = parseGoogleError(
    429,
    JSON.stringify({
      error: {
        status: 'RESOURCE_EXHAUSTED',
        message: 'Too many requests per minute',
        details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '12.5s' }],
      },
    })
  );
  assert.equal(rpmErr.daily, false);
  const rpmMapped = relayError(rpmErr, 'gemini-3-flash');
  assert.equal(rpmMapped.status, 429);
  assert.equal(rpmMapped.retryAfter, 12.5);

  const keyErr = parseGoogleError(
    400,
    JSON.stringify({
      error: {
        status: 'INVALID_ARGUMENT',
        message: 'API key not valid.',
        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }],
      },
    })
  );
  assert.equal(relayError(keyErr, 'gemini-3-flash').status, 400);

  assert.equal(resolveGeminiUrl('https://evil.example.com'), 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(resolveGeminiUrl('http://127.0.0.1:9999/'), 'http://127.0.0.1:9999');
});

test('handleMessages retries rate-limit / malformed call without duplicating text, remembers signatures, and streams Anthropic SSE', async () => {
  const relay = new MyraaGeminiRelay();
  const route = { key: 'gem-key', model: 'gemini-3-flash', thinking: 'low' as const };
  const sleeps: number[] = [];
  let attempt = 0;

  const mockFetch = (async () => {
    attempt += 1;
    if (attempt === 1) {
      return new Response(
        JSON.stringify({
          error: {
            status: 'RESOURCE_EXHAUSTED',
            message: 'Rate limited',
            details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '2s' }],
          },
        }),
        { status: 429 }
      );
    }
    if (attempt === 2) {
      return sseResponse([
        {
          candidates: [
            {
              content: { parts: [{ text: 'Thinking…' }, { text: 'Let me check. ' }] },
              finishReason: 'MALFORMED_FUNCTION_CALL',
            },
          ],
        },
      ]);
    }
    return sseResponse([
      {
        candidates: [
          {
            content: {
              parts: [
                { text: 'Let me check. ' }, // Should NOT duplicate text already sent in attempt 2!
                {
                  functionCall: { id: 'gcall_1', name: 'Read', args: { path: 'notes.txt' } },
                  thoughtSignature: 'sig_xyz',
                },
              ],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 12, thoughtsTokenCount: 8 },
      },
    ]);
  }) as unknown as typeof fetch;

  const res = await relay.handleMessages(
    route,
    {
      stream: true,
      messages: [{ role: 'user', content: 'Read notes.txt' }],
      tools: [{ name: 'Read', input_schema: { type: 'object' } }],
    },
    {
      fetchFn: mockFetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    }
  );

  assert.deepEqual(sleeps, [2000]);
  assert.equal(res.kind, 'stream');
  if (res.kind !== 'stream') return;

  let sseOut = '';
  for await (const chunk of res.stream) {
    sseOut += chunk;
  }

  assert.ok(sseOut.includes('event: message_start'));
  assert.ok(sseOut.includes('Thinking…Let me check. ') || sseOut.includes('Let me check. '));
  // Ensure 'Let me check. ' appears once in delta events (not duplicated on retry)
  const deltaCount = sseOut.split('"Let me check. "').length - 1;
  assert.equal(deltaCount, 1);

  assert.ok(sseOut.includes('"type":"tool_use"'));
  assert.ok(sseOut.includes('"stop_reason":"tool_use"'));
  assert.ok(sseOut.includes('"output_tokens":20'));

  // Extract generated toolu_* id and verify thought signature + Gemini call id were remembered
  const match = /"id":"(toolu[0-9a-f]+)"/.exec(sseOut);
  assert.ok(match);
  assert.equal(relay.callIdFor(match![1]), 'gcall_1');
  assert.equal(relay.signatureFor(match![1]), 'sig_xyz');

  // Also test early RelayError before opening stream
  const errFetch = (async () =>
    new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 400 })) as unknown as typeof fetch;
  const errRes = await relay.handleMessages(
    route,
    { messages: [{ role: 'user', content: 'hi' }] },
    { fetchFn: errFetch }
  );
  assert.equal(errRes.kind, 'error');
  if (errRes.kind === 'error') {
    assert.ok(errRes.error instanceof RelayError);
    assert.equal(errRes.error.status, 400);
  }
});
