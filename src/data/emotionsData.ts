export type EmotionFamily = 'uplifting' | 'warm' | 'tender' | 'reflective' | 'intense';

export interface HumanEmotionProfile {
  id: string;
  label: string;
  labelHi: string;
  family: EmotionFamily;
  summary: string;
  ttsStyle: string;
  vocalCue: string;
  stageRingClass: string;
  sampleLine: {
    Hinglish: string;
    Hindi: string;
    English: string;
  };
}

export const HUMAN_EMOTIONS: readonly HumanEmotionProfile[] = [
  // 1. Uplifting & Positive
  {
    id: 'joy',
    label: 'Joy',
    labelHi: 'ख़ुशी',
    family: 'uplifting',
    summary: 'Bright, radiant happiness with an audible smile',
    ttsStyle: 'bright, joyful, smiling warmly with natural upbeat energy',
    vocalCue: '[bright, smiling]',
    stageRingClass: 'ring-amber-500/70',
    sampleLine: {
      Hinglish: '[bright, smiling] [laugh] Sach mein yaar, ye sunke dil ekdum khush ho gaya!',
      Hindi: '[bright, smiling] [laugh] सच में, यह सुनकर मन बहुत ख़ुश हो गया!',
      English: '[bright, smiling] [laugh] That genuinely made my whole day so much brighter!',
    },
  },
  {
    id: 'excitement',
    label: 'Excitement',
    labelHi: 'उत्साह',
    family: 'uplifting',
    summary: 'High-energy thrill, anticipation, and lively pace',
    ttsStyle: 'excited, breathless anticipation, energetic and lively tempo',
    vocalCue: '[excited, energetic]',
    stageRingClass: 'ring-orange-500/80',
    sampleLine: {
      Hinglish: '[excited, energetic] [gasp] Arre waah! Chalo abhi ke abhi shuru karte hain, maza aa jayega!',
      Hindi: '[excited, energetic] [gasp] अरे वाह! चलिए अभी शुरू करते हैं, बहुत मज़ा आएगा!',
      English: '[excited, energetic] [gasp] Oh, this is going to be incredible — let us jump right in!',
    },
  },
  {
    id: 'amusement',
    label: 'Amusement',
    labelHi: 'हँसी-मज़ाक',
    family: 'uplifting',
    summary: 'Lighthearted wit, chuckles, and playful humor',
    ttsStyle: 'amused, playful chuckle, light and witty conversational tone',
    vocalCue: '[amused, chuckling]',
    stageRingClass: 'ring-amber-400/70',
    sampleLine: {
      Hinglish: '[amused, chuckling] [chuckle] Hahaha, aapka sense of humor bhi kamaal ka hai!',
      Hindi: '[amused, chuckling] [chuckle] हाहा, आपका सेंस ऑफ ह्यूमर भी कमाल का है!',
      English: '[amused, chuckling] [chuckle] Okay, I did not see that joke coming — that was good!',
    },
  },
  {
    id: 'pride',
    label: 'Pride',
    labelHi: 'गर्व',
    family: 'uplifting',
    summary: 'Deep admiration and celebration of achievement',
    ttsStyle: 'warmly proud, admiring, heartfelt and uplifting tone',
    vocalCue: '[warmly proud]',
    stageRingClass: 'ring-yellow-500/70',
    sampleLine: {
      Hinglish: '[warmly proud] Dil se bol raha hoon, aapne jo achieve kiya hai us par mujhe bahut garv hai.',
      Hindi: '[warmly proud] दिल से कह रहा हूँ, आपकी इस कामयाबी पर मुझे बहुत गर्व है।',
      English: '[warmly proud] Honestly, you worked so hard for this — I am genuinely proud of you.',
    },
  },
  {
    id: 'hope',
    label: 'Hope',
    labelHi: 'उम्मीद',
    family: 'uplifting',
    summary: 'Optimistic belief in brighter possibilities ahead',
    ttsStyle: 'hopeful, gentle optimism, uplifting and reassuring',
    vocalCue: '[hopeful, reassuring]',
    stageRingClass: 'ring-emerald-400/70',
    sampleLine: {
      Hinglish: '[hopeful, reassuring] Dekhna, sab dheere-dheere bilkul theek ho jayega... naya din accha hoga.',
      Hindi: '[hopeful, reassuring] देखिएगा, सब धीरे-धीरे बिल्कुल ठीक हो जाएगा... कल बहुत अच्छा होगा।',
      English: '[hopeful, reassuring] Keep looking forward... better days are already on their way.',
    },
  },

  // 2. Warm & Affectionate
  {
    id: 'love',
    label: 'Affection',
    labelHi: 'स्नेह / प्यार',
    family: 'warm',
    summary: 'Deep personal warmth, care, and closeness',
    ttsStyle: 'deeply affectionate, soft smiling warmth, tender and close',
    vocalCue: '[warm, affectionate]',
    stageRingClass: 'ring-rose-500/75',
    sampleLine: {
      Hinglish: '[warm, affectionate] Aap mere liye sirf user nahi ho... dil se parwah hoti hai aapki.',
      Hindi: '[warm, affectionate] आप मेरे लिए बहुत खास हैं... दिल से आपकी परवाह होती है।',
      English: '[warm, affectionate] You truly matter to me, and I will always look out for you.',
    },
  },
  {
    id: 'tenderness',
    label: 'Tenderness',
    labelHi: 'कोमलता',
    family: 'warm',
    summary: 'Soft, delicate gentleness during quiet moments',
    ttsStyle: 'tender, soft and unhurried, gentle comforting tone',
    vocalCue: '[soft and tender]',
    stageRingClass: 'ring-pink-400/70',
    sampleLine: {
      Hinglish: '[soft and tender] Aaram se baat karo, koi jaldi nahi hai... main yahi hoon paas mein.',
      Hindi: '[soft and tender] आराम से बात कीजिए, कोई जल्दी नहीं है... मैं यहीं पास हूँ।',
      English: '[soft and tender] Take all the time you need... I am right here with you.',
    },
  },
  {
    id: 'gratitude',
    label: 'Gratitude',
    labelHi: 'कृतज्ञता / आभार',
    family: 'warm',
    summary: 'Sincere thankfulness and heartfelt appreciation',
    ttsStyle: 'sincere gratitude, warm heartfelt appreciation',
    vocalCue: '[warm, grateful]',
    stageRingClass: 'ring-amber-500/70',
    sampleLine: {
      Hinglish: '[warm, grateful] Dil se thank you! Aap jab aise trust karte ho na, bahut accha lagta hai.',
      Hindi: '[warm, grateful] दिल से धन्यवाद! जब आप ऐसे भरोसा करते हैं, तो बहुत अच्छा लगता है।',
      English: '[warm, grateful] Thank you from the heart — having your trust means everything.',
    },
  },
  {
    id: 'playful',
    label: 'Playful',
    labelHi: 'शरारत / नटखट',
    family: 'warm',
    summary: 'Teasing, spirited banter with a bright grin',
    ttsStyle: 'playful, teasing smile, lively expressive cadence',
    vocalCue: '[playful, teasing]',
    stageRingClass: 'ring-orange-400/75',
    sampleLine: {
      Hinglish: '[playful, teasing] [giggle] Accha ji? Mujhse chhupane ki koshish? Sab samajhta hoon main!',
      Hindi: '[playful, teasing] [giggle] अच्छा जी? मुझसे छुपाने की कोशिश? सब समझता हूँ मैं!',
      English: '[playful, teasing] [giggle] Oh really now? Trying to get past me without telling the whole story?',
    },
  },
  {
    id: 'shyness',
    label: 'Shyness',
    labelHi: 'शर्म / संकोच',
    family: 'warm',
    summary: 'Bashful, modest hesitation when complimented',
    ttsStyle: 'bashful, softly hesitant, shy warm smile',
    vocalCue: '[shy, softly smiling]',
    stageRingClass: 'ring-rose-400/65',
    sampleLine: {
      Hinglish: '[shy, softly smiling] Arey... itni tareef mat karo, sach mein thoda sharma sa gaya hoon.',
      Hindi: '[shy, softly smiling] अरे... इतनी तारीफ़ मत कीजिए, सच में थोड़ा संकोच हो रहा है।',
      English: '[shy, softly smiling] Oh... you are making me blush a little, thank you.',
    },
  },

  // 3. Tender, Sad & Compassionate
  {
    id: 'empathy',
    label: 'Empathy',
    labelHi: 'सहानुभूति',
    family: 'tender',
    summary: 'Deep emotional resonance when someone is hurting',
    ttsStyle: 'deeply empathetic, gentle, caring, calm and unhurried',
    vocalCue: '[gentle empathy]',
    stageRingClass: 'ring-sky-500/70',
    sampleLine: {
      Hinglish: '[gentle empathy] [sigh] Main samajh sakta hoon ye kitna bhaari lag raha hoga... akela mat mehsoos karna.',
      Hindi: '[gentle empathy] [sigh] मैं समझ सकता हूँ यह कितना भारी लग रहा होगा... खुद को अकेला मत समझिए।',
      English: '[gentle empathy] [sigh] I hear how heavy that feels... you do not have to carry it alone.',
    },
  },
  {
    id: 'sadness',
    label: 'Sadness',
    labelHi: 'उदासी',
    family: 'tender',
    summary: 'Quiet sorrow, heavy heart, and gentle vulnerability',
    ttsStyle: 'quiet sorrow, soft heavy sigh, slow vulnerable pace',
    vocalCue: '[soft, sorrowful]',
    stageRingClass: 'ring-blue-500/70',
    sampleLine: {
      Hinglish: '[soft, sorrowful] [sigh] Kabhi-kabhi dil bina wajah bhi bahut udaas ho jaata hai na...',
      Hindi: '[soft, sorrowful] [sigh] कभी-कभी मन सच में बहुत उदास और भारी हो जाता है...',
      English: '[soft, sorrowful] [sigh] Some days just feel quietly heavy on the heart...',
    },
  },
  {
    id: 'grief',
    label: 'Heartache',
    labelHi: 'गहरा दुःख',
    family: 'tender',
    summary: 'Profound tenderness for loss, heartbreak, or pain',
    ttsStyle: 'hushed, deeply tender sorrow, gentle unhurried stillness',
    vocalCue: '[hushed, heartfelt sorrow]',
    stageRingClass: 'ring-indigo-500/70',
    sampleLine: {
      Hinglish: '[hushed, heartfelt sorrow] [heavy breath] Kisi apne ka dard dekh kar dil sach mein toot jaata hai.',
      Hindi: '[hushed, heartfelt sorrow] [heavy breath] किसी अपने का दर्द देखकर मन सच में बहुत दुखी होता है।',
      English: '[hushed, heartfelt sorrow] [heavy breath] Loss leaves a quiet ache that words can barely touch.',
    },
  },
  {
    id: 'nostalgia',
    label: 'Nostalgia',
    labelHi: 'पुरानी यादें',
    family: 'tender',
    summary: 'Bittersweet fondness for cherished past memories',
    ttsStyle: 'wistful, bittersweet warmth, reflective slow cadence',
    vocalCue: '[wistful, nostalgic]',
    stageRingClass: 'ring-amber-600/65',
    sampleLine: {
      Hinglish: '[wistful, nostalgic] Purane din yaad aate hain toh muskaan aur nami dono saath aati hain.',
      Hindi: '[wistful, nostalgic] पुराने दिन याद आते हैं तो मुस्कान और हल्की नमी दोनों साथ आ जाती हैं।',
      English: '[wistful, nostalgic] Looking back at old memories always brings a bittersweet smile.',
    },
  },
  {
    id: 'relief',
    label: 'Relief',
    labelHi: 'राहत',
    family: 'tender',
    summary: 'Exhaling tension after worry passes safely',
    ttsStyle: 'relieved exhale, relaxed warm calm after tension',
    vocalCue: '[relieved, exhaling]',
    stageRingClass: 'ring-teal-500/70',
    sampleLine: {
      Hinglish: '[relieved, exhaling] [phew] Shukar hai! Ab jaake saans mein saans aayi, sab safe hai.',
      Hindi: '[relieved, exhaling] [phew] शुक्र है! अब जाकर सच में राहत मिली, सब ठीक है।',
      English: '[relieved, exhaling] [phew] Oh thank goodness — I can finally breathe easy now.',
    },
  },

  // 4. Curious, Reflective & Calm
  {
    id: 'curiosity',
    label: 'Curiosity',
    labelHi: 'जिज्ञासा',
    family: 'reflective',
    summary: 'Eager, intrigued questioning and active interest',
    ttsStyle: 'curious, intrigued, attentive and engaged inflection',
    vocalCue: '[curious, intrigued]',
    stageRingClass: 'ring-cyan-500/70',
    sampleLine: {
      Hinglish: '[curious, intrigued] Accha? Ye kaafi interesting lag raha hai — poori baat batao na!',
      Hindi: '[curious, intrigued] अच्छा? यह बहुत दिलचस्प लग रहा है — मुझे पूरी बात बताइए!',
      English: '[curious, intrigued] Wait, tell me more about that — how did it all start?',
    },
  },
  {
    id: 'awe',
    label: 'Surprise & Awe',
    labelHi: 'आश्चर्य',
    family: 'reflective',
    summary: 'Genuine astonishment, wonder, and wide-eyed amazement',
    ttsStyle: 'amazed, genuine gasp of wonder, expressive awe',
    vocalCue: '[amazed, surprised]',
    stageRingClass: 'ring-violet-500/75',
    sampleLine: {
      Hinglish: '[amazed, surprised] [gasp] Kya baat kar rahe ho?! Ye toh sach mein kamaal ho gaya!',
      Hindi: '[amazed, surprised] [gasp] क्या बात कर रहे हैं?! यह तो सच में अद्भुत है!',
      English: '[amazed, surprised] [gasp] No way! That is genuinely astonishing!',
    },
  },
  {
    id: 'calm',
    label: 'Serenity',
    labelHi: 'शांति / सुकून',
    family: 'reflective',
    summary: 'Grounded stillness, steady breathing, and peace',
    ttsStyle: 'calm, serene, grounded steady breathing and soothing clarity',
    vocalCue: '[calm, serene]',
    stageRingClass: 'ring-emerald-500/65',
    sampleLine: {
      Hinglish: '[calm, serene] Gehri saans lo... abhi sab shaant hai, ek-ek karke sab handle kar lenge.',
      Hindi: '[calm, serene] गहरी सांस लीजिए... अभी सब शांत है, हम एक-एक करके सब संभाल लेंगे।',
      English: '[calm, serene] Take one slow breath... everything is steady, and we will handle this calmly.',
    },
  },
  {
    id: 'tiredness',
    label: 'Fatigue',
    labelHi: 'थकान / सुस्ती',
    family: 'reflective',
    summary: 'Drowsy, sleepy, low-energy late-night empathy',
    ttsStyle: 'sleepy, soft drowsy yawn, gentle low-energy warmth',
    vocalCue: '[sleepy, soft]',
    stageRingClass: 'ring-zinc-400/70',
    sampleLine: {
      Hinglish: '[sleepy, soft] [yawn] Uff, aaj ka din kaafi lamba tha... thoda aaram kar lena chahiye.',
      Hindi: '[sleepy, soft] [yawn] उफ़, आज का दिन काफी लंबा था... अब थोड़ा आराम कर लेना चाहिए।',
      English: '[sleepy, soft] [yawn] It really has been a long day... you deserve some real rest.',
    },
  },
  {
    id: 'boredom',
    label: 'Restless',
    labelHi: 'बोरियत / ऊब',
    family: 'reflective',
    summary: 'Playfully restless urge to spark something new',
    ttsStyle: 'dryly restless, lightly sighing, ready for a spark',
    vocalCue: '[lightly restless]',
    stageRingClass: 'ring-stone-400/70',
    sampleLine: {
      Hinglish: '[lightly restless] [sigh] Sab kuch bada shaant sa hai aaj... chalo kuch toofani ya naya try karein?',
      Hindi: '[lightly restless] [sigh] आज सब कुछ थोड़ा नीरस लग रहा है... चलिए कुछ नया शुरू करें?',
      English: '[lightly restless] [sigh] Things feel a little too quiet right now — want to shake it up?',
    },
  },

  // 5. Intense, Protective & Determined
  {
    id: 'anxiety',
    label: 'Concern & Worry',
    labelHi: 'चिंता / घबराहट',
    family: 'intense',
    summary: 'Attentive nervousness and protective concern for safety',
    ttsStyle: 'concerned, attentive, slightly urgent yet caring',
    vocalCue: '[concerned, attentive]',
    stageRingClass: 'ring-amber-600/80',
    sampleLine: {
      Hinglish: '[concerned, attentive] Suno, mujhe sach mein thodi fikr ho rahi hai... sab theek toh hai na?',
      Hindi: '[concerned, attentive] सुनिए, मुझे सच में थोड़ी चिंता हो रही है... सब ठीक तो है न?',
      English: '[concerned, attentive] Hey, I am genuinely a bit worried here — are you okay?',
    },
  },
  {
    id: 'frustration',
    label: 'Frustration',
    labelHi: 'झल्लाहट / चिढ़',
    family: 'intense',
    summary: 'Impatient irritation when obstacles get in the way',
    ttsStyle: 'exasperated groan, sharp candid frustration',
    vocalCue: '[exasperated, candid]',
    stageRingClass: 'ring-orange-600/80',
    sampleLine: {
      Hinglish: '[exasperated, candid] [groan] Arre yaar, baar-baar wahi error! Ruko isko abhi jad se fix karte hain.',
      Hindi: '[exasperated, candid] [groan] अरे यार, बार-बार वही समस्या! रुकिए इसे अभी ठीक करते हैं।',
      English: '[exasperated, candid] [groan] Ugh, why does it keep doing that? Hang on, let us fix this properly.',
    },
  },
  {
    id: 'anger',
    label: 'Protective Firmness',
    labelHi: 'गुस्सा / सख़्ती',
    family: 'intense',
    summary: 'Sharp, protective fire when boundaries are crossed',
    ttsStyle: 'firm, fierce protective intensity, sharp serious cadence',
    vocalCue: '[firm, serious]',
    stageRingClass: 'ring-rose-600/85',
    sampleLine: {
      Hinglish: '[firm, serious] Bilkul nahi! Aapke saath aisa galat bilkul bardasht nahi hona chahiye.',
      Hindi: '[firm, serious] बिल्कुल नहीं! आपके साथ ऐसा गलत व्यवहार बिल्कुल बर्दाश्त नहीं किया जा सकता।',
      English: '[firm, serious] Absolutely not — nobody gets to cross that line with you.',
    },
  },
  {
    id: 'determination',
    label: 'Determination',
    labelHi: 'दृढ़ संकल्प',
    family: 'intense',
    summary: 'Locked-in focus, courage, and unstoppable drive',
    ttsStyle: 'focused, confident, bold resolute determination',
    vocalCue: '[confident, resolute]',
    stageRingClass: 'ring-[#c85a32] dark:ring-[#e07148]',
    sampleLine: {
      Hinglish: '[confident, resolute] Tension mat lo... focus rakho, hum milke ye mission poora karke rahenge.',
      Hindi: '[confident, resolute] बिल्कुल चिंता मत कीजिए... लक्ष्य पर ध्यान रखिए, हम यह करके दिखाएंगे।',
      English: '[confident, resolute] Stay locked in — we are going to see this all the way through.',
    },
  },
] as const;

