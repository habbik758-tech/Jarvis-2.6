import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MyraaConfigStore, resolveEffectiveTimeZone } from '../src/myraa/MyraaConfig.ts';
import { isMouseTaken, setMouseTaken } from '../src/myraa/MyraaHands.ts';
import { MyraaHost } from '../src/myraa/MyraaHost.ts';
import { MyraaSafetyGuard } from '../src/myraa/MyraaSafety.ts';
import {
  buildJarvisAppPayload,
  buildJarvisSoulPayload,
  buildJarvisUnifiedPrompt,
  buildJarvisVisualPayload,
  cleanJarvisFloorReply,
  detectInstantDeviceAction,
  detectJarvisSpecialIntent,
  isInformationalCommandQuestion,
  reviewJarvisToolCalls,
  safeJarvisError,
  syncJarvisToMyraaConfig,
} from '../src/myraa/JarvisUnifiedRuntime.ts';

test('buildJarvisAppPayload configures language, driving awareness, and unified tools', () => {
  const payload = buildJarvisAppPayload(
    {
      nickname: 'Aarav',
      language: 'Hindi',
      drivingMode: true,
      screenAwarenessEnabled: true,
      wakeWordEnabled: false,
      activeMemories: ['Loves filter coffee', 'Works on Android apps'],
    },
    'AIzaFakeServerKey12345'
  );

  assert.equal(payload.mode, 'custom');
  assert.equal(payload.listen, 'ptt');
  assert.deepEqual(payload.screen, { aim: 'claude' });
  const character = payload.character as Record<string, unknown>;
  assert.equal(character.gender, 'female');
  assert.match(String(character.prompt), /Hindi/);
  const agent = payload.agent as Record<string, unknown>;
  assert.equal(agent.user_name, 'Aarav');
  assert.match(String(agent.awareness), /Smart Driving Mode/);
  assert.match(String(agent.memory), /Loves filter coffee/);
  const tools = agent.tools as Array<{ name: string }>;
  assert.ok(tools.some((t) => t.name === 'show_visual'));
  assert.ok(tools.some((t) => t.name === 'agent_task'));
  assert.ok(tools.some((t) => t.name === 'soul_think'));
  assert.ok(tools.some((t) => t.name === 'research_action'));
});

test('syncJarvisToMyraaConfig attaches life, toggles mouse ownership, and keeps keys out of public snapshot', () => {
  const store = new MyraaConfigStore({ screenSupported: true });
  const host = new MyraaHost({ writeStdout: false });

  try {
    const settings = syncJarvisToMyraaConfig(
      store,
      {
        nickname: 'boss',
        language: 'Hinglish',
        screenAwarenessEnabled: true,
      },
      {
        fallbackGeminiKey: 'AIzaSecretShouldNeverLeak987654321',
        host,
      }
    );

    assert.equal(isMouseTaken(), true);
    assert.equal(settings.usesScreen, true);
    assert.ok(settings.life !== null);

    const snapshot = JSON.stringify(settings.publicSnapshot());
    assert.equal(snapshot.includes('AIzaSecretShouldNeverLeak987654321'), false);

    const events = host.events();
    assert.equal(events.length, 1);
    assert.equal(events[0].event, 'jarvis');
    assert.equal(events[0].data.kind, 'config_synced');
    assert.equal(events[0].data.mouse_taken, true);

    syncJarvisToMyraaConfig(
      store,
      { screenAwarenessEnabled: false },
      { fallbackGeminiKey: 'AIzaSecretShouldNeverLeak987654321', host }
    );
    assert.equal(isMouseTaken(), false);
  } finally {
    setMouseTaken(false);
  }
});

