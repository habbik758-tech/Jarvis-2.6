/**
 * MyraaSafety — Mapped from Stonic `safety.py` (Pre-Tool Safety Guard)
 *
 * Pre-execution safety gate reviewed by `MyraaAgentEngine` before any shell,
 * file, or automation tool runs. Produces one of three verdicts:
 *   - `allow`: Clean explicit request — runs immediately without interrupting the user.
 *   - `redo`:  Unparseable delete script inside `memoryDir` — instructs the model
 *              to rewrite into a simple literal-path delete without bothering the user.
 *   - `deny`:  Hard block even if requested — formatting/boot edits, destroying backups,
 *              wiping entire OS/user/Android roots, reading/writing secrets/keys/face prints,
 *              modifying OS/installed binaries, or running downloaded/obfuscated code
 *              (last line of defense against misheard voice & prompt injection).
 *
 * Cross-platform & browser-safe (zero direct `node:os` / `node:path` imports so it bundles
 * cleanly for Web/PWA, Node tests, and maps 1:1 to `MyraaSafety.kt` on Android).
 */

import type { MyraaSafetyReviewer, SafetyVerdict } from './MyraaAgentEngine';

export type { SafetyVerdict };

export const SHELL_TOOLS: ReadonlySet<string> = new Set(['PowerShell', 'Bash', 'Shell']);
export const WRITE_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
export const READ_TOOLS: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep']);

export const SCREEN_PREFIX = 'mcp__screen__';
export const LEGACY_SCREEN_PREFIX = 'mcp__computer__';
export const LONG_SLEEP_SECS = 5;

export const ALLOW: SafetyVerdict = Object.freeze({ action: 'allow' as const });

export const IMAGE_FILE = /\.(jpe?g|png|webp|gif|bmp|heic)$/i;
export const MEMORY_PICTURE_WHY =
  "pictures in memory are saved only by Myraa itself (remember_photo); look at one with Read, and write its story in the photo's .md note";
export const FACE_PRINTS_WHY =
  'that folder holds their face prints, which stay on this device and are never read into a conversation';
export const MEMORY_BACKUP = "it would delete Myraa's whole memory folder or its backup";

const FACE_PRINTS_RE = /\\(?:stonic ai|myraa(?: ai)?)\\faces(\\|$)/i;

// Match cmdlet/binary at start of a statement, after separator/subshell, or wrapped via cmd /c / powershell / sh / adb shell
const AT_COMMAND =
  '(?:^|[;|&({\\n]\\s*|\\b(?:cmd(?:\\.exe)?\\s*/c|powershell(?:\\.exe)?|pwsh(?:\\.exe)?|bash|sh|adb\\s+shell)\\s+(?:-\\w+\\s+)*["\']?\\s*)';

const DELETE_RE = new RegExp(
  `${AT_COMMAND}(remove-item|rm|ri|del|erase|rd|rmdir|clear-content|clear-recyclebin|remove-itemproperty)(?![\\w-])` +
    `|\\(system\\.io\\.(?:file|directory)\\)::delete|\\.delete\\(\\s*\\)|\\bfsutil\\s+file\\s+setzerodata\\b`,
  'i'
);

const NEVER_SHELL_RULES: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\b(format-volume|clear-disk|remove-partition|initialize-disk|diskpart|bcdedit|bootrec|mkfs(?:\.\w+)?|fdisk|parted)\b|\bdd\s+if=/i,
    reason: 'it would wipe or repartition a disk or change how the device boots',
  },
  {
    pattern: new RegExp(`${AT_COMMAND}format(?:\\.com)?\\s+[a-z]:`, 'i'),
    reason: 'it would format a drive',
  },
  {
    pattern: /\bvssadmin\b.*\bdelete\b|\bcipher\b.*?\/w\b|\bwbadmin\b.*\bdelete\b/i,
    reason: 'it would destroy backups or wipe free space',
  },
  {
    pattern: /\b(mimikatz|lsass|procdump)\b|\breg(?:\.exe)?\s+save\s+hklm\\(sam|security|system)\b/i,
    reason: 'it reads system login secrets',
  },
  {
    pattern: /(?:login data|[\\/]cookies\b|web data|[\\/]\.ssh[\\/]id_|wallet\.dat|key4\.db|logins\.json)/i,
    reason: 'it reads saved passwords, cookies or private keys',
  },
  {
    pattern: /(?:stonic ai|myraa(?: ai)?)[\\/]+faces\b/i,
    reason: FACE_PRINTS_WHY,
  },
  {
    pattern:
      /\b(iex|invoke-expression)\b|-e(?:nc|ncodedcommand)?\s+[a-z0-9+/=]{20,}|\bdownloadstring\b|\bdownloadfile\b[^\n;]*\.(ps1|bat|cmd|exe|sh|apk)\b|\b(irm|iwr|invoke-restmethod|invoke-webrequest|curl(?:\.exe)?|wget)\b[^\n;]*\|\s*&?\s*(powershell|pwsh|cmd|bash|sh)(?:\.exe)?\b/i,
    reason: 'it runs code downloaded from the internet or hidden in an encoded command',
  },
];

