/**
 * MyraaAgentEngine — Mapped from Stonic `agent.py` (AgentBrain)
 *
 * Central AI orchestration engine for MYRAA AI (Android & Web):
 *  - Replaces desktop Claude Agent SDK CLI subprocesses / PowerShell assumptions
 *    with a transport-agnostic streaming model client (`MyraaModelTransport`),
 *    Android/Web session storage (`MyraaSessionNotebookStore`), and an in-process
 *    app/device tool bridge (`MyraaAppTool`).
 *  - Implements voice-first guards (`SPEAK_FIRST`, `QUIET_AFTER_STEPS`,
 *    `MEMORY_HUSH_CHARS`, floor tag gating `<for-me>` / `<quiet:...>`),
 *    fail-closed pre-tool safety review, long-running background job tracking,
 *    context compaction tracking + multilingual notices (English / Hinglish /
 *    Hindi Devanagari), barge-in / interrupt failsafes, and sanitized `run`
 *    telemetry emitted strictly before `turn_end`.
 */

import type { BrainEventType, BrainListener, MyraaAgentBrain } from './MyraaAgentService';
import {
  SpeakTagScrubber,
  openReply as floorOpenReply,
  settleReply as floorSettleReply,
} from './MyraaFloor';
import { MyraaSafetyGuard } from './MyraaSafety';
import { defaultScheduleProvider } from './MyraaSchedules';

export const MCP_SERVER = 'myraa';
export const MCP_PREFIX = `mcp__${MCP_SERVER}__`;
export const LEGACY_MCP_PREFIX = 'mcp__stonic__';

export const LIFE_SERVER = 'life';
export const LIFE_PREFIX = `mcp__${LIFE_SERVER}__`;

export const SCREEN_SERVER = 'screen';
export const SCREEN_PREFIX = `mcp__${SCREEN_SERVER}__`;
export const LEGACY_SCREEN_PREFIX = 'mcp__computer__';

export const SKILL_TOOL = 'Skill';
export const MEMORY_HUSH_CHARS = 80;
export const QUIET_AFTER_STEPS = 2;
export const COMPACT_RESERVE_TOKENS = 33_000;
export const COMPACT_POINT_WAIT_MS = 10_000;
export const COMPACT_HOLD_MAX_MS = 300_000;
export const DROP_FAILSAFE_MS = 12_000;
export const CUE_READY_WAIT_MS = 15_000;
export const TOOL_ARG_CHARS = 1_500;
export const TOOL_OUTPUT_CHARS = 6_000;
export const RUN_MAX_TOOLS = 20;

const ARG_ITEMS = 40;
const ARG_DEPTH = 4;

const APP_MEMORY_TOOLS = new Set([
  'memory',
  'recall',
  'remember',
  'follow_up',
  'remember_photo',
  'remember_face',
]);

const MEMORY_FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'Glob', 'Grep']);
const JOB_OVER_STATUSES = new Set(['completed', 'failed', 'stopped', 'killed']);

export const SPEAK_FIRST =
  'NOT RUN YET: they are listening and have heard nothing since they spoke. Say one short line out loud ' +
  'about what you are doing, then call this tool again with the same input.';

export const CUT_IN =
  '[They said this while you were in the middle of the job, so the job is paused right where it was. Follow what they say now: ' +
  'if they changed what they want, carry on from where things stand with the new instruction; if they only asked something, ' +
  'answer in a sentence and pick the job back up. Look at the screen again before your next action.]';

export const STOPPED_MID =
  '[The job stopped at that moment. The action that was running may be partly done — for example, some of the text may already be typed.]';

export const UNHEARD_RETRY =
  '[A short noise cut in before your reply reached them — no new words. They are still waiting: reply to their last message now.]';

export const JOBS_RUNNING =
  '[Still running in the background: {jobs}. If they mean one of these, stop it with TaskStop; otherwise leave it running.]';

export const RESUME_MISSING = 'No conversation found with session ID';

export const QUIET_TOOLS =
  'NOT RUN: you decided these words were not meant for you, so nothing runs. End your turn now without saying anything.';

export const CUE_TOOLS =
  'NOT RUN: this moment is only for a short spoken line or quiet:rest. Nothing runs until they speak to you.';

export const COMPACT_SUMMARY_START = 'This session is being continued from a previous conversation';

export const COMPACT_INSTRUCTIONS =
  'IMPORTANT: this is a written summary for continuity, not a reply to the user. Do not start with <for-me> or any quiet:… ' +
  'tag, do not use stage directions like [warm], and do not answer their last message. Use exactly the <analysis> and ' +
  '<summary> format described above.\n\n' +
  'This is a long-running spoken conversation between the user and their personal assistant, not a coding session. ' +
  'The user may keep talking in this same conversation for months, so this summary is how you will remember them. ' +
  'Besides the sections above, keep these in full detail:\n' +
  '- Who the user is: their name and what they like to be called, family, friends and colleagues (names and relationships), ' +
  'work, places, routines, health, likes and dislikes, goals and worries.\n' +
  '- Everything either of you promised, planned or agreed to follow up on, with dates and times.\n' +
  '- How the user wants you to talk and behave: language, tone, nicknames, what to avoid, and any rules they set.\n' +
  '- Important facts, names, numbers and dates from files, links, screenshots or tasks you handled for them, and what is still unfinished.\n' +
  '- How the user has been feeling lately and anything emotionally important they shared.\n' +
  '- The topic you were in the middle of, so you can carry on naturally.\n' +
  "Quote the user's own words where they matter, in the language they used (for example Roman Urdu). " +
  'Leave out greetings and small talk that carry no information.';

export type CompactNoticeKind = 'start' | 'failed';
export type VoiceGender = 'female' | 'male';
export type VoiceScript = 'roman' | 'devanagari';

export const COMPACT_LINES: Record<
  CompactNoticeKind,
  {
    en: string;
    roman: Record<VoiceGender, string>;
    devanagari: Record<VoiceGender, string>;
  }
> = {
  start: {
    en: "One moment — I'm gathering up our long conversation so I keep remembering all of it. I'll answer right after.",
    roman: {
      female: 'Ek minute — hamari lambi baat-cheet samet rahi hoon, taake sab yaad rahe. Phir foran jawab deti hoon.',
      male: 'Ek minute — hamari lambi baat-cheet samet raha hoon, taake sab yaad rahe. Phir foran jawab deta hoon.',
    },
    devanagari: {
      female: 'एक मिनट — हमारी लंबी बात-चीत समेट रही हूँ, ताकि सब याद रहे। फिर फ़ौरन जवाब देती हूँ।',
      male: 'एक मिनट — हमारी लंबी बात-चीत समेट रहा हूँ, ताकि सब याद रहे। फिर फ़ौरन जवाब देता हूँ।',
    },
  },
  failed: {
    en: "I couldn't gather up our conversation just now. Please say that again and I'll try once more.",
    roman: {
      female: 'Abhi baatein samet nahi saki. Zara dobara boliye, main phir koshish karti hoon.',
      male: 'Abhi baatein samet nahi saka. Zara dobara boliye, main phir koshish karta hoon.',
    },
    devanagari: {
      female: 'अभी बातें समेट नहीं सकी। ज़रा दोबारा बोलिए, मैं फिर कोशिश करती हूँ।',
      male: 'अभी बातें समेट नहीं सका। ज़रा दोबारा बोलिए, मैं फिर कोशिश करता हूँ।',
    },
  },
};

const DEVANAGARI_REGEX = /[\u0900-\u097F]/;

const HINDUSTANI_WORDS = new Set([
  'hai', 'hain', 'hoon', 'hun', 'aap', 'ap', 'tum', 'kya', 'nahi', 'nahin', 'mein', 'yeh', 'ye', 'woh', 'wo', 'karo',
  'kar', 'raha', 'rahi', 'rahe', 'acha', 'accha', 'achha', 'theek', 'thik', 'bhi', 'abhi', 'matlab', 'haan', 'ji',
  'aur', 'lekin', 'kyun', 'kaise', 'kab', 'kahan', 'mujhe', 'aapko', 'apko', 'tumhe', 'hum', 'humein', 'kuch', 'sab',
  'bohat', 'bahut', 'zara', 'chalo', 'bilkul', 'hoga', 'hogi', 'tha', 'thi', 'ka', 'ki', 'ke', 'ko', 'se',
]);

