import type { AiVoiceProfile } from '../types';

export const GEMINI_PREBUILT_VOICES = [
  'Kore',
  'Aoede',
  'Zephyr',
  'Puck',
  'Charon',
  'Fenrir',
] as const;

export type GeminiPrebuiltVoice = (typeof GEMINI_PREBUILT_VOICES)[number];

export const AI_VOICE_PRESETS: AiVoiceProfile[] = [
  {
    id: 'kore-indian',
    name: 'Kore • Natural Indian Female',
    baseVoice: 'Kore',
    gender: 'female',
    tone: 'Warm, clear, friendly, confident Indian female conversational assistant with natural human pauses',
    description: 'Warm, expressive Indian female companion (Default)',
  },
  {
    id: 'aoede-soulmate',
    name: 'Aoede • Warm Conversational',
    baseVoice: 'Aoede',
    gender: 'female',
    tone: 'Soft, melodic, empathetic and deeply caring female voice with calm, affectionate warmth',
    description: 'Melodic, soft & emotionally warm female voice',
  },
  {
    id: 'zephyr-bright',
    name: 'Zephyr • Crisp Studio Female',
    baseVoice: 'Zephyr',
    gender: 'female',
    tone: 'Bright, energetic, articulate modern assistant with crisp pronunciation and lively rhythm',
    description: 'Upbeat, crisp & energetic modern female voice',
  },
  {
    id: 'charon-jarvis',
    name: 'Charon • Classic Jarvis Male',
    baseVoice: 'Charon',
    gender: 'male',
    tone: 'Calm, poised, intelligent deep male AI butler with reassuring clarity and subtle wit',
    description: 'Deep, calm & composed classic Jarvis male voice',
  },
  {
    id: 'fenrir-bold',
    name: 'Fenrir • Dynamic Bold Male',
    baseVoice: 'Fenrir',
    gender: 'male',
    tone: 'Confident, rich, dynamic male voice with strong presence and conversational fluency',
    description: 'Rich, confident & energetic male voice',
  },
  {
    id: 'puck-friendly',
    name: 'Puck • Playful Companion Male',
    baseVoice: 'Puck',
    gender: 'male',
    tone: 'Friendly, witty, approachable male voice with natural conversational energy and warmth',
    description: 'Witty, lively & friendly male companion voice',
  },
];

export function isAllowedGeminiVoice(voice: string): voice is GeminiPrebuiltVoice {
  return (GEMINI_PREBUILT_VOICES as readonly string[]).includes(voice);
}