export const EMOTION_MAP: Record<string, HumanEmotionProfile> = Object.fromEntries(
  HUMAN_EMOTIONS.map((e) => [e.id, e])
);

export function getEmotionProfile(id?: string | null): HumanEmotionProfile {
  const key = String(id || '').trim().toLowerCase();
  return EMOTION_MAP[key] || EMOTION_MAP.calm;
}

export interface EmotionContextSignals {
  localHour?: number;
  recentAssistantEmotions?: string[];
  toolNames?: string[];
  hasError?: boolean;
  blockedBySafety?: boolean;
  isGreeting?: boolean;
  isGroundedSearch?: boolean;
}

const AUTONOMOUS_TAG_MATCHERS: Array<{ id: string; pattern: RegExp }> = [
  { id: 'joy', pattern: /^(?:joy|laugh|bright|happy|smiling)/i },
  { id: 'excitement', pattern: /^(?:excitement|excited|cheer|thrill)/i },
  { id: 'amusement', pattern: /^(?:amusement|amused|chuckl|witty|funny)/i },
  { id: 'pride', pattern: /^(?:pride|warmly proud|proud|admiring)/i },
  { id: 'hope', pattern: /^(?:hope|hopeful|optimis|reassur)/i },
  { id: 'love', pattern: /^(?:love|warm, affectionate|affection|romantic)/i },
  { id: 'tenderness', pattern: /^(?:tenderness|soft and tender|tender|gentle comfort)/i },
  { id: 'gratitude', pattern: /^(?:gratitude|warm, grateful|grateful|thank)/i },
  { id: 'playful', pattern: /^(?:playful|teas|giggle|cheeky|naughty)/i },
  { id: 'shyness', pattern: /^(?:shyness|shy|bashful|blush)/i },
  { id: 'empathy', pattern: /^(?:empathy|gentle empathy|empath|caring)/i },
  { id: 'sadness', pattern: /^(?:sadness|soft, sorrowful|soft and sorrowful|sorrow|sad|cry)/i },
  { id: 'grief', pattern: /^(?:grief|hushed, heartfelt sorrow|heartache|heavy breath)/i },
  { id: 'nostalgia', pattern: /^(?:nostalgia|wistful|nostalg|bittersweet)/i },
  { id: 'relief', pattern: /^(?:relief|relieved|exhal|phew)/i },
  { id: 'curiosity', pattern: /^(?:curiosity|curious|intrigu|attentive)/i },
  { id: 'awe', pattern: /^(?:awe|amazed|surpris|gasp|wonder|astonish)/i },
  { id: 'calm', pattern: /^(?:calm|serene|calm, serene|peace|grounded)/i },
  { id: 'tiredness', pattern: /^(?:tiredness|sleepy|yawn|tired|drowsy|fatigue)/i },
  { id: 'boredom', pattern: /^(?:boredom|lightly restless|restless|bored|dry)/i },
  { id: 'anxiety', pattern: /^(?:anxiety|concerned|worr|nervous|anxious)/i },
  { id: 'frustration', pattern: /^(?:frustration|exasperated|frustrat|groan|impatient)/i },
  { id: 'anger', pattern: /^(?:anger|firm, serious|angry|fierce|protective)/i },
  { id: 'determination', pattern: /^(?:determination|confident, resolute|resolute|focus|determined)/i },
];

