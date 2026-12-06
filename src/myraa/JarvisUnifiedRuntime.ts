/**
 * JarvisUnifiedRuntime — Unified Bridge Merging All 24 MYRAA Modules into J.A.R.V.I.S 2.0
 *
 * Connects:
 *   - Config & Life: `MyraaConfigStore`, `lifePrompt`, `conversationPrompt`, `skillsPrompt`, `deviceFacts`
 *   - Safety & Floor: `MyraaSafetyGuard`, `openReply`, `settleReply`, `SpeakTagScrubber`
 *   - Schedules & Errors: `readSchedules`, `dueWithin`, `HOLD_SECS`, `classifyError`, `errorSummary`
 *   - Tool & Event Bus: `MyraaHost`, `MyraaBridge`, `describeTool`, `setMouseTaken`, `isMouseTaken`
 *   - Voice, Work, Visual, Soul: `MyraaVoiceSessionManager`, `MyraaWorkManager`, `MyraaVisualManager`, `MyraaSoulManager`
 */

import { describeTool } from './MyraaAgentEngine';
import type { MyraaHostEmitter } from './MyraaAgentService';
import {
  type MyraaConfigStore,
  type MyraaSettings,
  conversationPrompt,
  deviceFacts,
  lifePrompt,
  resolveEffectiveTimeZone,
  skillsPrompt,
} from './MyraaConfig';
import { codeFor, isPermanent, scrub } from './MyraaErrors';
import { openReply, settleReply } from './MyraaFloor';
import { setMouseTaken, isMouseTaken } from './MyraaHands';
import { MyraaSafetyGuard } from './MyraaSafety';
import { HOLD_SECS, dueWithin, readSchedules } from './MyraaSchedules';

export const ALLOWED_GEMINI_VOICES = [
  'Kore',
  'Aoede',
  'Zephyr',
  'Puck',
  'Charon',
  'Fenrir',
] as const;

export interface JarvisSyncInput {
  companionId?: 'jarvis';
  nickname?: string;
  language?: 'Hinglish' | 'Hindi' | 'English';
  voiceName?: string;
  voiceGender?: 'female' | 'male';
  voiceStylePrompt?: string;
  screenAwarenessEnabled?: boolean;
  drivingMode?: boolean;
  wakeWordEnabled?: boolean;
  activeMemories?: string[];
  model?: string;
  provider?: 'gemini' | 'groq' | 'openrouter';
  thinkingLevel?: 'low' | 'medium' | 'high';
  ttsModel?: string;
  sttModel?: string;
  visionModel?: string;
  serverGeminiKey?: string;
  serverGroqKey?: string;
  serverOpenRouterKey?: string;
}

export interface JarvisSafetyCheckedCall {
  name: string;
  args: Record<string, unknown>;
  allowed: boolean;
  reason?: string;
  label: string;
}

export interface JarvisSpecialIntent {
  kind: 'visual_action' | 'work_task' | 'soul_think' | 'research_action';
  prompt: string;
  textOutput: string;
  args: Record<string, unknown>;
}

const DEFAULT_JARVIS_PROMPT =
  'Warm, caring, sharp Indian personal assistant speaking natural Hindi, Hinglish, and English.';

export function resolveJarvisVoiceName(rawVoice?: string): string {
  const candidate = String(rawVoice || '').trim();
  return (ALLOWED_GEMINI_VOICES as readonly string[]).includes(candidate) ? candidate : 'Kore';
}

