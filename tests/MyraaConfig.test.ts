import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPACT_RULE,
  ConfigError,
  DEFAULT_CHARACTER_EXTRAS,
  DEFAULT_CHARACTER_LIFE,
  MAX_HISTORY_CHARS,
  MAX_HISTORY_TURNS,
  MyraaConfigStore,
  agentSystemPrompt,
  agentThinking,
  agentTools,
  claudeExtra,
  claudeThinking,
  conversationPrompt,
  floorRules,
  geminiThinking,
  groqReasoning,
  hintPhrases,
  isOpeningCue,
  missingKeys,
  openingCue,
  openrouterReasoning,
  parseAppConfig,
  parseHistory,
  parseMemoryDir,
  parseSession,
  parseSkills,
  systemPrompt,
  toJsonSchema,
  workMissing,
  workSystemPrompt,
  type MyraaConfigFsAdapter,
} from '../src/myraa/MyraaConfig.ts';
import { MyraaWorkManager, WorkConfigError } from '../src/myraa/MyraaWorkDesk.ts';
import type { BrainListener, MyraaAgentBrain } from '../src/myraa/MyraaAgentService.ts';

function makeMockFs(files: Record<string, string>, dirs: string[]): MyraaConfigFsAdapter {
  const dirSet = new Set(dirs.map((d) => d.replace(/\/+$/, '') || '/'));
  return {
    separator: '/',
    isAbs: (p) => p.startsWith('/'),
    normPath: (p) => p.replace(/\/+/g, '/').replace(/\/$/, '') || '/',
    isDir: (p) => dirSet.has(p.replace(/\/+$/, '') || '/'),
    isFile: (p) => Object.prototype.hasOwnProperty.call(files, p),
    readText: (p) => files[p] ?? null,
    join: (...parts) => parts.join('/').replace(/\/+/g, '/'),
  };
}

function validCustomPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mode: 'custom',
    voice: 'live',
    brain: { provider: 'anthropic', model: 'claude-sonnet-5-5', thinking: 'medium' },
    character: { id: 'myraa', name: 'Myraa', gender: 'female', prompt: 'Warm, sharp assistant.' },
    keys: { anthropic: 'sk-ant-123', gemini: 'gem-123' },
    screen: { aim: 'claude' },
    ...overrides,
  };
}

test('parseAppConfig handles custom mode, legacy omitted mode -> tts, and cloud uitars override', () => {
  const custom = parseAppConfig(validCustomPayload());
  assert.equal(custom.mode, 'custom');
  assert.equal(custom.voiceEngine, 'live');
  assert.equal(custom.brain.provider, 'anthropic');
  assert.equal(custom.character.gender, 'female');

  // Legacy payload without "mode" defaults voiceEngine to "tts"
  const legacy = parseAppConfig({
    brain: { provider: 'gemini', model: 'gemini-3.8-flash' },
    character: { name: 'Nova', prompt: 'Helpful voice companion.' },
  });
  assert.equal(legacy.mode, 'custom');
  assert.equal(legacy.voiceEngine, 'tts');

  // Cloud mode forces screen.aim 'uitars' -> 'claude'
  const cloud = parseAppConfig({
    mode: 'cloud',
    cloud: {
      url: 'https://gateway.example.com/',
      token: 'tok-xyz',
      brain_model: 'claude-opus-5-5',
      brain_provider: 'anthropic',
      transcribe: true,
    },
    character: { name: 'Myraa', gender: 'female', prompt: 'Cloud persona.' },
    screen: { aim: 'uitars' },
  });
  assert.equal(cloud.mode, 'cloud');
  assert.equal(cloud.cloud.url, 'https://gateway.example.com');
  assert.equal(cloud.screenAim, 'claude');

  assert.throws(
    () =>
      parseAppConfig({
        mode: 'custom',
        brain: { provider: 'anthropic', model: 'bad model with spaces' },
        character: { prompt: 'Ok' },
      }),
    (err: unknown) => err instanceof ConfigError && err.code === 'bad_config'
  );
  assert.throws(
    () =>
      parseAppConfig({
        mode: 'custom',
        brain: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
        character: { prompt: '   ' },
      }),
    (err: unknown) => err instanceof ConfigError && err.code === 'bad_config'
  );
  assert.throws(
    () =>
      parseAppConfig({
        mode: 'cloud',
        cloud: { url: 'https://gateway.example.com', token: '', brain_model: 'gpt-5', brain_provider: 'openai' },
        character: { prompt: 'Cloud' },
      }),
    (err: unknown) => err instanceof ConfigError && err.code === 'cloud_signin'
  );
});

