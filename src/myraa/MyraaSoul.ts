/**
 * MyraaSoul — Mapped from Stonic `soul.py`
 *
 * Living awareness brain running on the same agent harness (`MyraaAgentEngine` /
 * `MyraaModelTransport`):
 *   - Two thinking modes: `moment` (fast periodic awareness check: read memory,
 *     update if needed, decide silent / speak / look) and `sleep` (daily memory
 *     consolidation & diary synthesis).
 *   - Fail-closed PreToolUse guard (`reviewSoulTool`):
 *       * Tools restricted strictly to `Read`, `Glob`, `Grep`, `Write`, `Edit`
 *         inside `memoryDir` (no shell, web, or external filesystem access).
 *       * Writes restricted to `.md` notes; hidden paths (`.git`, `.talks.json`, etc.)
 *         are blocked.
 *       * Never erases memories: existing notes are copied into an external backup
 *         folder (`<parent>/.soul-backup/<memoryName>/YYYY-MM-DD/...`) BEFORE any
 *         Write/Edit, and shrinking/clearing edits are rejected.
 *   - Emits structured `soul` host events (`started`, `step`, `done`) over `MyraaHost`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { MyraaHostEmitter } from './MyraaAgentService';
import {
  ConfigError,
  MyraaConfigStore,
  type MyraaSettings,
  agentThinking,
  workMissing,
} from './MyraaConfig';

export const SOUL_PURPOSE = 'awareness';

export const MAX_SYSTEM_CHARS = 24_000;
export const MAX_PROMPT_CHARS = 60_000;
export const MAX_MEMORY_DIR_CHARS = 1_024;
export const ID_CHARS = 64;

export const MAX_IMAGES = 4;
export const MAX_IMAGE_B64_CHARS = 4_000_000;
export const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export const SOUL_MODEL_ANTHROPIC = 'claude-haiku-5-5';
export const SOUL_MODEL_OPENROUTER = 'anthropic/claude-haiku-5.5';

export interface SoulModeLimits {
  effort: 'low' | 'medium' | 'high';
  maxTurns: number;
  maxReads: number;
  maxWrites: number;
  maxOutputTokens: number;
  timeoutSecs: number;
}

export const SOUL_MODES: Record<'moment' | 'sleep', SoulModeLimits> = {
  moment: {
    effort: 'low',
    maxTurns: 14,
    maxReads: 8,
    maxWrites: 4,
    maxOutputTokens: 2_000,
    timeoutSecs: 90.0,
  },
  sleep: {
    effort: 'medium',
    maxTurns: 48,
    maxReads: 40,
    maxWrites: 16,
    maxOutputTokens: 8_000,
    timeoutSecs: 300.0,
  },
};

export type SoulModeName = keyof typeof SOUL_MODES;

export const SOUL_READ_TOOLS = ['Read', 'Glob', 'Grep'] as const;
export const SOUL_WRITE_TOOLS = ['Write', 'Edit'] as const;
export const SOUL_TOOLS = [...SOUL_READ_TOOLS, ...SOUL_WRITE_TOOLS] as const;

const READ_TOOL_SET = new Set<string>(SOUL_READ_TOOLS);
const TOOL_SET = new Set<string>(SOUL_TOOLS);

export const SHRINK_FLOOR = 0.5;
export const ERASE_CHARS = 300;
export const BACKUP_DAYS = 30;
export const MAX_NOTE_CHARS = 40_000;

export const OUTSIDE_MEMORY = 'You can only read and write inside your memory folder.';
export const NO_OTHER_TOOLS =
  'You only have your memory: Read, Glob, Grep, Write and Edit inside the memory folder.';
export const ONLY_NOTES =
  'You can only write Markdown notes (.md) in your memory folder, not hidden files or other file types.';
export const NO_ERASING =
  'You never erase memories. Do not shorten a note or remove a big part of it — add to it, ' +
  'merge, or correct a detail instead.';
export const READ_LIMIT_TEXT = 'You have read enough for this moment. Decide now with what you know.';
export const WRITE_LIMIT_TEXT = 'You have written enough for now. Finish with what you have.';
export const NOTE_TOO_LONG =
  'That note would be too long. Keep notes short; start a new note for a new subject.';

export interface SoulImageBlock {
  type: 'image';
  source: {
    type: 'base64';
    media_type: string;
    data: string;
  };
}

export interface SoulWriteRecord {
  file: string;
  action: 'created' | 'updated';
}

export interface SoulRunState {
  id: string;
  mode: SoulModeName;
  memoryDir: string;
  startedMonoMs: number;
  startedWallMs: number;
  stopped: boolean;
  reads: number;
  turns: number;
  writes: SoulWriteRecord[];
  abortController: AbortController;
  task: Promise<void> | null;
}

function clipStr(text: unknown, limit: number): string {
  const s = String(text ?? '');
  return s.length <= limit ? s : s.slice(0, limit);
}

export function validateRunId(raw: unknown): string {
  const text = String(raw ?? '').trim();
  if (
    !text ||
    text.length > ID_CHARS ||
    !/^[A-Za-z0-9_-]+$/.test(text)
  ) {
    throw new ConfigError('bad_request', 'run: chhota naam chahiye (harf, adad, - _)');
  }
  return text;
}

export function resolveMemoryDir(raw: unknown): string {
  const value = String(raw ?? '').trim();
  if (!value || value.length > MAX_MEMORY_DIR_CHARS || value.includes('\0') || !path.isAbsolute(value)) {
    return '';
  }
  try {
    return fs.statSync(value).isDirectory() ? value : '';
  } catch {
    return '';
  }
}

function safeRealpath(targetPath: string): string {
  const abs = path.resolve(targetPath);
  if (fs.existsSync(abs)) {
    return fs.realpathSync(abs);
  }
  // Walk up to nearest existing ancestor so new files inside memoryDir still resolve symlinks
  const parts: string[] = [];
  let cur = abs;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    parts.unshift(path.basename(cur));
    cur = parent;
  }
  const realBase = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
  return path.join(realBase, ...parts);
}

function resolveInMemory(candidate: unknown, memoryDir: string): string {
  const s = String(candidate ?? '').trim();
  if (!s || !memoryDir) return '';
  return path.isAbsolute(s) ? path.resolve(s) : path.resolve(memoryDir, s);
}

export function insideMemoryDir(candidate: unknown, memoryDir: string): boolean {
  if (!candidate || typeof candidate !== 'string' || !memoryDir) return false;
  try {
    const root = safeRealpath(memoryDir);
    const resolved = resolveInMemory(candidate, memoryDir);
    if (!resolved) return false;
    const target = safeRealpath(resolved);
    const rel = path.relative(root, target);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

export function backupRoot(memoryDir: string): string {
  const clean = path.resolve(memoryDir).replace(/[\\/]+$/, '');
  return path.join(path.dirname(clean), '.soul-backup', path.basename(clean));
}

export function isHiddenInMemory(targetPath: string, memoryDir: string): boolean {
  try {
    const rel = path.relative(safeRealpath(memoryDir), safeRealpath(targetPath));
    return rel
      .replace(/\\/g, '/')
      .split('/')
      .some((part) => part !== '' && part !== '.' && part.startsWith('.'));
  } catch {
    return true;
  }
}

function readTextSafe(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}

export function reviewSoulTool(
  name: string,
  args: Record<string, unknown>,
  run: Pick<SoulRunState, 'memoryDir' | 'reads' | 'writes'>,
  limits: SoulModeLimits
): { allowed: boolean; reason: string } {
  if (!TOOL_SET.has(name) || !run.memoryDir) {
    return { allowed: false, reason: NO_OTHER_TOOLS };
  }

  if (READ_TOOL_SET.has(name)) {
    if (run.reads >= limits.maxReads) {
      return { allowed: false, reason: READ_LIMIT_TEXT };
    }
    if (name === 'Read') {
      return insideMemoryDir(args.file_path, run.memoryDir)
        ? { allowed: true, reason: '' }
        : { allowed: false, reason: OUTSIDE_MEMORY };
    }
    const searchPath = args.path;
    if (searchPath && !insideMemoryDir(searchPath, run.memoryDir)) {
      return { allowed: false, reason: OUTSIDE_MEMORY };
    }
    const pattern = String(args.pattern ?? '');
    if (
      name === 'Glob' &&
      (path.isAbsolute(pattern) || pattern.replace(/\\/g, '/').split('/').includes('..'))
    ) {
      return { allowed: false, reason: OUTSIDE_MEMORY };
    }
    return { allowed: true, reason: '' };
  }

  // Write / Edit
  const targetRaw = String(args.file_path ?? '');
  if (!insideMemoryDir(targetRaw, run.memoryDir)) {
    return { allowed: false, reason: OUTSIDE_MEMORY };
  }
  const target = resolveInMemory(targetRaw, run.memoryDir);
  if (!target.toLowerCase().endsWith('.md') || isHiddenInMemory(target, run.memoryDir)) {
    return { allowed: false, reason: ONLY_NOTES };
  }
  if (run.writes.length >= limits.maxWrites) {
    return { allowed: false, reason: WRITE_LIMIT_TEXT };
  }

  let existsAsFile = false;
  try {
    existsAsFile = fs.statSync(target).isFile();
  } catch {
    existsAsFile = false;
  }
  const oldContent = existsAsFile ? readTextSafe(target) : null;

  if (name === 'Write') {
    const content = String(args.content ?? '');
    if (content.length > MAX_NOTE_CHARS) {
      return { allowed: false, reason: NOTE_TOO_LONG };
    }
    if (
      oldContent !== null &&
      oldContent.trim().length > 0 &&
      content.trim().length < oldContent.trim().length * SHRINK_FLOOR
    ) {
      return { allowed: false, reason: NO_ERASING };
    }
    return { allowed: true, reason: '' };
  }

  // Edit
  const oldString = String(args.old_string ?? '');
  const newString = String(args.new_string ?? '');
  if (oldString.length >= ERASE_CHARS && newString.trim().length < oldString.length * SHRINK_FLOOR) {
    return { allowed: false, reason: NO_ERASING };
  }
  if (Boolean(args.replace_all) && newString.length < oldString.length) {
    return { allowed: false, reason: NO_ERASING };
  }
  return { allowed: true, reason: '' };
}

export function backUpMemoryNote(targetInput: string, memoryDir: string, now = new Date()): string {
  const target = resolveInMemory(targetInput, memoryDir);
  if (!target) return '';
  try {
    if (!fs.statSync(target).isFile()) return '';
  } catch {
    return '';
  }
  const rel = path.relative(safeRealpath(memoryDir), safeRealpath(target));
  const safe = rel.replace(/[\\/]/g, '_');
  const dayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
  const timeStr = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(
    now.getSeconds()
  ).padStart(2, '0')}`;
  const msStr = String(now.getMilliseconds()).padStart(3, '0');
  const folder = path.join(backupRoot(memoryDir), dayStr);
  fs.mkdirSync(folder, { recursive: true });
  const dest = path.join(folder, `${timeStr}-${msStr}-${safe}`);
  fs.copyFileSync(target, dest);
  return dest;
}

export function pruneSoulBackups(memoryDir: string, now = new Date()): number {
  const root = backupRoot(memoryDir);
  if (!fs.existsSync(root)) return 0;
  const cutoffMs = now.getTime() - BACKUP_DAYS * 86_400_000;
  let removed = 0;
  for (const name of fs.readdirSync(root)) {
    const m = name.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) continue;
    const dayMs = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
    if (dayMs < cutoffMs) {
      try {
        fs.rmSync(path.join(root, name), { recursive: true, force: true });
        removed += 1;
      } catch {
        // ignore
      }
    }
  }
  return removed;
}

export function soulModel(settings: MyraaSettings): string {
  if (settings.isCloud) return settings.brain.model;
  if (settings.brain.provider === 'anthropic') return SOUL_MODEL_ANTHROPIC;
  if (settings.brain.provider === 'openrouter') return SOUL_MODEL_OPENROUTER;
  return settings.brain.model;
}

export function parseSoulImages(raw: unknown): SoulImageBlock[] {
  const items = Array.isArray(raw) ? raw.slice(0, MAX_IMAGES) : [];
  const blocks: SoulImageBlock[] = [];
  for (const item of items) {
    const text = String(item ?? '');
    if (!text.startsWith('data:') || !text.includes(';base64,')) continue;
    const idx = text.indexOf(';base64,');
    const media = text.slice(5, idx).trim().toLowerCase();
    const data = text.slice(idx + 8);
    if (!IMAGE_TYPES.has(media) || !data || data.length > MAX_IMAGE_B64_CHARS) continue;
    // Validate base64 characters & round-trip of prefix
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(data)) continue;
    const cleanData = data.replace(/\s+/g, '');
    if (cleanData.length % 4 !== 0) continue;
    blocks.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: media,
        data: cleanData,
      },
    });
  }
  return blocks;
}

export function classifySoulError(text: string, rawError = ''): string {
  const s = `${text} ${rawError}`.toLowerCase();
  if (s.includes('authentication') || s.includes('invalid x-api-key') || s.includes('401') || s.includes('403')) {
    return 'auth';
  }
  if (s.includes('credit') || s.includes('billing') || s.includes('balance')) {
    return 'billing';
  }
  if (s.includes('rate_limit') || s.includes('429') || s.includes('resource_exhausted') || s.includes('quota')) {
    return 'rate_limit';
  }
  if (s.includes('overloaded') || s.includes('503') || s.includes('529')) {
    return 'overloaded';
  }
  if (s.includes('invalid_request') || s.includes('400')) {
    return 'invalid_request';
  }
  return 'engine_failed';
}

export function confirmedSoulWrites(run: Pick<SoulRunState, 'memoryDir' | 'startedWallMs' | 'writes'>): SoulWriteRecord[] {
  const out: SoulWriteRecord[] = [];
  const seen = new Set<string>();
  for (const item of run.writes) {
    if (seen.has(item.file)) continue;
    const filePath = path.join(run.memoryDir, item.file);
    let changed = false;
    try {
      const stat = fs.statSync(filePath);
      changed = stat.mtimeMs >= run.startedWallMs - 1_000;
    } catch {
      changed = false;
    }
    if (changed) {
      seen.add(item.file);
      out.push(item);
    }
  }
  return out;
}

function walkMemoryFiles(root: string, memoryDir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(root)) return results;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (!insideMemoryDir(full, memoryDir)) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        results.push(full);
      }
    }
  }
  return results.sort();
}

function globToRegex(pattern: string): RegExp {
  const norm = pattern.replace(/\\/g, '/').replace(/^\/+/, '');
  const escaped = norm
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '(?:.+/)?')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`^${escaped}$`, 'i');
}

export function executeSoulMemoryTool(
  name: string,
  args: Record<string, unknown>,
  memoryDir: string
): string {
  const resolveTarget = (raw: unknown): string => {
    const s = String(raw ?? '').trim();
    return path.isAbsolute(s) ? path.resolve(s) : path.resolve(memoryDir, s);
  };

  if (name === 'Read') {
    const target = resolveTarget(args.file_path);
    if (!insideMemoryDir(target, memoryDir) || isHiddenInMemory(target, memoryDir)) {
      return OUTSIDE_MEMORY;
    }
    const content = readTextSafe(target);
    if (content === null) {
      return `File not found: ${path.relative(memoryDir, target)}`;
    }
    return clipStr(content, MAX_NOTE_CHARS);
  }

  if (name === 'Glob') {
    const searchRoot = args.path ? resolveTarget(args.path) : path.resolve(memoryDir);
    if (!insideMemoryDir(searchRoot, memoryDir)) return OUTSIDE_MEMORY;
    const regex = globToRegex(String(args.pattern ?? '**/*.md') || '**/*.md');
    const files = walkMemoryFiles(searchRoot, memoryDir)
      .map((f) => path.relative(memoryDir, f).replace(/\\/g, '/'))
      .filter((rel) => regex.test(rel));
    return files.length > 0 ? files.join('\n') : '(no matching notes)';
  }

  if (name === 'Grep') {
    const searchRoot = args.path ? resolveTarget(args.path) : path.resolve(memoryDir);
    if (!insideMemoryDir(searchRoot, memoryDir)) return OUTSIDE_MEMORY;
    const rawPattern = String(args.pattern ?? '');
    if (!rawPattern) return '(empty pattern)';
    let regex: RegExp;
    try {
      regex = new RegExp(rawPattern, 'i');
    } catch {
      regex = new RegExp(rawPattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
    const hits: string[] = [];
    for (const file of walkMemoryFiles(searchRoot, memoryDir)) {
      const content = readTextSafe(file);
      if (!content) continue;
      const rel = path.relative(memoryDir, file).replace(/\\/g, '/');
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (regex.test(lines[i])) {
          hits.push(`${rel}:${i + 1}: ${clipStr(lines[i], 240)}`);
          if (hits.length >= 100) return hits.join('\n');
        }
      }
    }
    return hits.length > 0 ? hits.join('\n') : '(no matches)';
  }

  if (name === 'Write') {
    const target = resolveTarget(args.file_path);
    if (!insideMemoryDir(target, memoryDir) || isHiddenInMemory(target, memoryDir)) {
      return ONLY_NOTES;
    }
    const content = String(args.content ?? '');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf-8');
    return `Saved ${path.relative(memoryDir, target).replace(/\\/g, '/')} (${content.length} chars)`;
  }

  if (name === 'Edit') {
    const target = resolveTarget(args.file_path);
    if (!insideMemoryDir(target, memoryDir) || isHiddenInMemory(target, memoryDir)) {
      return ONLY_NOTES;
    }
    const existing = readTextSafe(target);
    if (existing === null) {
      return `File not found: ${path.relative(memoryDir, target)}`;
    }
    const oldStr = String(args.old_string ?? '');
    const newStr = String(args.new_string ?? '');
    if (!oldStr || !existing.includes(oldStr)) {
      return 'old_string not found in note.';
    }
    const updated = Boolean(args.replace_all)
      ? existing.split(oldStr).join(newStr)
      : existing.replace(oldStr, newStr);
    if (updated.length > MAX_NOTE_CHARS) {
      return NOTE_TOO_LONG;
    }
    fs.writeFileSync(target, updated, 'utf-8');
    return `Updated ${path.relative(memoryDir, target).replace(/\\/g, '/')}`;
  }

  return NO_OTHER_TOOLS;
}

export interface SoulParsedRequest {
  runId: string;
  mode: SoulModeName;
  system: string;
  prompt: string;
  images: SoulImageBlock[];
  settings: MyraaSettings;
  memoryDir: string;
}

export interface SoulRunExecutionContext {
  run: SoulRunState;
  mode: SoulModeName;
  limits: SoulModeLimits;
  system: string;
  prompt: string;
  images: SoulImageBlock[];
  settings: MyraaSettings;
  thinking: { type: string } | null;
  decideTool: (name: string, args: Record<string, unknown>) => { allowed: boolean; reason: string };
}

export interface SoulRunResult {
  status: 'done' | 'failed' | 'stopped';
  error?: string;
  detail?: string;
  text?: string;
  turns?: number;
  costUsd?: number;
  usage?: Record<string, number>;
}

export type SoulExecutor = (ctx: SoulRunExecutionContext) => Promise<SoulRunResult>;

export interface MyraaSoulManagerOptions {
  configStore?: MyraaConfigStore;
  host?: MyraaHostEmitter;
  executor?: SoulExecutor;
}

export class MyraaSoulManager {
  private readonly _configStore: MyraaConfigStore;
  private readonly _host?: MyraaHostEmitter;
  private readonly _executor?: SoulExecutor;
  private readonly _runs = new Map<string, SoulRunState>();

  constructor(options: MyraaSoulManagerOptions = {}) {
    this._configStore = options.configStore ?? new MyraaConfigStore();
    this._host = options.host;
    this._executor = options.executor;
  }

  private _emit(run: SoulRunState, kind: string, fields: Record<string, unknown> = {}): void {
    this._host?.emit('soul', {
      run: run.id,
      mode: run.mode,
      kind,
      ...fields,
    });
  }

  parseRequest(payload: unknown): SoulParsedRequest {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new ConfigError('bad_request', 'JSON object chahiye');
    }
    const p = payload as Record<string, unknown>;
    const runId = validateRunId(p.run);
    const modeRaw = String(p.mode ?? 'moment');
    if (modeRaw !== 'moment' && modeRaw !== 'sleep') {
      throw new ConfigError('bad_request', 'mode: moment | sleep');
    }
    const mode: SoulModeName = modeRaw;

    const system = String(p.system ?? '').trim();
    if (!system || system.length > MAX_SYSTEM_CHARS) {
      throw new ConfigError('bad_request', `system: 1–${MAX_SYSTEM_CHARS} huroof`);
    }

    const prompt = String(p.prompt ?? '').trim();
    if (!prompt) {
      throw new ConfigError('bad_request', 'prompt chahiye');
    }

    const settings = this._configStore.workSettings(p.config);
    settings.brain = {
      ...settings.brain,
      model: soulModel(settings),
      thinking: SOUL_MODES[mode].effort,
    };
    if (settings.isCloud) {
      settings.cloud = { ...settings.cloud, purpose: SOUL_PURPOSE };
    }

    return {
      runId,
      mode,
      system,
      prompt: clipStr(prompt, MAX_PROMPT_CHARS),
      images: parseSoulImages(p.images),
      settings,
      memoryDir: resolveMemoryDir(p.memory_dir ?? p.memoryDir),
    };
  }

  decideTool(
    run: SoulRunState,
    limits: SoulModeLimits,
    name: string,
    args: Record<string, unknown>
  ): { allowed: boolean; reason: string } {
    const verdict = reviewSoulTool(name, args, run, limits);
    if (!verdict.allowed) {
      return verdict;
    }

    if (READ_TOOL_SET.has(name)) {
      run.reads += 1;
      const target = String(args.file_path ?? args.pattern ?? '');
      this._emit(run, 'step', {
        tool: 'read',
        file: clipStr(path.basename(target), 80),
        n: run.reads,
      });
      return { allowed: true, reason: '' };
    }

    const target = resolveInMemory(args.file_path, run.memoryDir);
    let existed = false;
    try {
      existed = Boolean(target) && fs.statSync(target).isFile();
    } catch {
      existed = false;
    }

    try {
      backUpMemoryNote(target, run.memoryDir);
    } catch {
      return {
        allowed: false,
        reason: 'Your memory could not be saved safely right now. Do not write; carry on without it.',
      };
    }

    const relFile = path
      .relative(safeRealpath(run.memoryDir), safeRealpath(target))
      .replace(/\\/g, '/');
    const action: 'created' | 'updated' = existed ? 'updated' : 'created';
    run.writes.push({ file: clipStr(relFile, 120), action });
    this._emit(run, 'step', {
      tool: 'write',
      file: clipStr(relFile, 120),
      action,
      n: run.writes.length,
    });
    return { allowed: true, reason: '' };
  }

  async think(payload: unknown): Promise<{ ok: boolean; code?: string; run?: string; mode?: SoulModeName }> {
    const req = this.parseRequest(payload);
    const missing = workMissing(req.settings);
    if (missing) {
      return { ok: false, code: missing };
    }
    if (!req.memoryDir) {
      return { ok: false, code: 'no_memory' };
    }
    if (this._runs.has(req.runId)) {
      return { ok: false, code: 'duplicate' };
    }

    for (const other of Array.from(this._runs.values())) {
      if (other.mode === 'sleep' || req.mode === 'sleep') {
        return { ok: false, code: 'busy' };
      }
      await this.stop(other.id);
    }

    const current: SoulRunState = {
      id: req.runId,
      mode: req.mode,
      memoryDir: req.memoryDir,
      startedMonoMs: performance.now(),
      startedWallMs: Date.now(),
      stopped: false,
      reads: 0,
      turns: 0,
      writes: [],
      abortController: new AbortController(),
      task: null,
    };

    this._runs.set(req.runId, current);
    current.task = this._drive(current, req);
    return { ok: true, run: req.runId, mode: req.mode };
  }

  private async _drive(current: SoulRunState, req: SoulParsedRequest): Promise<void> {
    const limits = SOUL_MODES[current.mode];
    const free = !req.settings.isCloud && req.settings.brain.provider === 'gemini';

    let status: 'done' | 'failed' | 'stopped' = 'done';
    let error = '';
    let detail = '';
    let final = '';
    let costUsd: number | undefined;
    let usage: Record<string, number> | undefined;

    try {
      try {
        pruneSoulBackups(current.memoryDir);
      } catch {
        // non-fatal
      }

      if (current.stopped) {
        status = 'stopped';
      } else if (!this._executor) {
        status = 'failed';
        error = 'engine_failed';
        detail = 'No soul executor configured';
      } else {
        this._emit(current, 'started', { images: req.images.length });

        const execPromise = this._executor({
          run: current,
          mode: current.mode,
          limits,
          system: req.system,
          prompt: req.prompt,
          images: req.images,
          settings: req.settings,
          thinking: agentThinking(req.settings.brain.model, limits.effort),
          decideTool: (name, args) => this.decideTool(current, limits, name, args),
        });

        let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
        const timeoutPromise = new Promise<SoulRunResult>((resolve) => {
          timeoutHandle = setTimeout(() => {
            current.abortController.abort();
            resolve({ status: 'failed', error: 'timeout' });
          }, limits.timeoutSecs * 1000);
        });

        const res = await Promise.race([execPromise, timeoutPromise]);
        if (timeoutHandle) clearTimeout(timeoutHandle);

        if (current.stopped) {
          status = 'stopped';
        } else {
          status = res.status;
          error = res.error ?? '';
          detail = clipStr(res.detail ?? '', 300);
          final = res.text ?? '';
          if (typeof res.turns === 'number') current.turns = res.turns;
          if (!free && typeof res.costUsd === 'number') costUsd = res.costUsd;
          if (res.usage) usage = res.usage;

          if (status === 'done' && !final.trim()) {
            status = 'failed';
            error = 'empty';
          }
        }
      }
    } catch (err: unknown) {
      if (current.stopped) {
        status = 'stopped';
      } else {
        const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        status = 'failed';
        error = classifySoulError(text);
        detail = clipStr(text, 300);
      }
    } finally {
      this._runs.delete(current.id);
      current.writes = confirmedSoulWrites(current);
      const ms = Math.round(performance.now() - current.startedMonoMs);
      const fields: Record<string, unknown> = {
        status,
        error,
        detail,
        text: status === 'done' ? clipStr(final, 24_000) : '',
        writes: [...current.writes],
        reads: current.reads,
        turns: current.turns,
        ms,
        model: req.settings.brain.model,
      };
      if (typeof costUsd === 'number') fields.cost_usd = costUsd;
      if (usage && Object.keys(usage).length > 0) fields.usage = usage;
      this._emit(current, 'done', fields);
    }
  }

  async stop(runId: unknown): Promise<boolean> {
    const id = validateRunId(runId);
    const current = this._runs.get(id);
    if (!current) return false;
    current.stopped = true;
    current.abortController.abort();
    return true;
  }

  status(): { runs: Array<{ run: string; mode: SoulModeName; reads: number; writes: number }> } {
    return {
      runs: Array.from(this._runs.values()).map((item) => ({
        run: item.id,
        mode: item.mode,
        reads: item.reads,
        writes: item.writes.length,
      })),
    };
  }

  async waitAll(): Promise<void> {
    const tasks = Array.from(this._runs.values())
      .map((item) => item.task)
      .filter((t): t is Promise<void> => t !== null);
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }

  async closeAll(): Promise<void> {
    for (const runId of Array.from(this._runs.keys())) {
      try {
        await this.stop(runId);
      } catch {
        // ignore
      }
    }
    const tasks = Array.from(this._runs.values())
      .map((item) => item.task)
      .filter((t): t is Promise<void> => t !== null);
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }
}
