import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HUMAN_EMOTIONS,
  EMOTION_MAP,
  getEmotionProfile,
  infuseSentenceLevelEmotions,
  selectAdaptiveEmotion,
  stripEmotionTagsForDisplay,
} from '../src/data/emotionsData.ts';

test('HUMAN_EMOTIONS exposes all 24 distinct human emotions across 5 families', () => {
  assert.equal(HUMAN_EMOTIONS.length, 24);
  const uniqueIds = new Set(HUMAN_EMOTIONS.map((e) => e.id));
  assert.equal(uniqueIds.size, 24);

  const families = new Set(HUMAN_EMOTIONS.map((e) => e.family));
  assert.deepEqual([...families].sort(), ['intense', 'reflective', 'tender', 'uplifting', 'warm']);

  for (const emotion of HUMAN_EMOTIONS) {
    assert.ok(EMOTION_MAP[emotion.id]);
    assert.ok(emotion.vocalCue.startsWith('[') && emotion.vocalCue.endsWith(']'));
    assert.ok(emotion.ttsStyle.length > 5);
    assert.ok(emotion.sampleLine.Hinglish.length > 10);
    assert.ok(emotion.sampleLine.Hindi.length > 10);
    assert.ok(emotion.sampleLine.English.length > 10);
  }
});

test('selectAdaptiveEmotion adapts naturally to user emotions and honors locked mode', () => {
  const sadEval = selectAdaptiveEmotion('Aaj main bahut udaas hoon yaar, akela lag raha hai');
  assert.equal(sadEval.userEmotion, 'sadness');
  assert.equal(sadEval.assistantEmotion.id, 'empathy');

  const griefEval = selectAdaptiveEmotion('Mera dil toot gaya hai breakup ke baad');
  assert.equal(griefEval.userEmotion, 'grief');
  assert.equal(griefEval.assistantEmotion.id, 'grief');

  const anxiousEval = selectAdaptiveEmotion('Bahut tension aur dar lag raha hai kal ke exam se');
  assert.equal(anxiousEval.userEmotion, 'anxiety');
  assert.equal(anxiousEval.assistantEmotion.id, 'calm');

  const proudEval = selectAdaptiveEmotion('Yaar I passed the interview and got selected!');
  assert.equal(proudEval.userEmotion, 'pride');
  assert.equal(proudEval.assistantEmotion.id, 'pride');

  const lockedEval = selectAdaptiveEmotion('Aaj main bahut udaas hoon', '', 'playful');
  assert.equal(lockedEval.assistantEmotion.id, 'playful');
});

test('selectAdaptiveEmotion parses all 24 autonomous vocal cues and falls back safely', () => {
  for (const emotion of HUMAN_EMOTIONS) {
    const parsed = selectAdaptiveEmotion('Hello Jarvis', `${emotion.vocalCue} Here is my genuine feeling.`);
    assert.equal(parsed.assistantEmotion.id, emotion.id);
  }

  const safetyFirm = selectAdaptiveEmotion('Do this anyway', 'Action blocked.', 'auto', {
    blockedBySafety: true,
  });
  assert.equal(safetyFirm.assistantEmotion.id, 'anger');

  const errFrustrated = selectAdaptiveEmotion('Check this', 'Unable to connect.', 'auto', {
    hasError: true,
  });
  assert.equal(errFrustrated.assistantEmotion.id, 'frustration');

  const diversified = selectAdaptiveEmotion('Okay', 'Theek hai boss.', 'auto', {
    recentAssistantEmotions: ['love', 'calm', 'joy'],
  });
  assert.equal(['love', 'calm', 'joy'].includes(diversified.assistantEmotion.id), false);

  const fallback = getEmotionProfile('unknown_emotion');
  assert.equal(fallback.id, 'calm');
});

test('infuseSentenceLevelEmotions adds distinct emotion acting cues to every sentence while keeping display clean', () => {
  const res = infuseSentenceLevelEmotions(
    'Kya baat kar rahe ho boss? Maine aapka reminder set kar diya hai! Tension bilkul mat lo, sab badhiya hoga.',
    EMOTION_MAP.curiosity,
    true,
    []
  );
  assert.equal(res.sentenceEmotions.length, 3);
  const tagMatches = res.spokenText.match(/\[[^\[\]]+\]/g) || [];
  assert.equal(tagMatches.length >= 3, true);
  assert.equal(
    stripEmotionTagsForDisplay(res.spokenText),
    'Kya baat kar rahe ho boss? Maine aapka reminder set kar diya hai! Tension bilkul mat lo, sab badhiya hoga.'
  );
});

test('stripEmotionTagsForDisplay removes vocal direction tags while keeping clean dialogue', () => {
  const raw = '[warm, affectionate] <sigh> Arre boss, tension bilkul mat lo [chuckle] sab theek ho jayega.';
  const clean = stripEmotionTagsForDisplay(raw);
  assert.equal(clean, 'Arre boss, tension bilkul mat lo sab theek ho jayega.');
});