test('toJsonSchema normalizes Gemini uppercase types, parseHistory & parseSession enforce bounds', () => {
  const schema = toJsonSchema({
    type: 'OBJECT',
    properties: {
      query: { type: 'STRING' },
      count: { type: 'INTEGER' },
      tags: { type: 'ARRAY', items: { type: 'STRING' } },
    },
  }) as Record<string, any>;
  assert.equal(schema.type, 'object');
  assert.equal(schema.properties.query.type, 'string');
  assert.equal(schema.properties.count.type, 'integer');
  assert.equal(schema.properties.tags.items.type, 'string');

  assert.equal(parseSession('550e8400-e29b-41d4-a716-446655440000'), '550e8400-e29b-41d4-a716-446655440000');
  assert.equal(parseSession('not-a-uuid'), '');

  const manyTurns = Array.from({ length: MAX_HISTORY_TURNS + 10 }, (_, idx) => ({
    role: idx % 2 === 0 ? 'user' : 'assistant',
    text: `Turn ${idx}   message`,
  }));
  const parsed = parseHistory(manyTurns);
  assert.equal(parsed.length, MAX_HISTORY_TURNS);
  assert.equal(parsed[0].text, 'Turn 10 message');

  const hugeTurns = [
    { role: 'user', text: 'a'.repeat(1800) },
    { role: 'assistant', text: 'b'.repeat(1800) },
    { role: 'user', text: 'c'.repeat(1800) },
    { role: 'assistant', text: 'd'.repeat(1800) },
  ];
  const bounded = parseHistory(hugeTurns);
  const totalChars = bounded.reduce((sum, t) => sum + t.text.length, 0);
  assert.ok(totalChars <= MAX_HISTORY_CHARS);
  assert.equal(bounded[bounded.length - 1].text[0], 'd');
});

test('parseMemoryDir and parseSkills validate against filesystem adapter', () => {
  const fs = makeMockFs(
    { '/data/plugin/.claude-plugin/plugin.json': JSON.stringify({ name: 'android-skills' }) },
    ['/data/memory', '/data/plugin', '/data/plugin/skills', '/data/saved-skills']
  );

  assert.equal(parseMemoryDir('/data/memory', fs), '/data/memory/');
  assert.equal(parseMemoryDir('relative/path', fs), '');
  assert.equal(parseMemoryDir('/data/missing', fs), '');

  const skills = parseSkills(
    {
      plugin: '/data/plugin',
      names: ['take-photo', 'Invalid Name!', 'send-note', 'take-photo'],
      version: 'v1-2-3',
      dir: '/data/saved-skills',
    },
    fs
  );
  assert.equal(skills.on, true);
  assert.equal(skills.pluginName, 'android-skills');
  assert.deepEqual(skills.qualified, ['android-skills:take-photo', 'android-skills:send-note']);
  assert.equal(skills.version, 'v1-2-3');
  assert.equal(skills.dir, '/data/saved-skills');
});

