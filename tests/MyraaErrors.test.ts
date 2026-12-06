import assert from 'node:assert/strict';
import test from 'node:test';
import { MyraaConfigStore } from '../src/myraa/MyraaConfig.ts';
import {
  CATEGORY_OF_CODE,
  ErrorCategory,
  codeFor,
  describe,
  isPermanent,
  isRateLimited,
  scrub,
} from '../src/myraa/MyraaErrors.ts';

function customSettings(overrides: Record<string, unknown> = {}) {
  const store = new MyraaConfigStore({ screenSupported: false });
  return store.setAppConfig({
    mode: 'custom',
    voice: 'tts',
    brain: { provider: 'anthropic', model: 'claude-sonnet-5-5', thinking: 'low' },
    character: { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'Helpful.' },
    keys: {
      gemini: 'AIzaGeminiPrimary123456',
      gemini_backup: 'AIzaGeminiBackup987654',
      anthropic: 'sk-ant-secret-key-001',
      groq: 'gsk-secret-groq-key-002',
      openrouter: 'sk-or-secret-key-003',
    },
    ...overrides,
  });
}

function cloudSettings() {
  const store = new MyraaConfigStore({ screenSupported: false });
  return store.setAppConfig({
    mode: 'cloud',
    voice: 'live',
    cloud: {
      url: 'https://cloud.stonic.test',
      token: 'stonic-tok-secret-999',
      brain_model: 'gpt-5-mini',
      brain_provider: 'openai',
    },
    character: { id: 'soul', name: 'Aria', gender: 'female', prompt: 'Warm.' },
  });
}

test('classify direct provider errors, permanent flags, fatal flags, and ErrorCategory fallbacks', () => {
  const settings = customSettings();

  // Gemini ears auth failure -> permanent & fatal
  const earsAuth = describe(
    { part: 'ears', error: 'API key not valid: AIzaGeminiPrimary123456', category: ErrorCategory.CONNECTIVITY },
    settings
  );
  assert.equal(earsAuth.type, 'stonic-error');
  assert.equal(earsAuth.code, 'gemini_key_invalid');
  assert.equal(earsAuth.part, 'ears');
  assert.equal(earsAuth.provider, 'gemini');
  assert.equal(earsAuth.permanent, true);
  assert.equal(earsAuth.fatal, true);
  assert.equal(earsAuth.detail.includes('AIzaGeminiPrimary123456'), false);
  assert.ok(earsAuth.detail.includes('<key>'));

  // Anthropic brain credit balance -> permanent, NOT fatal
  const brainCredit = describe(
    { part: 'brain', error: 'Your credit balance is too low to access the Anthropic API.' },
    settings
  );
  assert.equal(brainCredit.code, 'anthropic_no_credit');
  assert.equal(brainCredit.provider, 'anthropic');
  assert.equal(brainCredit.permanent, true);
  assert.equal(brainCredit.fatal, false);

  // Anthropic missing model -> permanent
  const brainModel = describe(
    { processor: { constructor: { name: 'AnthropicLLMService' } }, error: 'not_found_error: model_not_found' },
    settings
  );
  assert.equal(brainModel.part, 'brain');
  assert.equal(brainModel.code, 'anthropic_model_not_found');
  assert.equal(brainModel.permanent, true);

  // Groq rate limit via codeFor & ErrorCategory fallback
  const groqSettings = customSettings({
    brain: { provider: 'groq', model: 'gpt-oss-120b', thinking: 'low' },
  });
  const groqRate = describe(
    { part: 'brain', error: 'Too many requests with key gsk-secret-groq-key-002' },
    groqSettings
  );
  assert.equal(groqRate.code, 'groq_rate_limit');
  assert.equal(groqRate.permanent, false);
  assert.equal(groqRate.detail.includes('gsk-secret-groq-key-002'), false);

  // Network error collapses to bare 'network' across providers
  const netErr = describe(
    { part: 'voice', error: 'getaddrinfo ENOTFOUND generativelanguage.googleapis.com' },
    settings
  );
  assert.equal(netErr.code, 'network');
  assert.equal(netErr.part, 'voice');
  assert.equal(netErr.provider, 'gemini');
  assert.equal(netErr.permanent, false);
  assert.equal(netErr.fatal, false);

  // Category fallback when text has no hints
  const catFallback = describe(
    { part: 'voice', error: 'opaque failure', category: ErrorCategory.SERVER },
    settings
  );
  assert.equal(catFallback.code, 'gemini_overloaded');
  assert.equal(catFallback.permanent, false);

  // Direct helpers
  assert.equal(codeFor('connection error timed out', 'gemini', { cloud: false }), 'network');
  assert.equal(codeFor('RESOURCE_EXHAUSTED GenerateRequestsPerDay', 'gemini', { cloud: false }), 'gemini_daily_quota');
  assert.equal(isPermanent('daily limit exceeded', { cloud: false }), true);
  assert.equal(isRateLimited('rate_limit exceeded', { cloud: false }), true);
  assert.equal(CATEGORY_OF_CODE.key_invalid, ErrorCategory.AUTHENTICATION);
});

