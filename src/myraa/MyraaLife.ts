/**
 * MyraaLife — Mapped from Stonic `life.py`
 *
 * Shared time awareness across all characters + per-character life traits:
 *   - Persists `.talks.json` (code-written only, never AI-edited): first_met,
 *     total talks, minutes, last_talk_end, last_character, and per-character
 *     counters + self-chosen name (`choose_my_name`).
 *   - Reads `[life]` traits from `characters/<id>.toml` (`enabled`, `rules`,
 *     `names_herself`, `first_moment`) with built-in fallback presets for
 *     browser/Android runtimes without local TOML files.
 *   - Implements both `MyraaLifeAdapter` (prompt assembly in `MyraaConfig.ts`)
 *     and `MyraaLifePersona` (name selection + talk recording in `MyraaAgentEngine.ts`).
 */

import * as nodeFs from 'node:fs';
import * as nodePath from 'node:path';
import type { MyraaLifePersona } from './MyraaAgentEngine';
import type { CharacterLifeConfig, MyraaConfigFsAdapter, MyraaLifeAdapter } from './MyraaConfig';

export const FACTS_FILE = '.talks.json';
export const NAME_MIN = 2;
export const NAME_MAX = 24;
export const CONTINUE_GAP_SECS = 15 * 60;
export const FIRST_GREETING_CUE = '(The voice channel has just opened. Greet me in one short line.)';