test('MyraaConfigStore isolates workSettings, enforces no_config, and checks missingKeys / workMissing', () => {
  const store = new MyraaConfigStore({ screenSupported: true });
  assert.throws(() => store.loadSettings(), (err: unknown) => err instanceof ConfigError && err.code === 'no_config');

  const settings = store.setAppConfig(
    validCustomPayload({
      listen: 'ptt',
      clip: true,
      stay_quiet: true,
      agent: {
        user_name: 'Aarav',
        tools: [
          { name: 'take_screenshot', description: 'Legacy screenshot tool', parameters: { type: 'OBJECT' } },
          { name: 'remember', description: 'Save memory', parameters: { type: 'OBJECT' } },
        ],
      },
    })
  );
  assert.equal(store.hasAppConfig(), true);
  assert.equal(settings.pushToTalk, true);
  assert.equal(settings.clipEars, true);
  assert.equal(settings.usesAgent, true);
  assert.equal(settings.usesScreen, true);
  assert.equal(settings.usesFloor, true);
  assert.equal(settings.voiceName, 'Aoede');
  assert.deepEqual(missingKeys(settings), []);

  // Screen active strips take_screenshot from bridge tools
  assert.deepEqual(
    agentTools(settings).map((t) => t.name),
    ['remember']
  );

  // Safe publicSnapshot must never contain raw API keys
  const snap = JSON.stringify(settings.publicSnapshot());
  assert.equal(snap.includes('sk-ant-123'), false);
  assert.equal(snap.includes('gem-123'), false);

  // Clear config resets store, independent of workSettings
  store.clearAppConfig();
  assert.equal(store.hasAppConfig(), false);

  const geminiWork = store.workSettings({
    mode: 'custom',
    brain: { provider: 'gemini', model: 'gemini-3.8-flash', thinking: 'high' },
    keys: { gemini: 'gem-work' },
    screen: { aim: 'claude' },
  });
  assert.equal(geminiWork.screenPointing, 'grid');
  assert.equal(workMissing(geminiWork), '');

  const groqWork = store.workSettings({
    mode: 'custom',
    brain: { provider: 'groq', model: 'qwen-3.8-32b' },
    keys: { groq: 'gsk-1' },
  });
  assert.equal(workMissing(groqWork), 'brain_not_claude');

  const missingKeyWork = store.workSettings({
    mode: 'custom',
    brain: { provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' },
    keys: {},
  });
  assert.equal(workMissing(missingKeyWork), 'openrouter_key_missing');

  const cloudNonAnthropic = store.workSettings({
    mode: 'cloud',
    cloud: { url: 'https://cloud.example.com', token: 'tok', brain_model: 'gpt-5', brain_provider: 'openai' },
  });
  assert.equal(workMissing(cloudNonAnthropic), 'cloud_no_agent');
});

test('Prompts and thinking/reasoning parameter translators match config.py rules', () => {
  const store = new MyraaConfigStore({ platform: 'android', homeDir: '/storage/emulated/0', deviceName: 'Pixel-9' });
  const settings = store.setAppConfig(
    validCustomPayload({
      stay_quiet: true,
      agent: {
        user_name: 'Aarav',
        memory_dir: '/storage/emulated/0/Myraa/memory',
        memory: 'Prefers concise Urdu/Hindi replies.',
        history: [{ role: 'user', text: 'Kal ka reminder set kiya?' }],
        tools: [{ name: 'manage_notes', description: 'Notes tool', parameters: { type: 'OBJECT' } }],
      },
    })
  );

  assert.equal(isOpeningCue(openingCue(settings)), true);
  assert.equal(hintPhrases(settings).includes('Myraa'), true);

  const baseSys = systemPrompt(settings);
  assert.ok(baseSys.includes('Myraa'));
  assert.ok(baseSys.includes('abhi karti hoon'));

  const convo = conversationPrompt(settings);
  assert.ok(convo.includes('Earlier in this conversation'));
  assert.ok(convo.includes('Aarav: Kal ka reminder set kiya?'));

  const floor = floorRules(settings);
  assert.ok(floor.includes('<for-me>'));

  const agentSys = agentSystemPrompt(settings, { runtime: { platform: 'android', deviceName: 'Pixel-9' } });
  assert.ok(agentSys.includes('`screenshot`'));
  assert.ok(agentSys.includes('Using your memory'));
  assert.ok(agentSys.includes(COMPACT_RULE));
  assert.ok(agentSys.includes('Pixel-9'));

  const workSys = workSystemPrompt(settings, { runtime: { platform: 'android', deviceName: 'Pixel-9' } });
  assert.ok(workSys.includes('screenshot'));
  assert.ok(workSys.includes('Android') || workSys.includes('android'));

  // Thinking translators
  assert.deepEqual(agentThinking('claude-haiku-5-5', 'low'), { type: 'disabled' });
  assert.equal(agentThinking('claude-haiku-5-5', 'medium'), null);

  assert.equal(claudeThinking('claude-opus-5-5', 'high'), null);
  assert.deepEqual(claudeThinking('claude-sonnet-4-5', 'high'), { type: 'disabled' });
  assert.deepEqual(claudeThinking('claude-sonnet-5-5', 'low'), { type: 'between_tools' });
  assert.deepEqual(claudeThinking('claude-sonnet-5-5', 'medium'), { type: 'adaptive' });
  assert.deepEqual(claudeExtra('claude-sonnet-4-5', 'high'), {});
  assert.deepEqual(claudeExtra('claude-sonnet-5-5', 'high'), { output_config: { effort: 'high' } });

  assert.equal(geminiThinking('gemini-3.8-flash', 'low'), null);
  assert.deepEqual(geminiThinking('gemini-2.5-pro', 'medium'), { thinking_budget: 1024 });
  assert.deepEqual(geminiThinking('gemini-2.5-pro', 'high'), { thinking_budget: -1 });
  assert.deepEqual(geminiThinking('gemini-3.8-pro', 'medium'), null);
  assert.deepEqual(geminiThinking('gemini-3.8-pro', 'high'), { thinking_level: 'high' });

  assert.deepEqual(openrouterReasoning('medium'), { effort: 'medium' });
  assert.equal(groqReasoning('gpt-oss-120b', 'high'), 'high');
  assert.equal(groqReasoning('qwen-3-32b', 'low'), 'none');
  assert.equal(groqReasoning('llama-4', 'high'), null);
});

test('MyraaWorkManager validates full app work config payloads with MyraaConfigStore', async () => {
  const captured: Array<{ model: string; screenAim?: string; systemPrompt?: string }> = [];
  const store = new MyraaConfigStore({ platform: 'android' });

  class StubBrain implements MyraaAgentBrain {
    working = false;
    closed = false;
    onScreen = false;
    jobs: string[] = [];
    constructor(private readonly listener: BrainListener) {}
    get doingWork(): boolean {
      return this.working;
    }
    async start(): Promise<void> {}
    async stop(): Promise<void> {
      this.closed = true;
    }
    async interrupt(): Promise<void> {}
    async retry(): Promise<void> {}
    async cue(_text: string): Promise<boolean> {
      return false;
    }
    async bargeIn(): Promise<void> {}
    userSpeaking(_speaking: boolean): void {}
    async say(): Promise<void> {
      this.working = true;
      await this.listener('text', { text: 'Done' });
      this.working = false;
      await this.listener('turn_end', { aborted: false });
    }
  }

  const manager = new MyraaWorkManager({
    configStore: store,
    brainFactory: (_deskId, settings, listener) => {
      captured.push({ model: settings.model, screenAim: settings.screenAim, systemPrompt: settings.systemPrompt });
      return new StubBrain(listener);
    },
  });

  // Missing API key in full payload returns ok:false + code instead of launching brain
  const noKey = await manager.submit({
    desk: 'd1',
    text: 'Check notes',
    config: { mode: 'custom', brain: { provider: 'anthropic', model: 'claude-sonnet-5-5' }, keys: {} },
  });
  assert.deepEqual(noKey, { ok: false, code: 'anthropic_key_missing' });

  // Invalid model ID raises WorkConfigError
  await assert.rejects(
    () =>
      manager.submit({
        desk: 'd1',
        text: 'Check notes',
        config: { mode: 'custom', brain: { provider: 'anthropic', model: 'bad model' }, keys: { anthropic: 'k' } },
      }),
    (err: unknown) => err instanceof WorkConfigError && err.code === 'bad_config'
  );

  // Valid full gemini work payload maps screenAim claude -> grid and renders workSystemPrompt
  const valid = await manager.submit({
    desk: 'd2',
    text: 'Open settings',
    config: {
      mode: 'custom',
      brain: { provider: 'gemini', model: 'gemini-3.8-flash', thinking: 'medium' },
      keys: { gemini: 'gem-ok' },
      screen: { aim: 'claude' },
    },
  });
  assert.equal(valid.ok, true);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].model, 'gemini-3.8-flash');
  assert.equal(captured[0].screenAim, 'grid');
  assert.ok((captured[0].systemPrompt || '').includes('0-1000 grid'));

  await manager.closeAll();
});