test('Stonic Cloud gateway errors take priority over generic limit/quota words and ignore cloud hints off-cloud', () => {
  const cloud = cloudSettings();
  const custom = customSettings();

  // "usage limit reached, quota resets at ..." maps to cloud_limit (not rate_limit)
  const limitErr = describe(
    { part: 'ears', error: 'usage limit reached, quota resets at 2026-12-06 with token stonic-tok-secret-999' },
    cloud
  );
  assert.equal(limitErr.code, 'cloud_limit');
  assert.equal(limitErr.provider, 'cloud');
  assert.equal(limitErr.permanent, true);
  assert.equal(limitErr.fatal, true);
  assert.equal(limitErr.detail.includes('stonic-tok-secret-999'), false);
  assert.ok(limitErr.detail.includes('<key>'));

  // Gateway account / billing / upstream errors
  assert.equal(codeFor('invalid_token', 'cloud', { cloud: true }), 'cloud_signin');
  assert.equal(codeFor('insufficient_balance', 'cloud', { cloud: true }), 'cloud_no_plan');
  assert.equal(codeFor('prepayment credits exhausted', 'cloud', { cloud: true }), 'cloud_unavailable');
  assert.equal(isPermanent('insufficient_balance', { cloud: true }), true);
  assert.equal(isPermanent('prepayment credits exhausted', { cloud: true }), false);

  // Off-cloud: cloud-only hints are skipped -> "usage limit reached" falls back to generic/failed rather than "limit"
  assert.equal(codeFor('invalid_token', 'gemini', { cloud: false }), 'gemini_failed');
  assert.equal(describe({ part: 'brain', error: 'insufficient_balance' }, custom).code, 'anthropic_failed');
});

test('pre-coded stonic:<code> messages, engine_ fatals, and key scrubbing behave accurately', () => {
  const settings = customSettings();

  // tts_gemini / clip_ears coded message preserves code and scrubs multi-line detail
  const coded = describe(
    {
      part: 'voice',
      error: `stonic:gemini_daily_quota:   Exceeded quota for key\nAIzaGeminiBackup987654   ${'x'.repeat(350)}`,
    },
    settings
  );
  assert.equal(coded.code, 'gemini_daily_quota');
  assert.equal(coded.permanent, true);
  assert.equal(coded.fatal, false);
  assert.equal(coded.detail.includes('AIzaGeminiBackup987654'), false);
  assert.ok(coded.detail.startsWith('Exceeded quota for key <key>'));
  assert.equal(coded.detail.length, 300);

  // engine_* coded failure on session is always fatal
  const engineErr = describe(
    { error: 'stonic:engine_crashed: subprocess died cleanly' },
    settings
  );
  assert.equal(engineErr.part, 'session');
  assert.equal(engineErr.provider, '');
  assert.equal(engineErr.code, 'engine_crashed');
  assert.equal(engineErr.fatal, true);
  assert.equal(engineErr.permanent, false);

  // Uncoded session error gets session_ prefix
  const sessionErr = describe({ error: 'unexpected boom' }, settings);
  assert.equal(sessionErr.code, 'session_failed');
  assert.equal(sessionErr.fatal, false);

  // scrub replaces all configured provider secrets and collapses whitespace
  const raw = `keys: AIzaGeminiPrimary123456 | sk-ant-secret-key-001 | sk-or-secret-key-003`;
  assert.equal(scrub(raw, settings), 'keys: <key> | <key> | <key>');
});
