/**
 * MyraaHands — Mapped from Stonic `hands.py` (Screen Eyes, Mouse & Keyboard Controller)
 *
 * Pure physical input & screen-capture execution layer behind `MyraaScreenAutomation` (`screen.py`):
 *   - All screen coordinates are normalized fractions `(0..1)` so display density / DPI scaling never drifts clicks.
 *   - Includes Win32-compatible absolute `(0..65535)` conversion (`toAbsoluteCoords`), virtual-key dictionary
 *     (`VK_CODES`), extended-key flags (`EXTENDED_VK_CODES`), and Android `KeyEvent` translation helpers.
 *   - Supports geometry scaling (`fitSize` with UI-TARS `multiple = 28` snapping, pixel-center `toFraction`,
 *     3x capped `zoom` cropping), chord/modifier parsing (`parseKeyChords`, `parseModifierCodes`),
 *     Unicode burst typing (never mutating clipboard), 14-step smooth drags, hover-before-click pauses,
 *     physical-pixel user-takeover detection (`userMoved`), cooperative cancellation (`cancel`/`resume` -> `HandsStopped`),
 *     serialized single-lane execution, and shared controller locking (`setMouseTaken` / `isMouseTaken`).
 *
 * Browser/Android/Node safe: OS/device I/O is delegated to an injectable `MyraaHandsDriver`.
 */

import {
  HandsError,
  HandsStopped,
  type MyraaHandsController,
  type ScreenShot,
} from './MyraaScreenAutomation';

export { HandsError, HandsStopped } from './MyraaScreenAutomation';

export const ABSOLUTE_COORD_MAX = 65_535;
export const TYPE_BURST = 12;
export const TYPE_GAP_MS = 12;
export const MAX_TYPE_CHARS = 8_000;
export const MAX_WAIT_SECS = 30.0;
export const MAX_SCROLL = 30;
export const MAX_KEY_REPEAT = 100;
export const MAX_CHORD_KEYS = 6;
export const MAX_CHORDS = 40;

const VK_RETURN = 0x0d;
const VK_TAB = 0x09;

/** Virtual-key table matching Anthropic computer tool names + common aliases (`hands.py`). */
export const VK_CODES: Readonly<Record<string, number>> = (() => {
  const map: Record<string, number> = {
    ctrl: 0x11,
    control: 0x11,
    control_l: 0xa2,
    control_r: 0xa3,
    ctrl_l: 0xa2,
    ctrl_r: 0xa3,
    shift: 0x10,
    shift_l: 0xa0,
    shift_r: 0xa1,
    alt: 0x12,
    alt_l: 0xa4,
    alt_r: 0xa5,
    option: 0x12,
    super: 0x5b,
    super_l: 0x5b,
    super_r: 0x5c,
    win: 0x5b,
    windows: 0x5b,
    meta: 0x5b,
    cmd: 0x5b,
    command: 0x5b,
    return: 0x0d,
    enter: 0x0d,
    kp_enter: 0x0d,
    escape: 0x1b,
    esc: 0x1b,
    tab: 0x09,
    space: 0x20,
    backspace: 0x08,
    delete: 0x2e,
    del: 0x2e,
    insert: 0x2d,
    ins: 0x2d,
    home: 0x24,
    end: 0x23,
    page_up: 0x21,
    pageup: 0x21,
    pgup: 0x21,
    prior: 0x21,
    page_down: 0x22,
    pagedown: 0x22,
    pgdn: 0x22,
    next: 0x22,
    up: 0x26,
    down: 0x28,
    left: 0x25,
    right: 0x27,
    caps_lock: 0x14,
    capslock: 0x14,
    num_lock: 0x90,
    numlock: 0x90,
    scroll_lock: 0x91,
    print: 0x2c,
    printscreen: 0x2c,
    print_screen: 0x2c,
    prtsc: 0x2c,
    pause: 0x13,
    menu: 0x5d,
    apps: 0x5d,
    kp_add: 0x6b,
    kp_subtract: 0x6d,
    kp_multiply: 0x6a,
    kp_divide: 0x6f,
    kp_decimal: 0x6e,
    volumeup: 0xaf,
    volume_up: 0xaf,
    volumedown: 0xae,
    volume_down: 0xae,
    volumemute: 0xad,
    mute: 0xad,
    playpause: 0xb3,
    play_pause: 0xb3,
    nexttrack: 0xb0,
    prevtrack: 0xb1,
    plus: 0xbb,
    equal: 0xbb,
    minus: 0xbd,
    comma: 0xbc,
    period: 0xbe,
    slash: 0xbf,
    semicolon: 0xba,
    apostrophe: 0xde,
    grave: 0xc0,
    backslash: 0xdc,
    bracketleft: 0xdb,
    bracketright: 0xdd,
    '+': 0xbb,
    '=': 0xbb,
    '-': 0xbd,
    ',': 0xbc,
    '.': 0xbe,
    '/': 0xbf,
    ';': 0xba,
    "'": 0xde,
    '`': 0xc0,
    '\\': 0xdc,
    '[': 0xdb,
    ']': 0xdd,
  };
  for (let n = 1; n <= 24; n++) {
    map[`f${n}`] = 0x6f + n;
  }
  for (let n = 0; n < 10; n++) {
    map[`kp${n}`] = 0x60 + n;
  }
  for (let code = 0x41; code <= 0x5a; code++) {
    map[String.fromCharCode(code).toLowerCase()] = code;
  }
  for (let code = 0x30; code <= 0x39; code++) {
    map[String.fromCharCode(code)] = code;
  }
  return map;
})();

