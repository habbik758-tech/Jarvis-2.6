/**
 * MyraaScreenAutomation — Mapped from Stonic `screen.py` (ScreenTools)
 *
 * Exposes screen observation and UI interaction as structured agent tools
 * (`screenshot`, `zoom`, `left_click`, `double_click`, `right_click`,
 * `triple_click`, `mouse_move`, `left_click_drag`, `scroll`, `type`, `key`, `wait`)
 * while replacing desktop-only Win32/pyautogui assumptions with a pluggable
 * `MyraaHandsController` (Android AccessibilityService + MediaProjection on
 * mobile, or headless/DOM drivers in Web tests).
 *
 * Preserves core Stonic behaviors:
 *  - Three targeting modes (`aim`): `claude` (pixels), `grid` (0..1000 normalized
 *    grid for Gemini), and `uitars` (natural-language `target` via `MyraaAimer`).
 *  - Batch action optimization (`_isLast`): skips redundant screenshots between
 *    chained actions in one assistant message and attaches the screenshot only on
 *    the final screen step.
 *  - `_NotLooked` recovery: if coordinates arrive before looking, captures and
 *    attaches the current screen immediately alongside `NOT_LOOKED`.
 *  - Safety & interruption guards: speech pause (`userSpeaking` up to 20s),
 *    manual user takeover lock (`userMoved` -> `TOOK_MOUSE` until `userSpoke`),
 *    shared controller conflict (`MOUSE_TAKEN`), broken-sequence short-circuiting
 *    (`NOT_EXECUTED`), and epoch-based instant cancellation (`stop`).
 */

import type { MyraaAgentBrain } from './MyraaAgentService';
import {
  clipText,
  type MyraaScreenToolsAdapter,
} from './MyraaAgentEngine';

export const SCREEN_TOOL_SERVER = 'computer';
export const SCREEN_TOOL_PREFIX = `mcp__${SCREEN_TOOL_SERVER}__`;
export const MYRAA_SCREEN_PREFIX = 'mcp__screen__';
export const AIMS = ['claude', 'uitars', 'grid'] as const;
export type AimMode = (typeof AIMS)[number];

export const GRID = 1000;
export const HOLD_MAX_MS = 20_000;
export const DEFAULT_MAX_KEY_REPEAT = 20;
export const DEFAULT_MAX_SCROLL = 20;
export const DEFAULT_MAX_WAIT_SECS = 30;

export const CLICKS: Record<string, { button: 'left' | 'right'; count: number; verb: string }> = {
  left_click: { button: 'left', count: 1, verb: 'Clicking' },
  right_click: { button: 'right', count: 1, verb: 'Right-clicking' },
  double_click: { button: 'left', count: 2, verb: 'Double-clicking' },
  triple_click: { button: 'left', count: 3, verb: 'Selecting' },
};

export const NOT_LOOKED =
  'NOT DONE: you have not looked at the screen since they last spoke, and it may have changed. ' +
  'This is the screen right now — take the position from this picture and send the action again.';

export const TOOK_MOUSE =
  'NOT DONE: they took control of the screen themselves, so the controls are theirs again. Leave the screen alone now. ' +
  'Tell them in one short line where you stopped, and carry on only when they ask.';

export const MOUSE_TAKEN =
  "Myraa's other screen controller is using the screen right now, and two cannot drive at once. " +
  'Tell them, and try again once that task has finished.';

export const NOT_EXECUTED = 'Not executed: an earlier screen action in this step did not go through.';
export const STOPPED = 'Stopped.';

export class HandsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HandsError';
  }
}

export class HandsStopped extends HandsError {
  constructor(message = STOPPED) {
    super(message);
    this.name = 'HandsStopped';
  }
}

export class UserTookMouse extends HandsError {
  constructor(message = TOOK_MOUSE) {
    super(message);
    this.name = 'UserTookMouse';
  }
}

export class NotLookedError extends HandsError {
  constructor(message = NOT_LOOKED) {
    super(message);
    this.name = 'NotLookedError';
  }
}

export class AimError extends Error {
  readonly kind: string;
  constructor(message: string, kind = 'aim_failed') {
    super(message);
    this.name = 'AimError';
    this.kind = kind;
  }
}

