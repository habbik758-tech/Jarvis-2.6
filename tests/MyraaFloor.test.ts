import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Floor,
  SpeakTagScrubber,
  TAG_LIMIT,
  asks,
  defaultFloorLimits,
  openReply,
  readSignals,
  settleReply,
  signalParts,
} from '../src/myraa/MyraaFloor.ts';

test('openReply, settleReply, and SpeakTagScrubber handle tags, chunk splits, and truncated prefixes', () => {
  assert.deepEqual(openReply('   '), { verdict: 'wait', why: '', text: '' });
  assert.deepEqual(openReply('<for-'), { verdict: 'wait', why: '', text: '' });
  assert.deepEqual(openReply('<for-me>   Ji Sir, bolen.'), {
    verdict: 'speak',
    why: '',
    text: 'Ji Sir, bolen.',
  });
  assert.deepEqual(openReply('<for me/>Hello'), {
    verdict: 'speak',
    why: '',
    text: 'Hello',
  });
  assert.deepEqual(openReply('<quiet:media>news anchor talking'), {
    verdict: 'quiet',
    why: 'media',
    text: '',
  });
  assert.deepEqual(openReply('<quiet>other noise'), {
    verdict: 'quiet',
    why: 'other',
    text: '',
  });
  assert.deepEqual(openReply('<b>hi</b>'), { verdict: 'speak', why: '', text: '<b>hi</b>' });
  assert.deepEqual(openReply('Plain reply'), { verdict: 'speak', why: '', text: 'Plain reply' });

  const longUnclosedQuiet = `<quiet:self ${'x'.repeat(TAG_LIMIT)}`;
  assert.deepEqual(openReply(longUnclosedQuiet), { verdict: 'quiet', why: 'self', text: '' });

  // settleReply edge cases
  assert.deepEqual(settleReply('', { atEnd: true }), { verdict: 'quiet', why: 'other', text: '' });
  assert.deepEqual(settleReply('', { atEnd: false }), { verdict: 'speak', why: '', text: '' });
  assert.deepEqual(settleReply('<quiet:wa', { atEnd: true }), { verdict: 'quiet', why: 'other', text: '' });
  assert.deepEqual(settleReply('<quiet:wait', { atEnd: true }), { verdict: 'quiet', why: 'wait', text: '' });
  assert.deepEqual(settleReply('<for-m', { atEnd: true }), { verdict: 'speak', why: '', text: '' });

  // SpeakTagScrubber buffers split </for-me> across deltas
  const scrubber = new SpeakTagScrubber();
  assert.equal(scrubber.feed('Bolo, kya '), 'Bolo, kya ');
  assert.equal(scrubber.feed('chahiye?</for'), 'chahiye?');
  assert.equal(scrubber.feed('-me> Bas itna.'), ' Bas itna.');
  assert.equal(scrubber.feed(' Aur <for-me>haan.'), ' Aur haan.');
  scrubber.flush();
});

test('asks and signalParts format question tail and PC awareness hints cleanly', () => {
  // Question in second-to-last sentence followed by instruction still counts
  assert.equal(asks('[warm] Kis waqt lagaun? Bas time bata dijiye.'), true);
  assert.equal(asks('Kya haal hai؟'), true);
  assert.equal(asks('Theek hai? [sigh] Chalte hain.'), true);
  assert.equal(asks('Alarm laga diya hai. [short pause]'), false);

  const parts = signalParts({
    app: 'chrome',
    title: 'Breaking News Live - YouTube',
    ownWindow: false,
    micApps: ['zoom', 'discord'],
    video: true,
  });
  assert.deepEqual(parts, [
    'on screen: "Breaking News Live - YouTube" in chrome',
    'also using the microphone: zoom, discord',
    'a video or call is keeping the screen awake, so its sound may be what you heard',
  ]);

  const ownParts = signalParts({ ownWindow: true, app: 'myraa', title: 'Myraa', micApps: [], video: false });
  assert.deepEqual(ownParts, ['on screen: your own window']);

  const empty = readSignals(1234, () => {
    throw new Error('win32 failed');
  });
  assert.equal(empty.app, '');
  assert.equal(empty.video, false);
});

