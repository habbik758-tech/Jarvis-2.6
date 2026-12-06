/**
 * MyraaFloor — Mapped from Stonic `floor.py`
 *
 * Conversational floor awareness — "is this utterance meant for me, or for someone else?"
 * Mic stays open continuously, so the engine hears everything (user speech, room
 * side-conversations, phone calls, thinking aloud, YouTube/TV audio). Floor lets the
 * brain decide like a person in the room:
 *
 *  1. `heard(signals)`: Prepends a compact `[moment: ...]` note to every user utterance
 *     with wall clock time, elapsed time since the assistant spoke/asked a question,
 *     interruption/aside memory, foreground app/window, active mic apps, and display-awake video cues.
 *  2. `openReply`, `settleReply`, `SpeakTagScrubber`: Parses the leading `<for-me>` or
 *     `<quiet:aside|self|media|wait|rest>` decision tag before audio leaves the brain,
 *     and scrubs stray `<for-me>` / `</for-me>` tags across streamed chunks.
 *  3. `due({ busy })`: Proactively offers gentle follow-up cues during silence when a
 *     question goes unanswered (`nudge_after_secs` -> `nudge_again_secs`, max `max_nudges`)
 *     or when an aside interrupted the assistant mid-sentence (`resume_after_secs`),
 *     respecting `aside_hold_secs` and explicit `quiet:wait` requests.
 */

import type { MyraaContextSignals, MyraaFloorController } from './MyraaAgentService';

export const QUIET_TAG = '<quiet';
export const SPEAK_TAG = '<for-me>';

const _QUIET = /^<\s*quiet\b([^>]*)>/i;
const _SPEAK = /^<\s*for[\s-]me\s*\/?\s*>/i;

export const WHYS = ['aside', 'self', 'media', 'wait', 'rest'] as const;
export const TAG_LIMIT = 32;

const _STRAY_SPEAK = /<\s*\/?\s*for[\s_-]*me\s*\/?\s*>/gi;
const _STRAY_TARGET = '<forme';

export interface FloorReplyVerdict {
  verdict: 'wait' | 'quiet' | 'speak';
  why: string;
  text: string;
}

function extractWhy(inside: string): string {
  const low = inside.toLowerCase();
  for (const name of WHYS) {
    if (low.includes(name)) return name;
  }
  return 'other';
}

/**
 * Inspects the beginning of a model reply to determine whether to wait for more
 * characters, remain quiet (`<quiet:...>`), or speak (`<for-me>` or untagged).
 */
export function openReply(start: string): FloorReplyVerdict {
  const text = String(start ?? '').trimStart();
  if (!text) {
    return { verdict: 'wait', why: '', text: '' };
  }
  if (!text.startsWith('<')) {
    return { verdict: 'speak', why: '', text: start };
  }
  const close = text.indexOf('>');
  if (close < 0) {
    if (text.length < TAG_LIMIT) {
      return { verdict: 'wait', why: '', text: '' };
    }
    if (text.toLowerCase().startsWith(QUIET_TAG)) {
      return { verdict: 'quiet', why: extractWhy(text), text: '' };
    }
    return { verdict: 'speak', why: '', text: start };
  }
  const tag = text.slice(0, close + 1);
  const quietMatch = tag.match(_QUIET);
  if (quietMatch) {
    return { verdict: 'quiet', why: extractWhy(quietMatch[1] ?? ''), text: '' };
  }
  if (_SPEAK.test(tag)) {
    return { verdict: 'speak', why: '', text: text.slice(close + 1).trimStart() };
  }
  return { verdict: 'speak', why: '', text: start };
}

/**
 * Strips stray `<for-me>` / `</for-me>` tags mid- or end-of-reply across streamed text
 * deltas, buffering incomplete `<for-...` suffixes across chunk boundaries.
 */
export class SpeakTagScrubber {
  private _held = '';

  feed(text: string): string {
    let joined = `${this._held}${text}`.replace(_STRAY_SPEAK, '');
    this._held = '';
    const cut = joined.lastIndexOf('<');
    if (cut >= 0 && !joined.slice(cut).includes('>') && joined.length - cut < TAG_LIMIT) {
      const tail = joined.slice(cut).toLowerCase().replace(/[\s_\-/]/g, '');
      if (_STRAY_TARGET.startsWith(tail)) {
        this._held = joined.slice(cut);
        joined = joined.slice(0, cut);
      }
    }
    return joined;
  }