export interface ScreenShot {
  width: number;
  height: number;
  mime: string;
  b64(): string;
}

export interface ScreenLimits {
  maxDim: number;
  aimMaxDim: number;
  jpegQuality: number;
  settleMs: number;
  betweenMs: number;
  holdAfterMs: number;
}

export const DEFAULT_SCREEN_LIMITS: ScreenLimits = {
  maxDim: 1280,
  aimMaxDim: 1024,
  jpegQuality: 80,
  settleMs: 120,
  betweenMs: 80,
  holdAfterMs: 350,
};

export interface MyraaTurnView {
  currentToolId(): string | null;
  messageSeq(): number;
  laterToolNames(toolId: string | null): string[] | null;
}

export interface MyraaAimer {
  locate(description: string, shot: ScreenShot): Promise<[number, number]>;
  close(): Promise<void> | void;
}

export interface MyraaHandsController {
  readonly available: boolean;
  readonly maxScroll?: number;
  readonly maxKeyRepeat?: number;
  readonly maxWaitSecs?: number;
  isMouseTaken?(): boolean;
  resume(): Promise<void> | void;
  forgetCursor(): Promise<void> | void;
  userMoved(): Promise<boolean> | boolean;
  cancel(): void;
  capture(maxDim: number, jpegQuality: number, minDim?: number): Promise<ScreenShot> | ScreenShot;
  zoom(box: [number, number, number, number], maxDim: number): Promise<ScreenShot> | ScreenShot;
  click(fx: number, fy: number, button: 'left' | 'right', count: number, held: string[]): Promise<void> | void;
  move(fx: number, fy: number): Promise<void> | void;
  drag(start: [number, number], end: [number, number], held: string[]): Promise<void> | void;
  scroll(
    direction: 'up' | 'down' | 'left' | 'right',
    amount: number,
    spot: [number, number] | null,
    held: string[]
  ): Promise<void> | void;
  typeText(text: string): Promise<void> | void;
  press(chords: string[], repeat: number): Promise<void> | void;
  wait(durationSecs: number): Promise<void> | void;
}

export type ScreenHudEmitter = (event: 'screen', fields: Record<string, unknown>) => void;

export interface ScreenToolResult {
  content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;
  is_error: boolean;
}

export interface ScreenToolSpec {
  name: string;
  description: string;
  schema: Record<string, unknown>;
}

export function toFraction(x: number, y: number, width: number, height: number): [number, number] {
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return [width > 0 ? clamp(x / width) : 0, height > 0 ? clamp(y / height) : 0];
}