export const MODIFIER_VK_CODES: ReadonlySet<number> = new Set([
  0x10, 0x11, 0x12, 0x5b, 0x5c, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5,
]);

export const EXTENDED_VK_CODES: ReadonlySet<number> = new Set([
  0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2d, 0x2e, 0x5b, 0x5c, 0x5d, 0xa3, 0xa5, 0x6f,
  0x90, 0x2c, 0xad, 0xae, 0xaf, 0xb0, 0xb1, 0xb3,
]);

/** Maps common virtual key codes to Android `KeyEvent.KEYCODE_*` integers for Accessibility / Instrumentation. */
export const VK_TO_ANDROID_KEYCODE: Readonly<Record<number, number>> = {
  0x08: 67, // KEYCODE_DEL (Backspace)
  0x09: 61, // KEYCODE_TAB
  0x0d: 66, // KEYCODE_ENTER
  0x10: 59, // KEYCODE_SHIFT_LEFT
  0x11: 113, // KEYCODE_CTRL_LEFT
  0x12: 57, // KEYCODE_ALT_LEFT
  0x1b: 111, // KEYCODE_ESCAPE
  0x20: 62, // KEYCODE_SPACE
  0x21: 92, // KEYCODE_PAGE_UP
  0x22: 93, // KEYCODE_PAGE_DOWN
  0x23: 123, // KEYCODE_MOVE_END
  0x24: 122, // KEYCODE_MOVE_HOME
  0x25: 21, // KEYCODE_DPAD_LEFT
  0x26: 19, // KEYCODE_DPAD_UP
  0x27: 22, // KEYCODE_DPAD_RIGHT
  0x28: 20, // KEYCODE_DPAD_DOWN
  0x2e: 112, // KEYCODE_FORWARD_DEL
  0x5b: 3, // KEYCODE_HOME (super/win)
  0xad: 164, // KEYCODE_VOLUME_MUTE
  0xae: 25, // KEYCODE_VOLUME_DOWN
  0xaf: 24, // KEYCODE_VOLUME_UP
  0xb0: 87, // KEYCODE_MEDIA_NEXT
  0xb1: 88, // KEYCODE_MEDIA_PREVIOUS
  0xb3: 85, // KEYCODE_MEDIA_PLAY_PAUSE
};