  flush(): string {
    this._held = '';
    return '';
  }
}

/**
 * Finalizes the floor decision when a message ends or calls a tool while still buffering.
 */
export function settleReply(start: string, atEndOrOptions: boolean | { atEnd: boolean }): FloorReplyVerdict {
  const atEnd = typeof atEndOrOptions === 'boolean' ? atEndOrOptions : Boolean(atEndOrOptions?.atEnd);
  const opened = openReply(start);
  if (opened.verdict !== 'wait') {
    return opened;
  }
  const lower = String(start ?? '').trim().toLowerCase();
  if (!lower) {
    return atEnd ? { verdict: 'quiet', why: 'other', text: '' } : { verdict: 'speak', why: '', text: '' };
  }
  if (lower.startsWith('<q')) {
    return { verdict: 'quiet', why: extractWhy(lower), text: '' };
  }
  return { verdict: 'speak', why: '', text: '' };
}

// ── Limits ([floor] in settings.toml) ────────────────────────────────────────

export interface FloorLimitsConfig {
  enabled: boolean;
  nudgeAfterSecs: number;
  nudgeAgainSecs: number;
  maxNudges: number;
  resumeAfterSecs: number;
  asideHoldSecs: number;
  asideMemorySecs: number;
}

export function defaultFloorLimits(overrides: Partial<FloorLimitsConfig> = {}): FloorLimitsConfig {
  return {
    enabled: overrides.enabled ?? true,
    nudgeAfterSecs: overrides.nudgeAfterSecs ?? 8.0,
    nudgeAgainSecs: overrides.nudgeAgainSecs ?? 20.0,
    maxNudges: overrides.maxNudges ?? 2,
    resumeAfterSecs: overrides.resumeAfterSecs ?? 5.0,
    asideHoldSecs: overrides.asideHoldSecs ?? 15.0,
    asideMemorySecs: overrides.asideMemorySecs ?? 180.0,
  };
}

// ── PC Signals ───────────────────────────────────────────────────────────────

export interface Signals {
  app: string;
  title: string;
  ownWindow: boolean;
  micApps: string[];
  video: boolean;
}

export const TITLE_LIMIT = 70;
export const LINE_LIMIT = 160;

export function createSignals(partial: Partial<Signals> = {}): Signals {
  return {
    app: partial.app ?? '',
    title: clipFloorText(partial.title ?? '', TITLE_LIMIT),
    ownWindow: Boolean(partial.ownWindow),
    micApps: partial.micApps ? [...partial.micApps] : [],
    video: Boolean(partial.video),
  };
}

function normalizeSignals(signals: Signals | MyraaContextSignals | null | undefined): Signals | null {
  if (!signals) return null;
  const anySig = signals as Partial<Signals> &
    MyraaContextSignals & {
      own_window?: boolean;
      mic_apps?: string[];
    };
  return {
    app: String(anySig.app ?? anySig.foregroundApp ?? ''),
    title: clipFloorText(String(anySig.title ?? ''), TITLE_LIMIT),
    ownWindow: Boolean(anySig.ownWindow ?? anySig.own_window),
    micApps: Array.isArray(anySig.micApps ?? anySig.mic_apps ?? anySig.micActiveApps)
      ? [...(anySig.micApps ?? anySig.mic_apps ?? anySig.micActiveApps)!]
      : [],
    video: Boolean(anySig.video),
  };
}