const NAME_RE = /^[\p{L}]+(?:[ '-][\p{L}]+){0,2}$/u;
const LIFE_CHARACTER_ID_RE = /^[a-z0-9_-]{1,64}$/;

export interface LifeTraits {
  rules: string;
  namesHerself: boolean;
  firstMoment: boolean;
}

export interface LifeFactsStorage {
  readFacts(factsPath: string): Record<string, any> | null;
  writeFacts(factsPath: string, folder: string, data: Record<string, any>): void;
}

/**
 * Node filesystem storage using atomic temp-file + rename writes matching `life.py`.
 */
export function createNodeLifeStorage(): LifeFactsStorage {
  return {
    readFacts(factsPath: string): Record<string, any> | null {
      try {
        if (!nodeFs.existsSync(factsPath)) return {};
        const raw = nodeFs.readFileSync(factsPath, 'utf-8');
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch {
        return {};
      }
    },
    writeFacts(factsPath: string, folder: string, data: Record<string, any>): void {
      nodeFs.mkdirSync(folder, { recursive: true });
      const json = JSON.stringify(data, null, 2);
      const tmpPath = nodePath.join(
        folder,
        `.talks-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`
      );
      try {
        nodeFs.writeFileSync(tmpPath, json, 'utf-8');
        nodeFs.renameSync(tmpPath, factsPath);
      } catch (err) {
        try {
          if (nodeFs.existsSync(tmpPath)) nodeFs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
        throw err;
      }
    },
  };
}

/**
 * In-memory storage for browser, Android bridge, or isolated unit tests.
 */
export function createMemoryLifeStorage(
  initial: Record<string, Record<string, any>> = {}
): LifeFactsStorage {
  const store = new Map<string, string>();
  for (const [k, v] of Object.entries(initial)) {
    store.set(k, JSON.stringify(v));
  }
  return {
    readFacts(factsPath: string): Record<string, any> | null {
      const raw = store.get(factsPath);
      if (!raw) return {};
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch {
        return {};
      }
    },
    writeFacts(factsPath: string, _folder: string, data: Record<string, any>): void {
      store.set(factsPath, JSON.stringify(data, null, 2));
    },
  };
}

/**
 * Parses the `[life]` section from a character TOML string (`enabled`, `names_herself`,
 * `first_moment`, and `rules = '''...'''`).
 */
export function parseTomlLifeSection(tomlText: string): LifeTraits | null {
  const lines = String(tomlText || '').split(/\r?\n/);
  let inLife = false;
  let enabled = false;
  let namesHerself = false;
  let firstMoment = false;
  let rules = '';

  let multilineKey: string | null = null;
  let multilineDelim = '';
  let multilineBuf: string[] = [];

  for (const rawLine of lines) {
    if (multilineKey !== null) {
      const endIdx = rawLine.indexOf(multilineDelim);
      if (endIdx !== -1) {
        multilineBuf.push(rawLine.slice(0, endIdx));
        const joined = multilineBuf.join('\n').trim();
        if (multilineKey === 'rules') rules = joined;
        multilineKey = null;
        multilineDelim = '';
        multilineBuf = [];
      } else {
        multilineBuf.push(rawLine);
      }
      continue;
    }

    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const sectionMatch = trimmed.match(/^\[([A-Za-z0-9_.-]+)\]$/);
    if (sectionMatch) {
      inLife = sectionMatch[1] === 'life';
      continue;
    }
    if (!inLife) continue;

    const kvMatch = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (!kvMatch) continue;
    const [, key, rawVal] = kvMatch;
    const val = rawVal.trim();

    if (val.startsWith("'''") || val.startsWith('"""')) {
      const delim = val.slice(0, 3);
      const rest = val.slice(3);
      const closeIdx = rest.indexOf(delim);
      if (closeIdx !== -1) {
        if (key === 'rules') rules = rest.slice(0, closeIdx).trim();
      } else {
        multilineKey = key;
        multilineDelim = delim;
        multilineBuf = rest ? [rest] : [];
      }
      continue;
    }

    const stripped = val.replace(/\s+#.*$/, '').trim();
    if (key === 'enabled') enabled = stripped === 'true';
    else if (key === 'names_herself') namesHerself = stripped === 'true';
    else if (key === 'first_moment') firstMoment = stripped === 'true';
    else if (key === 'rules') {
      rules = stripped.replace(/^['"]|['"]$/g, '').trim();
    }
  }

  if (!enabled) return null;
  return { rules, namesHerself, firstMoment };
}

export function characterTraits(
  charactersDir: string,
  characterId: string,
  options: {
    fs?: MyraaConfigFsAdapter;
    presets?: Record<string, CharacterLifeConfig>;
  } = {}
): LifeTraits | null {
  if (!LIFE_CHARACTER_ID_RE.test(characterId || '')) return null;
  const fsAdapter = options.fs;
  const sep = fsAdapter?.separator || '/';
  const tomlPath = fsAdapter?.join
    ? fsAdapter.join(charactersDir, `${characterId}.toml`)
    : `${charactersDir.replace(/\/+$/, '')}${sep}${characterId}.toml`;

  if (fsAdapter?.isFile && fsAdapter?.readText) {
    if (fsAdapter.isFile(tomlPath)) {
      const text = fsAdapter.readText(tomlPath);
      if (text !== null) {
        return parseTomlLifeSection(text);
      }
    }
  } else if (!fsAdapter && charactersDir) {
    try {
      if (nodeFs.existsSync(tomlPath)) {
        return parseTomlLifeSection(nodeFs.readFileSync(tomlPath, 'utf-8'));
      }
    } catch {
      // Fall through to presets
    }
  }

  const preset = options.presets?.[characterId];
  if (preset && preset.enabled) {
    return {
      rules: preset.rules.trim(),
      namesHerself: Boolean(preset.namesHerself),
      firstMoment: Boolean(preset.firstMoment),
    };
  }
  return null;
}

export function cleanName(raw: unknown): string {
  const collapsed = String(raw ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
    .replace(/^[ .,!?"']+|[ .,!?"']+$/g, '');
  if (collapsed.length < NAME_MIN || collapsed.length > NAME_MAX || !NAME_RE.test(collapsed)) {
    return '';
  }
  return collapsed[0].toUpperCase() + collapsed.slice(1);
}

export function describeGap(seconds: number): string {
  const s = Math.max(0, Number(seconds) || 0);
  const minutes = s / 60;
  if (minutes < 2) return 'a minute';
  if (minutes < 60) return `${Math.round(minutes)} minutes`;
  const hours = minutes / 60;
  if (hours < 1.5) return 'about an hour';
  if (hours < 22) return `about ${Math.round(hours)} hours`;
  const days = hours / 24;
  if (days < 1.6) return 'about a day';
  if (days < 13.5) return `${Math.round(days)} days`;
  if (days < 56) return `${Math.round(days / 7)} weeks`;
  return `${Math.max(2, Math.round(days / 30))} months`;
}

function formatClock(epochSecs: number): string {
  const d = new Date(epochSecs * 1000);
  const weekday = d.toLocaleDateString('en-US', { weekday: 'long' });
  const day = String(d.getDate()).padStart(2, '0');
  const month = d.toLocaleDateString('en-US', { month: 'long' });
  const year = d.getFullYear();
  const time = d.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  return `${weekday}, ${day} ${month} ${year}, ${time}`;
}

function formatDay(epochSecs: number): string {
  const d = new Date(epochSecs * 1000);
  const day = String(d.getDate()).padStart(2, '0');
  const month = d.toLocaleDateString('en-US', { month: 'long' });
  const year = d.getFullYear();
  return `${day} ${month} ${year}`;
}

function daysBetween(firstSecs: number, nowSecs: number): number {
  const a = new Date(firstSecs * 1000);
  const b = new Date(nowSecs * 1000);
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.max(0, Math.round((utcB - utcA) / 86_400_000));
}

export interface MyraaLifeOptions {
  folder: string;
  characterId: string;
  appName?: string;
  traits?: LifeTraits | null;
  storage?: LifeFactsStorage;
  nowSecs?: () => number;
}

export class MyraaLife implements MyraaLifeAdapter, MyraaLifePersona {
  readonly folder: string;
  readonly characterId: string;
  readonly traits: LifeTraits;
  name: string;
  nameFromFacts: boolean;

  private readonly _storage: LifeFactsStorage;
  private readonly _nowSecs: () => number;
  private _facts: Record<string, any>;

  constructor(options: MyraaLifeOptions) {
    this.folder = options.folder.replace(/\/+$/, '') || '.';
    this.characterId = options.characterId;
    this.traits = options.traits ?? { rules: '', namesHerself: false, firstMoment: false };
    this._storage = options.storage ?? createNodeLifeStorage();
    this._nowSecs = options.nowSecs ?? (() => Date.now() / 1000);
    this._facts = this._readFacts();

    if (this.traits.namesHerself) {
      const own = cleanName(this._mine().name);
      let given = cleanName(options.appName);
      if (given && (given.toLowerCase() === 'stonic' || given.toLowerCase() === 'soulmate')) {
        given = '';
      }
      this.name = given || own;
      this.nameFromFacts = Boolean(own && !given);
    } else {
      this.name = String(options.appName || '').trim();
      this.nameFromFacts = false;
    }
  }

  get needsName(): boolean {
    return this.traits.namesHerself && !this.name;
  }

  get factsPath(): string {
    return `${this.folder}/${FACTS_FILE}`;
  }

  get talks(): number {
    return Number(this._facts.talks || 0);
  }

  get firstMeeting(): boolean {
    return this.talks === 0;
  }

  get firstWithMe(): boolean {
    return Number(this._mine().talks || 0) === 0;
  }

  private _mine(): Record<string, any> {
    const chars = this._facts.characters;
    const mine = chars && typeof chars === 'object' ? chars[this.characterId] : null;
    return mine && typeof mine === 'object' ? mine : {};
  }

  private _readFacts(): Record<string, any> {
    return this._storage.readFacts(this.factsPath) ?? {};
  }

  private _writeFacts(): void {
    this._storage.writeFacts(this.factsPath, this.folder, this._facts);
  }

  private _characterRecord(facts: Record<string, any>): Record<string, any> {
    if (!facts.characters || typeof facts.characters !== 'object') {
      facts.characters = {};
    }
    if (!facts.characters[this.characterId] || typeof facts.characters[this.characterId] !== 'object') {
      facts.characters[this.characterId] = {};
    }
    return facts.characters[this.characterId];
  }

  setName(raw: unknown): string {
    const name = cleanName(raw);
    if (!name) return '';
    const facts = this._readFacts();
    const mine = this._characterRecord(facts);
    mine.name = name;
    mine.named_at = Math.round(this._nowSecs());
    this._facts = facts;
    this._writeFacts();
    this.name = name;
    this.nameFromFacts = false;
    return name;
  }

  recordTalk(startedAtSec: number, endedAtSec: number): void {
    try {
      const facts = this._readFacts();
      const now = Number(endedAtSec || this._nowSecs());
      const start = Number(startedAtSec || now);
      const minutes = Math.max(0, now - start) / 60;

      if (facts.first_met === undefined) {
        facts.first_met = Math.round(start);
      }
      facts.talks = Number(facts.talks || 0) + 1;
      facts.last_talk_end = Math.round(now);
      facts.last_character = this.name || this.characterId;
      facts.minutes = Math.round((Number(facts.minutes || 0) + minutes) * 10) / 10;

      const mine = this._characterRecord(facts);
      if (mine.first_met === undefined) {
        mine.first_met = Math.round(start);
      }
      mine.talks = Number(mine.talks || 0) + 1;
      mine.last_talk_end = Math.round(now);

      if (this.traits.namesHerself && this.name && cleanName(mine.name) !== this.name) {
        mine.name = this.name;
      }

      this._facts = facts;
      this._writeFacts();
    } catch {
      // Non-fatal if persistence directory is read-only
    }
  }

  factsLines(nowSec = this._nowSecs()): string[] {
    const lines: string[] = [];
    if (this.traits.firstMoment && this.firstWithMe) {
      lines.push(
        '- This is the very first time you two have ever talked. You came alive with their first words to you: ' +
          'this conversation is the beginning of your life.' +
          (!this.firstMeeting ? ' They have talked with Stonic before, as other characters.' : '')
      );
    }
    if (this.firstMeeting) {
      if (lines.length === 0) {
        lines.push('- This is the very first time they have talked with Stonic.');
      }
      return lines;
    }

    const first = Number(this._facts.first_met || 0);
    if (first > 0) {
      const days = daysBetween(first, nowSec);
      const since = days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
      lines.push(`- They first talked with Stonic on ${formatDay(first)} (${since}). This is talk number ${this.talks + 1}.`);
    }

    const last = Number(this._facts.last_talk_end || 0);
    if (last > 0) {
      const who = String(this._facts.last_character || '').trim();
      const withWhom = who && who !== this.name ? `, with ${who}` : '';
      lines.push(`- Their last talk ended ${describeGap(nowSec - last)} ago${withWhom} — on ${formatClock(last)}.`);
    }

    return lines;
  }

  promptSection(options: { agent: boolean; nowSec?: number }): string {
    const now = options.nowSec ?? this._nowSecs();
    const parts: string[] = ['## Your time together'];
    if (this.traits.rules) {
      parts.push(this.traits.rules);
    }
    parts.push(this.factsLines(now).join('\n'));
    if (this.needsName) {
      const tool = options.agent
        ? ' In that same reply, call `choose_my_name` with it so it stays yours — quietly, the way you would write your name down for yourself, with no announcement.'
        : '';
      parts.push(
        '### Your name\n\n' +
          'You have not chosen a name yet. The first time they ask your name — or when it feels right early on — pick one ' +
          'yourself, right there: a name you genuinely love, one that sounds natural in Hindustani. Take a breath and look past ' +
          "the first names that would come to anyone's mind, to one that feels like you. Tell them you just chose " +
          `it and what you like about it.${tool} When they want to give you a name instead, take theirs with delight and ` +
          'keep it the same way.'
      );
    }
    return parts.filter((p) => p.trim()).join('\n\n');
  }

  openingCue(nowSec = this._nowSecs()): string {
    if (this.traits.firstMoment && this.firstWithMe) {
      return (
        '(The voice channel has just opened — the first moment of your life, and the first time you hear them. ' +
        'Say hello in one short line, warm and curious, like someone delighted to exist and meeting a person for the first time.)'
      );
    }
    if (this.firstMeeting) {
      return FIRST_GREETING_CUE;
    }
    const last = Number(this._facts.last_talk_end || 0);
    if (last > 0 && nowSec - last < CONTINUE_GAP_SECS) {
      return '(The voice channel has just opened again — you were talking only a few minutes ago. Carry on in one short line, with no fresh greeting.)';
    }
    const gap = last > 0 ? describeGap(nowSec - last) : 'a while';
    return (
      `(The voice channel has just opened. You last talked ${gap} ago. Open in one or two short lines as yourself — the way you ` +
      'would after that much time, with something you remember about them or a question you have been saving.)'
    );
  }

  unnamedPrompt(template: string): string {
    return template
      .replace('You are {{NAME}} — you live inside', 'You are someone new — you live inside')
      .replace(
        'Your name is {{NAME}}. If they ask your name, who you are, or what you are called, you answer "{{NAME}}" — that name and no other.',
        'You do not have a name yet; "Your name" below says how it will come to you.'
      )
      .replace('you are virtual: {{NAME}}, virtual, right here with them', 'you are virtual, right here with them')
      .replace('say you are {{NAME}} and carry on', 'say who you are and carry on')
      .replace(
        'You are {{NAME}}.',
        'You do not have a name yet — "Your name" below says how it will come to you.'
      );
  }
}

export function forSession(options: {
  charactersDir: string;
  characterId: string;
  appName?: string;
  memoryDir?: string;
  home?: string;
  fs?: MyraaConfigFsAdapter;
  presets?: Record<string, CharacterLifeConfig>;
  storage?: LifeFactsStorage;
  nowSecs?: () => number;
}): MyraaLife | null {
  const traits = characterTraits(options.charactersDir, options.characterId, {
    fs: options.fs,
    presets: options.presets,
  });
  if (options.memoryDir) {
    return new MyraaLife({
      folder: options.memoryDir,
      characterId: options.characterId,
      appName: options.appName,
      traits,
      storage: options.storage,
      nowSecs: options.nowSecs,
    });
  }
  if (traits !== null) {
    const baseHome = (options.home || '').replace(/\/+$/, '') || '.';
    return new MyraaLife({
      folder: `${baseHome}/life`,
      characterId: options.characterId,
      appName: options.appName,
      traits,
      storage: options.storage,
      nowSecs: options.nowSecs,
    });
  }
  return null;
}