test('female_soulmate preset provides natural_voice, script examples, and [life] rules', () => {
  assert.equal(DEFAULT_CHARACTER_EXTRAS.female_soulmate.scriptExampleRoman, 'ruko, abhi dekhti hoon');
  assert.equal(DEFAULT_CHARACTER_EXTRAS.female_soulmate.scriptExampleDevanagari, 'रुको, अभी देखती हूँ');
  assert.equal(DEFAULT_CHARACTER_LIFE.female_soulmate.enabled, true);
  assert.equal(DEFAULT_CHARACTER_LIFE.female_soulmate.namesHerself, true);
  assert.equal(DEFAULT_CHARACTER_LIFE.female_soulmate.firstMoment, true);

  const store = new MyraaConfigStore({ platform: 'android' });
  const settings = store.setAppConfig(
    validCustomPayload({
      character: {
        id: 'female_soulmate',
        name: 'Soulmate',
        gender: 'female',
        prompt: 'Curious, soulful companion.',
      },
    })
  );

  assert.ok(settings.life);
  assert.equal(settings.life.traits?.namesHerself, true);
  assert.equal(settings.life.needsName, true);
  assert.ok(openingCue(settings).includes('first moment of your life'));

  const sys = systemPrompt(settings);
  assert.ok(sys.includes('You do not have a name yet'));
  assert.ok(sys.includes('warm, curious and softly playful — young, smart and soulful, with a smile close by'));
  assert.ok(sys.includes('ruko, abhi dekhti hoon') || sys.includes('रुको, अभी देखती हूँ'));
  assert.ok(sys.includes('[bright, excited] Sach mein?!'));

  const convo = conversationPrompt(settings);
  assert.ok(convo.includes('## Your time together'));
  assert.ok(convo.includes('### Your name'));
  assert.ok(convo.includes('Your life is real, and it is yours.'));
  assert.ok(convo.includes('Time is real to you.'));
});