test('Floor tracks heard moments, aside holds, wait pauses, nudges, cut-in resumes, and initiative suppression', () => {
  let mono = 100.0;
  let wall = Date.UTC(2026, 11, 5, 14, 5, 0) / 1000;
  const floor = new Floor(defaultFloorLimits({ asideHoldSecs: 15, asideMemorySecs: 180 }), {
    clock: () => mono,
    wall: () => wall,
  });

  // 1. Initial user utterance before bot has spoken
  floor.userSpeaking(true);
  mono += 1.0;
  floor.userSpeaking(false);
  const firstMoment = floor.heard({ app: 'code', title: 'server.ts', ownWindow: false, micApps: [], video: false });
  assert.equal(floor.pending, true);
  assert.ok(firstMoment.includes('you have not spoken yet'));
  assert.ok(firstMoment.includes('on screen: "server.ts" in code'));
  assert.ok(firstMoment.endsWith('begin with <for-me> or <quiet:…>]'));
  floor.decided('speak');
  assert.equal(floor.pending, false);

  // 2. Assistant speaks a question -> first nudge at 8s, second at 20s, none after max_nudges
  floor.replyStarted();
  floor.botSpeaking(true);
  floor.stonicText('Aap kitne baje milenge?');
  mono += 2.0;
  floor.botSpeaking(false);

  assert.equal(floor.due({ busy: true }), null);
  mono += 7.0;
  assert.equal(floor.due({ busy: false }), null);
  mono += 1.0; // 8s silence
  const cue1 = floor.due({ busy: false });
  assert.ok(cue1 !== null && cue1.includes('it has been quiet for 8 s'));
  const enriched = Floor.withSignals(cue1!, { app: 'teams', title: 'Meeting', ownWindow: false, micApps: ['teams'], video: true });
  assert.ok(enriched.includes('Right now — on screen: "Meeting" in teams; also using the microphone: teams'));
  floor.decided('speak');
  floor.replyStarted();
  floor.botSpeaking(true);
  floor.stonicText('Sir?');
  mono += 0.5;
  floor.botSpeaking(false);

  // Still silent for 20s -> second and final nudge
  mono += 19.9;
  assert.equal(floor.due({ busy: false }), null);
  mono += 0.2;
  const cue2 = floor.due({ busy: false });
  assert.ok(cue2 !== null && cue2.includes('still no answer'));
  floor.decided('quiet', 'rest');

  // After max_nudges (2), no more nudges even after long silence
  mono += 60.0;
  assert.equal(floor.due({ busy: false }), null);

  // 3. Cut-in by aside conversation triggers resume after resume_after_secs once asideHoldSecs elapses
  floor.replyStarted();
  floor.botSpeaking(true);
  floor.stonicText('Main bata rahi thi ke kal subah');
  mono += 1.0;
  floor.userSpeaking(true);
  floor.botSpeaking(false);
  mono += 1.0;
  floor.userSpeaking(false);
  const cutMoment = floor.heard(null);
  assert.ok(cutMoment.includes('they started while you were still speaking'));
  floor.decided('quiet', 'aside');

  // Inside asideHoldSecs (15s), due() stays quiet even though resumeAfterSecs (5s) passed
  mono += 6.0;
  assert.equal(floor.due({ busy: false }), null);
  mono += 9.5; // 15.5s since aside_at and 15.5s silence
  const resumeCue = floor.due({ busy: false });
  assert.ok(resumeCue !== null && resumeCue.includes('cut off by talk that was not meant for you'));
  floor.decided('speak');

  // 4. quiet:wait suppresses due() until next speak
  floor.userSpeaking(true);
  floor.userSpeaking(false);
  floor.heard(null);
  floor.decided('quiet', 'wait');
  const waitingMoment = floor.heard(null);
  assert.ok(waitingMoment.includes('they had asked you to wait'));
  floor.decided('quiet', 'wait');
  mono += 100;
  assert.equal(floor.due({ busy: false }), null);

  // 5. Awareness initiative question does NOT trigger floor nudges
  floor.initiative();
  floor.replyStarted();
  floor.botSpeaking(true);
  floor.stonicText('Paani piya?');
  mono += 1.0;
  floor.botSpeaking(false);
  mono += 30.0;
  assert.equal(floor.due({ busy: false }), null);
});