// ── Geometry & Shot Helpers ──────────────────────────────────────────────────

function clamp01(value: number): number {
  return Math.min(Math.max(value, 0), 1);
}

/**
 * Downscales `(width, height)` so longest side <= `maxDim` (never upscales).
 * When `multiple > 1` (e.g. `28` for UI-TARS), snaps both sides to the nearest multiple.
 */
export function fitSize(width: number, height: number, maxDim: number, multiple = 1): [number, number] {
  const scale = Math.min(1.0, maxDim / Math.max(width, height, 1));
  let outW = Math.max(1, Math.round(width * scale));
  let outH = Math.max(1, Math.round(height * scale));
  if (multiple > 1) {
    outW = Math.max(multiple, Math.round(outW / multiple) * multiple);
    outH = Math.max(multiple, Math.round(outH / multiple) * multiple);
  }
  return [outW, outH];
}

/** Converts image pixel `(x, y)` to clamped `(0..1)` screen fraction (pixel center). */
export function toPixelCenterFraction(x: number, y: number, width: number, height: number): [number, number] {
  const w = Math.max(width, 1);
  const h = Math.max(height, 1);
  return [clamp01((Number(x) + 0.5) / w), clamp01((Number(y) + 0.5) / h)];
}

/** Converts `(0..1)` normalized coordinates to absolute `0..65535` integer coordinates. */
export function toAbsoluteCoords(fx: number, fy: number): [number, number] {
  return [Math.round(clamp01(fx) * ABSOLUTE_COORD_MAX), Math.round(clamp01(fy) * ABSOLUTE_COORD_MAX)];
}

/** Encodes raw Uint8Array bytes to base64 safely in both Browser and Node without importing `node:buffer`. */
function encodeBytesBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }
  const Buf = (globalThis as { Buffer?: { from(data: Uint8Array): { toString(enc: string): string } } }).Buffer;
  if (Buf) {
    return Buf.from(bytes).toString('base64');
  }
  return '';
}

export class MyraaShot implements ScreenShot {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly mime: string;
  private _cachedB64: string | null;

  constructor(options: { data?: Uint8Array; base64?: string; width: number; height: number; mime?: string }) {
    this.width = options.width;
    this.height = options.height;
    this.mime = options.mime || 'image/jpeg';
    if (options.data) {
      this.data = options.data;
      this._cachedB64 = options.base64 ?? null;
    } else if (options.base64) {
      this._cachedB64 = options.base64;
      this.data = new Uint8Array(0);
    } else {
      this.data = new Uint8Array(0);
      this._cachedB64 = '';
    }
  }

  b64(): string {
    if (this._cachedB64 === null) {
      this._cachedB64 = encodeBytesBase64(this.data);
    }
    return this._cachedB64;
  }
}

// ── Keyboard Parsing Helpers ─────────────────────────────────────────────────

export function parseKeyChords(text: string): number[][] {
  const cleaned = String(text ?? '')
    .trim()
    .replace(/\s*\+\s*(?=\S)/g, '+');
  const chords: number[][] = [];
  if (!cleaned) {
    throw new HandsError('No key was given.');
  }
  for (const word of cleaned.split(/\s+/)) {
    const keys: number[] = [];
    for (const name of word.split(/\+(?=.)/)) {
      const code = VK_CODES[name.toLowerCase()] ?? VK_CODES[name];
      if (code === undefined) {
        throw new HandsError(
          `"${name}" is not a key I know. Use names like ctrl, shift, alt, win, Return, Escape, Tab, Up, F5, or a single letter.`
        );
      }
      keys.push(code);
    }
    if (keys.length === 0 || keys.length > MAX_CHORD_KEYS) {
      throw new HandsError(`"${word}" is not a key press.`);
    }
    chords.push(keys);
  }
  if (chords.length === 0) {
    throw new HandsError('No key was given.');
  }
  if (chords.length > MAX_CHORDS) {
    throw new HandsError(`That is ${chords.length} key presses in one call; send at most ${MAX_CHORDS}.`);
  }
  return chords;
}