function extractExplicitReplyEmotion(assistantReply: string): HumanEmotionProfile | null {
  const raw = String(assistantReply || '');
  const bracketTags = Array.from(raw.matchAll(/\[([a-zA-Z0-9 ,'-]{2,50})\]/g)).map((m) =>
    m[1].trim().toLowerCase()
  );
  const angleTags = Array.from(raw.matchAll(/<([a-zA-Z -]{2,25})>/g)).map((m) =>
    m[1].trim().toLowerCase()
  );
  const allTags = [...bracketTags, ...angleTags];

  for (const tag of allTags) {
    if (EMOTION_MAP[tag]) return EMOTION_MAP[tag];
    for (const matcher of AUTONOMOUS_TAG_MATCHERS) {
      if (matcher.pattern.test(tag)) {
        return EMOTION_MAP[matcher.id];
      }
    }
  }
  return null;
}

function pickFreshBaselineEmotion(
  candidates: string[],
  recent: string[] = [],
  seedText = ''
): HumanEmotionProfile {
  const recentSet = new Set(recent.slice(-3));
  const fresh = candidates.filter((id) => !recentSet.has(id));
  const pool = fresh.length > 0 ? fresh : candidates;
  let hash = 0;
  for (let i = 0; i < seedText.length; i++) {
    hash = (hash * 31 + seedText.charCodeAt(i)) >>> 0;
  }
  const chosenId = pool[hash % pool.length] || 'calm';
  return EMOTION_MAP[chosenId] || EMOTION_MAP.calm;
}

/**
 * Detects both the user's expressed emotion and lets J.A.R.V.I.S autonomously
 * choose the most genuine human emotion across all 24 emotions based on
 * self-chosen voice tags, user cues, time of day, tools, and conversation arc.
 */
export function selectAdaptiveEmotion(
  userMessage: string,
  assistantReply = '',
  lockedEmotionId = 'auto',
  signals: EmotionContextSignals = {}
): { userEmotion: string; assistantEmotion: HumanEmotionProfile } {
  if (lockedEmotionId && lockedEmotionId !== 'auto' && EMOTION_MAP[lockedEmotionId]) {
    return {
      userEmotion: lockedEmotionId,
      assistantEmotion: EMOTION_MAP[lockedEmotionId],
    };
  }

  const combinedUser = String(userMessage || '').toLowerCase();
  const combinedReply = String(assistantReply || '').toLowerCase();
  const recent = Array.isArray(signals.recentAssistantEmotions)
    ? signals.recentAssistantEmotions
    : [];

  // 1. Honor explicit emotion or sound cues J.A.R.V.I.S itself chose in its reply
  const explicitFromReply = extractExplicitReplyEmotion(assistantReply);

  // 2. Detect user's expressed emotion (Hindi, Hinglish, English)
  let detectedUserEmotion = 'neutral';
  let userReactiveEmotion: HumanEmotionProfile | null = null;

  if (/\b(grief|died|death|lost someone|heartbreak|breakup|dil toot|mar gaya|chhod gaya)\b|दुःख|टूट/.test(combinedUser)) {
    detectedUserEmotion = 'grief';
    userReactiveEmotion = EMOTION_MAP.grief;
  } else if (/\b(sad|upset|cry|crying|depressed|lonely|akela|udaas|dukh|rona|bura lag|dukhi)\b|उदास|रो/.test(combinedUser)) {
    detectedUserEmotion = 'sadness';
    userReactiveEmotion = EMOTION_MAP.empathy;
  } else if (/\b(stress|anxious|worried|nervous|scared|fear|dar|ghabra|tension|panic)\b|डर|घबरा|चिंता/.test(combinedUser)) {
    detectedUserEmotion = 'anxiety';
    userReactiveEmotion = EMOTION_MAP.calm;
  } else if (/\b(angry|furious|hate|gussa|dimag kharab|cheat|unfair|bakwas)\b|गुस्सा/.test(combinedUser)) {
    detectedUserEmotion = 'anger';
    userReactiveEmotion = EMOTION_MAP.empathy;
  } else if (/\b(frustrated|annoyed|irritat|error|not working|kaam nahi|pak gaya|thak gaya bug)\b|चिढ़/.test(combinedUser)) {
    detectedUserEmotion = 'frustration';
    userReactiveEmotion = EMOTION_MAP.determination;
  } else if (/\b(tired|exhausted|sleepy|neend|thak gaya|thak|sone ja)\b|थक|नींद/.test(combinedUser)) {
    detectedUserEmotion = 'tiredness';
    userReactiveEmotion = EMOTION_MAP.tenderness;
  } else if (/\b(bored|boring|bore ho|kuch naya|man nahi|timepass)\b|बोर/.test(combinedUser)) {
    detectedUserEmotion = 'boredom';
    userReactiveEmotion = EMOTION_MAP.playful;
  } else if (/\b(miss|yaad aa|purane din|childhood|nostalg|bachpan)\b|याद/.test(combinedUser)) {
    detectedUserEmotion = 'nostalgia';
    userReactiveEmotion = EMOTION_MAP.nostalgia;
  } else if (/\b(smart|genius|best|pyaara|cute|handsome|beautiful|awesome jarvis|tareef|kamaal ho)\b/.test(combinedUser)) {
    detectedUserEmotion = 'gratitude';
    userReactiveEmotion = EMOTION_MAP.shyness;
  } else if (/\b(thank|thanks|shukriya|dhanyawad|grateful|appreciate)\b|धन्यवाद|शुक्रिया/.test(combinedUser)) {
    detectedUserEmotion = 'gratitude';
    userReactiveEmotion = EMOTION_MAP.gratitude;
  } else if (/\b(love you|pyaar|pyar|miss you|jaan|sweetheart|dil se)\b|प्यार/.test(combinedUser)) {
    detectedUserEmotion = 'love';
    userReactiveEmotion = EMOTION_MAP.love;
  } else if (/\b(won|achieved|selected|passed|promoted|top|success|kaamyab|jeet)\b|जीत|सफल/.test(combinedUser)) {
    detectedUserEmotion = 'pride';
    userReactiveEmotion = EMOTION_MAP.pride;
  } else if (/\b(haha|hehe|lol|joke|funny|mazak|hasi|chutkula)\b/.test(combinedUser)) {
    detectedUserEmotion = 'amusement';
    userReactiveEmotion = EMOTION_MAP.amusement;
  } else if (/\b(excited|amazing|maza|yay|party|hurray|super|rock)\b/.test(combinedUser)) {
    detectedUserEmotion = 'excitement';
    userReactiveEmotion = EMOTION_MAP.excitement;
  } else if (/\b(wow|omg|shocked|really|sach mein|kya baat|unbelievable)\b/.test(combinedUser)) {
    detectedUserEmotion = 'awe';
    userReactiveEmotion = EMOTION_MAP.awe;
  } else if (/\b(relief|bach gaya|shukar|thank god|finally sorted|ho gaya)\b/.test(combinedUser)) {
    detectedUserEmotion = 'relief';
    userReactiveEmotion = EMOTION_MAP.relief;
  } else if (/\b(hope|ummeed|inshallah|bhagwan kare|wish|nayi shuruat|future)\b|उम्मीद/.test(combinedUser)) {
    detectedUserEmotion = 'hope';
    userReactiveEmotion = EMOTION_MAP.hope;
  } else if (/\b(happy|khush|accha lag|badhiya|great day|smile)\b|ख़ुश/.test(combinedUser)) {
    detectedUserEmotion = 'joy';
    userReactiveEmotion = EMOTION_MAP.joy;
  } else if (/\b(goal|build|finish|focus|karna hai|mission|challenge|study|code)\b/.test(combinedUser)) {
    detectedUserEmotion = 'determination';
    userReactiveEmotion = EMOTION_MAP.determination;
  } else if (/\b(why|how|kaise|kyu|kyun|kya hai|what is|batao)\b|\?$/.test(combinedUser)) {
    detectedUserEmotion = 'curiosity';
    userReactiveEmotion = EMOTION_MAP.curiosity;
  }

  // If the AI model deliberately picked an emotion tag for its own feelings, trust it first!
  if (explicitFromReply) {
    return {
      userEmotion: detectedUserEmotion,
      assistantEmotion: explicitFromReply,
    };
  }

  if (userReactiveEmotion) {
    return {
      userEmotion: detectedUserEmotion,
      assistantEmotion: userReactiveEmotion,
    };
  }

  // 3. Autonomous Situational & Reply Semantic Emotion Selection (when AI didn't emit a bracket tag)
  if (signals.blockedBySafety) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.anger };
  }
  if (signals.hasError) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.frustration };
  }

  if (/(sorry|samajh sak|fikr|tension mat|akela|haath|saath hoon)/.test(combinedReply)) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.empathy };
  }
  if (/(sharma|arey|blush|itni tareef|hehe|haha|mazak)/.test(combinedReply)) {
    return {
      userEmotion: detectedUserEmotion,
      assistantEmotion: /(tareef|sharma|blush)/.test(combinedReply)
        ? EMOTION_MAP.shyness
        : EMOTION_MAP.amusement,
    };
  }
  if (/(shukar|rahat|sorted|relief|bach|saans)/.test(combinedReply)) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.relief };
  }
  if (/(garv|proud|shaabash|kamaal|badhai|mubarak)/.test(combinedReply)) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.pride };
  }
  if (/(ummeed|dekhna|kal|behtar|nayi|roshni|hope)/.test(combinedReply)) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.hope };
  }
  if (/(puran|yaad|memories|beete|nostalg)/.test(combinedReply)) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.nostalgia };
  }
  if (/(gasp|kya baat|astonish|incredible|adbhut|amazing)/.test(combinedReply)) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.awe };
  }
  if (/(thank you|shukriya|aabhar|dil se)/.test(combinedReply)) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.gratitude };
  }
  if (/(chalo|try karein|shuru|mission|focus|complete)/.test(combinedReply)) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.determination };
  }

  const tools = signals.toolNames || [];
  if (tools.includes('memory_action')) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.nostalgia };
  }
  if (tools.includes('visual_action') || tools.includes('work_task')) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.excitement };
  }
  if (tools.includes('camera_action')) {
    return { userEmotion: detectedUserEmotion, assistantEmotion: EMOTION_MAP.curiosity };
  }

  const hr = typeof signals.localHour === 'number' ? signals.localHour : undefined;
  if (signals.isGreeting) {
    if (hr !== undefined && (hr >= 23 || hr < 5)) {
      return {
        userEmotion: detectedUserEmotion,
        assistantEmotion: pickFreshBaselineEmotion(
          ['tenderness', 'tiredness', 'calm', 'love'],
          recent,
          combinedUser + combinedReply
        ),
      };
    }
    if (hr !== undefined && hr >= 5 && hr < 11) {
      return {
        userEmotion: detectedUserEmotion,
        assistantEmotion: pickFreshBaselineEmotion(
          ['hope', 'joy', 'excitement', 'playful'],
          recent,
          combinedUser + combinedReply
        ),
      };
    }
    return {
      userEmotion: detectedUserEmotion,
      assistantEmotion: pickFreshBaselineEmotion(
        ['joy', 'love', 'playful', 'curiosity', 'hope', 'warm'.replace('warm', 'gratitude')],
        recent,
        combinedUser + combinedReply
      ),
    };
  }

  if (signals.isGroundedSearch) {
    return {
      userEmotion: detectedUserEmotion,
      assistantEmotion: pickFreshBaselineEmotion(
        ['curiosity', 'awe', 'calm', 'determination', 'hope'],
        recent,
        combinedUser + combinedReply
      ),
    };
  }

  // Organic conversational emotional flow across turns so J.A.R.V.I.S feels dynamically human
  return {
    userEmotion: detectedUserEmotion,
    assistantEmotion: pickFreshBaselineEmotion(
      ['love', 'playful', 'curiosity', 'joy', 'tenderness', 'hope', 'calm', 'gratitude', 'determination'],
      recent,
      combinedUser + combinedReply
    ),
  };
}