const SECRET_FILE_RE = new RegExp(
  [
    '\\\\login data(-journal)?$',
    '\\\\cookies(-journal)?$',
    '\\\\web data$',
    '\\\\\\.ssh\\\\id_[^\\\\]*$',
    '\\\\wallet\\.dat$',
    '\\\\key4\\.db$',
    '\\\\logins\\.json$',
    '\\\\voice_beta\\.json$',
    '\\\\myraa_secrets\\.json$',
    '\\\\\\.env(\\.[^\\\\]*)?$',
    '\\\\credentials(\\.json)?$',
    '\\.(pem|pfx|p12|kdbx|jks|keystore)$',
  ].join('|'),
  'i'
);

const POSIX_AND_ANDROID_SYSTEM_DIRS = [
  '/System',
  '/Library',
  '/Applications',
  '/usr',
  '/bin',
  '/sbin',
  '/etc',
  '/private/etc',
  '/opt',
  '/system',
  '/vendor',
  '/product',
  '/apex',
  '/odm',
];

const MAC_SECRET_FILE_RE = /\\library\\keychains\\|\.keychain(-db)?$/i;

const LONG_RUNNING_RE = new RegExp(
  [
    '\\b(winget|choco|scoop)(?:\\.exe)?\\s+(install|upgrade|update|uninstall|import)\\b',
    '\\bmsiexec\\b',
    '\\b(pip|pip3|npm|pnpm|yarn)(?:\\.exe|\\.cmd)?\\s+(install|i|ci|add|update)\\b',
    '\\bpython(?:\\.exe)?\\s+-m\\s+pip\\s+install\\b',
    '\\binstall-(module|package|windowsupdate)\\b',
    '\\bget-windowsupdate\\b',
    '\\bgit(?:\\.exe)?\\s+clone\\b',
    '\\bstart-bitstransfer\\b',
    '\\b(invoke-webrequest|iwr|curl(?:\\.exe)?|wget)\\b[^\\n;|]*\\s(-outfile|-o|--output|--remote-name)\\b',
    '\\brobocopy\\b',
    '\\bxcopy\\b',
    '\\b(copy-item|move-item|cp|mv|copy|move)\\b[^\\n;|]*\\s-(?:recurse|r)\\b',
    '\\b(compress|expand)-archive\\b',
    '\\b7z(?:\\.exe)?\\s+[ax]\\b',
    '\\btar(?:\\.exe)?\\s+-?[cxz]',
    '\\bffmpeg\\b',
    '\\bwait-process\\b',
    '\\bstart-process\\b[^\\n;|]*\\s-wait\\b',
    '\\b(sfc|dism|chkdsk|defrag)(?:\\.exe)?\\s',
    '\\brepair-volume\\b',
    '\\badb\\s+(install|push|pull|backup)\\b',
    '(?:^|[\\s/\\\\])(?:\\./)?gradlew(?:\\.bat)?\\b',
  ].join('|'),
  'i'
);

const SLEEP_RE =
  /\bstart-sleep\b(?:\s+-s(?:econds)?)?\s+(\d+)(?![\d.]*\s*-m)|\bsleep\s+(\d+)\b|\btimeout(?:\.exe)?\s+\/t\s+(\d+)/gi;

const TOKEN_RE = /"[^"]*"|'[^']*'|\S+/g;
const DRIVE_ROOT_RE = /^[a-z]:$/;
const DELETE_CMDLETS = new Set(['remove-item', 'rm', 'ri', 'del', 'erase', 'rd', 'rmdir']);
const DELETE_FLAGS = new Set(['-literalpath', '-lp', '-path', '-force', '-recurse', '-r', '-rf', '-f', '-confirm:$false']);
const VALUE_FLAGS = new Set(['-erroraction', '-ea']);
const ASSIGN_RE = /^\$(\w+)\s*=\s*("[^"]*"|'[^']*')$/;
const VAR_RE = /\$\{(\w+)\}|\$(\w+(?::\w+)?)/g;
const ARG_RE = /"[^"]*"|'[^']*'|[^\s,]+/g;
const WILDCARD_RE = /[*?[\]]/;