export function parseModifierCodes(text: string): number[] {
  if (!String(text ?? '').trim()) return [];
  const keys = parseKeyChords(text).flat();
  if (keys.some((code) => !MODIFIER_VK_CODES.has(code))) {
    throw new HandsError('Only ctrl, shift, alt or win can be held during a click.');
  }
  return keys;
}

export function utf16LeUnits(char: string): number[] {
  const units: number[] = [];
  for (let i = 0; i < char.length; i++) {
    units.push(char.charCodeAt(i));
  }
  return units;
}

// ── Shared Mouse Lock (mapped from Stonic POST /beta/mouse) ──────────────────

let takenElsewhere = false;

export function setMouseTaken(taken: boolean): void {
  takenElsewhere = Boolean(taken);
}

export function isMouseTaken(): boolean {
  return takenElsewhere;
}

// ── Pluggable Hardware / OS / Android Driver ─────────────────────────────────

export interface GrabbedImage {
  data?: Uint8Array;
  base64?: string;
  width: number;
  height: number;
  mime?: string;
}

export interface MyraaHandsDriver {
  readonly available: boolean;
  grabScreen(): Promise<GrabbedImage> | GrabbedImage;
  resizeImage?(image: GrabbedImage, targetW: number, targetH: number, quality: number): Promise<GrabbedImage> | GrabbedImage;
  cropImage?(
    image: GrabbedImage,
    pixelBox: [number, number, number, number],
    targetW: number,
    targetH: number,
    quality: number
  ): Promise<GrabbedImage> | GrabbedImage;
  getScreenSize(): Promise<[number, number]> | [number, number];
  getCursorFraction(): Promise<[number, number]> | [number, number];
  moveAbsolute(fx: number, fy: number, absX: number, absY: number): Promise<void> | void;
  mouseButton(button: 'left' | 'right' | 'middle', action: 'down' | 'up'): Promise<void> | void;
  mouseScroll(direction: 'up' | 'down' | 'left' | 'right', delta: number): Promise<void> | void;
  keyEvent(vkCode: number, action: 'down' | 'up', extended: boolean): Promise<void> | void;
  unicodeBurst(textChunk: string, units: number[]): Promise<void> | void;
  isMouseTaken?(): boolean;
}

// ── Main Hands Controller ────────────────────────────────────────────────────

export interface MyraaHandsOptions {
  driver?: MyraaHandsDriver;
  maxScroll?: number;
  maxKeyRepeat?: number;
  maxWaitSecs?: number;
  /** Override wait timing for instant deterministic unit tests (`0` = yield-only). */
  timingScale?: number;
}

export class MyraaHands implements MyraaHandsController {
  readonly available: boolean;
  readonly maxScroll: number;
  readonly maxKeyRepeat: number;
  readonly maxWaitSecs: number;

  private readonly _driver: MyraaHandsDriver | null;
  private readonly _timingScale: number;
  private _cancelled = false;
  private _waitAbort: (() => void) | null = null;
  private _leftAt: [number, number] | null = null;
  private _queue: Promise<unknown> = Promise.resolve();

  constructor(options: MyraaHandsOptions = {}) {
    this._driver = options.driver ?? null;
    this.available = Boolean(this._driver?.available);
    this.maxScroll = options.maxScroll ?? MAX_SCROLL;
    this.maxKeyRepeat = options.maxKeyRepeat ?? MAX_KEY_REPEAT;
    this.maxWaitSecs = options.maxWaitSecs ?? MAX_WAIT_SECS;
    this._timingScale = options.timingScale ?? 1;
  }

