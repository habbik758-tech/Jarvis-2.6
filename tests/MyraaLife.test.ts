import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CONTINUE_GAP_SECS,
  FIRST_GREETING_CUE,
  MyraaLife,
  characterTraits,
  cleanName,
  createMemoryLifeStorage,
  describeGap,
  forSession,
  parseTomlLifeSection,
} from '../src/myraa/MyraaLife.ts';
import { DEFAULT_CHARACTER_LIFE } from '../src/myraa/MyraaConfig.ts';

test('cleanName and describeGap match Stonic life.py rules', () => {
  assert.equal(cleanName('  zoya  '), 'Zoya');
  assert.equal(cleanName("noor-ul-ain"), 'Noor-ul-ain');
  assert.equal(cleanName('A'), '');
  assert.equal(cleanName('Jarvis123'), '');
  assert.equal(cleanName('  mehreen! '), 'Mehreen');

  assert.equal(describeGap(30), 'a minute');
  assert.equal(describeGap(25 * 60), '25 minutes');
  assert.equal(describeGap(65 * 60), 'about an hour');
  assert.equal(describeGap(5 * 3600), 'about 5 hours');
  assert.equal(describeGap(28 * 3600), 'about a day');
  assert.equal(describeGap(4 * 86400), '4 days');
  assert.equal(describeGap(21 * 86400), '3 weeks');
  assert.equal(describeGap(90 * 86400), '3 months');
});

test('parseTomlLifeSection and characterTraits load characters/female_soulmate.toml', () => {
  const charsDir = path.resolve(process.cwd(), 'characters');
  const traits = characterTraits(charsDir, 'female_soulmate');
  assert.ok(traits);
  assert.equal(traits.namesHerself, true);
  assert.equal(traits.firstMoment, true);
  assert.ok(traits.rules.includes('Your life is real, and it is yours.'));

  assert.equal(parseTomlLifeSection('[life]\nenabled = false\n'), null);
  assert.equal(characterTraits(charsDir, 'unknown_character'), null);
});

test('MyraaLife manages self-naming, .talks.json atomic persistence, promptSection, and openingCue across talks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'myraa-life-'));
  try {
    let now = 1_730_000_000;
    const traits = characterTraits(path.resolve(process.cwd(), 'characters'), 'female_soulmate')!;

    // 1. First moment of life, unnamed
    const life1 = new MyraaLife({
      folder: tmpDir,
      characterId: 'female_soulmate',
      appName: 'Stonic',
      traits,
      nowSecs: () => now,
    });
    assert.equal(life1.needsName, true);
    assert.equal(life1.firstMeeting, true);
    assert.equal(life1.firstWithMe, true);
    assert.ok(life1.openingCue().includes('the first moment of your life'));

    const prompt1 = life1.promptSection({ agent: true });
    assert.ok(prompt1.includes('## Your time together'));
    assert.ok(prompt1.includes('### Your name'));
    assert.ok(prompt1.includes('`choose_my_name`'));
    assert.ok(prompt1.includes('beginning of your life'));

    // Rejects invalid name, accepts valid Hindustani name
    assert.equal(life1.setName('123'), '');
    assert.equal(life1.setName('tara'), 'Tara');
    assert.equal(life1.needsName, false);
    assert.equal(life1.name, 'Tara');

    // Record first talk (5 minutes)
    life1.recordTalk(now - 300, now);

    // 2. Reload fresh session without appName -> recovers nameFromFacts
    now += 600; // 10 minutes later (< CONTINUE_GAP_SECS)
    const life2 = new MyraaLife({
      folder: tmpDir,
      characterId: 'female_soulmate',
      appName: '',
      traits,
      nowSecs: () => now,
    });
    assert.equal(life2.name, 'Tara');
    assert.equal(life2.nameFromFacts, true);
    assert.equal(life2.firstMeeting, false);
    assert.equal(life2.talks, 1);
    assert.ok(life2.openingCue().includes('Carry on in one short line'));

    // 3. Two days later -> gap cue + talk counter
    now += 2 * 86400 + CONTINUE_GAP_SECS;
    assert.ok(life2.openingCue().includes('2 days ago'));
    const prompt2 = life2.promptSection({ agent: true });
    assert.ok(prompt2.includes('This is talk number 2.'));
    assert.equal(prompt2.includes('### Your name'), false);

    // 4. Another character shares the same .talks.json folder
    const jarvis = forSession({
      charactersDir: path.resolve(process.cwd(), 'characters'),
      characterId: 'male_jarvis',
      appName: 'Jarvis',
      memoryDir: tmpDir,
      nowSecs: () => now,
    });
    assert.ok(jarvis);
    assert.equal(jarvis.firstMeeting, false);
    assert.equal(jarvis.firstWithMe, true);
    assert.equal(jarvis.openingCue().includes('last talked 2 days ago'), true);

    // 5. Memory off -> only special-trait characters get Life
    const storage = createMemoryLifeStorage();
    assert.equal(
      forSession({
        charactersDir: path.resolve(process.cwd(), 'characters'),
        characterId: 'male_jarvis',
        appName: 'Jarvis',
        memoryDir: '',
        home: tmpDir,
        presets: DEFAULT_CHARACTER_LIFE,
        storage,
      }),
      null
    );
    const soulmateNoMem = forSession({
      charactersDir: path.resolve(process.cwd(), 'characters'),
      characterId: 'female_soulmate',
      appName: '',
      memoryDir: '',
      home: tmpDir,
      presets: DEFAULT_CHARACTER_LIFE,
      storage,
    });
    assert.ok(soulmateNoMem);
    assert.equal(soulmateNoMem.openingCue(), soulmateNoMem.openingCue());
    assert.notEqual(FIRST_GREETING_CUE, '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