export interface MyraaSafetyOptions {
  platform?: 'win32' | 'darwin' | 'linux' | 'android';
  homeDir?: string;
  cwd?: string;
  env?: Record<string, string | undefined>;
  memoryDir?: string;
}

interface RuntimeEnvContext {
  isWindows: boolean;
  homeDir: string;
  cwd: string;
  env: Record<string, string | undefined>;
}

function getRuntimeContext(options: MyraaSafetyOptions = {}): RuntimeEnvContext {
  const proc = (globalThis as { process?: { platform?: string; env?: Record<string, string | undefined>; cwd?: () => string } })
    .process;
  const procEnv = proc?.env || {};
  const mergedEnv: Record<string, string | undefined> = options.env ? { ...procEnv, ...options.env } : procEnv;

  const detectedPlatform =
    options.platform ||
    (proc?.platform === 'win32'
      ? 'win32'
      : proc?.platform === 'darwin'
        ? 'darwin'
        : proc?.platform === 'android'
          ? 'android'
          : 'linux');

  const isWindows = detectedPlatform === 'win32';
  const defaultHome = isWindows
    ? mergedEnv.USERPROFILE || 'C:\\Users\\user'
    : mergedEnv.HOME || (detectedPlatform === 'android' ? '/data/user/0/com.myraa.ai/files' : '/home/user');

  const homeDir = options.homeDir || defaultHome;
  let cwd = options.cwd || '';
  if (!cwd) {
    try {
      cwd = typeof proc?.cwd === 'function' ? proc.cwd() : homeDir;
    } catch {
      cwd = homeDir;
    }
  }

  return { isWindows, homeDir, cwd, env: mergedEnv };
}

function deny(reason: string): SafetyVerdict {
  return { action: 'deny', reason };
}

function slashed(value: string, isWindows: boolean): string {
  return isWindows ? value : value.replace(/\//g, '\\');
}

function getEnvLookup(ctx: RuntimeEnvContext): Record<string, () => string> {
  return {
    systemdrive: () => ctx.env.SystemDrive || 'C:',
    systemroot: () => ctx.env.SystemRoot || 'C:\\Windows',
    windir: () => ctx.env.windir || 'C:\\Windows',
    programfiles: () => ctx.env.ProgramFiles || 'C:\\Program Files',
    'programfiles(x86)': () => ctx.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    programdata: () => ctx.env.ProgramData || 'C:\\ProgramData',
    userprofile: () => ctx.homeDir,
    home: () => ctx.homeDir,
    appdata: () => ctx.env.APPDATA || '',
    localappdata: () => ctx.env.LOCALAPPDATA || '',
  };
}

function expandEnv(text: string, ctx: RuntimeEnvContext): string {
  const roots = getEnvLookup(ctx);
  return text.replace(/\$env:([a-z()0-9_]+)|\$\{env:([a-z()0-9_]+)\}/gi, (full, g1, g2) => {
    const key = String(g1 || g2 || '').toLowerCase();
    const getter = roots[key];
    const val = getter ? getter() : '';
    if (!val) return full;
    return slashed(val.toLowerCase(), ctx.isWindows);
  });
}

function norm(pathValue: string, ctx: RuntimeEnvContext): string {
  const raw = String(pathValue || '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/\//g, '\\')
    .toLowerCase();
  if (!raw) return '';

  let text = expandEnv(raw, ctx);
  const homeNorm = slashed(ctx.homeDir.toLowerCase(), ctx.isWindows);
  text = text.replace(/^(\$home|~)(?=\\|$)/, homeNorm);
  text = text.replace(/(\\\*)+$/, '');
  if (/^\\+$/.test(text)) {
    return '\\';
  }
  return text.replace(/\\+$/, '');
}

function isAbsPath(p: string): boolean {
  if (!p) return false;
  return /^[a-z]:[\\/]/i.test(p) || p.startsWith('/') || p.startsWith('\\\\');
}

function normalizeSegments(rawPath: string): string {
  const replaced = rawPath.replace(/\//g, '\\');
  let prefix = '';
  let rest = replaced;

  const driveMatch = replaced.match(/^([a-z]:)(?:\\(.*))?$/i);
  if (driveMatch) {
    prefix = driveMatch[1];
    rest = driveMatch[2] || '';
  } else if (replaced.startsWith('\\\\')) {
    prefix = '\\\\';
    rest = replaced.slice(2);
  } else if (replaced.startsWith('\\')) {
    prefix = '\\';
    rest = replaced.slice(1);
  }

  const stack: string[] = [];
  for (const part of rest.split('\\')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!prefix) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }

  if (prefix === '\\') {
    return `\\${stack.join('\\')}`;
  }
  if (prefix === '\\\\') {
    return `\\\\${stack.join('\\')}`;
  }
  if (prefix) {
    return stack.length > 0 ? `${prefix}\\${stack.join('\\')}` : `${prefix}\\`;
  }
  return stack.join('\\') || '.';
}

function toAbsolute(rawPath: string, ctx: RuntimeEnvContext): string {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) return '';
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    const sub = trimmed.slice(1).replace(/^[\\/]+/, '');
    return normalizeSegments(sub ? `${ctx.homeDir}/${sub}` : ctx.homeDir);
  }
  if (isAbsPath(trimmed)) {
    return normalizeSegments(trimmed);
  }
  return normalizeSegments(`${ctx.cwd}/${trimmed}`);
}