export function modifierKeys(raw: string): string[] {
  const parts = String(raw || '')
    .toLowerCase()
    .split(/[+\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const valid = new Set(['shift', 'ctrl', 'control', 'alt', 'win', 'super', 'meta']);
  return parts.filter((p) => valid.has(p));
}

export function parseKeys(raw: string): string[] {
  const chords = String(raw || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (chords.length === 0) {
    throw new HandsError('There are no keys to press.');
  }
  return chords;
}

function stripScreenPrefix(name: string): string {
  if (name.startsWith(SCREEN_TOOL_PREFIX)) return name.slice(SCREEN_TOOL_PREFIX.length);
  if (name.startsWith(MYRAA_SCREEN_PREFIX)) return name.slice(MYRAA_SCREEN_PREFIX.length);
  return name;
}

function isAnyScreenTool(name: string): boolean {
  return name.startsWith(SCREEN_TOOL_PREFIX) || name.startsWith(MYRAA_SCREEN_PREFIX);
}

export function labelFor(name: string, args: Record<string, unknown> = {}): string {
  const short = stripScreenPrefix(name);
  const target = clipText(args.target || args.start_target || '', 48);
  if (short === 'screenshot') return 'Looking at the screen';
  if (short === 'zoom') return 'Looking closer';
  if (short in CLICKS) {
    return `${CLICKS[short].verb} ${target}`.trim();
  }
  if (short === 'mouse_move') {
    return target ? `Pointing at ${target}`.trim() : 'Moving the pointer';
  }
  if (short === 'left_click_drag') {
    return `Dragging ${target}`.trim();
  }
  if (short === 'scroll') {
    return `Scrolling ${clipText(args.scroll_direction || 'down', 8)}`;
  }
  if (short === 'type') return 'Typing';
  if (short === 'key') {
    return `Pressing ${clipText(args.text || '', 30)}`.trim();
  }
  if (short === 'wait') return 'Waiting for the screen';
  const clean = short.replace(/_/g, ' ');
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'Screen action';
}

const HELD_SCHEMA = {
  type: 'string',
  description: 'Keys to hold meanwhile: shift, ctrl, alt or win (join with +).',
};

const PIXEL_SCHEMA = {
  type: 'array',
  items: { type: 'integer' },
  minItems: 2,
  maxItems: 2,
};

function objectSchema(properties: Record<string, unknown>, required: string[]): Record<string, unknown> {
  return { type: 'object', properties, required };
}

export function toolSpecs(
  aim: AimMode,
  limits: { maxScroll?: number; maxKeyRepeat?: number; maxWaitSecs?: number } = {}
): ScreenToolSpec[] {
  const maxScroll = limits.maxScroll ?? DEFAULT_MAX_SCROLL;
  const maxKeyRepeat = limits.maxKeyRepeat ?? DEFAULT_MAX_KEY_REPEAT;
  const maxWaitSecs = limits.maxWaitSecs ?? DEFAULT_MAX_WAIT_SECS;

  const pointing = aim === 'claude' || aim === 'grid';
  const unit =
    aim === 'grid'
      ? `on the 0-${GRID} grid over the latest screenshot`
      : 'in pixels of the latest screenshot';

  const where = pointing
    ? { coordinate: { ...PIXEL_SCHEMA, description: `[x, y] ${unit}.` } }
    : {};

  const what = pointing
    ? { type: 'string', description: 'What it is, in a few words ("Save button").' }
    : {
        type: 'string',
        description:
          'The one element, described so that it cannot be mistaken: what it is, its label or icon, and where it sits ' +
          '("the blue Save button at the bottom right of the Save As dialog"). A pointing model finds it from these words alone.',
      };

  const need = pointing ? ['coordinate', 'target'] : ['target'];
  const start = pointing
    ? { start_coordinate: { ...PIXEL_SCHEMA, description: `[x, y] where the drag begins, ${unit}.` } }
    : { start_target: { type: 'string', description: 'The element where the drag begins, described the same way.' } };
  const startNeed = pointing ? ['start_coordinate'] : ['start_target'];

  const spot = { ...where, target: what };

  return [
    {
      name: 'screenshot',
      description:
        'See the screen as it is right now.' +
        (aim === 'grid'
          ? ` Positions you give to the other screen tools are on a 0-${GRID} grid over this picture ([0, 0] top-left, [${GRID}, ${GRID}] bottom-right).`
          : pointing
          ? ' Positions you give to the other screen tools are pixels in this picture.'
          : ''),
      schema: objectSchema({}, []),
    },
    {
      name: 'zoom',
      description: 'See one part of the screen enlarged, to read small text or tell icons apart.',
      schema: objectSchema(
        {
          region: {
            type: 'array',
            items: { type: 'integer' },
            minItems: 4,
            maxItems: 4,
            description: `[x0, y0, x1, y1]: two opposite corners, ${unit}.`,
          },
        },
        ['region']
      ),
    },
    { name: 'left_click', description: 'Click or tap something.', schema: objectSchema({ ...spot, text: HELD_SCHEMA }, need) },
    {
      name: 'double_click',
      description: 'Double-click or double-tap something.',
      schema: objectSchema({ ...spot, text: HELD_SCHEMA }, need),
    },
    {
      name: 'right_click',
      description: 'Right-click or long-press something to open its menu.',
      schema: objectSchema({ ...spot, text: HELD_SCHEMA }, need),
    },
    {
      name: 'triple_click',
      description: 'Triple-click something to select the whole line or paragraph.',
      schema: objectSchema({ ...spot, text: HELD_SCHEMA }, need),
    },
    {
      name: 'mouse_move',
      description: 'Move focus or pointer onto something without clicking.',
      schema: objectSchema(spot, need),
    },
    {
      name: 'left_click_drag',
      description: 'Press on one thing, drag it to another and release.',
      schema: objectSchema({ ...start, ...spot, text: HELD_SCHEMA }, [...startNeed, ...need]),
    },
    {
      name: 'scroll',
      description: 'Scroll the view or a particular list/panel.',
      schema: objectSchema(
        {
          scroll_direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
          scroll_amount: {
            type: 'integer',
            minimum: 1,
            maximum: maxScroll,
            description: 'Wheel/scroll notches. 3 is about a third of a page.',
          },
          ...spot,
          text: HELD_SCHEMA,
        },
        ['scroll_direction']
      ),
    },
    {
      name: 'type',
      description: 'Type text where the cursor is, in any language. Click/tap the field first.',
      schema: objectSchema({ text: { type: 'string' } }, ['text']),
    },
    {
      name: 'key',
      description:
        'Press a key or a shortcut: "Return", "Escape", "ctrl+s", "alt+Tab", "Back", "Home". Separate several presses with spaces.',
      schema: objectSchema(
        {
          text: { type: 'string' },
          repeat: { type: 'integer', minimum: 1, maximum: maxKeyRepeat },
        },
        ['text']
      ),
    },
    {
      name: 'wait',
      description: 'Wait while the screen finishes something (an app opening, a page loading), then see it.',
      schema: objectSchema(
        {
          duration: { type: 'number', minimum: 0.2, maximum: maxWaitSecs, description: 'Seconds.' },
        },
        ['duration']
      ),
    },
  ];
}

export function toolNames(aim: AimMode): string[] {
  return toolSpecs(aim).map((s) => s.name);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function isTurnView(obj: unknown): obj is MyraaTurnView {
  return Boolean(
    obj &&
      typeof obj === 'object' &&
      typeof (obj as MyraaTurnView).currentToolId === 'function' &&
      typeof (obj as MyraaTurnView).messageSeq === 'function' &&
      typeof (obj as MyraaTurnView).laterToolNames === 'function'
  );
}

export class MyraaScreenAutomation implements MyraaScreenToolsAdapter {
  readonly aim: AimMode;
  private readonly _hands: MyraaHandsController;
  private readonly _limits: ScreenLimits;
  private readonly _aimer: MyraaAimer | null;
  private readonly _maxSteps: number;
  private readonly _emit: ScreenHudEmitter;

  private _turn: MyraaTurnView | null = null;
  private _view: [number, number] | null = null;
  private _active = false;
  private _step = 0;
  private _task = '';
  private _halt = false;
  private _brokenSeq: number | null = null;
  private _epoch = 0;
  private _settleAt = 0;
  private _holdUntil = 0;

  constructor(options: {
    aim: AimMode;
    hands: MyraaHandsController;
    limits?: ScreenLimits;
    aimer?: MyraaAimer | null;
    maxSteps?: number;
    emit?: ScreenHudEmitter;
  }) {
    if (!AIMS.includes(options.aim)) {
      throw new Error(`Invalid aim '${options.aim}' — expected one of ${AIMS.join(', ')}`);
    }
    this.aim = options.aim;
    this._hands = options.hands;
    this._limits = options.limits ?? DEFAULT_SCREEN_LIMITS;
    this._aimer = options.aimer ?? null;
    this._maxSteps = options.maxSteps ?? 0;
    this._emit = options.emit ?? (() => {});
  }

  get halted(): boolean {
    return this._halt;
  }

  get active(): boolean {
    return this._active;
  }

  get steps(): number {
    return this._step;
  }

  bind(brainOrTurn: MyraaAgentBrain | MyraaTurnView): void {
    this._turn = isTurnView(brainOrTurn) ? brainOrTurn : null;
  }

  labelFor(name: string, args: Record<string, unknown>): string {
    return labelFor(name, args);
  }

  specs(): ScreenToolSpec[] {
    return toolSpecs(this.aim, {
      maxScroll: this._hands.maxScroll,
      maxKeyRepeat: this._hands.maxKeyRepeat,
      maxWaitSecs: this._hands.maxWaitSecs,
    });
  }

  userSpoke(text = ''): void {
    this._halt = false;
    const clean = String(text || '').trim();
    if (clean) {
      this._task = clipText(clean, 200);
    }
  }

  userSpeaking(speaking: boolean): void {
    const now = Date.now();
    if (speaking) {
      this._holdUntil = now + HOLD_MAX_MS;
    } else {
      this._holdUntil = Math.min(this._holdUntil, now + this._limits.holdAfterMs);
    }
  }

  stop(): void {
    this._epoch += 1;
    this._hands.cancel();
  }

  turnEnded(aborted: boolean): void {
    if (this._active) {
      const status = aborted ? 'stopped' : this._halt ? 'interrupted' : 'done';
      this._notify('end', { status, steps: this._step });
    }
    this._active = false;
    this._step = 0;
    this._view = null;
    this._brokenSeq = null;
  }

  async close(options?: { cancelHands?: boolean }): Promise<void> {
    const cancelHands = options?.cancelHands ?? true;
    if (cancelHands) {
      this.stop();
    } else {
      this._epoch += 1;
    }
    this.turnEnded(true);
    if (this._aimer) {
      await this._aimer.close();
    }
  }

  private _notify(phase: string, fields: Record<string, unknown> = {}): void {
    try {
      this._emit('screen', { phase, ...fields });
    } catch {
      // HUD notifications must never abort tool execution
    }
  }

  private _ok(text: string, shot: ScreenShot | null = null): ScreenToolResult {
    const content: ScreenToolResult['content'] = [{ type: 'text', text }];
    if (shot) {
      content.push({ type: 'image', data: shot.b64(), mimeType: shot.mime });
    }
    return { content, is_error: false };
  }

  private _fail(text: string, shot: ScreenShot | null = null): ScreenToolResult {
    const content: ScreenToolResult['content'] = [{ type: 'text', text }];
    if (shot) {
      content.push({ type: 'image', data: shot.b64(), mimeType: shot.mime });
    }
    return { content, is_error: true };
  }

  private _check(epoch: number): void {
    if (epoch !== this._epoch) {
      throw new HandsStopped(STOPPED);
    }
  }

  private _acted(): void {
    this._settleAt = Date.now() + this._limits.settleMs;
  }

  private async _settled(): Promise<void> {
    const remaining = this._settleAt - Date.now();
    if (remaining > 0) {
      await delay(remaining);
    }
  }

  private _isLast(toolId: string | null): boolean {
    const later = this._turn ? this._turn.laterToolNames(toolId) : null;
    if (later === null) return true;
    return !later.some((n) => isAnyScreenTool(n));
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<ScreenToolResult> {
    const shortName = stripScreenPrefix(name);
    const toolId = this._turn ? this._turn.currentToolId() : null;
    const seq = this._turn ? this._turn.messageSeq() : 0;
    const epoch = this._epoch;

    if (!this._hands.available) {
      return this._fail('Screen control is unavailable on this device.');
    }
    if (this._halt) {
      return this._fail(TOOK_MOUSE);
    }
    if (this._brokenSeq !== null && this._brokenSeq === seq) {
      return this._fail(NOT_EXECUTED);
    }

    try {
      await this._begin(epoch);
      this._step += 1;
      this._notify('step', { step: this._step, label: labelFor(shortName, args) });

      if (shortName === 'screenshot') {
        const shot = await this._look(epoch);
        if (this.aim === 'grid') {
          return this._ok(
            `The screen right now. Give positions on the 0-${GRID} grid over this picture.`,
            shot
          );
        }
        return this._ok(`The screen right now, ${shot.width} by ${shot.height} pixels.`, shot);
      }

      if (shortName === 'zoom') {
        const enlarged = await this._zoom(args, epoch);
        return this._ok(
          'That part of the screen, enlarged. Positions for the other tools still come from the full screenshot.',
          enlarged
        );
      }

      const done = await this._act(shortName, args, epoch);
      this._acted();

      if (!this._isLast(toolId)) {
        await delay(this._limits.betweenMs);
        return this._ok(done);
      }
      return this._ok(`${done} The screen now:`, await this._look(epoch));
    } catch (err: any) {
      if (err instanceof UserTookMouse) {
        this._halt = true;
        this._brokenSeq = seq;
        return this._fail(TOOK_MOUSE);
      }
      if (err instanceof HandsStopped) {
        return this._fail(STOPPED);
      }
      if (err instanceof NotLookedError) {
        this._brokenSeq = seq;
        try {
          return this._fail(NOT_LOOKED, await this._look(epoch));
        } catch {
          return this._fail(STOPPED);
        }
      }
      if (err instanceof AimError) {
        this._brokenSeq = seq;
        return this._fail(`NOT DONE: ${err.message}`);
      }
      if (err instanceof HandsError) {
        this._brokenSeq = seq;
        return this._fail(`NOT DONE: ${err.message}`);
      }
      this._brokenSeq = seq;
      return this._fail(`NOT DONE: ${shortName} failed (${err?.name || 'Error'}: ${err?.message || err}).`);
    }
  }

  private async _begin(epoch: number): Promise<void> {
    await this._hands.resume();
    this._check(epoch);
    if (this._active) return;
    this._active = true;
    this._step = 0;
    await this._hands.forgetCursor();
    this._notify('start', {
      task: this._task,
      maxSteps: this._maxSteps,
      aim: this.aim === 'grid' ? 'claude' : this.aim,
    });
    this._check(epoch);
  }

  private async _look(epoch: number): Promise<ScreenShot> {
    await this._settled();
    this._check(epoch);
    const shot = await this._hands.capture(this._limits.maxDim, this._limits.jpegQuality);
    this._view = [shot.width, shot.height];
    return shot;
  }

  private async _zoom(args: Record<string, unknown>, epoch: number): Promise<ScreenShot> {
    if (!this._view) {
      throw new HandsError('Take a screenshot first: the region is given on the latest screenshot.');
    }
    const region = args.region;
    if (!Array.isArray(region) || region.length !== 4) {
      throw new HandsError('region must be [x0, y0, x1, y1].');
    }
    const [w, h] = this.aim === 'grid' ? [GRID, GRID] : this._view;
    const [x0, y0, x1, y1] = region.map((v) => Number(v));
    if ([x0, y0, x1, y1].some((n) => !Number.isFinite(n))) {
      throw new HandsError('region must contain valid numbers [x0, y0, x1, y1].');
    }
    const box: [number, number, number, number] = [
      Math.min(x0, x1) / w,
      Math.min(y0, y1) / h,
      Math.max(x0, x1) / w,
      Math.max(y0, y1) / h,
    ];
    await this._settled();
    this._check(epoch);
    return this._hands.zoom(box, this._limits.maxDim);
  }

  private _pixel(args: Record<string, unknown>, key: string): [number, number] {
    if (!this._view) {
      throw new NotLookedError();
    }
    const value = args[key];
    if (!Array.isArray(value) || value.length !== 2) {
      throw new HandsError(`${key} must be [x, y].`);
    }
    const x = Number(value[0]);
    const y = Number(value[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new HandsError(`${key} must be [x, y].`);
    }
    if (this.aim === 'grid') {
      if (!(x >= 0 && x <= GRID && y >= 0 && y <= GRID)) {
        throw new HandsError(
          `(${Math.trunc(x)}, ${Math.trunc(y)}) is off the grid: both numbers go from 0 to ${GRID}.`
        );
      }
      return [Math.min(x / GRID, 1), Math.min(y / GRID, 1)];
    }
    const [width, height] = this._view;
    if (!(x >= 0 && x < width && y >= 0 && y < height)) {
      throw new HandsError(
        `(${Math.trunc(x)}, ${Math.trunc(y)}) is outside the screenshot, which is ${width} by ${height} pixels.`
      );
    }
    return toFraction(x, y, width, height);
  }

  private async _find(description: unknown, epoch: number): Promise<[number, number]> {
    const words = String(description || '')
      .split(/\s+/)
      .filter(Boolean)
      .join(' ');
    if (words.length < 3) {
      throw new HandsError('Describe the element to act on.');
    }
    if (!this._aimer) {
      throw new AimError(
        'Screen control is set to UI-TARS, but the pointing model is not set up.',
        'no_key'
      );
    }
    await this._settled();
    this._check(epoch);
    const shot = await this._hands.capture(this._limits.aimMaxDim, this._limits.jpegQuality, 28);
    const [x, y] = await this._aimer.locate(words, shot);
    this._check(epoch);
    return toFraction(x, y, shot.width, shot.height);
  }

  private async _spot(
    args: Record<string, unknown>,
    epoch: number,
    start = false
  ): Promise<[number, number]> {
    if (this.aim === 'claude' || this.aim === 'grid') {
      return this._pixel(args, start ? 'start_coordinate' : 'coordinate');
    }
    return this._find(args[start ? 'start_target' : 'target'], epoch);
  }

  private _where(spot: [number, number]): string {
    if (this.aim === 'grid') {
      return `(${Math.trunc(spot[0] * GRID)}, ${Math.trunc(spot[1] * GRID)})`;
    }
    const [w, h] = this._view ?? [this._limits.maxDim, Math.round((this._limits.maxDim * 9) / 16)];
    return `(${Math.trunc(spot[0] * w)}, ${Math.trunc(spot[1] * h)})`;
  }

  private async _act(name: string, args: Record<string, unknown>, epoch: number): Promise<string> {
    if (name === 'wait') {
      const duration = Number(args.duration ?? 1);
      await this._hands.wait(Number.isFinite(duration) && duration > 0 ? duration : 1);
      return 'Waited.';
    }

    const held = name !== 'type' && name !== 'key' ? modifierKeys(String(args.text || '')) : [];
    const told = this.aim === 'uitars';

    if (name in CLICKS) {
      const { button, count } = CLICKS[name];
      const spot = await this._spot(args, epoch);
      await this._guard(epoch);
      await this._hands.click(spot[0], spot[1], button, count, held);
      return told ? `Clicked at ${this._where(spot)}.` : 'Clicked.';
    }

    if (name === 'mouse_move') {
      const spot = await this._spot(args, epoch);
      await this._guard(epoch);
      await this._hands.move(spot[0], spot[1]);
      return told ? `The pointer is at ${this._where(spot)}.` : 'Moved.';
    }

    if (name === 'left_click_drag') {
      const start = await this._spot(args, epoch, true);
      const end = await this._spot(args, epoch, false);
      await this._guard(epoch);
      await this._hands.drag(start, end, held);
      return told ? `Dragged from ${this._where(start)} to ${this._where(end)}.` : 'Dragged.';
    }

    if (name === 'scroll') {
      const direction = String(args.scroll_direction || 'down').toLowerCase();
      if (direction !== 'up' && direction !== 'down' && direction !== 'left' && direction !== 'right') {
        throw new HandsError('scroll_direction must be up, down, left or right.');
      }
      const hasPlace =
        this.aim === 'claude' || this.aim === 'grid'
          ? Boolean(args.coordinate)
          : Boolean(String(args.target || '').trim());
      const spot = hasPlace ? await this._spot(args, epoch) : null;
      await this._guard(epoch);
      const amount = Math.max(1, Math.trunc(Number(args.scroll_amount ?? 3) || 3));
      await this._hands.scroll(direction, amount, spot, held);
      return `Scrolled ${direction}.`;
    }

    if (name === 'type') {
      const text = String(args.text || '');
      if (!text) {
        throw new HandsError('There is no text to type.');
      }
      await this._guard(epoch);
      await this._hands.typeText(text);
      return 'Typed.';
    }

    if (name === 'key') {
      const chords = parseKeys(String(args.text || ''));
      await this._guard(epoch);
      const repeat = Math.max(1, Math.trunc(Number(args.repeat ?? 1) || 1));
      await this._hands.press(chords, repeat);
      return 'Pressed.';
    }

    throw new HandsError(`${name} is not a screen tool.`);
  }

  private async _guard(epoch: number): Promise<void> {
    while (Date.now() < this._holdUntil) {
      this._check(epoch);
      await delay(25);
    }
    this._check(epoch);
    if (this._hands.isMouseTaken?.()) {
      throw new HandsError(MOUSE_TAKEN);
    }
    if (await this._hands.userMoved()) {
      throw new UserTookMouse();
    }
  }
}