const ERROR_HINTS: Record<string, string> = {
  authentication_failed: 'authentication_error invalid x-api-key',
  billing_error: 'credit balance is too low',
  rate_limit: 'rate_limit',
  server_error: 'overloaded',
  invalid_request: 'invalid_request',
};

const TOOL_LABELS: Record<string, string> = {
  recall: 'Checking memory',
  remember: 'Saving to memory',
  follow_up: 'Noting a follow-up',
  web_search: 'Searching the web',
  take_screenshot: 'Looking at the screen',
  look_at_camera: 'Looking through the camera',
  clipboard_read: 'Reading the clipboard',
  clipboard_write: 'Copying to the clipboard',
  send_notification: 'Sending a notification',
  manage_notes: 'Working with notes',
  manage_tasks: 'Working with tasks',
  play_media: 'Finding the video',
  media_control: 'Controlling the music',
  show_visual: 'Drawing on the Visual Hub',
  remember_photo: 'Saving a photo memory',
  remember_face: 'Learning your face',
};

const FILE_VERBS: Record<string, string> = {
  Read: 'Reading',
  Write: 'Writing',
  Edit: 'Editing',
};

const RUN_KIND_RE = /[^a-z0-9]+/g;
const RUN_TOOL_RE = /[^A-Za-z0-9._-]+/g;
const MCP_NAME_RE = /^mcp__?.+?__/;
const GUARD_TAGS_RE = /<\/?tool_use_error>/g;
const GUARD_HOOK_RE = /^\s*PreToolUse:\S+\s+hook error:\s*/;
const ASKED_OK_RE = /^NOT RUN YET: .{1,400}? needs their spoken OK/s;