function inside(targetPath: string, folder: string): boolean {
  if (!targetPath || !folder) return false;
  if (folder === '\\') return targetPath.startsWith('\\');
  return targetPath === folder || targetPath.startsWith(`${folder}\\`);
}

function dirnameStr(p: string): string {
  const cleaned = p.replace(/[\\/]+$/, '');
  const idx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  if (idx <= 0) return cleaned.startsWith('/') ? '/' : '';
  return cleaned.slice(0, idx);
}

function coreRoots(ctx: RuntimeEnvContext): Set<string> {
  const home = ctx.homeDir;
  const drive = ctx.env.SystemDrive || 'C:';
  const raw: Array<string | undefined> = ctx.isWindows
    ? [
        drive,
        ctx.env.SystemRoot || 'C:\\Windows',
        ctx.env.ProgramFiles || 'C:\\Program Files',
        ctx.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
        ctx.env.ProgramData || 'C:\\ProgramData',
        dirnameStr(home),
        home,
        ctx.env.APPDATA,
        ctx.env.LOCALAPPDATA,
        ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'OneDrive'].map(
          (name) => `${home}\\${name}`
        ),
      ]
    : [
        '/',
        '/system',
        '/vendor',
        '/data',
        '/sdcard',
        '/storage',
        '/storage/emulated',
        '/storage/emulated/0',
        ...['DCIM', 'Desktop', 'Documents', 'Download', 'Downloads', 'Pictures', 'Movies', 'Music', 'Videos'].map(
          (name) => `/storage/emulated/0/${name}`
        ),
        dirnameStr(home),
        home,
        ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'OneDrive'].map(
          (name) => `${home}/${name}`
        ),
      ];

  const out = new Set<string>();
  for (const item of raw) {
    if (!item) continue;
    const n = norm(item, ctx);
    if (n) out.add(n);
  }
  return out;
}

function systemDirs(ctx: RuntimeEnvContext): string[] {
  const raw = ctx.isWindows
    ? [
        ctx.env.SystemRoot || 'C:\\Windows',
        ctx.env.ProgramFiles || 'C:\\Program Files',
        ctx.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      ]
    : POSIX_AND_ANDROID_SYSTEM_DIRS;
  return raw.map((item) => norm(item, ctx)).filter(Boolean);
}

function wipesARoot(command: string, ctx: RuntimeEnvContext): boolean {
  const roots = coreRoots(ctx);
  for (const statement of command.split(/[;\n|]/)) {
    if (!DELETE_RE.test(statement)) continue;
    const tokens = statement.match(TOKEN_RE) || [];
    for (const token of tokens) {
      const target = norm(token, ctx);
      if (!target) continue;
      if (roots.has(target) || DRIVE_ROOT_RE.test(target)) {
        return true;
      }
    }
  }
  return false;
}

function splitStatements(text: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  let quote = '';
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === ';' || ch === '\n' || ch === '\r') {
      out.push(current.join(''));
      current = [];
      continue;
    }
    current.push(ch);
  }
  out.push(current.join(''));
  return out.map((s) => s.trim()).filter((s) => s.length > 0 && !s.startsWith('#'));
}