export function clipFloorText(text: string, limit: number): string {
  const collapsed = String(text ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
  if (collapsed.length <= limit) return collapsed;
  return `${collapsed.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

export function formatAgo(secs: number): string {
  const clamped = Math.max(0.0, secs);
  if (clamped < 60) {
    return `${Math.trunc(clamped)} s`;
  }
  if (clamped < 3600) {
    return `${Math.trunc(clamped / 60)} min`;
  }
  return `${Math.trunc(clamped / 3600)} h`;
}

/**
 * Checks if either of the last two sentences of Stonic's spoken line ends/contains
 * a question mark (`?` or Arabic/Urdu `؟`), ignoring bracketed vocal directions.
 */
export function asks(line: string): boolean {
  const stripped = String(line ?? '')
    .replace(/\[[^\]]*\]/g, ' ')
    .trim();
  if (!stripped) return false;
  const sentences = stripped.split(/(?<=[.!?।؟])\s+/);
  const tail = sentences.slice(-2).join(' ');
  return tail.includes('?') || tail.includes('؟');
}

export function readSignals(
  parentPid = 0,
  nativeReader?: (pid: number) => Partial<Signals> | null
): Signals {
  if (nativeReader) {
    try {
      return createSignals(nativeReader(parentPid) ?? {});
    } catch {
      return createSignals();
    }
  }
  return createSignals();
}

// ── Cue Prompts ──────────────────────────────────────────────────────────────

export const NUDGE_FIRST =
  '(moment: it has been quiet for {silence} since you asked them something — "{line}" — and they have not answered.{between} ' +
  'A person sitting with them would call them once, gently — a few words, the way you would say their name to get their attention. ' +
  'If something shows they are busy right now (on a call, talking with someone), let it rest with quiet:rest instead.)';

export const NUDGE_AGAIN =
  '(moment: still no answer — {silence} of quiet since your last line.{between} They are probably busy or away from the desk. ' +
  'A few easy words that leave it with them ("no rush, tell me when you are free") or simply quiet:rest. After this you wait for them.)';

export const RESUME =
  '(moment: your last line was cut off by talk that was not meant for you, and now it has been quiet for {silence}. ' +
  'They did not hear the end of: "{line}". If it still matters, pick it back up in a sentence; otherwise let it rest with quiet:rest.)';

export const BETWEEN = ' In between they were talking with someone else.';
export const NOW = ' Right now — {parts}.';

export function signalParts(signals: Signals | MyraaContextSignals | null | undefined): string[] {
  const norm = normalizeSignals(signals);
  if (!norm) return [];
  const parts: string[] = [];
  if (norm.ownWindow) {
    parts.push('on screen: your own window');
  } else if (norm.title || norm.app) {
    const shown = norm.title ? `"${norm.title}"` : 'a window';
    parts.push(`on screen: ${shown}${norm.app ? ` in ${norm.app}` : ''}`);
  }
  if (norm.micApps.length > 0) {
    parts.push(`also using the microphone: ${norm.micApps.join(', ')}`);
  }
  if (norm.video) {
    parts.push('a video or call is keeping the screen awake, so its sound may be what you heard');
  }
  return parts;
}

function formatWallClock(wallMs: number): string {
  const d = new Date(wallMs);
  let hours = d.getHours();
  const minutes = d.getMinutes();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  const mm = String(minutes).padStart(2, '0');
  return `${hours}:${mm} ${ampm}`;
}

export type FloorClock = () => number;

export class Floor implements MyraaFloorController {
  readonly limits: FloorLimitsConfig;
  private readonly _clock: FloorClock;
  private readonly _wall: FloorClock;

  // Assistant state
  private _botSpeaking = false;
  private _line = '';
  private _spokeAt: number | null = null;
  private _asked = false;
  private _nudges = 0;
  private _cueLine = false;
  private _initiative = false;

  // User state
  private _userSpeaking = false;
  private _userAt: number | null = null;
  private _cutPending = false;
  private _resume = false;
  private _resumeLine = '';

  // Decision state
  private _pending: 'user' | 'cue' | null = null;
  private _asideAt: number | null = null;
  private _asides = 0;
  private _waiting = false;

  constructor(
    limits: Partial<FloorLimitsConfig> = {},
    options: { clock?: FloorClock; wall?: FloorClock } = {}
  ) {
    this.limits = defaultFloorLimits(limits);
    this._clock = options.clock ?? (() => (typeof performance !== 'undefined' ? performance.now() / 1000 : Date.now() / 1000));
    this._wall = options.wall ?? (() => Date.now() / 1000);
  }

  replyStarted(): void {
    this._line = '';
  }

  stonicText(text: string): void {
    this._line += text;
  }

  botSpeaking(speaking: boolean): void {
    const now = this._clock();
    if (speaking) {
      if (!this._botSpeaking && !this._pending) {
        this._cutPending = false;
      }
      this._botSpeaking = true;
      return;
    }
    if (!this._botSpeaking) return;
    this._botSpeaking = false;
    this._spokeAt = now;
    if (this._cutPending) {
      this._asked = false;
      this._resumeLine = this._line;
      return;
    }
    this._asked = asks(this._line) && !this._initiative;
    if (!this._cueLine) {
      this._nudges = 0;
    }
  }

  userSpeaking(speaking: boolean): void {
    const now = this._clock();
    if (speaking && this._botSpeaking) {
      this._cutPending = true;
    }
    this._userSpeaking = speaking;
    this._userAt = now;
  }

  get pending(): boolean {
    return this._pending !== null;
  }

  heard(signals: Signals | MyraaContextSignals | null = null): string {
    const now = this._clock();
    this._pending = 'user';
    this._cueLine = false;
    this._initiative = false;

    const parts: string[] = [formatWallClock(this._wall() * 1000)];
    if (this._cutPending) {
      parts.push('they started while you were still speaking');
    } else if (this._spokeAt === null) {
      parts.push('you have not spoken yet');
    } else {
      parts.push(
        `you last spoke ${formatAgo(now - this._spokeAt)} ago${this._asked ? ' and asked them something' : ''}`
      );
    }

    if (
      this._asides > 0 &&
      this._asideAt !== null &&
      now - this._asideAt <= this.limits.asideMemorySecs
    ) {
      const count = this._asides === 1 ? '1 line' : `${this._asides} lines`;
      parts.push(
        `just before this, ${count} not meant for you (last ${formatAgo(now - this._asideAt)} ago) — they may still be talking with that person`
      );
    }

    if (this._waiting) {
      parts.push('they had asked you to wait');
    }

    parts.push(...signalParts(signals));
    parts.push('begin with <for-me> or <quiet:…>');
    return `[moment: ${parts.join(' · ')}]`;
  }

  initiative(): void {
    this._initiative = true;
  }

  static withSignals(cue: string, signals: Signals | MyraaContextSignals | null): string {
    const parts = signalParts(signals);
    if (parts.length === 0 || !cue.endsWith(')')) {
      return cue;
    }
    return `${cue.slice(0, -1)}${NOW.replace('{parts}', parts.join('; '))})`;
  }

  withSignals(cue: string, signals: Signals | MyraaContextSignals | null): string {
    return Floor.withSignals(cue, signals);
  }

  decided(kind: string, why = ''): void {
    const source = this._pending;
    this._pending = null;
    if (source === null) return;

    const now = this._clock();
    if (source === 'cue') {
      if (kind === 'speak') {
        this._cueLine = true;
      }
      return;
    }

    const cut = this._cutPending;
    this._cutPending = false;
    if (kind === 'speak') {
      this._asides = 0;
      this._waiting = false;
      this._resume = false;
      return;
    }
    if (why === 'wait') {
      this._waiting = true;
      this._asked = false;
      this._resume = false;
      return;
    }
    this._asideAt = now;
    this._asides += 1;
    if (cut && this._resumeLine.trim()) {
      this._resume = true;
    }
  }

  due(options: { busy: boolean }): string | null {
    if (options.busy || this._pending || this._waiting || this._botSpeaking || this._userSpeaking) {
      return null;
    }
    const now = this._clock();
    const marks = [this._spokeAt, this._userAt].filter((at): at is number => at !== null);
    if (marks.length === 0) {
      return null;
    }
    const silence = now - Math.max(...marks);
    if (this._asideAt !== null && now - this._asideAt < this.limits.asideHoldSecs) {
      return null;
    }

    const between = this._asides > 0 ? BETWEEN : '';
    if (this._resume && silence >= this.limits.resumeAfterSecs) {
      this._resume = false;
      this._pending = 'cue';
      return RESUME.replace('{silence}', formatAgo(silence)).replace(
        '{line}',
        clipFloorText(this._resumeLine, LINE_LIMIT)
      );
    }

    if (this._asked && this._nudges < this.limits.maxNudges) {
      const wait = this._nudges === 0 ? this.limits.nudgeAfterSecs : this.limits.nudgeAgainSecs;
      if (silence >= wait) {
        this._nudges += 1;
        this._pending = 'cue';
        const template = this._nudges === 1 ? NUDGE_FIRST : NUDGE_AGAIN;
        return template
          .replace('{silence}', formatAgo(silence))
          .replace('{line}', clipFloorText(this._line, LINE_LIMIT))
          .replace('{between}', between);
      }
    }

    return null;
  }
}