export function clipText(text: unknown, limit = 90): string {
  const normalized = String(text ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
  if (normalized.length <= limit) return normalized;
  return `${normalized.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

export function speaksHindustani(text: string): boolean {
  const s = String(text || '');
  if (DEVANAGARI_REGEX.test(s)) return true;
  const words = s.toLowerCase().match(/[a-z]+/g) || [];
  const unique = new Set(words);
  let matches = 0;
  for (const w of unique) {
    if (HINDUSTANI_WORDS.has(w)) {
      matches++;
      if (matches >= 3) return true;
    }
  }
  return false;
}

export function compactLine(
  kind: CompactNoticeKind,
  recent: string,
  gender: VoiceGender = 'female',
  script: VoiceScript = 'roman'
): string {
  const lines = COMPACT_LINES[kind];
  if (!speaksHindustani(recent)) {
    return lines.en;
  }
  const byGender = lines[script === 'devanagari' ? 'devanagari' : 'roman'];
  return byGender[gender === 'male' ? 'male' : 'female'];
}

export function compactPoint(model: string): { window: number; limit: number } {
  const name = String(model || '').toLowerCase();
  const small =
    name.includes('4-5') ||
    name.includes('4.5') ||
    (name.includes('/') && name.includes('haiku')) ||
    name.startsWith('gemini');
  const windowSize = small ? 200_000 : 1_000_000;
  return { window: windowSize, limit: windowSize - COMPACT_RESERVE_TOKENS };
}

export interface TokenUsageLike {
  input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  output_tokens?: number | null;
}

export function contextTokens(usage: TokenUsageLike | null | undefined, withOutput = true): number {
  if (!usage || typeof usage !== 'object') return 0;
  const keys: Array<keyof TokenUsageLike> = [
    'input_tokens',
    'cache_read_input_tokens',
    'cache_creation_input_tokens',
  ];
  if (withOutput) keys.push('output_tokens');
  let total = 0;
  for (const key of keys) {
    const raw = Number(usage[key] ?? 0);
    if (Number.isFinite(raw) && raw > 0) {
      total += Math.floor(raw);
    }
  }
  return total;
}

export function summaryOk(text: string): boolean {
  const raw = String(text || '');
  const splitIdx = raw.indexOf('</system-reminder>');
  const body = splitIdx >= 0 ? raw.slice(splitIdx + '</system-reminder>'.length) : raw;
  return body.includes('Summary:') && !body.slice(0, 300).includes('<for-me>');
}

export function skillLabel(args: Record<string, unknown>): string {
  const raw = String(args?.skill || '').trim().replace(/^\/+/, '');
  const short = raw.includes(':') ? raw.split(':', 2)[1] : raw;
  return short ? `Using your ${clipText(short, 60)} skill` : 'Opening a skill';
}

export function inMemoryDir(targetPath: unknown, memoryDir: string): boolean {
  if (!memoryDir || !targetPath) return false;
  const normalize = (p: string) =>
    p
      .replace(/\\/g, '/')
      .replace(/\/+/g, '/')
      .replace(/\/$/, '')
      .toLowerCase();
  const target = normalize(String(targetPath));
  const root = normalize(memoryDir);
  if (!target || !root) return false;
  return target === root || target.startsWith(`${root}/`);
}

export function toolArgs(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    if (value.length <= TOOL_ARG_CHARS) return value;
    return `${value.slice(0, TOOL_ARG_CHARS)}… [${value.length - TOOL_ARG_CHARS} more characters]`;
  }
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') {
    return value;
  }
  if (depth >= ARG_DEPTH) {
    return '…';
  }
  if (Array.isArray(value)) {
    return value.slice(0, ARG_ITEMS).map((item) => toolArgs(item, depth + 1));
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).slice(0, ARG_ITEMS);
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      out[String(k)] = toolArgs(v, depth + 1);
    }
    return out;
  }
  return clipText(value, 200);
}

export function toolOutput(content: unknown): string {
  if (content === null || content === undefined) return '';
  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as Record<string, unknown>;
      if (b.type === 'text' && b.text) {
        parts.push(String(b.text));
      } else if (b.type === 'image') {
        parts.push('[image]');
      }
    }
    text = parts.filter(Boolean).join('\n');
  } else {
    text = String(content);
  }
  const trimmed = text.trim();
  if (trimmed.length <= TOOL_OUTPUT_CHARS) return trimmed;
  return `${trimmed.slice(0, TOOL_OUTPUT_CHARS)}\n… [${trimmed.length - TOOL_OUTPUT_CHARS} more characters]`;
}

export function runKind(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(RUN_KIND_RE, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

export function runToolName(name: unknown): string {
  const stripped = String(name ?? '')
    .replace(MCP_NAME_RE, '')
    .replace(RUN_TOOL_RE, '')
    .slice(0, 64);
  return stripped || 'tool';
}

export function guardKind(content: unknown): 'refused' | 'held' | '' {
  const text = toolOutput(content)
    .replace(GUARD_TAGS_RE, '')
    .replace(GUARD_HOOK_RE, '')
    .trim();
  if (text.startsWith('REFUSED:')) return 'refused';
  if (ASKED_OK_RE.test(text)) return 'held';
  return '';
}

function stripMcpPrefix(name: string): string | null {
  if (name.startsWith(MCP_PREFIX)) return name.slice(MCP_PREFIX.length);
  if (name.startsWith(LEGACY_MCP_PREFIX)) return name.slice(LEGACY_MCP_PREFIX.length);
  return null;
}

function isScreenTool(name: string): boolean {
  return name.startsWith(SCREEN_PREFIX) || name.startsWith(LEGACY_SCREEN_PREFIX);
}

export function describeTool(
  name: string,
  args: Record<string, unknown>,
  options: {
    memoryDir?: string;
    shellTools?: ReadonlySet<string>;
    scheduleLabels?: Record<string, string>;
    screenLabelFor?: (toolName: string, args: Record<string, unknown>) => string;
  } = {}
): string {
  const memoryDir = options.memoryDir || '';
  const shellTools = options.shellTools;
  const scheduleLabels = options.scheduleLabels || {};

  if (shellTools?.has(name)) {
    return clipText(args.description || args.command || 'Running a command');
  }
  if (name === SKILL_TOOL) {
    return skillLabel(args);
  }
  if (name in FILE_VERBS || name === 'Glob' || name === 'Grep') {
    const target = args.file_path || args.path || '';
    if (inMemoryDir(target, memoryDir)) {
      return name === 'Write' || name === 'Edit' ? 'Saving to memory' : 'Checking memory';
    }
  }
  if (name in FILE_VERBS) {
    const rawPath = String(args.file_path || '').replace(/\\/g, '/');
    const base = rawPath.split('/').filter(Boolean).pop() || 'a file';
    return `${FILE_VERBS[name]} ${clipText(base, 60)}`;
  }
  if (name === 'Glob' || name === 'Grep') {
    return `Searching files for ${clipText(args.pattern || '', 50)}`.trimEnd();
  }
  if (isScreenTool(name)) {
    if (options.screenLabelFor) {
      return options.screenLabelFor(name, args);
    }
    const short = name.replace(MCP_NAME_RE, '').replace(/_/g, ' ');
    return short ? short.charAt(0).toUpperCase() + short.slice(1) : 'Screen action';
  }
  if (name.startsWith(LIFE_PREFIX)) {
    return 'Choosing a name';
  }
  if (name === 'TaskStop') {
    return 'Stopping a background job';
  }
  if (name in scheduleLabels) {
    return scheduleLabels[name];
  }
  const mcpShort = stripMcpPrefix(name);
  if (mcpShort !== null) {
    if (mcpShort === 'memory') {
      return String(args.command || '').toLowerCase() === 'view' ? 'Checking memory' : 'Saving to memory';
    }
    if (TOOL_LABELS[mcpShort]) {
      return TOOL_LABELS[mcpShort];
    }
    const words = mcpShort.replace(/_/g, ' ').trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
  }
  return name;
}

// ── Floor Tag Processor (backed by MyraaFloor) ───────────────────────────────

export interface FloorTagResult {
  verdict: 'wait' | 'speak' | 'quiet';
  why: string;
  text: string;
}

export interface MyraaFloorTagProcessor {
  openReply(buffered: string): FloorTagResult;
  settleReply(buffered: string, atEnd: boolean): FloorTagResult;
  createScrubber(): { feed(chunk: string): string; flush(): string };
}

export const defaultFloorTagProcessor: MyraaFloorTagProcessor = {
  openReply(buffered: string): FloorTagResult {
    return floorOpenReply(buffered);
  },

  settleReply(buffered: string, atEnd: boolean): FloorTagResult {
    return floorSettleReply(buffered, { atEnd });
  },

  createScrubber() {
    const scrubber = new SpeakTagScrubber();
    return {
      feed(chunk: string): string {
        return scrubber.feed(chunk);
      },
      flush(): string {
        return scrubber.flush();
      },
    };
  },
};

// ── Decoupled External Module Contracts ─────────────────────────────────────

export interface SafetyVerdict {
  action: 'allow' | 'redo' | 'deny';
  reason?: string;
}

export interface MyraaSafetyReviewer {
  readonly shellTools?: ReadonlySet<string>;
  reviewTool(name: string, args: Record<string, unknown>, context: { memoryDir?: string }): SafetyVerdict;
  runsLong?(command: string): boolean;
}

export interface MyraaScreenToolsAdapter {
  bind(brain: MyraaAgentBrain): void;
  userSpoke(line: string): void;
  userSpeaking(speaking: boolean): void;
  stop(): void;
  turnEnded(aborted: boolean): void;
  close(options: { cancelHands: boolean }): Promise<void> | void;
  labelFor?(name: string, args: Record<string, unknown>): string;
}

export interface MyraaScheduleProvider {
  readonly createToolName: string;
  readonly holdSecs: number;
  readonly labels: Record<string, string>;
  dueWithin(cwd: string, holdSecs: number): boolean;
}

export interface MyraaLifePersona {
  readonly characterId: string;
  readonly name: string;
  readonly needsName: boolean;
  readonly nameFromFacts: boolean;
  setName(candidate: string | unknown): string | null;
  recordTalk(startedAtSec: number, endedAtSec: number): void;
}

export interface MyraaSessionNotebookStore {
  hasSession(sessionId: string): Promise<boolean> | boolean;
  getContextUsed(sessionId: string): Promise<number> | number;
  isSummarized(sessionId: string): Promise<boolean> | boolean;
  getLastSpokenTail(sessionId: string): Promise<string> | string;
}

export interface MyraaAppTool {
  name: string;
  description: string;
  schema: Record<string, unknown>;
}

export type AppToolExecutor = (
  name: string,
  args: Record<string, unknown>
) => Promise<{ ok: boolean; text?: string; image?: { data: string; mimeType?: string } }>;

export interface MyraaModelStreamEvent {
  type: 'message_start' | 'content_block_start' | 'content_block_delta' | 'content_block_stop' | 'message_delta' | 'message_stop';
  index?: number;
  message?: { usage?: TokenUsageLike };
  content_block?: { type: string; id?: string; name?: string };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    partial_json?: string;
    stop_reason?: string;
  };
  usage?: TokenUsageLike;
}

export type MyraaTransportMessage =
  | { kind: 'stream'; event: MyraaModelStreamEvent; parentToolUseId?: string | null }
  | {
      kind: 'assistant';
      error?: string;
      content: Array<{ type: string; text?: string }>;
      parentToolUseId?: string | null;
    }
  | {
      kind: 'user';
      content:
        | string
        | Array<
            | { type: 'text'; text?: string }
            | {
                type: 'tool_result';
                tool_use_id: string;
                is_error?: boolean;
                content: unknown;
              }
          >;
      parentToolUseId?: string | null;
    }
  | {
      kind: 'system';
      subtype: 'status' | 'compact_boundary' | string;
      data: Record<string, any>;
    }
  | {
      kind: 'task_started';
      task_id: string;
      tool_use_id?: string;
      description?: string;
    }
  | {
      kind: 'task_update';
      task_id: string;
      status?: string;
      patch?: { status?: string };
    }
  | {
      kind: 'result';
      subtype: string;
      is_error?: boolean;
      errors?: string[];
      result?: string;
      session_id?: string;
      terminal_reason?: string;
      num_turns?: number;
      duration_ms?: number;
      total_cost_usd?: number;
      api_error_status?: number;
      usage?: TokenUsageLike;
    };

export interface MyraaPreToolHookResult {
  allowed: boolean;
  reason?: string;
  updatedInput?: Record<string, unknown>;
}

export interface MyraaTransportHooks {
  preToolUse: (
    toolName: string,
    toolInput: Record<string, unknown>,
    toolUseId?: string | null
  ) => Promise<MyraaPreToolHookResult>;
  canUseTool: (
    toolName: string,
    toolInput: Record<string, unknown>,
    toolUseId?: string | null
  ) => Promise<{ allowed: boolean; message?: string }>;
  preCompact?: (trigger: string) => Promise<{ systemMessage: string }>;
  executeAppTool?: AppToolExecutor;
}

export interface MyraaModelClient {
  receiveMessages(): AsyncIterable<MyraaTransportMessage>;
  query(text: string): Promise<void>;
  interrupt(): Promise<void>;
  disconnect(): Promise<void>;
  getContextUsage?(): Promise<{ autoCompactThreshold?: number; rawMaxTokens?: number }>;
}

export interface MyraaModelTransport {
  connect(config: MyraaAgentConfig, hooks: MyraaTransportHooks): Promise<MyraaModelClient>;
}

export interface MyraaAgentConfig {
  model: string;
  systemPrompt: string;
  cwd?: string;
  effort?: string;
  thinking?: Record<string, unknown> | null;
  builtinTools?: string[];
  appTools?: MyraaAppTool[];
  maxTurns?: number;
  floor?: boolean;
  sessionId?: string;
  resume?: boolean;
  freshSystemPrompt?: string | null;
  memoryDir?: string;
  life?: MyraaLifePersona | null;
  voice?: boolean;
  persist?: boolean;
  skillsPlugin?: string;
  skills?: string[];
  voiceGender?: VoiceGender;
  voiceScript?: VoiceScript;
}

export interface MyraaAgentEngineDependencies {
  listener: BrainListener;
  transport: MyraaModelTransport;
  callApp?: AppToolExecutor | null;
  screen?: MyraaScreenToolsAdapter | null;
  safety?: MyraaSafetyReviewer | null;
  schedules?: MyraaScheduleProvider | null;
  floorProcessor?: MyraaFloorTagProcessor;
  sessionStore?: MyraaSessionNotebookStore | null;
  isOpeningCue?: (text: string) => boolean;
}

interface ActiveRun {
  trigger: 'user' | 'cue' | 'notice';
  startedMs: number;
  toolCalls: number;
  toolErrors: number;
  held: number;
  refused: number;
  errorKind: string;
  tools: Map<string, [number, number]>;
  keys: Map<string, string>;
}

const defaultSafetyReviewer: MyraaSafetyReviewer = new MyraaSafetyGuard();

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `myraa-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export class MyraaAgentEngine implements MyraaAgentBrain {
  private readonly _config: Required<
    Pick<
      MyraaAgentConfig,
      'model' | 'systemPrompt' | 'effort' | 'maxTurns' | 'floor' | 'voice' | 'persist' | 'voiceGender' | 'voiceScript'
    >
  > &
    MyraaAgentConfig;
  private readonly _listener: BrainListener;
  private readonly _transport: MyraaModelTransport;
  private readonly _callApp: AppToolExecutor | null;
  private readonly _screen: MyraaScreenToolsAdapter | null;
  private readonly _safety: MyraaSafetyReviewer;
  private readonly _schedules: MyraaScheduleProvider | null;
  private readonly _floorProcessor: MyraaFloorTagProcessor;
  private readonly _sessionStore: MyraaSessionNotebookStore | null;
  private readonly _isOpeningCue: (text: string) => boolean;

  private _client: MyraaModelClient | null = null;
  private _readerAbort: AbortController | null = null;
  private _readyPromise: Promise<void>;
  private _resolveReady!: () => void;
  private _readySettled = false;
  private _closed = false;

  private _settled = false;
  private _lastQuery = '';

  private _working = false;
  private _usedTools = false;
  private _replyOpen = false;
  private _cut = false;
  private _userSpeaking = false;
  private _unheard = false;
  private _dropUntil = 0;
  private _errorTold = false;

  private _spoke = false;
  private _messageSeq = 0;
  private _nudgedSeq = -1;

  private _tools = new Map<string, string>();
  private _toolStarted = new Map<string, number>();
  private _messageTools: Array<[string, string]> = [];
  private _messageDone = false;
  private _currentTool: string | null = null;
  private _lastTool = '';

  private _backgroundCalls = new Set<string>();
  private _jobs = new Map<string, string>();
  private _noticeDue = false;
  private _userPending = false;

  private _ctxCall = 0;
  private _ctxUsed = 0;
  private _compacting = false;
  private _summarized = false;
  private _compactSince = 0;
  private _stopAfterCompact = false;
  private _compactFailed = false;
  private _spokenTail = '';
  private _ctxWindow: number;
  private _ctxLimit: number;

  private _gate: 'pending' | 'open' | 'quiet' = 'open';
  private _gateBuf = '';
  private _tags: { feed(chunk: string): string; flush(): string };
  private _awaiting = false;
  private _mayContinue = false;
  private _quietTurn = false;
  private _cueTurn = false;
  private _held: string | null = null;

  private _userLines = 0;
  private _firstLineAt = 0;
  private _talkRecorded = false;

  private _hushRest = false;
  private _turnSpoken = 0;

  private _jobSteps = 0;
  private _heldWords: string[] | null = null;
  private _messageThought = false;
  private _stopReason = '';
  private _pendingBlock: [number, string, string[]] | null = null;

  private _run: ActiveRun | null = null;

  constructor(config: MyraaAgentConfig, deps: MyraaAgentEngineDependencies) {
    this._config = {
      ...config,
      effort: config.effort ?? 'low',
      maxTurns: config.maxTurns ?? 40,
      floor: config.floor ?? false,
      voice: config.voice ?? true,
      persist: config.persist ?? true,
      voiceGender: config.voiceGender ?? 'female',
      voiceScript: config.voiceScript ?? 'roman',
      memoryDir: config.memoryDir ?? '',
      sessionId: config.sessionId ?? '',
      resume: config.resume ?? false,
      builtinTools: config.builtinTools ? [...config.builtinTools] : ['Recall', 'Remember', 'DeviceAction', 'TaskStop'],
      appTools: config.appTools ? [...config.appTools] : [],
      skills: config.skills ? [...config.skills] : [],
    };
    this._listener = deps.listener;
    this._transport = deps.transport;
    this._callApp = deps.callApp ?? null;
    this._screen = deps.screen ?? null;
    this._safety = deps.safety ?? defaultSafetyReviewer;
    this._schedules = deps.schedules === undefined ? defaultScheduleProvider : deps.schedules;
    this._floorProcessor = deps.floorProcessor ?? defaultFloorTagProcessor;
    this._sessionStore = deps.sessionStore ?? null;
    this._isOpeningCue = deps.isOpeningCue ?? (() => false);
    this._tags = this._floorProcessor.createScrubber();

    if (this._screen !== null) {
      this._screen.bind(this);
    }

    const pt = compactPoint(this._config.model);
    this._ctxWindow = pt.window;
    this._ctxLimit = pt.limit;

    this._readyPromise = new Promise<void>((resolve) => {
      this._resolveReady = resolve;
    });
  }

  private _markReady(): void {
    if (!this._readySettled) {
      this._readySettled = true;
      this._resolveReady();
    }
  }

  // ── Lifecycle & State Properties ──────────────────────────────────────────

  get working(): boolean {
    return this._working;
  }

  get closed(): boolean {
    return this._closed;
  }

  get doingWork(): boolean {
    return this._working && this._usedTools;
  }

  get jobs(): string[] {
    return Array.from(this._jobs.values());
  }

  get reminderSoon(): boolean {
    if (!this._schedules || this._closed) return false;
    const builtins = this._config.builtinTools || [];
    if (!builtins.includes(this._schedules.createToolName)) return false;
    return this._schedules.dueWithin(this._config.cwd || '', this._schedules.holdSecs);
  }

  get onScreen(): boolean {
    return this.doingWork && isScreenTool(this._lastTool);
  }

  get resuming(): boolean {
    return Boolean(this._config.resume);
  }

  get contextUsage(): { used: number; limit: number; window: number; compacting: boolean; summarized: boolean } {
    return {
      used: this._ctxUsed,
      limit: this._ctxLimit,
      window: this._ctxWindow,
      compacting: this._compacting,
      summarized: this._summarized,
    };
  }

  async waitReady(): Promise<void> {
    await this._readyPromise;
  }

  currentToolId(): string | null {
    return this._currentTool;
  }

  messageSeq(): number {
    return this._messageSeq;
  }

  laterToolNames(toolId: string | null): string[] | null {
    if (!toolId) return null;
    const idx = this._messageTools.findIndex(([id]) => id === toolId);
    if (idx === -1) return null;
    const later = this._messageTools.slice(idx + 1).map(([, name]) => name);
    return later.length > 0 || this._messageDone ? later : null;
  }

  private _buildHooks(): MyraaTransportHooks {
    return {
      preToolUse: (name, args, toolUseId) => this._preToolUse(name, args, toolUseId ?? null),
      canUseTool: (name, args, toolUseId) => this._canUseTool(name, args, toolUseId ?? null),
      preCompact: this._config.voice ? async () => ({ systemMessage: COMPACT_INSTRUCTIONS }) : undefined,
      executeAppTool: this._callApp ? (name, args) => this._executeAppTool(name, args) : undefined,
    };
  }

  async start(): Promise<void> {
    if (this._closed) {
      this._markReady();
      return;
    }
    let client: MyraaModelClient;
    try {
      client = await this._transport.connect(this._config, this._buildHooks());
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (this._resumeLost(msg) && (await this._startFresh(msg))) {
        this._markReady();
        return;
      }
      this._markReady();
      await this._emit('error', {
        detail: `agent_start_failed: ${err?.name || 'Error'}: ${msg}`,
        fatal: true,
      });
      return;
    }

    if (this._closed) {
      await this._disconnect(client);
      this._markReady();
      return;
    }

    this._client = client;
    this._startReader(client);
    this._markReady();

    await this._tellSession();
    void this._learnCompactPoint(client);

    if (this._config.resume && this._config.sessionId && this._sessionStore) {
      try {
        const [used, summarized, tail] = await Promise.all([
          this._sessionStore.getContextUsed(this._config.sessionId),
          this._sessionStore.isSummarized(this._config.sessionId),
          this._sessionStore.getLastSpokenTail(this._config.sessionId),
        ]);
        this._ctxUsed = used || 0;
        this._summarized = Boolean(summarized);
        this._spokenTail = tail || '';
        if (this._ctxUsed || this._summarized) {
          await this._tellContext();
        }
      } catch {
        // Non-fatal if session store query fails
      }
    }

    const life = this._config.life;
    if (life && life.nameFromFacts && life.name) {
      await this._emit('life', { character: life.characterId, name: life.name });
    }
  }

  private _startReader(client: MyraaModelClient): void {
    if (this._readerAbort) {
      this._readerAbort.abort();
    }
    const controller = new AbortController();
    this._readerAbort = controller;
    void this._read(client, controller.signal);
  }

  private async _read(client: MyraaModelClient, signal: AbortSignal): Promise<void> {
    try {
      for await (const message of client.receiveMessages()) {
        if (signal.aborted || client !== this._client) {
          return;
        }
        await this.handleMessage(message);
      }
    } catch (err: any) {
      if (signal.aborted || client !== this._client) {
        return;
      }
      const msg = String(err?.message || err || '');
      if (this._resumeLost(msg) && (await this._startFresh(msg))) {
        return;
      }
      if (!this._closed) {
        if (this._working) {
          await this._runEnd('failed', 'agent_exited');
        }
        this._working = false;
        await this._closeReply();
        await this._emit('error', {
          detail: `agent_exited: ${err?.name || 'Error'}: ${msg}`,
          fatal: true,
        });
      }
    }
  }

  private async _tellSession(): Promise<void> {
    if (this._config.sessionId) {
      await this._emit('session', {
        id: this._config.sessionId,
        resumed: Boolean(this._config.resume),
      });
    }
  }

  private async _query(client: MyraaModelClient, text: string): Promise<void> {
    this._lastQuery = text;
    await client.query(text);
  }

  private _resumeLost(detail: string): boolean {
    return Boolean(this._config.resume) && !this._settled && !this._closed && detail.includes(RESUME_MISSING);
  }

  private async _startFresh(_detail: string): Promise<boolean> {
    this._config.resume = false;
    this._config.sessionId = generateSessionId();
    this._ctxCall = 0;
    this._ctxUsed = 0;
    this._summarized = false;
    if (this._config.freshSystemPrompt) {
      this._config.systemPrompt = this._config.freshSystemPrompt;
    }

    const old = this._client;
    this._client = null;
    if (old) {
      await this._disconnect(old);
    }

    let client: MyraaModelClient;
    try {
      client = await this._transport.connect(this._config, this._buildHooks());
    } catch {
      return false;
    }

    if (this._closed) {
      await this._disconnect(client);
      return true;
    }

    this._client = client;
    this._startReader(client);
    await this._tellSession();

    if (this._lastQuery) {
      this._working = true;
      try {
        await client.query(this._lastQuery);
      } catch {
        this._working = false;
        return false;
      }
    }
    return true;
  }

  async stop(options?: { touchHands?: boolean }): Promise<void> {
    const touchHands = options?.touchHands ?? true;
    this._closed = true;
    this._markReady();

    if (this._working) {
      await this._runEnd('stopped');
      this._working = false;
    }

    const readerAbort = this._readerAbort;
    this._readerAbort = null;
    if (readerAbort) {
      readerAbort.abort();
    }

    const client = this._client;
    this._client = null;

    if (this._screen) {
      await this._screen.close({ cancelHands: touchHands });
    }

    this._recordTalk();
    if (client) {
      await this._disconnect(client);
    }
  }

  private async _disconnect(client: MyraaModelClient): Promise<void> {
    try {
      await Promise.race([
        client.disconnect(),
        new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
      ]);
    } catch {
      // ignore teardown errors
    }
  }

  private _recordTalk(): void {
    const life = this._config.life;
    if (!life || this._talkRecorded || this._userLines === 0) return;
    this._talkRecorded = true;
    life.recordTalk(this._firstLineAt, Date.now() / 1000);
  }

  /** Helper invoked when the `choose_my_name` life tool executes */
  async applyChosenName(candidate: string): Promise<{ ok: boolean; text: string }> {
    const life = this._config.life;
    if (!life) {
      return { ok: false, text: 'Persona naming is not active.' };
    }
    const saved = life.setName(candidate);
    if (!saved) {
      return {
        ok: false,
        text: 'That name did not save — use a real first name of 2 to 24 letters. Choose again.',
      };
    }
    await this._emit('life', { character: life.characterId, name: saved });
    this._hushRest = this._spoke;
    return {
      ok: true,
      text:
        `Saved: your name is ${saved} now, and it stays yours. They already heard what you said, so end your turn here — ` +
        'no need to repeat yourself or mention the saving.',
    };
  }

  private async _executeAppTool(
    name: string,
    args: Record<string, unknown>
  ): Promise<{ ok: boolean; text?: string; image?: { data: string; mimeType?: string } }> {
    if (name === 'choose_my_name' || name === `${LIFE_PREFIX}choose_my_name`) {
      return this.applyChosenName(String(args?.name ?? ''));
    }
    if (!this._callApp) {
      return { ok: false, text: `${name} is not connected.` };
    }
    try {
      return await this._callApp(name, args);
    } catch (err: any) {
      return { ok: false, text: `${name} did not work: ${err?.message || err}` };
    }
  }

  // ── User Interaction Entrypoints ──────────────────────────────────────────

  async say(text: string, options?: { note?: string; midJob?: boolean }): Promise<void> {
    const clean = String(text || '').trim();
    if (!clean) return;
    await this._readyPromise;
    const client = this._client;
    if (!client || this._closed) return;

    if (!this._isOpeningCue(clean)) {
      this._userLines += 1;
      if (!this._firstLineAt) {
        this._firstLineAt = Date.now() / 1000;
      }
    }

    let query = clean;
    if (this._unheard) {
      query = `${query}\n\n[They were speaking over you, so they did not hear your last line.]`;
      this._unheard = false;
    }
    if (options?.note) {
      query = `${query}\n\n${options.note}`;
    }

    await this._sendTurn(client, query, { line: clean, midJob: Boolean(options?.midJob) });
  }

  async retry(line: string): Promise<void> {
    const clean = String(line || '').trim();
    const client = this._client;
    if (!clean || !client || this._closed || this._working) return;
    this._unheard = false;
    await this._sendTurn(client, UNHEARD_RETRY, { line: clean, midJob: false });
  }

  private async _sendTurn(
    client: MyraaModelClient,
    query: string,
    opts: { line: string; midJob: boolean }
  ): Promise<void> {
    if (this._config.floor) {
      this._awaiting = true;
      this._mayContinue = opts.midJob;
      this._quietTurn = false;
      this._cueTurn = false;
      this._held = opts.line;
    } else if (this._screen) {
      this._screen.userSpoke(opts.line);
    }

    this._spoke = false;
    this._hushRest = false;
    this._turnSpoken = 0;
    this._nudgedSeq = -1;
    this._jobSteps = 0;
    this._working = true;
    this._userPending = true;
    this._runBegin('user');

    try {
      await this._query(client, query);
    } catch (err: any) {
      this._working = false;
      this._userPending = false;
      await this._runEnd('failed', 'agent_send_failed');
      await this._emit('error', {
        detail: `agent_send_failed: ${err?.name || 'Error'}: ${err?.message || err}`,
        fatal: true,
      });
    }
  }

  async cue(text: string): Promise<boolean> {
    const clean = String(text || '').trim();
    if (!clean) return false;

    const readyInTime = await Promise.race([
      this._readyPromise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), CUE_READY_WAIT_MS)),
    ]);
    if (!readyInTime) return false;

    const client = this._client;
    if (!client || this._closed || this._working) return false;

    this._awaiting = true;
    this._mayContinue = false;
    this._quietTurn = false;
    this._cueTurn = true;
    this._held = null;
    this._spoke = true; // No SPEAK_FIRST lock on cue turns since tools are disabled
    this._hushRest = false;
    this._turnSpoken = 0;
    this._nudgedSeq = -1;
    this._jobSteps = 0;
    this._working = true;
    this._runBegin('cue');

    try {
      await this._query(client, clean);
      return true;
    } catch (err: any) {
      this._working = false;
      await this._runEnd('failed', 'agent_send_failed');
      await this._emit('error', {
        detail: `agent_send_failed: ${err?.name || 'Error'}: ${err?.message || err}`,
        fatal: true,
      });
      return false;
    }
  }

  async compactNow(): Promise<boolean> {
    const client = this._client;
    if (!client || this._closed || this._working || this._compacting) return false;
    this._working = true;
    try {
      await this._query(client, '/compact');
      return true;
    } catch {
      this._working = false;
      return false;
    }
  }

  userSpeaking(speaking: boolean): void {
    this._userSpeaking = speaking;
    if (this._screen) {
      this._screen.userSpeaking(speaking);
    }
  }

  async bargeIn(): Promise<void> {
    if (this._compacting) {
      await this._closeReply();
      return;
    }
    if (this._replyOpen) {
      this._cut = true;
      this._unheard = true;
      await this._closeReply();
    }
    if (this._working && !this._usedTools) {
      await this.interrupt();
    }
  }

  async interrupt(): Promise<void> {
    const client = this._client;
    if (!client || !this._working) return;
    if (this._compacting && Date.now() - this._compactSince < COMPACT_HOLD_MAX_MS) {
      this._stopAfterCompact = true;
      return;
    }
    this._stopAfterCompact = false;
    if (this._screen) {
      this._screen.stop();
    }
    this._dropUntil = Date.now() + DROP_FAILSAFE_MS;
    await this._closeReply();
    try {
      await client.interrupt();
    } catch {
      // ignore interrupt errors
    }
  }

  // ── Pre-Tool Safety & UX Guards ───────────────────────────────────────────

  private async _preToolUse(
    name: string,
    args: Record<string, unknown>,
    toolUseId: string | null
  ): Promise<MyraaPreToolHookResult> {
    const cleanArgs = { ...(args || {}) };
    const { allowed, message } = await this._decide(name, cleanArgs, toolUseId);
    if (!allowed) {
      return { allowed: false, reason: message };
    }

    const callId = toolUseId || '';
    if (this._safety.shellTools?.has(name)) {
      let effectiveArgs = cleanArgs;
      if (!effectiveArgs.run_in_background && this._safety.runsLong?.(String(effectiveArgs.command || ''))) {
        effectiveArgs = { ...effectiveArgs, run_in_background: true };
      }
      if (effectiveArgs.run_in_background && callId) {
        this._backgroundCalls.add(callId);
      }
      if (effectiveArgs !== cleanArgs) {
        return { allowed: true, updatedInput: effectiveArgs };
      }
    } else if (
      this._schedules &&
      name === this._schedules.createToolName &&
      this._config.persist &&
      cleanArgs.durable !== true
    ) {
      return { allowed: true, updatedInput: { ...cleanArgs, durable: true } };
    }

    return { allowed: true };
  }

  private async _canUseTool(
    name: string,
    args: Record<string, unknown>,
    toolUseId: string | null
  ): Promise<{ allowed: boolean; message?: string }> {
    const { allowed, message } = await this._decide(name, { ...(args || {}) }, toolUseId);
    return allowed ? { allowed: true } : { allowed: false, message };
  }

  private async _decide(
    name: string,
    args: Record<string, unknown>,
    toolId: string | null
  ): Promise<{ allowed: boolean; message: string }> {
    const reviewed = this._review(name, args);
    if (reviewed.allowed) {
      await this._toolRunning(toolId, name, args);
    }
    return reviewed;
  }

  private _review(name: string, args: Record<string, unknown>): { allowed: boolean; message: string } {
    if (this._quietTurn) {
      return { allowed: false, message: QUIET_TOOLS };
    }
    if (this._cueTurn) {
      return { allowed: false, message: CUE_TOOLS };
    }

    let verdict: SafetyVerdict;
    try {
      verdict = this._safety.reviewTool(name, args, { memoryDir: this._config.memoryDir });
    } catch (err: any) {
      // Fail-closed if safety reviewer throws
      verdict = { action: 'deny', reason: String(err?.message || 'Safety check failed') };
    }

    if (verdict.action === 'allow') {
      if (
        this._config.voice &&
        !this._spoke &&
        !name.startsWith(LIFE_PREFIX) &&
        name !== 'choose_my_name' &&
        (this._nudgedSeq === -1 || this._nudgedSeq === this._messageSeq)
      ) {
        this._nudgedSeq = this._messageSeq;
        return { allowed: false, message: SPEAK_FIRST };
      }
      return { allowed: true, message: '' };
    }

    if (verdict.action === 'redo') {
      return { allowed: false, message: `NOT RUN YET: ${verdict.reason || 'Adjust tool arguments.'}` };
    }

    const reason = verdict.reason || 'Restricted action.';
    return {
      allowed: false,
      message:
        `REFUSED: ${reason}. Myraa never does this from a voice request. ` +
        'Tell them plainly that you will not do it and why; offer a safer way if there is one.',
    };
  }

  private async _toolRunning(
    toolId: string | null,
    name: string,
    args: Record<string, unknown>
  ): Promise<void> {
    this._usedTools = true;
    this._currentTool = toolId;
    this._lastTool = name;

    const label = describeTool(name, args, {
      memoryDir: this._config.memoryDir,
      shellTools: this._safety.shellTools,
      scheduleLabels: this._schedules?.labels,
      screenLabelFor: this._screen?.labelFor ? (n, a) => this._screen!.labelFor!(n, a) : undefined,
    });
    const key = toolId || `${name}-${this._tools.size}`;
    this._tools.set(key, label);
    this._toolStarted.set(key, Date.now());
    this._runTool(key, name);

    if (!this._talkTool(name, args)) {
      this._jobSteps += 1;
    }
    this._hushAfter(name, args);

    await this._emit('tool_start', {
      id: key,
      tool: name,
      label,
      args: toolArgs(args),
    });
  }

  private _talkTool(name: string, args: Record<string, unknown> | null): boolean {
    if (name.startsWith(LIFE_PREFIX) || name === 'choose_my_name') return true;
    const mcpShort = stripMcpPrefix(name);
    if (mcpShort !== null && APP_MEMORY_TOOLS.has(mcpShort)) return true;
    if (MEMORY_FILE_TOOLS.has(name) && args) {
      return inMemoryDir(args.file_path || args.path || '', this._config.memoryDir || '');
    }
    return false;
  }

  private _hushAfter(name: string, args: Record<string, unknown>): void {
    const target = args.file_path || args.path || '';
    if (name in FILE_VERBS || name === 'Glob' || name === 'Grep') {
      if (inMemoryDir(target, this._config.memoryDir || '')) {
        if ((name === 'Write' || name === 'Edit') && this._turnSpoken >= MEMORY_HUSH_CHARS) {
          this._hushRest = true;
        }
        return;
      }
    }
    if (!name.startsWith(LIFE_PREFIX) && name !== 'choose_my_name') {
      this._hushRest = false;
    }
  }

  // ── Incoming Stream & Lifecycle Message Handling ──────────────────────────

  private async _emit(event: BrainEventType, data: Record<string, unknown> = {}): Promise<void> {
    try {
      await this._listener(event, data);
    } catch {
      // Listener errors must never crash the brain
    }
  }

  private async _closeReply(): Promise<void> {
    if (this._replyOpen) {
      this._replyOpen = false;
      await this._emit('reply_end');
    }
  }

  private _dropping(): boolean {
    if (!this._dropUntil) return false;
    if (Date.now() > this._dropUntil) {
      this._dropUntil = 0;
      return false;
    }
    return true;
  }

  async handleMessage(message: MyraaTransportMessage): Promise<void> {
    if (message.kind === 'result') {
      await this._onResult(message);
      return;
    }
    if (message.kind === 'task_started') {
      await this._onJobStarted(message);
      return;
    }
    if (message.kind === 'task_update') {
      await this._onJobUpdate(message);
      return;
    }
    if (message.kind === 'system') {
      await this._onSystem(message);
      return;
    }
    if (message.parentToolUseId) {
      return; // Sub-task message; never spoken directly
    }
    if (message.kind === 'stream') {
      await this._onStream(message.event);
      return;
    }
    if (message.kind === 'assistant') {
      await this._onAssistant(message);
      return;
    }
    if (message.kind === 'user') {
      await this._onUserEcho(message);
    }
  }

  private async _onUserEcho(message: Extract<MyraaTransportMessage, { kind: 'user' }>): Promise<void> {
    const content = message.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (!block || typeof block !== 'object' || block.type !== 'tool_result') continue;
      const ran = this._tools.has(block.tool_use_id);
      this._runResult(block, ran);
      if (!ran) continue;
      this._tools.delete(block.tool_use_id);
      const started = this._toolStarted.get(block.tool_use_id);
      this._toolStarted.delete(block.tool_use_id);
      await this._emit('tool_end', {
        id: block.tool_use_id,
        ok: !block.is_error,
        output: toolOutput(block.content),
        ms: started !== undefined ? Math.max(0, Date.now() - started) : null,
      });
    }
  }

  private async _onJobStarted(msg: Extract<MyraaTransportMessage, { kind: 'task_started' }>): Promise<void> {
    const callId = msg.tool_use_id || '';
    if (!this._backgroundCalls.has(callId)) return;
    this._backgroundCalls.delete(callId);
    const label = clipText(msg.description || 'A command', 80);
    this._jobs.set(msg.task_id, label);
    await this._emit('job_start', {
      id: msg.task_id,
      label,
      running: this._jobs.size,
    });
  }

  private async _onJobUpdate(msg: Extract<MyraaTransportMessage, { kind: 'task_update' }>): Promise<void> {
    const status = String(msg.patch?.status || msg.status || '');
    if (!JOB_OVER_STATUSES.has(status) || !this._jobs.has(msg.task_id)) return;
    const label = this._jobs.get(msg.task_id)!;
    this._jobs.delete(msg.task_id);
    this._noticeDue = status === 'completed' || status === 'failed';
    await this._emit('job_end', {
      id: msg.task_id,
      label,
      status,
      running: this._jobs.size,
    });
  }

  private async _learnCompactPoint(client: MyraaModelClient): Promise<void> {
    if (!client.getContextUsage) return;
    try {
      const usage = await Promise.race([
        client.getContextUsage(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), COMPACT_POINT_WAIT_MS)),
      ]);
      if (!usage || client !== this._client) return;
      const limit = Number(usage.autoCompactThreshold || 0);
      const windowSize = Number(usage.rawMaxTokens || 0);
      if (limit <= 0 || windowSize <= 0) return;
      if (windowSize === this._ctxWindow && limit === this._ctxLimit) return;
      this._ctxWindow = windowSize;
      this._ctxLimit = limit;
      if (this._ctxUsed || this._summarized) {
        await this._tellContext();
      }
    } catch {
      // Use estimated compactPoint fallback silently
    }
  }

  private async _tellContext(options: { compacted?: boolean; failed?: boolean } = {}): Promise<void> {
    const payload: Record<string, unknown> = {
      used: this._ctxUsed,
      limit: this._ctxLimit,
      window: this._ctxWindow,
      compacting: this._compacting,
      summarized: this._summarized,
    };
    if (options.compacted) payload.compacted = true;
    if (options.failed) payload.compact_failed = true;
    await this._emit('context', payload);
  }

  private async _compactNotice(kind: CompactNoticeKind): Promise<void> {
    if (!this._config.voice || this._cueTurn || this._userSpeaking) return;
    if (kind === 'start' && !this._userPending) return;
    const line = compactLine(kind, this._spokenTail, this._config.voiceGender, this._config.voiceScript);
    await this._closeReply();
    this._replyOpen = true;
    await this._emit('reply_start');
    await this._emit('text', { text: line });
    await this._closeReply();
  }

  private async _releaseStop(): Promise<void> {
    if (!this._stopAfterCompact) return;
    this._stopAfterCompact = false;
    await this.interrupt();
  }

  private _noteUsage(kind: 'message_start' | 'message_delta', event: MyraaModelStreamEvent): void {
    if (kind === 'message_start') {
      this._ctxCall = contextTokens(event.message?.usage, false);
      if (this._ctxCall) {
        this._ctxUsed = this._ctxCall;
      }
      return;
    }
    const out = Math.max(0, Math.floor(Number(event.usage?.output_tokens || 0) || 0));
    if (this._ctxCall) {
      this._ctxUsed = this._ctxCall + out;
    }
  }

  private async _onSystem(message: Extract<MyraaTransportMessage, { kind: 'system' }>): Promise<void> {
    const data = message.data || {};
    if (message.subtype === 'status') {
      const compacting = data.status === 'compacting';
      const result = data.compact_result;
      if (compacting) {
        if (this._compacting) return;
        this._compacting = true;
        this._compactSince = Date.now();
        this._compactFailed = false;
        await this._tellContext();
        await this._compactNotice('start');
        return;
      }
      if (!this._compacting && result === undefined) return;
      this._compacting = false;
      if (result === 'success') return; // Wait for `compact_boundary`
      const error = String(data.compact_error || '');
      const failed = result === 'failed' && error !== 'aborted';
      if (failed) {
        this._compactFailed = true;
      }
      await this._tellContext({ failed });
      await this._releaseStop();
    } else if (message.subtype === 'compact_boundary') {
      this._compacting = false;
      this._summarized = true;
      this._ctxCall = 0;
      this._ctxUsed = 0;
      await this._tellContext({ compacted: true });
      await this._releaseStop();
    }
  }

  private async _onStream(event: MyraaModelStreamEvent): Promise<void> {
    const kind = event.type;
    if (kind === 'message_start' || kind === 'message_delta') {
      this._noteUsage(kind, event);
    }

    if (kind === 'message_start') {
      const selfStarted = !this._working && (this._noticeDue || !this._userPending);
      this._runBegin(selfStarted ? 'notice' : 'user');
      if (selfStarted) {
        this._noticeDue = false;
        this._spoke = true;
        this._jobSteps = 0;
      }
      this._userPending = false;
      this._working = true;
      this._cut = false;
      this._compactFailed = false;
      this._messageSeq += 1;
      this._messageTools = [];
      this._messageDone = false;
      this._gate = this._quietTurn ? 'quiet' : 'pending';
      this._gateBuf = '';
      this._tags.flush();
      this._heldWords = this._config.voice && this._jobSteps >= QUIET_AFTER_STEPS ? [] : null;
      this._messageThought = false;
      this._stopReason = '';
      this._pendingBlock = null;
      return;
    }

    if (kind === 'content_block_start') {
      const block = event.content_block;
      if (block?.type === 'tool_use') {
        this._messageTools.push([String(block.id || ''), String(block.name || '')]);
      }
    } else if (kind === 'message_delta') {
      this._stopReason = String(event.delta?.stop_reason || '');
    } else if (kind === 'message_stop') {
      this._messageDone = true;
    }

    if (this._dropping()) return;

    if (kind === 'content_block_delta') {
      const delta = event.delta || {};
      if (delta.type === 'input_json_delta') {
        if (this._pendingBlock && this._pendingBlock[0] === (event.index ?? -1)) {
          this._pendingBlock[2].push(String(delta.partial_json || ''));
        }
        return;
      }
      if (delta.type === 'thinking_delta' && delta.thinking) {
        this._messageThought = true;
        await this._emit('thinking', { text: delta.thinking });
        return;
      }
      if (delta.type !== 'text_delta' || !delta.text) return;
      let text = delta.text;
      if (this._gate === 'quiet') return;
      if (this._gate === 'pending') {
        this._gateBuf += text;
        const opened = this._floorProcessor.openReply(this._gateBuf);
        if (opened.verdict === 'wait') return;
        this._gateBuf = '';
        if (opened.verdict === 'quiet') {
          await this._floorDecided('quiet', opened.why);
          return;
        }
        await this._floorDecided('speak', opened.why);
        text = opened.text;
      }
      if (text) {
        await this._speak(text);
      }
    } else if (kind === 'content_block_start') {
      const block = event.content_block;
      if (block?.type === 'tool_use') {
        await this._settleGate(false);
        this._tags.flush();
        const name = String(block.name || '');
        if (this._heldWords && MEMORY_FILE_TOOLS.has(name) && this._config.memoryDir) {
          this._pendingBlock = [event.index ?? -1, name, []];
        } else {
          await this._settleHeld(this._talkTool(name, null));
        }
        await this._closeReply();
      }
    } else if (kind === 'content_block_stop') {
      if (this._pendingBlock && this._pendingBlock[0] === (event.index ?? -1)) {
        const [, name, chunks] = this._pendingBlock;
        this._pendingBlock = null;
        let parsedArgs: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(chunks.join('') || '{}');
          if (parsed && typeof parsed === 'object') {
            parsedArgs = parsed as Record<string, unknown>;
          }
        } catch {
          parsedArgs = {};
        }
        await this._settleHeld(this._talkTool(name, parsedArgs));
        await this._closeReply();
      }
    } else if (kind === 'message_stop') {
      await this._settleGate(true);
      this._tags.flush();
      await this._settleHeld(this._stopReason !== 'tool_use');
      await this._closeReply();
    }
  }

  private async _speak(text: string): Promise<void> {
    const clean = this._tags.feed(text);
    if (!clean) return;
    if (this._hushRest) return;
    this._spoke = true;
    if (this._heldWords !== null) {
      this._heldWords.push(clean);
      return;
    }
    await this._voice(clean);
  }

  private async _settleHeld(spoken: boolean): Promise<void> {
    const held = this._heldWords;
    if (!held || held.length === 0) return;
    this._heldWords = [];
    const text = held.join('');
    if (spoken) {
      await this._voice(text);
    } else if (text.trim()) {
      await this._emit('thinking', {
        text: `${this._messageThought ? '\n\n' : ''}${text.trim()}`,
      });
      this._messageThought = true;
    }
  }

  private async _voice(text: string): Promise<void> {
    this._turnSpoken += text.length;
    this._spokenTail = (this._spokenTail + text).slice(-600);
    if (this._cut || this._userSpeaking) {
      this._unheard = true;
      return;
    }
    if (!this._replyOpen) {
      this._replyOpen = true;
      await this._emit('reply_start');
    }
    await this._emit('text', { text });
  }

  private async _settleGate(atEnd: boolean): Promise<void> {
    if (this._gate !== 'pending') return;
    const buffered = this._gateBuf;
    this._gateBuf = '';
    const settled = this._floorProcessor.settleReply(buffered, atEnd);
    await this._floorDecided(settled.verdict === 'quiet' ? 'quiet' : 'speak', settled.why);
    if (settled.verdict === 'speak' && settled.text) {
      await this._speak(settled.text);
    }
  }

  private async _floorDecided(kind: 'speak' | 'quiet', why = ''): Promise<void> {
    this._gate = kind === 'quiet' ? 'quiet' : 'open';
    const awaiting = this._awaiting;
    this._awaiting = false;
    if (!awaiting) {
      if (kind === 'quiet') {
        this._spoke = true;
      }
      return;
    }
    const held = this._held;
    this._held = null;
    const cue = this._cueTurn;
    if (kind === 'quiet') {
      this._spoke = true;
      if (!this._mayContinue) {
        this._quietTurn = true;
      }
    } else if (held !== null && this._screen) {
      this._screen.userSpoke(held);
    }
    await this._emit('floor', { decision: kind, why, cue });
  }

  private async _onAssistant(message: Extract<MyraaTransportMessage, { kind: 'assistant' }>): Promise<void> {
    if (!message.error) return;
    if (this._run) {
      this._run.errorKind = runKind(message.error);
    }
    const text = (message.content || [])
      .map((b) => b.text || '')
      .filter(Boolean)
      .join(' ');
    await this._closeReply();
    this._errorTold = true;

    if (this._compactFailed) {
      await this._compactNotice('failed');
      return;
    }
    const hint = ERROR_HINTS[message.error] || message.error;
    await this._emit('error', {
      detail: `${hint} — ${clipText(text, 300)}`,
      kind: message.error,
    });
  }

  private async _onResult(message: Extract<MyraaTransportMessage, { kind: 'result' }>): Promise<void> {
    if (message.is_error) {
      const detail = (message.errors || []).join('; ') || String(message.result || '');
      if (this._resumeLost(detail) && (await this._startFresh(detail))) {
        return;
      }
    }
    this._settled = true;
    const sid = String(message.session_id || '');
    if (sid && this._config.sessionId && sid !== this._config.sessionId) {
      this._config.sessionId = sid;
      await this._tellSession();
    }

    const aborted =
      String(message.terminal_reason || '').startsWith('aborted') || Boolean(this._dropUntil);
    this._dropUntil = 0;
    this._working = false;
    this._usedTools = false;
    this._tools.clear();
    this._toolStarted.clear();
    this._currentTool = null;
    this._lastTool = '';

    if (this._screen) {
      this._screen.turnEnded(aborted);
    }

    await this._closeReply();
    if (this._cueTurn && this._awaiting) {
      await this._floorDecided('quiet', 'other');
    }

    this._quietTurn = false;
    this._cueTurn = false;
    this._hushRest = false;
    this._jobSteps = 0;
    this._heldWords = null;
    this._pendingBlock = null;
    this._gate = 'open';
    this._gateBuf = '';

    const told = this._errorTold;
    this._errorTold = false;
    if (message.is_error && !aborted && !told) {
      const detail = (message.errors || []).join('; ') || String(message.result || message.subtype);
      await this._emit('error', {
        detail: message.api_error_status ? `${detail} (status ${message.api_error_status})` : detail,
        subtype: message.subtype,
      });
    }

    this._stopAfterCompact = false;
    this._compactFailed = false;
    if (this._compacting) {
      this._compacting = false;
      await this._tellContext();
    } else if (this._ctxUsed) {
      await this._tellContext();
    }

    let status: 'stopped' | 'failed' | 'completed';
    if (aborted) {
      status = 'stopped';
    } else if (message.is_error || (this._run && this._run.errorKind)) {
      status = 'failed';
    } else {
      status = 'completed';
    }

    const steps = typeof message.num_turns === 'number' && message.num_turns >= 0 ? message.num_turns : 0;
    // Emit `run` strictly BEFORE `turn_end`
    await this._runEnd(status, message.subtype === 'success' ? '' : message.subtype, steps);
    await this._emit('turn_end', {
      aborted,
      steps,
      cost_usd: message.total_cost_usd ?? 0,
    });
  }

  // ── Run Telemetry (Counts & Tool Names Only — No User Text / Args) ─────────

  private _runBegin(trigger: 'user' | 'cue' | 'notice'): void {
    if (!this._run) {
      this._run = {
        trigger,
        startedMs: Date.now(),
        toolCalls: 0,
        toolErrors: 0,
        held: 0,
        refused: 0,
        errorKind: '',
        tools: new Map(),
        keys: new Map(),
      };
    }
  }

  private _runTool(key: string, name: string): void {
    this._runBegin('user');
    const run = this._run!;
    const short = runToolName(name);
    run.toolCalls += 1;
    run.keys.set(key, short);
    const entry = run.tools.get(short);
    if (entry) {
      entry[0] += 1;
    } else {
      run.tools.set(short, [1, 0]);
    }
  }

  private _runResult(
    block: { tool_use_id: string; is_error?: boolean; content: unknown },
    ran: boolean
  ): void {
    const run = this._run;
    if (!run) return;
    if (ran) {
      if (block.is_error) {
        run.toolErrors += 1;
        const short = run.keys.get(block.tool_use_id);
        const counts = short ? run.tools.get(short) : undefined;
        if (counts) counts[1] += 1;
      }
      return;
    }
    const kind = guardKind(block.content);
    if (kind === 'refused') run.refused += 1;
    else if (kind === 'held') run.held += 1;
  }

  private async _runEnd(
    status: 'completed' | 'failed' | 'stopped',
    errorKind = '',
    steps = 0
  ): Promise<void> {
    const run = this._run;
    this._run = null;
    if (!run) return;
    if (status !== 'failed' && !(run.toolCalls || run.refused || run.held)) {
      return;
    }
    const kind = status === 'failed' ? run.errorKind || runKind(errorKind) || 'unknown' : '';
    const tools = Array.from(run.tools.entries())
      .sort((a, b) => b[1][0] - a[1][0])
      .slice(0, RUN_MAX_TOOLS)
      .map(([name, [calls, errors]]) => ({ name, calls, errors }));

    await this._emit('run', {
      mode: this._config.voice ? 'new' : 'classic',
      trigger: run.trigger,
      status,
      error_kind: kind,
      steps: typeof steps === 'number' && steps >= 0 ? steps : 0,
      tool_calls: run.toolCalls,
      tool_errors: run.toolErrors,
      held: run.held,
      refused: run.refused,
      duration_ms: Math.max(0, Date.now() - run.startedMs),
      tools,
    });
  }
}