export function buildJarvisAppPayload(input: JarvisSyncInput, fallbackGeminiKey = ''): Record<string, unknown> {
  const nickname = String(input.nickname || 'boss').trim().slice(0, 60) || 'boss';
  const language = input.language === 'Hindi' || input.language === 'English' ? input.language : 'Hinglish';
  const geminiKey = String(input.serverGeminiKey || fallbackGeminiKey || '').trim();
  const voiceName = resolveJarvisVoiceName(input.voiceName);
  const voiceGender: 'female' | 'male' =
    input.voiceGender === 'male'
      ? 'male'
      : input.voiceGender === 'female'
      ? 'female'
      : ['Charon', 'Fenrir', 'Puck'].includes(voiceName)
      ? 'male'
      : 'female';
  const customStyle = String(input.voiceStylePrompt || '').trim().slice(0, 300);
  const memories = Array.isArray(input.activeMemories)
    ? input.activeMemories.map((m) => String(m || '').trim()).filter(Boolean).slice(0, 40)
    : [];

  const langPrompt =
    language === 'Hindi'
      ? `Always speak natural conversational Hindi in a ${voiceGender} voice.`
      : language === 'English'
      ? `Speak warm, articulate Indian English in a ${voiceGender} voice.`
      : `Speak natural conversational Hinglish in a ${voiceGender} voice.`;
  const styleLine = customStyle ? `Voice style persona (${voiceName}): ${customStyle}.` : '';

  const awarenessLines: string[] = [];
  if (input.drivingMode) {
    awarenessLines.push(
      'Smart Driving Mode is active: keep replies ultra brief, hands-free, and avoid multi-step clutter.'
    );
  }
  if (input.screenAwarenessEnabled) {
    awarenessLines.push('Screen Awareness is enabled: pay attention to shared screen context when relevant.');
  }

  const thinkingLevel: 'low' | 'medium' | 'high' =
    input.thinkingLevel === 'medium' || input.thinkingLevel === 'high' ? input.thinkingLevel : 'low';
  const activeProvider: 'gemini' | 'groq' | 'openrouter' =
    input.provider === 'groq' || input.provider === 'openrouter' ? input.provider : 'gemini';
  const groqKey = String(input.serverGroqKey || '').trim();
  const openrouterKey = String(input.serverOpenRouterKey || '').trim();

  return {
    mode: 'custom',
    voice: 'tts',
    brain: {
      provider: activeProvider,
      model: String(input.model || '').trim() || 'gemini-4-hydrogen',
      thinking: thinkingLevel,
    },
    keys: {
      gemini: geminiKey,
      ...(groqKey ? { groq: groqKey } : {}),
      ...(openrouterKey ? { openrouter: openrouterKey } : {}),
    },
    character: {
      id: 'female_soulmate',
      name: 'J.A.R.V.I.S',
      gender: voiceGender,
      prompt: `${DEFAULT_JARVIS_PROMPT} ${langPrompt} ${styleLine}`.trim(),
    },
    screen: {
      aim: input.screenAwarenessEnabled ? 'claude' : 'off',
    },
    stay_quiet: false,
    listen: input.wakeWordEnabled === false ? 'ptt' : 'conversation',
    agent: {
      user_name: nickname,
      memory: memories.join('\n'),
      awareness: awarenessLines.join(' '),
      greet: true,
      tools: [
        { name: 'camera_action', description: 'Open camera in photo or selfie mode for AI vision analysis', parameters: { type: 'object', properties: { mode: { type: 'string' } } } },
        { name: 'whatsapp_action', description: 'Compose a WhatsApp message link', parameters: { type: 'object', properties: { contactName: { type: 'string' }, message: { type: 'string' } } } },
        { name: 'maps_action', description: 'Search or navigate on Google Maps', parameters: { type: 'object', properties: { actionType: { type: 'string' }, query: { type: 'string' } } } },
        { name: 'reminder_action', description: 'Create or view reminders', parameters: { type: 'object', properties: { action: { type: 'string' }, text: { type: 'string' }, timeString: { type: 'string' } } } },
        { name: 'memory_action', description: 'Save or recall personal memory notes', parameters: { type: 'object', properties: { action: { type: 'string' }, content: { type: 'string' } } } },
        { name: 'show_visual', description: 'Render an interactive visual page in the Visual Hub', parameters: { type: 'object', properties: { brief: { type: 'string' } } } },
        { name: 'agent_task', description: 'Delegate a multi-step task to the Task Desk', parameters: { type: 'object', properties: { text: { type: 'string' } } } },
        { name: 'soul_think', description: 'Reflect on or organize persistent personal memories inside the Soul memory vault', parameters: { type: 'object', properties: { prompt: { type: 'string' }, mode: { type: 'string' } } } },
        { name: 'research_action', description: 'Open the Live Web Search & Deep Research workspace', parameters: { type: 'object', properties: { query: { type: 'string' }, tab: { type: 'string' } } } },
      ],
    },
  };
}

const syncedVoiceMap = new WeakMap<MyraaConfigStore, { voiceName: string; voiceStyle: string }>();

export function applySyncedVoiceToSettings(store: MyraaConfigStore, settings: MyraaSettings): MyraaSettings {
  const saved = syncedVoiceMap.get(store);
  if (saved) {
    if (settings.character.gender === 'male') {
      settings.voice.maleVoice = saved.voiceName;
    } else {
      settings.voice.femaleVoice = saved.voiceName;
    }
    if (saved.voiceStyle) {
      settings.voice.style = saved.voiceStyle;
    }
  }
  return settings;
}