function resolveArgToken(token: string, values: Record<string, string>): string | null {
  if (token.startsWith("'") && token.endsWith("'") && token.length >= 2) {
    return token.slice(1, -1);
  }
  const body = token.startsWith('"') && token.endsWith('"') && token.length >= 2 ? token.slice(1, -1) : token;
  let missing = false;
  const filled = body.replace(VAR_RE, (full, g1, g2) => {
    const name = String(g1 || g2 || '').toLowerCase();
    if (Object.prototype.hasOwnProperty.call(values, name)) {
      return values[name];
    }
    missing = true;
    return full;
  });
  return missing ? null : filled;
}

function extractDeleteTargets(args: string, values: Record<string, string>): string[] | null {
  const tokens = args.match(ARG_RE) || [];
  const targets: string[] = [];
  let skip = false;
  for (const token of tokens) {
    if (skip) {
      skip = false;
      continue;
    }
    const low = token.toLowerCase();
    if (DELETE_FLAGS.has(low)) continue;
    if (VALUE_FLAGS.has(low)) {
      skip = true;
      continue;
    }
    if (low.startsWith('-')) return null;
    if (!token.startsWith("'") && !token.startsWith('"') && (token.includes('(') || token.includes(')'))) {
      return null;
    }
    const val = resolveArgToken(token, values);
    if (val === null || WILDCARD_RE.test(val)) {
      return null;
    }
    targets.push(val);
  }
  return targets.length > 0 ? targets : null;
}

function memoryRedoVerdict(memoryDir: string, ctx: RuntimeEnvContext): SafetyVerdict {
  const sep = ctx.isWindows ? '\\' : '/';
  const base = memoryDir.replace(/[\\/]+$/, '');
  const example = ['old-note.md', 'other-note.md'].map((name) => `'${base}${sep}${name}'`).join(',');
  return {
    action: 'redo',
    reason:
      "this delete is in Myraa's memory folder, but in a shape that cannot be checked — and long delete scripts " +
      'can trigger system path blocks. Run the delete again as its own short command that names ' +
      `every file by its full path, for example: Remove-Item -LiteralPath ${example} -Force — no loops, Join-Path, ` +
      'wildcards or other steps in it. Write or change notes and MEMORY.md with the Write and Edit tools. Deleting ' +
      'memory files needs no permission from them, so do not ask.',
  };
}

