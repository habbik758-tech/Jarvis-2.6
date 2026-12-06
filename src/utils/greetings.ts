/**
 * J.A.R.V.I.S 2.0 — Natural & Dynamic Greeting Personality Engine
 * Generates randomized, non-repeating, time-aware (morning, afternoon, evening, night),
 * and language-aware (Hindi, Hinglish, English) human-like greetings across 5 distinct moods:
 * Friendly, Professional, Funny & Playful, Caring, and Confident & Intelligent.
 */

export type GreetingMood =
  | 'friendly'
  | 'professional'
  | 'playful'
  | 'caring'
  | 'confident';

const recentGreetingsMemory: string[] = [];
let lastMoodUsed: GreetingMood | null = null;

export function getTimeOfDaySalutation(clientHour?: number): {
  period: 'morning' | 'afternoon' | 'evening' | 'night';
  en: string;
  hi: string;
  hinglish: string;
} {
  let hour =
    typeof clientHour === 'number' && clientHour >= 0 && clientHour <= 23
      ? clientHour
      : new Date().getHours();

  if (typeof clientHour !== 'number') {
    try {
      const istHourStr = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        hour12: false,
      }).format(new Date());
      const parsed = parseInt(istHourStr, 10);
      if (!Number.isNaN(parsed)) {
        hour = parsed % 24;
      }
    } catch (_e) {
      // Fallback to local system hour
    }
  }

  if (hour >= 5 && hour < 12) {
    return {
      period: 'morning',
      en: 'Good morning',
      hi: 'सुप्रभात',
      hinglish: 'Good morning',
    };
  }
  if (hour >= 12 && hour < 17) {
    return {
      period: 'afternoon',
      en: 'Good afternoon',
      hi: 'नमस्कार',
      hinglish: 'Good afternoon',
    };
  }
  if (hour >= 17 && hour < 21) {
    return {
      period: 'evening',
      en: 'Good evening',
      hi: 'शुभ संध्या',
      hinglish: 'Good evening',
    };
  }
  return {
    period: 'night',
    en: 'Good evening',
    hi: 'शुभ रात्रि',
    hinglish: 'Good evening',
  };
}

/**
 * Checks whether an input string is a greeting, wake phrase, or friendly check-in
 * (e.g., "Hello", "Hi", "Hey Jarvis", "Good morning", "Hey Jarvis kaise ho", "Hello boss").
 */