export function syncJarvisToMyraaConfig(
  store: MyraaConfigStore,
  input: JarvisSyncInput,
  options: { fallbackGeminiKey?: string; host?: MyraaHostEmitter } = {}
): MyraaSettings {
  const payload = buildJarvisAppPayload(input, options.fallbackGeminiKey);
  const settings = store.setAppConfig(payload);
  const customTtsModel = String(input.ttsModel || '').trim();
  if (customTtsModel) {
    settings.voice.model = customTtsModel;
  }
  const customSttModel = String(input.sttModel || '').trim();
  if (customSttModel) {
    settings.ears.clipModel = customSttModel;
  }
  const resolvedVoice = resolveJarvisVoiceName(input.voiceName);
  const customStyle = String(input.voiceStylePrompt || '').trim().slice(0, 300);
  syncedVoiceMap.set(store, { voiceName: resolvedVoice, voiceStyle: customStyle });
  applySyncedVoiceToSettings(store, settings);
  setMouseTaken(Boolean(input.screenAwarenessEnabled));
  options.host?.emit('jarvis', {
    kind: 'config_synced',
    language: input.language || 'Hinglish',
    voice: resolvedVoice,
    voice_gender: settings.character.gender,
    screen: settings.usesScreen,
    mouse_taken: isMouseTaken(),
    life: Boolean(settings.life),
  });
  return settings;
}

export const VISUAL_HUB_SYSTEM_PROMPT =
  'You are J.A.R.V.I.S Visual Hub Designer. Output a single complete, self-contained HTML5 document (<!DOCTYPE html>...) with clean modern inline CSS and optional vanilla SVG/Canvas/JS so it renders cleanly inside a sandboxed mobile-first iframe. No external CDN dependencies, no markdown fences, just clean interactive HTML.';

export function buildJarvisVisualPayload(options: {
  runId?: string;
  brief?: string;
  model?: string;
  fallbackGeminiKey?: string;
}): {
  run: string;
  kind: 'page';
  system: string;
  prompt: string;
  config: Record<string, unknown>;
} {
  const cleanId =
    String(options.runId || '')
      .replace(/[^A-Za-z0-9_-]/g, '')
      .slice(0, 64) || `vis_${Date.now().toString(36)}`;
  const brief = String(options.brief || '').trim();
  const geminiKey = String(options.fallbackGeminiKey || '').trim();

  return {
    run: cleanId,
    kind: 'page',
    system: VISUAL_HUB_SYSTEM_PROMPT,
    prompt: brief,
    config: {
      mode: 'custom',
      voice: 'tts',
      brain: {
        provider: 'gemini',
        model: options.model || 'gemini-3.1-flash-lite',
        thinking: 'low',
      },
      keys: {
        gemini: geminiKey,
      },
    },
  };
}

export const SOUL_REFLECT_SYSTEM_PROMPT =
  'You are J.A.R.V.I.S Soul Memory Reflector. The main memory vault file is MEMORY.md inside the memory folder. Start by reading MEMORY.md with Read (avoid redundant Glob/Grep calls unless searching other topic notes), optionally Write or Edit a concise topic .md note only if genuinely useful, and then reply directly with a warm, structured summary of key memories, routines, and reminders.';

export function buildJarvisSoulPayload(options: {
  runId?: string;
  mode?: 'moment' | 'sleep';
  prompt?: string;
  memoryDir: string;
  model?: string;
  fallbackGeminiKey?: string;
}): {
  run: string;
  mode: 'moment' | 'sleep';
  system: string;
  prompt: string;
  memoryDir: string;
  config: Record<string, unknown>;
} {
  const cleanId =
    String(options.runId || '')
      .replace(/[^A-Za-z0-9_-]/g, '')
      .slice(0, 64) || `soul_${Date.now().toString(36)}`;
  const mode: 'moment' | 'sleep' = options.mode === 'sleep' ? 'sleep' : 'moment';
  const prompt = String(options.prompt || 'Review my saved memories and summarize key patterns.').trim();
  const geminiKey = String(options.fallbackGeminiKey || '').trim();
  const defaultModel = mode === 'moment' ? 'gemini-3.1-flash-lite' : 'gemini-4-hydrogen';

  return {
    run: cleanId,
    mode,
    system: SOUL_REFLECT_SYSTEM_PROMPT,
    prompt,
    memoryDir: options.memoryDir,
    config: {
      mode: 'custom',
      voice: 'tts',
      brain: {
        provider: 'gemini',
        model: options.model || defaultModel,
        thinking: mode === 'sleep' ? 'medium' : 'low',
      },
      keys: {
        gemini: geminiKey,
      },
    },
  };
}