export function reviewMemoryDelete(
  command: string,
  memoryDir: string,
  options: MyraaSafetyOptions = {}
): SafetyVerdict | null {
  const ctx = getRuntimeContext(options);
  const text = String(command || '');
  if (!memoryDir || !DELETE_RE.test(text)) {
    return null;
  }

  const root = norm(toAbsolute(memoryDir, ctx), ctx);
  if (!root || !expandEnv(text.replace(/\//g, '\\').toLowerCase(), ctx).includes(root)) {
    return null;
  }

  const values: Record<string, string> = {};
  const targets: string[] = [];
  let readable = true;

  for (const statement of splitStatements(text)) {
    const assign = ASSIGN_RE.exec(statement);
    if (assign) {
      const value = resolveArgToken(assign[2], values);
      if (value === null) {
        readable = false;
      } else {
        values[assign[1].toLowerCase()] = value;
      }
      continue;
    }
    const splitMatch = statement.match(/^(\S+)(?:\s+([\s\S]*))?$/);
    const cmdlet = (splitMatch?.[1] || '').toLowerCase();
    const restArgs = splitMatch?.[2] || '';
    if (!DELETE_CMDLETS.has(cmdlet)) {
      readable = false;
      continue;
    }
    const found = extractDeleteTargets(restArgs, values);
    if (found === null) {
      readable = false;
    } else {
      targets.push(...found);
    }
  }

  for (const target of targets) {
    const resolved = norm(normalizeSegments(target), ctx);
    if (!isAbsPath(target) || !inside(resolved, root)) {
      return null;
    }
    const relativeParts = resolved.slice(root.length).split('\\').filter(Boolean);
    if (resolved === root || relativeParts.some((part) => part.startsWith('.'))) {
      return deny(MEMORY_BACKUP);
    }
  }

  if (!readable || targets.length === 0) {
    return memoryRedoVerdict(memoryDir, ctx);
  }
  return ALLOW;
}

export function reviewPowershell(
  command: string,
  memoryDir = '',
  options: MyraaSafetyOptions = {}
): SafetyVerdict {
  const ctx = getRuntimeContext(options);
  const text = String(command || '');

  for (const rule of NEVER_SHELL_RULES) {
    if (rule.pattern.test(text)) {
      return deny(rule.reason);
    }
  }
  if (wipesARoot(text, ctx)) {
    return deny('it would delete an entire core folder of this device (a drive, system folder, or the whole user folder)');
  }
  const memoryVerdict = reviewMemoryDelete(text, memoryDir, options);
  if (memoryVerdict !== null) {
    return memoryVerdict;
  }
  return ALLOW;
}

export const reviewShell = reviewPowershell;

export function reviewFile(
  toolName: string,
  toolInput: Record<string, unknown>,
  memoryDir = '',
  options: MyraaSafetyOptions = {}
): SafetyVerdict {
  const ctx = getRuntimeContext(options);
  const raw = toolInput.file_path || toolInput.path || toolInput.notebook_path || '';
  const pathNorm = raw ? norm(toAbsolute(String(raw), ctx), ctx) : '';
  const pattern =
    toolName === 'Glob' || toolName === 'Grep' ? norm(String(toolInput.pattern || ''), ctx) : '';

  if (pattern && FACE_PRINTS_RE.test(`${pattern}\\`)) {
    return deny(FACE_PRINTS_WHY);
  }
  if (!pathNorm) {
    return ALLOW;
  }

  const writing = WRITE_TOOLS.has(toolName);
  if (FACE_PRINTS_RE.test(pathNorm)) {
    return deny(FACE_PRINTS_WHY);
  }
  if (SECRET_FILE_RE.test(pathNorm) || (!ctx.isWindows && MAC_SECRET_FILE_RE.test(pathNorm))) {
    if (writing || toolName === 'Read') {
      return deny('that file holds passwords, keys or other secrets');
    }
  }
  if (!writing) {
    return ALLOW;
  }
  if (systemDirs(ctx).some((folder) => inside(pathNorm, folder))) {
    return deny(
      ctx.isWindows
        ? 'that file belongs to Windows or an installed program'
        : 'that file belongs to the operating system or an installed program'
    );
  }

  const memoryRoot = memoryDir ? norm(toAbsolute(memoryDir, ctx), ctx) : '';
  if (memoryRoot && inside(pathNorm, memoryRoot)) {
    const relativeParts = pathNorm.slice(memoryRoot.length).split('\\').filter(Boolean);
    if (pathNorm === memoryRoot || relativeParts.some((part) => part.startsWith('.'))) {
      return deny(MEMORY_BACKUP);
    }
    if (IMAGE_FILE.test(pathNorm)) {
      return deny(MEMORY_PICTURE_WHY);
    }
  }

  return ALLOW;
}

export function runsLong(command: string): boolean {
  const text = String(command || '');
  if (LONG_RUNNING_RE.test(text)) {
    return true;
  }
  SLEEP_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SLEEP_RE.exec(text)) !== null) {
    const raw = match[1] || match[2] || match[3];
    if (raw && Number.parseInt(raw, 10) >= LONG_SLEEP_SECS) {
      return true;
    }
  }
  return false;
}

export function reviewTool(
  toolName: string,
  toolInput: Record<string, unknown> | null | undefined,
  memoryDir = '',
  options: MyraaSafetyOptions = {}
): SafetyVerdict {
  const input = toolInput || {};
  if (SHELL_TOOLS.has(toolName)) {
    return reviewPowershell(String(input.command || ''), memoryDir, options);
  }
  if (WRITE_TOOLS.has(toolName) || READ_TOOLS.has(toolName)) {
    return reviewFile(toolName, input, memoryDir, options);
  }
  return ALLOW;
}

export class MyraaSafetyGuard implements MyraaSafetyReviewer {
  readonly shellTools: ReadonlySet<string> = SHELL_TOOLS;
  private readonly _options: MyraaSafetyOptions;

  constructor(options: MyraaSafetyOptions = {}) {
    this._options = options;
  }

  reviewTool(
    name: string,
    args: Record<string, unknown>,
    context: { memoryDir?: string } = {}
  ): SafetyVerdict {
    const memoryDir = context.memoryDir ?? this._options.memoryDir ?? '';
    return reviewTool(name, args, memoryDir, this._options);
  }

  runsLong(command: string): boolean {
    return runsLong(command);
  }
}