export function isPureGreetingInput(rawText: string): boolean {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/[!?.।,~"']+/g, ' ')
    .replace(/\bJ\.?\s*A\.?\s*R\.?\s*V\.?\s*I\.?\s*S\.?\b/gi, 'jarvis')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  if (!cleaned) return false;

  // Strip optional wake/address tokens like "hey jarvis", "jarvis", "boss", "ji" to inspect core phrase
  const stripped = cleaned
    .replace(
      /\b(?:hey|hello|hi|hlo|yo|oye|suno|arey|namaste|namaskar|pranam|salaam|adaab|suprabhat|good\s+morning|good\s+afternoon|good\s+evening|good\s+night|morning|afternoon|evening|night|jarvis|stonic|boss|ji|yaar|dost|sir|ma'am|madam)\b/gi,
      ' '
    )
    .replace(
      /(?:नमस्ते|नमस्कार|प्रणाम|सुप्रभात|शुभ\s+प्रभात|शुभ\s+संध्या|शुभ\s+रात्रि|हे\s+जार्विस|है\s+जार्विस|हेलो\s+जार्विस|हाय\s+जार्विस|ओये\s+जार्विस|सुनो\s+जार्विस|अरे\s+जार्विस|जार्विस|बॉस|जी|यार|दोस्त|हेलो|हाय|हे)/g,
      ' '
    )
    .replace(
      /\b(?:kya\s+haal\s+hai|kya\s+haal\s+chaal|kya\s+haal|kaise\s+ho|kaisi\s+ho|kaise\s+hain|sab\s+theek|aur\s+batao|how\s+are\s+you|how\s+are\s+you\s+doing|how's\s+it\s+going|hows\s+it\s+going|what's\s+up|whats\s+up|wassup|sup|kem\s+cho)\b/gi,
      ' '
    )
    .replace(/(?:कैसे\s+हो|कैसी\s+हो|कैसे\s+हैं|क्या\s+हाल\s+है|क्या\s+हाल\s+चाल|सब\s+ठीक)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // If stripping greeting/wake/check-in tokens leaves nothing, and input had at least one word, it's a pure greeting
  return stripped.length === 0;
}

/**
 * Automatically identifies whether the user greeted in Hindi, English, or Hinglish.
 */
export function detectGreetingLanguage(
  userInput: string,
  configuredLang: 'Hinglish' | 'Hindi' | 'English' = 'Hinglish'
): 'Hinglish' | 'Hindi' | 'English' {
  const text = String(userInput || '').trim();
  const lower = text.toLowerCase();

  if (!text) {
    return configuredLang;
  }

  // 1. Devanagari script -> Hindi (unless purely single wake word in Hinglish mode)
  if (/[\u0900-\u097F]/.test(text)) {
    const hasHindiGreetingWords =
      /(?:नमस्ते|नमस्कार|प्रणाम|सुप्रभात|शुभ|कैसे|कैसी|क्या\s+हाल)/.test(text);
    if (hasHindiGreetingWords || configuredLang === 'Hindi') {
      return 'Hindi';
    }
    return configuredLang;
  }

  // 2. Explicit Hinglish words in Latin script -> Hinglish
  if (
    /\b(kya\s+haal|kaise\s+ho|kaisi\s+ho|namaste|namaskar|pranam|suprabhat|shubh|kem\s+cho|arey|oye|suno|aur\s+batao|sab\s+theek)\b/i.test(
      lower
    )
  ) {
    return 'Hinglish';
  }

  // 3. Explicit English-only conversational greetings -> English if user asked in English or configured English
  if (
    /\b(how\s+are\s+you|how's\s+it\s+going|hows\s+it\s+going|what's\s+up|whats\s+up|good\s+morning|good\s+afternoon|good\s+evening)\b/i.test(
      lower
    ) &&
    configuredLang === 'English'
  ) {
    return 'English';
  }

  return configuredLang || 'Hinglish';
}

export function generateDynamicJarvisGreeting(options: {
  userInput?: string;
  nickname?: string;
  language?: 'Hinglish' | 'Hindi' | 'English';
  recentAssistantMessages?: string[];
  clientHour?: number;
  companionId?: 'jarvis';
}): string {
  const nickname = (options.nickname || 'boss').trim() || 'boss';
  const capNickname = nickname.charAt(0).toUpperCase() + nickname.slice(1);
  const assistantLabel = 'JARVIS';
  const assistantLabelHi = 'जार्विस';
  const userInput = String(options.userInput || '').trim();
  const lowerInput = userInput.toLowerCase();
  const targetLang = detectGreetingLanguage(userInput, options.language || 'Hinglish');
  const timeSalutation = getTimeOfDaySalutation(options.clientHour);

  // Detect specific time or check-in cues in user's greeting
  const isMorningInput =
    /\b(good\s+morning|morning|suprabhat|shubh\s+prabhat)\b/i.test(lowerInput) ||
    /(?:सुप्रभात|शुभ\s+प्रभात)/.test(userInput);
  const isAfternoonInput = /\b(good\s+afternoon|afternoon)\b/i.test(lowerInput);
  const isEveningInput =
    /\b(good\s+evening|evening|shubh\s+sandhya)\b/i.test(lowerInput) ||
    /(?:शुभ\s+संध्या)/.test(userInput);
  const isNightInput =
    /\b(good\s+night|night|shubh\s+ratri)\b/i.test(lowerInput) ||
    /(?:शुभ\s+रात्रि)/.test(userInput);
  const isHowAreYouInput =
    /\b(kaise\s+ho|kaisi\s+ho|kya\s+haal|how\s+are\s+you|how's\s+it\s+going|hows\s+it\s+going)\b/i.test(
      lowerInput
    ) || /(?:कैसे\s+हो|कैसी\s+हो|क्या\s+हाल)/.test(userInput);

  const effectiveEnTime = isMorningInput
    ? 'Good morning'
    : isAfternoonInput
    ? 'Good afternoon'
    : isEveningInput
    ? 'Good evening'
    : timeSalutation.en;

  const effectiveHiTime = isMorningInput
    ? 'सुप्रभात'
    : isEveningInput
    ? 'शुभ संध्या'
    : isNightInput
    ? 'शुभ संध्या'
    : timeSalutation.hi;

  const timeAwareFriendlyHinglish =
    timeSalutation.period === 'morning' || isMorningInput
      ? `Good morning, ${nickname}! Aaj ka din kaisa shuru ho raha hai? Aaj kya plan hai?`
      : timeSalutation.period === 'afternoon' || isAfternoonInput
      ? `Good afternoon, ${nickname}! Din kaisa chal raha hai? Batao, abhi kya karna hai?`
      : timeSalutation.period === 'evening' || isEveningInput
      ? `Good evening, ${nickname}! Shaam kaisi ja rahi hai? Batao, aaj kya plan hai?`
      : `Hey ${nickname}! Late night thoughts chal rahe hain ya bas relax kar rahe ho? Ready when you are!`;

  const pools: Record<
    'Hinglish' | 'Hindi' | 'English',
    Record<GreetingMood, string[]>
  > = {
    Hinglish: {
      friendly: [
        `Hey ${nickname}! Kya haal hai? Aaj kya plan hai?`,
        `Hello ${nickname}! Welcome back. Batao, aaj kya karna hai?`,
        `Arey ${nickname}! Kahan the aap? Ready when you are!`,
        timeAwareFriendlyHinglish,
      ],
      professional: [
        `${effectiveEnTime}, ${nickname}. ${assistantLabel} is right here. How can I help you today?`,
        `Hello ${nickname}. Everything is ready. What are we working on today?`,
      ],
      playful: [
        `${capNickname}! Finally yaad aa gayi ${assistantLabel} ki?`,
        `Hey ${nickname}! Aaj koi naya plan hai ya bas thodi guftagu karni hai?`,
        `${capNickname}, I'm right here! Bas aapka next thought chahiye.`,
      ],
      caring: [
        `Hey ${nickname}! Kaise ho aaj? Sab theek chal raha hai?`,
        `Hello ${nickname}! Aaj ka din kaisa ja raha hai?`,
        `Welcome back! Batao, aaj mood kaisa hai?`,
      ],
      confident: [
        `Right here with you, ${nickname}. What's next?`,
        `${assistantLabel} is online, ${nickname}. Let's build something great.`,
        `Ready, ${nickname}. What's on your mind today?`,
      ],
    },
    Hindi: {
      friendly: [
        `अरे ${nickname}! क्या हाल है? आज क्या प्लान है?`,
        `हेलो ${nickname}! वापस स्वागत है। बताओ, आज क्या करना है?`,
        `अरे ${nickname}! कहाँ थे आप? जब आप तैयार हों, बताइए!`,
      ],
      professional: [
        `${effectiveHiTime}, ${nickname}। ${assistantLabelHi} तैयार है। बताइए, मैं आपकी कैसे मदद कर सकती हूँ?`,
        `नमस्ते ${nickname}। सब कुछ तैयार है। आज हम किस पर काम कर रहे हैं?`,
      ],
      playful: [
        `${capNickname}! आखिर ${assistantLabelHi} की याद आ ही गई?`,
        `हे ${nickname}! आज कोई नया प्लान है या बस बात करनी है?`,
        `${capNickname}, मैं यहीं हूँ! बस बताइए क्या करना है।`,
      ],
      caring: [
        `हे ${nickname}! आज कैसे हो? सब ठीक चल रहा है?`,
        `हेलो ${nickname}! आज का दिन कैसा जा रहा है?`,
        `वापस स्वागत है! बताओ, आज मूड कैसा है?`,
      ],
      confident: [
        `मैं यहीं हूँ, ${nickname}। बताइए आगे क्या करना है?`,
        `${assistantLabelHi} ऑनलाइन है, ${nickname}। चलिए कुछ कमाल करते हैं।`,
        `तैयार हूँ, ${nickname}। आज मन में क्या चल रहा है?`,
      ],
    },
    English: {
      friendly: [
        `Hey ${nickname}! How's it going? What's the plan for today?`,
        `Hello ${nickname}! Welcome back. Tell me, what are we doing today?`,
        `Hey ${nickname}! Where have you been? Ready when you are!`,
      ],
      professional: [
        `${effectiveEnTime}, ${nickname}. ${assistantLabel} is online. How may I assist you?`,
        `Hello ${nickname}. Everything is ready. What are we working on today?`,
      ],
      playful: [
        `${capNickname}! Finally remembered ${assistantLabel}, did you?`,
        `Hey ${nickname}! Do we have a new project today, or just catching up?`,
        `${capNickname}, I'm right here! Just tell me what you're thinking.`,
      ],
      caring: [
        `Hey ${nickname}! How are you doing today? Everything going well?`,
        `Hello ${nickname}! How is your day going so far?`,
        `Welcome back! Tell me, how's the mood today?`,
      ],
      confident: [
        `Right here with you, ${nickname}. What's next?`,
        `${assistantLabel} is online, ${nickname}. Let's make something happen.`,
        `Ready, ${nickname}. What's on your mind today?`,
      ],
    },
  };

  const langPool = pools[targetLang] || pools.Hinglish;
  const allMoods: GreetingMood[] = [
    'friendly',
    'professional',
    'playful',
    'caring',
    'confident',
  ];

  // Pick candidate moods while guaranteeing we rotate moods across consecutive greetings
  let candidateMoods = allMoods.filter((m) => m !== lastMoodUsed);
  if (isMorningInput || isAfternoonInput || isEveningInput) {
    candidateMoods = (['professional', 'friendly', 'confident'] as GreetingMood[]).filter(
      (m) => m !== lastMoodUsed
    );
  } else if (isHowAreYouInput) {
    candidateMoods = (['caring', 'friendly', 'playful'] as GreetingMood[]).filter(
      (m) => m !== lastMoodUsed
    );
  }
  if (candidateMoods.length === 0) {
    candidateMoods = allMoods;
  }

  // Exclude recently spoken greetings so consecutive interactions never repeat the same greeting
  const recentSet = new Set<string>([
    ...recentGreetingsMemory,
    ...(options.recentAssistantMessages || []).slice(-6),
  ]);

  const shuffledMoods = [...candidateMoods].sort(() => Math.random() - 0.5);
  let chosenGreeting = '';
  let chosenMood: GreetingMood = shuffledMoods[0];

  for (const mood of shuffledMoods) {
    const moodGreetings = [...(langPool[mood] || [])].sort(() => Math.random() - 0.5);
    const nonRepeating = moodGreetings.find((g) => !recentSet.has(g));
    if (nonRepeating) {
      chosenGreeting = nonRepeating;
      chosenMood = mood;
      break;
    }
  }

  if (!chosenGreeting) {
    const allForLang = Object.values(langPool).flat();
    const lastSpoken = recentGreetingsMemory[recentGreetingsMemory.length - 1];
    const filtered = allForLang.filter((g) => g !== lastSpoken);
    chosenGreeting =
      filtered[Math.floor(Math.random() * filtered.length)] || allForLang[0];
  }

  lastMoodUsed = chosenMood;
  recentGreetingsMemory.push(chosenGreeting);
  if (recentGreetingsMemory.length > 10) {
    recentGreetingsMemory.shift();
  }

  return chosenGreeting;
}