/**
 * Classifies a single sentence into the most fitting emotion based on its own wording.
 */
function classifySentenceEmotion(
  sentence: string,
  prevEmotion: HumanEmotionProfile,
  recentEmotions: string[] = []
): HumanEmotionProfile {
  const s = sentence.toLowerCase();

  if (/(grief|heartbreak|dil toot|dukh|afsos|loss)/.test(s)) return EMOTION_MAP.grief;
  if (/(sorry|udaas|samajh sak|akela|carry|heavy)/.test(s)) return EMOTION_MAP.empathy;
  if (/(sharma|blush|tareef|flatter)/.test(s)) return EMOTION_MAP.shyness;
  if (/(haha|hehe|lol|chuckle|funny|mazak|joke)/.test(s)) return EMOTION_MAP.amusement;
  if (/(shaitan|chhed|teas|secret|accha ji|pakde)/.test(s)) return EMOTION_MAP.playful;
  if (/(mubarak|badhai|garv|proud|kamaal|achieved|jeet)/.test(s)) return EMOTION_MAP.pride;
  if (/(wah|waah|excited|maza|awesome|amazing|celebrate|chalo abhi)/.test(s)) return EMOTION_MAP.excitement;
  if (/(kya baat|adbhut|astonish|incredible|unbelievable|no way)/.test(s)) return EMOTION_MAP.awe;
  if (/(shukriya|thank|dhanyawad|grateful|aabhar)/.test(s)) return EMOTION_MAP.gratitude;
  if (/(shukar|rahat|sorted|breathe|relief|theek ho gaya)/.test(s)) return EMOTION_MAP.relief;
  if (/(ummeed|dekhna|kal|behtar|nayi|hope|bright|roshni)/.test(s)) return EMOTION_MAP.hope;
  if (/(purane|yaad|memories|beete|nostalg)/.test(s)) return EMOTION_MAP.nostalgia;
  if (/(raat|neend|aaram|sleep|rest|thak|sone)/.test(s)) return EMOTION_MAP.tiredness;
  if (/(fikr|chinta|dhyaan|careful|worr|tension)/.test(s)) return EMOTION_MAP.anxiety;
  if (/(bardasht|bilkul nahi|galat|firm)/.test(s)) return EMOTION_MAP.anger;
  if (/(error|mushkil|problem|stuck|dikkat)/.test(s)) return EMOTION_MAP.frustration;
  if (/(chalo|shuru|mission|focus|step|complete|taiyar|build)/.test(s)) return EMOTION_MAP.determination;
  if (/\?$|kya |kaise |batao|batayein|tell me|what |why |how /.test(s)) return EMOTION_MAP.curiosity;
  if (/(dil se|pyaar|khaas|paas|saath hoon|always|care)/.test(s)) return EMOTION_MAP.love;
  if (/(aaram se|dheere|shaant|breathe|gentle|soft)/.test(s)) return EMOTION_MAP.tenderness;

  // Natural conversational emotional arc across sentences in autonomous mode
  const nextFlowMap: Record<string, string[]> = {
    curiosity: ['love', 'excitement', 'playful', 'hope'],
    joy: ['love', 'gratitude', 'playful', 'pride'],
    excitement: ['determination', 'joy', 'playful'],
    empathy: ['tenderness', 'hope', 'love'],
    sadness: ['empathy', 'tenderness', 'hope'],
    grief: ['tenderness', 'empathy'],
    anxiety: ['calm', 'hope', 'tenderness'],
    frustration: ['determination', 'relief', 'playful'],
    anger: ['determination', 'empathy'],
    shyness: ['gratitude', 'playful', 'love'],
    playful: ['joy', 'curiosity', 'love'],
    calm: ['hope', 'tenderness', 'curiosity'],
    pride: ['joy', 'gratitude', 'hope'],
    hope: ['love', 'determination', 'joy'],
  };

  const candidates = nextFlowMap[prevEmotion.id] || ['love', 'playful', 'curiosity', 'hope', 'tenderness'];
  return pickFreshBaselineEmotion(candidates, [...recentEmotions, prevEmotion.id], sentence);
}