test('buildJarvisUnifiedPrompt merges base instruction, life, device facts, and scheduled tasks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-unified-'));
  try {
    const claudeDir = path.join(tmpDir, '.claude');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, 'scheduled_tasks.json'),
      JSON.stringify({
        tasks: [
          {
            id: 'sched-1',
            cron: '30 17 * * *',
            prompt: 'Remind boss about team sync',
            recurring: true,
            createdAt: Date.now(),
          },
        ],
      }),
      'utf-8'
    );

    const store = new MyraaConfigStore({ screenSupported: true });
    const settings = syncJarvisToMyraaConfig(
      store,
      { nickname: 'boss', language: 'Hinglish' },
      { fallbackGeminiKey: 'AIzaTestKey' }
    );

    const prompt = buildJarvisUnifiedPrompt({
      baseInstruction: 'You are J.A.R.V.I.S 2.0 base prompt.',
      settings,
      cwd: tmpDir,
    });

    assert.match(prompt, /J\.A\.R\.V\.I\.S 2\.0 base prompt/);
    assert.match(prompt, /The person you are talking with is boss/);
    assert.match(prompt, /Active Scheduled Reminders \(1/);
    assert.match(prompt, /Remind boss about team sync/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('reviewJarvisToolCalls blocks dangerous shell/secret operations and allows safe device tools', () => {
  const guard = new MyraaSafetyGuard({ platform: 'win32', cwd: 'C:\\Users\\boss\\project' });
  const host = new MyraaHost({ writeStdout: false });

  const reviewed = reviewJarvisToolCalls(
    [
      { name: 'flashlight', args: { state: 'on' } },
      { name: 'PowerShell', args: { command: 'Remove-Item C:\\ -Recurse -Force' } },
      { name: 'Read', args: { file_path: 'C:\\Users\\boss\\project\\.env' } },
      { name: 'visual_action', args: { brief: 'Solar system diagram' } },
    ],
    guard,
    host
  );

  assert.deepEqual(
    reviewed.allowedCalls.map((c) => c.name),
    ['flashlight', 'visual_action']
  );
  assert.deepEqual(
    reviewed.blockedCalls.map((c) => c.name),
    ['PowerShell', 'Read']
  );
  assert.equal(host.events().some((e) => e.data.kind === 'tool_blocked'), true);
});

test('cleanJarvisFloorReply handles <for-me> and <quiet:aside> verdicts properly', () => {
  const spoken = cleanJarvisFloorReply('<for-me> Ji boss, flashlight on kar di hai.');
  assert.equal(spoken.speak, true);
  assert.equal(spoken.text, 'Ji boss, flashlight on kar di hai.');

  const quiet = cleanJarvisFloorReply('<quiet:aside>');
  assert.equal(quiet.speak, false);
  assert.equal(quiet.text, '');
  assert.equal(quiet.quietReason, 'aside');
});

test('detectJarvisSpecialIntent routes Visual Hub and Work Desk commands accurately', () => {
  const visual = detectJarvisSpecialIntent('Visual Hub par solar system chart banao', 'boss', 'Hinglish');
  assert.ok(visual);
  assert.equal(visual?.kind, 'visual_action');
  assert.equal(visual?.args.brief, 'Visual Hub par solar system chart banao');

  const work = detectJarvisSpecialIntent('Work desk par daily summary task run karo', 'boss', 'English');
  assert.ok(work);
  assert.equal(work?.kind, 'work_task');
  assert.equal(work?.args.desk, 'jarvis_main');

  const soul = detectJarvisSpecialIntent('Soul reflect on my saved memories', 'boss', 'English');
  assert.ok(soul);
  assert.equal(soul?.kind, 'soul_think');
  assert.equal(soul?.args.mode, 'moment');

  const normal = detectJarvisSpecialIntent('Aaj ka mausam kaisa hai?', 'boss', 'Hinglish');
  assert.equal(normal, null);
});

test('buildJarvisVisualPayload, buildJarvisSoulPayload, and safeJarvisError keep secrets scrubbed and format payloads safely', () => {
  const visPayload = buildJarvisVisualPayload({
    runId: 'my run!@# 123',
    brief: 'Draw a periodic table',
    fallbackGeminiKey: 'AIzaTestSecretKey999999999999',
  });
  assert.equal(visPayload.run, 'myrun123');
  assert.equal(visPayload.kind, 'page');
  assert.equal(visPayload.prompt, 'Draw a periodic table');

  const soulPayload = buildJarvisSoulPayload({
    runId: 'soul run 01',
    mode: 'sleep',
    prompt: 'Organize my daily habits',
    memoryDir: '/tmp/jarvis-soul-test',
    fallbackGeminiKey: 'AIzaTestSecretKey999999999999',
  });
  assert.equal(soulPayload.run, 'soulrun01');
  assert.equal(soulPayload.mode, 'sleep');
  assert.equal(soulPayload.memoryDir, '/tmp/jarvis-soul-test');
  assert.equal(soulPayload.prompt, 'Organize my daily habits');

  const store = new MyraaConfigStore({ screenSupported: true });
  const settings = syncJarvisToMyraaConfig(
    store,
    { nickname: 'boss' },
    { fallbackGeminiKey: 'AIzaSecretLeakTest1234567890' }
  );

  const errInfo = safeJarvisError(
    new Error('Request failed for key AIzaSecretLeakTest1234567890: RESOURCE_EXHAUSTED'),
    settings,
    'gemini'
  );
  assert.equal(errInfo.code, 'gemini_rate_limit');
  assert.equal(errInfo.message.includes('AIzaSecretLeakTest1234567890'), false);
});

test('syncJarvisToMyraaConfig propagates selectable and custom AI voice settings', () => {
  const store = new MyraaConfigStore({ screenSupported: true });
  const maleSettings = syncJarvisToMyraaConfig(
    store,
    {
      nickname: 'boss',
      language: 'Hinglish',
      voiceName: 'Charon',
      voiceGender: 'male',
      voiceStylePrompt: 'Calm deep AI butler',
    },
    { fallbackGeminiKey: 'AIzaTestKey123' }
  );

  assert.equal(maleSettings.character.gender, 'male');
  assert.equal(maleSettings.voiceName, 'Charon');
  assert.equal(maleSettings.voice.style, 'Calm deep AI butler');
  assert.equal((maleSettings.publicSnapshot().voice as Record<string, unknown>).voice, 'Charon');

  const femaleSettings = syncJarvisToMyraaConfig(
    store,
    {
      nickname: 'boss',
      language: 'Hindi',
      voiceName: 'Aoede',
      voiceGender: 'female',
      voiceStylePrompt: 'Soft melodic Hindi companion',
    },
    { fallbackGeminiKey: 'AIzaTestKey123' }
  );
  assert.equal(femaleSettings.character.gender, 'female');
  assert.equal(femaleSettings.voiceName, 'Aoede');
});

test('syncJarvisToMyraaConfig connects selected active provider (gemini, groq, openrouter) and keeps keys scrubbed', () => {
  const store = new MyraaConfigStore({ screenSupported: true });
  const groqSettings = syncJarvisToMyraaConfig(store, {
    nickname: 'boss',
    provider: 'groq',
    model: 'llama-3.3-70b-versatile',
    serverGroqKey: 'gsk_test_secret_value_123456',
  });
  assert.equal(groqSettings.brain.provider, 'groq');
  assert.equal(groqSettings.brain.model, 'llama-3.3-70b-versatile');
  assert.equal((groqSettings.publicSnapshot().keys as Record<string, boolean>).groq, true);

  const groqErr = safeJarvisError(
    new Error('invalid api key gsk_test_secret_value_123456'),
    groqSettings,
    'groq'
  );
  assert.equal(groqErr.code, 'groq_key_invalid');
  assert.equal(groqErr.message.includes('gsk_test_secret_value_123456'), false);

  const orSettings = syncJarvisToMyraaConfig(store, {
    nickname: 'boss',
    provider: 'openrouter',
    model: 'anthropic/claude-haiku-5.5',
    serverOpenRouterKey: 'sk-or-v1-secret-987654',
  });
  assert.equal(orSettings.brain.provider, 'openrouter');
  assert.equal(orSettings.brain.model, 'anthropic/claude-haiku-5.5');
  assert.equal((orSettings.publicSnapshot().keys as Record<string, boolean>).openrouter, true);
});

test('safeJarvisError classifies Gemini free-tier billing restriction as permanent gemini_no_credit without raw JSON', () => {
  const store = new MyraaConfigStore({ screenSupported: true });
  const settings = syncJarvisToMyraaConfig(
    store,
    { nickname: 'boss' },
    { fallbackGeminiKey: 'AIzaSecretLeakTestBilling0000' }
  );

  const raw403 = JSON.stringify({
    error: {
      code: 403,
      message:
        'The Gemini API free tier is not available for this project. To use the Gemini API, please set up billing at https://ai.google.dev/gemini-api/docs/billing#project-unavailable using key AIzaSecretLeakTestBilling0000',
      status: 'PERMISSION_DENIED',
    },
  });

  const errInfo = safeJarvisError(new Error(raw403), settings, 'gemini');
  assert.equal(errInfo.code, 'gemini_no_credit');
  assert.equal(errInfo.permanent, true);
  assert.equal(errInfo.message.includes('AIzaSecretLeakTestBilling0000'), false);
  assert.equal(errInfo.message.includes('"error"'), false);
  assert.match(errInfo.message, /billing|free-tier quota/i);
});

test('detectInstantDeviceAction and isInformationalCommandQuestion distinguish questions from device commands', () => {
  assert.equal(isInformationalCommandQuestion('Camera kya hota hai?'), true);
  assert.equal(isInformationalCommandQuestion('What is WhatsApp?'), true);
  assert.equal(isInformationalCommandQuestion('JavaScript map function explain karo'), true);

  assert.equal(detectInstantDeviceAction('Camera kya hota hai?').matched, false);
  assert.equal(detectInstantDeviceAction('What is WhatsApp?').matched, false);
  assert.equal(detectInstantDeviceAction('JavaScript map function explain karo').matched, false);

  const camOpen = detectInstantDeviceAction('Camera kholo', 'boss', 'Hinglish');
  assert.equal(camOpen.matched, true);
  assert.equal(camOpen.functionCalls[0]?.name, 'camera_action');
  assert.equal(camOpen.functionCalls[0]?.args.mode, 'photo');

  const selfieOpen = detectInstantDeviceAction('Take a selfie', 'boss', 'English');
  assert.equal(selfieOpen.matched, true);
  assert.equal(selfieOpen.functionCalls[0]?.name, 'camera_action');
  assert.equal(selfieOpen.functionCalls[0]?.args.mode, 'selfie');

  const navCmd = detectInstantDeviceAction('Navigate to Delhi', 'boss', 'Hinglish');
  assert.equal(navCmd.matched, true);
  assert.equal(navCmd.functionCalls[0]?.name, 'maps_action');

  const alarmCmd = detectInstantDeviceAction('Shaam 5 baje alarm laga do', 'boss', 'Hinglish');
  assert.equal(alarmCmd.matched, true);
  assert.equal(alarmCmd.functionCalls[0]?.name, 'reminder_action');
});

test('resolveEffectiveTimeZone and buildJarvisUnifiedPrompt never fall back to raw UTC server clock', () => {
  assert.equal(resolveEffectiveTimeZone('UTC'), 'Asia/Kolkata');
  assert.equal(resolveEffectiveTimeZone(''), 'Asia/Kolkata');
  assert.equal(resolveEffectiveTimeZone('Invalid/Zone_XYZ'), 'Asia/Kolkata');
  assert.equal(resolveEffectiveTimeZone('America/Los_Angeles'), 'America/Los_Angeles');

  const store = new MyraaConfigStore({ screenSupported: true });
  const settings = syncJarvisToMyraaConfig(
    store,
    { nickname: 'boss', language: 'Hinglish' },
    { fallbackGeminiKey: 'AIzaTestKey' }
  );

  const istPrompt = buildJarvisUnifiedPrompt({
    baseInstruction: 'Base prompt',
    settings,
    timeZone: 'UTC',
  });
  assert.match(istPrompt, /Current local timestamp \(Asia\/Kolkata\)/);

  const laPrompt = buildJarvisUnifiedPrompt({
    baseInstruction: 'Base prompt',
    settings,
    timeZone: 'America/Los_Angeles',
  });
  assert.match(laPrompt, /Current local timestamp \(America\/Los_Angeles\)/);
  assert.match(laPrompt, /Current India Standard Time \(Asia\/Kolkata IST\)/);
});