export function buildJarvisUnifiedPrompt(options: {
  baseInstruction: string;
  settings: MyraaSettings | null;
  cwd?: string;
  timeZone?: string;
}): string {
  const parts: string[] = [options.baseInstruction.trim()];
  const settings = options.settings;
  const effectiveTz = resolveEffectiveTimeZone(options.timeZone);

  if (settings) {
    const lifeSection = lifePrompt(settings, true);
    if (lifeSection) parts.push(lifeSection);

    const convoSection = conversationPrompt(settings);
    if (convoSection) parts.push(convoSection);

    const skills = skillsPrompt(settings, true);
    if (skills) parts.push(skills);

    parts.push(deviceFacts(settings, { timeZone: effectiveTz }));
  } else {
    const formattedNow = new Date().toLocaleString('en-IN', {
      timeZone: effectiveTz,
      weekday: 'long',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    parts.push(`- Current local timestamp (${effectiveTz}): ${formattedNow}.`);
  }

  const cwd = options.cwd || process.cwd();
  const schedules = readSchedules(cwd);
  if (schedules.length > 0) {
    const soon = dueWithin(cwd, HOLD_SECS);
    const lines = schedules.slice(0, 6).map((s) => `- [${s.id}] ${s.cron}: ${s.prompt}`);
    parts.push(
      `## Active Scheduled Reminders (${schedules.length}${soon ? ', one due soon' : ''})\n${lines.join('\n')}`
    );
  }

  return parts.filter(Boolean).join('\n\n');
}

export function reviewJarvisToolCalls(
  calls: Array<{ name?: string; args?: unknown }>,
  guard: MyraaSafetyGuard,
  host?: MyraaHostEmitter
): {
  allowedCalls: Array<{ name: string; args: Record<string, unknown> }>;
  blockedCalls: JarvisSafetyCheckedCall[];
} {
  const allowedCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const blockedCalls: JarvisSafetyCheckedCall[] = [];

  for (const fc of calls) {
    const name = String(fc.name || 'tool');
    const args =
      fc.args && typeof fc.args === 'object' && !Array.isArray(fc.args)
        ? (fc.args as Record<string, unknown>)
        : {};
    const verdict = guard.reviewTool(name, args);
    const label = describeTool(name, args);

    if (verdict.action === 'allow') {
      allowedCalls.push({ name, args });
      host?.emit('jarvis', { kind: 'tool_allowed', tool: name, label });
    } else {
      blockedCalls.push({
        name,
        args,
        allowed: false,
        reason: verdict.reason || 'Safety guard blocked this action.',
        label,
      });
      host?.emit('jarvis', {
        kind: 'tool_blocked',
        tool: name,
        action: verdict.action,
        reason: verdict.reason || '',
      });
    }
  }

  return { allowedCalls, blockedCalls };
}

export function cleanJarvisFloorReply(rawText: string): {
  speak: boolean;
  text: string;
  quietReason?: string;
} {
  const opened = openReply(rawText);
  if (opened.verdict === 'quiet') {
    return { speak: false, text: '', quietReason: opened.why };
  }
  if (opened.verdict === 'speak') {
    return { speak: true, text: opened.text.trim() };
  }
  const settled = settleReply(rawText, true);
  if (settled.verdict === 'quiet') {
    return { speak: false, text: '', quietReason: settled.why };
  }
  return { speak: true, text: settled.text.trim() };
}

export function detectJarvisSpecialIntent(
  rawText: string,
  nickname = 'boss',
  language: 'Hinglish' | 'Hindi' | 'English' = 'Hinglish'
): JarvisSpecialIntent | null {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  const isVisual =
    /\b(visual hub|visual banao|visual draw|draw visual|show visual|diagram banao|infographic banao|chart banao|interactive page banao|interactive card banao)\b/i.test(
      lower
    );

  if (isVisual) {
    return {
      kind: 'visual_action',
      prompt: trimmed,
      args: { brief: trimmed, prompt: trimmed },
      textOutput:
        language === 'Hindi'
          ? `जी ${nickname}, मैं Visual Hub पर "${trimmed}" तैयार कर रही हूँ।`
          : language === 'English'
          ? `Opening the Visual Hub and creating "${trimmed}" for you, ${nickname}.`
          : `Ji ${nickname}, main Visual Hub par "${trimmed}" bana rahi hoon!`,
    };
  }

  const isWork =
    /\b(work desk|task desk|background task|agent task|desk par kaam)\b/i.test(lower);

  if (isWork) {
    return {
      kind: 'work_task',
      prompt: trimmed,
      args: { text: trimmed, desk: 'jarvis_main' },
      textOutput:
        language === 'Hindi'
          ? `जी ${nickname}, मैंने आपका काम Work Desk पर शुरू कर दिया है।`
          : language === 'English'
          ? `Started that task on your Work Desk right away, ${nickname}.`
          : `Ji ${nickname}, maine ye kaam Work Desk par start kar diya hai!`,
    };
  }

  const isSoulReflect =
    /\b(soul reflect|soul think|soul memory|memory reflect|deep memory|diary banao|reflect on my memories|summarize my memories)\b/i.test(
      lower
    );

  if (isSoulReflect) {
    return {
      kind: 'soul_think',
      prompt: trimmed,
      args: { prompt: trimmed, mode: 'moment' },
      textOutput:
        language === 'Hindi'
          ? `जी ${nickname}, मैं आपकी Soul Memory पर चिंतन करके मुख्य बातें निकाल रही हूँ।`
          : language === 'English'
          ? `Reflecting on your personal Soul Memory vault now, ${nickname}.`
          : `Ji ${nickname}, main aapki Soul Memory reflect aur organize kar rahi hoon!`,
    };
  }

  return null;
}

export function safeJarvisError(
  err: unknown,
  settings?: MyraaSettings | null,
  provider = 'gemini'
): { code: string; message: string; permanent: boolean } {
  const rawMessage = String((err as Error)?.message || err || 'Unknown error');
  const code = codeFor(rawMessage, provider, Boolean(settings?.isCloud));
  const permanent = isPermanent(rawMessage, Boolean(settings?.isCloud));
  const scrubbed = settings ? scrub(rawMessage, settings) : rawMessage.replace(/AIza[0-9A-Za-z_-]{20,}/g, '<key>').slice(0, 300);

  let message = scrubbed || 'Service temporarily unavailable. Please try again.';
  if (code.endsWith('key_invalid') || code.endsWith('key_missing')) {
    message = 'AI provider configuration needs attention on the server.';
  } else if (code.endsWith('no_credit')) {
    message = 'AI provider billing or free-tier quota is unavailable on the server.';
  } else if (code.endsWith('overloaded')) {
    message = 'AI model is temporarily overloaded. Please try again in a moment.';
  } else if (code.endsWith('model_not_found')) {
    message = 'Selected AI model was not found on this provider.';
  } else if (code.endsWith('rate_limit') || code.endsWith('daily_quota')) {
    message = 'AI service is busy right now. Please try again in a few seconds.';
  } else if (code === 'network') {
    message = 'Network connection issue. Please check your internet and try again.';
  } else if (/^\s*[\[{]/.test(scrubbed) || /"error"\s*:/.test(scrubbed)) {
    message = 'AI service returned an unexpected error. Please try again.';
  }

  return {
    code,
    message,
    permanent,
  };
}

const INFORMATIONAL_QUERY_RE =
  /\b(kya hai|kya hota|kya hoti|kya hote|kaise kaam|what is|what are|who is|how does|how to use|why is|why does|explain|meaning|definition|matlab|tutorial|history of|difference between|advantages|disadvantages|baare mein|bare mein)\b/i;

const ACTION_VERB_RE =
  /\b(open|khol|kholo|kholna|start|chalu|take|click|khicho|khinch|capture|send|bhej|bhejo|compose|likh|likho|set|laga|lagao|create|bana|banao|remind|dila|dilana|show|dikha|dikhao|navigate|chalo|save|rakh|rakho|recall)\b/i;

export function isInformationalCommandQuestion(rawText: string): boolean {
  const lower = String(rawText || '').trim().toLowerCase();
  if (!lower) return false;
  if (INFORMATIONAL_QUERY_RE.test(lower) && !/\b(open|khol|kholo|take|click|khicho|capture|navigate)\b/i.test(lower)) {
    return true;
  }
  if (lower.endsWith('?') && !ACTION_VERB_RE.test(lower)) {
    return true;
  }
  return false;
}

export function detectInstantDeviceAction(
  rawText: string,
  nickname = 'boss',
  language: 'Hinglish' | 'Hindi' | 'English' = 'Hinglish'
): { matched: boolean; textOutput: string; functionCalls: Array<{ name: string; args: Record<string, unknown> }> } {
  const textTrimmed = String(rawText || '').trim();
  if (!textTrimmed) {
    return { matched: false, textOutput: '', functionCalls: [] };
  }
  const lower = textTrimmed.toLowerCase();
  const isInformational = isInformationalCommandQuestion(textTrimmed);

  if (!isInformational && /\b(camera|selfie|photo|tasveer|pic)\b/i.test(lower)) {
    const mode = lower.includes('selfie') ? 'selfie' : 'photo';
    return {
      matched: true,
      functionCalls: [{ name: 'camera_action', args: { mode } }],
      textOutput:
        language === 'Hindi'
          ? `जी ${nickname}, मैं अभी कैमरा (${mode} मोड) खोल रही हूँ।`
          : language === 'English'
          ? `Opening the camera in ${mode} mode right now, ${nickname}.`
          : `Ji ${nickname}, main abhi camera (${mode} mode) open kar rahi hoon!`,
    };
  }

  if (!isInformational && /\b(whatsapp)\b/i.test(lower)) {
    return {
      matched: true,
      functionCalls: [
        {
          name: 'whatsapp_action',
          args: {
            contactName: '',
            message: 'Hello!',
          },
        },
      ],
      textOutput: `Ji ${nickname}, WhatsApp composer tayyar hai!`,
    };
  }

  if (!isInformational && /\b(reminder|alarm|yaad dilana|yaad dila do)\b/i.test(lower)) {
    const timeMatch = textTrimmed.match(/(\d+\s*(am|pm|baje|minute|min|hour|ghante)|shaam\s*\d+\s*baje|subah\s*\d+\s*baje)/i);
    const timeString = timeMatch ? timeMatch[0] : '5:00 PM Today';
    return {
      matched: true,
      functionCalls: [
        {
          name: 'reminder_action',
          args: { action: 'create', text: textTrimmed, timeString },
        },
      ],
      textOutput: `Ji ${nickname}, maine "${timeString}" ke liye aapka reminder set kar diya hai!`,
    };
  }

  if (/\b(yaad rakhna|yaad rakho|remember that|save to memory|meri memory)\b/i.test(lower)) {
    const isRecall = /\b(dikhao|kya yaad|show|recall)\b/i.test(lower);
    const cleanFact = textTrimmed
      .replace(/^(ye baat yaad rakhna ki|yaad rakhna ki|yaad rakhna|remember that)\s*/i, '')
      .trim();
    return {
      matched: true,
      functionCalls: [
        {
          name: 'memory_action',
          args: {
            action: isRecall ? 'recall' : 'save',
            content: cleanFact || textTrimmed,
            category: 'personal',
          },
        },
      ],
      textOutput: isRecall
        ? `Ji ${nickname}, main aapki saved memories dikha rahi hoon.`
        : `Ji ${nickname}, maine ye baat hamesha ke liye yaad rakh li hai: "${cleanFact || textTrimmed}"!`,
    };
  }

  const isProgrammingMap = /\b(javascript|js|python|array|hash|code|coding|programming|algorithm|data structure)\b/i.test(lower);
  if (
    !isInformational &&
    !isProgrammingMap &&
    (/\b(maps|google map|google maps|navigate|navigation|rasta)\b/i.test(lower) ||
      (/\bmap\b/i.test(lower) && ACTION_VERB_RE.test(lower)))
  ) {
    const query =
      textTrimmed.replace(/\b(google|maps|map|navigate|navigation|to|rasta|dikhao|chalo|open|kholo)\b/gi, '').trim() ||
      'Connaught Place New Delhi';
    return {
      matched: true,
      functionCalls: [{ name: 'maps_action', args: { actionType: 'navigate', query } }],
      textOutput: `Ji ${nickname}, Google Maps par "${query}" open kar rahi hoon.`,
    };
  }

  return { matched: false, textOutput: '', functionCalls: [] };
}