  /** Serializes every physical screen/input operation onto a single ordered lane. */
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const task = this._queue.then(fn, fn);
    this._queue = task.catch(() => undefined);
    return task;
  }

  isMouseTaken(): boolean {
    if (this._driver?.isMouseTaken) {
      return this._driver.isMouseTaken();
    }
    return isMouseTaken();
  }

  cancel(): void {
    this._cancelled = true;
    const abort = this._waitAbort;
    this._waitAbort = null;
    if (abort) abort();
  }

  resume(): void {
    this._cancelled = false;
  }

  forgetCursor(): void {
    this._leftAt = null;
  }

  get leftAt(): [number, number] | null {
    return this._leftAt ? [this._leftAt[0], this._leftAt[1]] : null;
  }

  private _check(): void {
    if (this._cancelled) {
      throw new HandsStopped('Stopped.');
    }
  }

  private async _pause(seconds: number): Promise<void> {
    this._check();
    const scaledMs = Math.max(0, seconds * 1000 * this._timingScale);
    if (scaledMs === 0) {
      await Promise.resolve();
      this._check();
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const finish = (stopped: boolean) => {
        if (this._waitAbort === onAbort) {
          this._waitAbort = null;
        }
        clearTimeout(timer);
        if (stopped || this._cancelled) {
          reject(new HandsStopped('Stopped.'));
        } else {
          resolve();
        }
      };
      const onAbort = () => finish(true);
      this._waitAbort = onAbort;
      const timer = setTimeout(() => finish(false), scaledMs);
    });
  }

  private _requireDriver(): MyraaHandsDriver {
    if (!this._driver || !this._driver.available) {
      throw new HandsError('Screen control is unavailable on this device.');
    }
    return this._driver;
  }

  // ── Observation ────────────────────────────────────────────────────────────

  async capture(maxDim: number, quality = 85, multiple = 1): Promise<MyraaShot> {
    return this.run(async () => {
      const driver = this._requireDriver();
      const raw = await driver.grabScreen();
      const [targetW, targetH] = fitSize(raw.width, raw.height, maxDim, multiple);
      let finalImg = raw;
      if ((targetW !== raw.width || targetH !== raw.height) && driver.resizeImage) {
        finalImg = await driver.resizeImage(raw, targetW, targetH, quality);
      }
      return new MyraaShot({
        data: finalImg.data,
        base64: finalImg.base64,
        width: driver.resizeImage ? (finalImg === raw ? targetW : finalImg.width) : targetW,
        height: driver.resizeImage ? (finalImg === raw ? targetH : finalImg.height) : targetH,
        mime: finalImg.mime || 'image/jpeg',
      });
    });
  }

  async zoom(region: [number, number, number, number], maxDim: number, quality = 90): Promise<MyraaShot> {
    return this.run(async () => {
      const driver = this._requireDriver();
      const raw = await driver.grabScreen();
      const [left, top, right, bottom] = region.map((v) => clamp01(Number(v)));
      const box: [number, number, number, number] = [
        Math.trunc(left * raw.width),
        Math.trunc(top * raw.height),
        Math.ceil(right * raw.width),
        Math.ceil(bottom * raw.height),
      ];
      const cropW = box[2] - box[0];
      const cropH = box[3] - box[1];
      if (cropW < 8 || cropH < 8) {
        throw new HandsError('That region is too small to zoom into. Give two opposite corners of the area.');
      }
      // Magnify up to 3x max (beyond 3x is pure blur).
      const scale = Math.min(maxDim / Math.max(cropW, cropH), 3.0);
      const targetW = Math.max(1, Math.round(cropW * scale));
      const targetH = Math.max(1, Math.round(cropH * scale));
      let cropped = raw;
      if (driver.cropImage) {
        cropped = await driver.cropImage(raw, box, targetW, targetH, quality);
      }
      return new MyraaShot({
        data: cropped.data,
        base64: cropped.base64,
        width: cropped.width === raw.width && cropped.height === raw.height ? targetW : cropped.width,
        height: cropped.height === raw.height && cropped.width === raw.width ? targetH : cropped.height,
        mime: cropped.mime || 'image/jpeg',
      });
    });
  }

  // ── Pointer & User Takeover Detection ──────────────────────────────────────

  async cursor(): Promise<[number, number]> {
    const driver = this._requireDriver();
    return driver.getCursorFraction();
  }

  async userMoved(): Promise<boolean> {
    if (this._leftAt === null) return false;
    const driver = this._requireDriver();
    const [width, height] = await driver.getScreenSize();
    const safeW = Math.max(width, 1);
    const safeH = Math.max(height, 1);
    const [fx, fy] = await driver.getCursorFraction();
    const movedPx = Math.hypot((fx - this._leftAt[0]) * safeW, (fy - this._leftAt[1]) * safeH);
    return movedPx > Math.max(40.0, safeW * 0.031);
  }

  private async _move(fx: number, fy: number): Promise<void> {
    const driver = this._requireDriver();
    const cx = clamp01(fx);
    const cy = clamp01(fy);
    const [absX, absY] = toAbsoluteCoords(cx, cy);
    await driver.moveAbsolute(cx, cy, absX, absY);
    this._leftAt = [cx, cy];
  }

  private async _withModifiers(modifiers: number[], action: () => Promise<void>): Promise<void> {
    const driver = this._requireDriver();
    const held: number[] = [];
    try {
      for (const code of modifiers) {
        await driver.keyEvent(code, 'down', EXTENDED_VK_CODES.has(code));
        held.push(code);
      }
      if (held.length > 0) {
        await this._pause(0.03);
      }
      await action();
    } finally {
      for (let i = held.length - 1; i >= 0; i--) {
        const code = held[i];
        try {
          await driver.keyEvent(code, 'up', EXTENDED_VK_CODES.has(code));
        } catch {
          // Ensure best-effort release of all held modifiers
        }
      }
    }
  }

  private _resolveModifiers(held: string[] | number[] = []): number[] {
    if (held.length === 0) return [];
    if (typeof held[0] === 'number') {
      return (held as number[]).filter((code) => MODIFIER_VK_CODES.has(code));
    }
    return parseModifierCodes((held as string[]).join('+'));
  }

  async move(fx: number, fy: number): Promise<void> {
    return this.run(async () => {
      this._check();
      await this._move(fx, fy);
    });
  }

  async click(
    fx: number,
    fy: number,
    button: 'left' | 'right' | 'middle' = 'left',
    count = 1,
    modifiers: string[] | number[] = []
  ): Promise<void> {
    const modCodes = this._resolveModifiers(modifiers);
    return this.run(async () => {
      this._check();
      const driver = this._requireDriver();
      await this._withModifiers(modCodes, async () => {
        await this._move(fx, fy);
        await this._pause(0.06); // allow hover registration before press
        const clicks = Math.max(1, Math.min(Math.trunc(count), 3));
        for (let idx = 0; idx < clicks; idx++) {
          if (idx > 0) await this._pause(0.07);
          await driver.mouseButton(button, 'down');
          await this._pause(0.03);
          await driver.mouseButton(button, 'up');
        }
      });
    });
  }

  async drag(
    start: [number, number],
    end: [number, number],
    modifiers: string[] | number[] = []
  ): Promise<void> {
    const modCodes = this._resolveModifiers(modifiers);
    return this.run(async () => {
      this._check();
      const driver = this._requireDriver();
      await this._withModifiers(modCodes, async () => {
        await this._move(start[0], start[1]);
        await this._pause(0.08);
        await driver.mouseButton('left', 'down');
        try {
          await this._pause(0.1);
          const steps = 14;
          for (let step = 1; step <= steps; step++) {
            const ratio = step / steps;
            await this._move(
              start[0] + (end[0] - start[0]) * ratio,
              start[1] + (end[1] - start[1]) * ratio
            );
            await this._pause(0.02);
          }
          await this._pause(0.1);
        } finally {
          await driver.mouseButton('left', 'up');
        }
      });
    });
  }

  async scroll(
    direction: 'up' | 'down' | 'left' | 'right',
    amount: number,
    at: [number, number] | null = null,
    modifiers: string[] | number[] = []
  ): Promise<void> {
    const modCodes = this._resolveModifiers(modifiers);
    return this.run(async () => {
      this._check();
      const driver = this._requireDriver();
      const notches = Math.max(1, Math.min(Math.trunc(amount), MAX_SCROLL));
      const sign = direction === 'up' || direction === 'right' ? 1 : -1;
      await this._withModifiers(modCodes, async () => {
        if (at !== null) {
          await this._move(at[0], at[1]);
          await this._pause(0.05);
        }
        for (let i = 0; i < notches; i++) {
          await driver.mouseScroll(direction, sign * 120);
          await this._pause(0.015);
        }
        if (at === null) {
          this._leftAt = await driver.getCursorFraction();
        }
      });
    });
  }

  // ── Keyboard & Unicode Typing ──────────────────────────────────────────────

  async typeText(text: string): Promise<void> {
    return this.run(async () => {
      this._check();
      const driver = this._requireDriver();
      const value = String(text ?? '');
      if (value.length > MAX_TYPE_CHARS) {
        throw new HandsError(
          `That is ${value.length} characters; type at most ${MAX_TYPE_CHARS} at a time, or write a file instead.`
        );
      }

      let chunkChars = '';
      let chunkUnits: number[] = [];

      const flush = async () => {
        if (chunkUnits.length > 0) {
          await driver.unicodeBurst(chunkChars, chunkUnits);
          chunkChars = '';
          chunkUnits = [];
          await this._pause(TYPE_GAP_MS / 1000);
        }
      };

      const normalized = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      for (const ch of normalized) {
        if (ch === '\n' || ch === '\t') {
          await flush();
          const code = ch === '\n' ? VK_RETURN : VK_TAB;
          await driver.keyEvent(code, 'down', false);
          await driver.keyEvent(code, 'up', false);
          await this._pause(TYPE_GAP_MS / 1000);
          continue;
        }
        chunkChars += ch;
        chunkUnits.push(...utf16LeUnits(ch));
        if (chunkChars.length >= TYPE_BURST) {
          await flush();
        }
      }
      await flush();
      this._leftAt = await driver.getCursorFraction();
    });
  }

  async press(chordsInput: string[] | number[][], repeat = 1): Promise<void> {
    const chords: number[][] =
      chordsInput.length > 0 && typeof chordsInput[0] === 'string'
        ? parseKeyChords((chordsInput as string[]).join(' '))
        : (chordsInput as number[][]);

    return this.run(async () => {
      this._check();
      const driver = this._requireDriver();
      const count = Math.max(1, Math.min(Math.trunc(repeat), MAX_KEY_REPEAT));
      for (let r = 0; r < count; r++) {
        for (const chord of chords) {
          const held: number[] = [];
          try {
            for (const code of chord) {
              await driver.keyEvent(code, 'down', EXTENDED_VK_CODES.has(code));
              held.push(code);
              await this._pause(0.012);
            }
          } finally {
            for (let i = held.length - 1; i >= 0; i--) {
              const code = held[i];
              try {
                await driver.keyEvent(code, 'up', EXTENDED_VK_CODES.has(code));
              } catch {
                // Best-effort key release
              }
            }
          }
          await this._pause(0.03);
        }
      }
      this._leftAt = await driver.getCursorFraction();
    });
  }

  async wait(seconds: number): Promise<void> {
    return this.run(async () => {
      const clamped = Math.min(Math.max(Number(seconds) || 0, 0), MAX_WAIT_SECS);
      await this._pause(clamped);
    });
  }
}

// ── Shared Singleton Accessor (hands.py `shared_hands`) ──────────────────────

let sharedInstance: MyraaHands | null = null;

export function sharedHands(options?: MyraaHandsOptions): MyraaHands {
  if (sharedInstance === null || options !== undefined) {
    sharedInstance = new MyraaHands(options);
  }
  return sharedInstance;
}

export function resetSharedHands(): void {
  sharedInstance = null;
}