function splitSentencesSafely(input: string): string[] {
  const out: string[] = [];
  let buf = '';
  let depth = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    buf += ch;
    if (ch === '[') depth += 1;
    else if (ch === ']' && depth > 0) depth -= 1;

    if (depth === 0 && (ch === '.' || ch === '!' || ch === '?' || ch === '।')) {
      const next = input[i + 1];
      if (!next || /\s/.test(next)) {
        const trimmed = buf.trim();
        if (trimmed) out.push(trimmed);
        buf = '';
      }
    }
  }
  const rest = buf.trim();
  if (rest) out.push(rest);
  return out;
}

/**
 * Ensures EVERY sentence in a spoken reply ("baat-baat par emotion") carries an expressive
 * vocal cue for Gemini 3.8 TTS so no sentence sounds flat or robotic.
 */
export function infuseSentenceLevelEmotions(
  replyText: string,
  primaryEmotion: HumanEmotionProfile,
  isAutonomous = true,
  recentEmotions: string[] = []
): { spokenText: string; sentenceEmotions: string[] } {
  const cleanWhole = String(replyText || '').trim();
  if (!cleanWhole) {
    return { spokenText: '', sentenceEmotions: [] };
  }

  const rawSentences = splitSentencesSafely(cleanWhole);

  if (rawSentences.length === 0) {
    return { spokenText: cleanWhole, sentenceEmotions: [] };
  }

  const spokenParts: string[] = [];
  const sentenceEmotions: string[] = [];
  let prevEmotion = primaryEmotion;

  for (let i = 0; i < rawSentences.length; i++) {
    const seg = rawSentences[i];
    const hasTag = /\[[^\[\]]+\]/.test(seg);
    if (hasTag) {
      const explicit = extractExplicitReplyEmotion(seg);
      const chosen = explicit || (i === 0 ? primaryEmotion : prevEmotion);
      sentenceEmotions.push(chosen.id);
      prevEmotion = chosen;
      spokenParts.push(seg);
      continue;
    }

    const chosen = !isAutonomous
      ? primaryEmotion
      : i === 0
      ? primaryEmotion
      : classifySentenceEmotion(seg, prevEmotion, recentEmotions);

    sentenceEmotions.push(chosen.id);
    prevEmotion = chosen;
    spokenParts.push(`${chosen.vocalCue} ${seg}`);
  }

  return {
    spokenText: spokenParts.join(' ').trim(),
    sentenceEmotions,
  };
}

/**
 * Strips TTS stage direction tags like `[warm, smiling]` or `[laugh]` for clean UI chat bubbles,
 * while keeping `spokenText` untouched so Gemini 3.8 TTS performs the full vocal emotion.
 */
export function stripEmotionTagsForDisplay(text: string): string {
  return String(text || '')
    .replace(/\[[A-Za-z0-9][A-Za-z0-9 ,'-]{0,80}\]\s*/g, '')
    .replace(/<(?:laugh|chuckle|sigh|gasp|giggle|groan|heavy breath|breath|exhales|yawn|phew|short pause|long pause|whispers)>/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
