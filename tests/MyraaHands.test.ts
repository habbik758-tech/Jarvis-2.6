import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ABSOLUTE_COORD_MAX,
  EXTENDED_VK_CODES,
  HandsError,
  HandsStopped,
  MAX_CHORDS,
  MAX_TYPE_CHARS,
  MyraaHands,
  MyraaShot,
  VK_CODES,
  fitSize,
  isMouseTaken,
  parseKeyChords,
  parseModifierCodes,
  resetSharedHands,
  setMouseTaken,
  sharedHands,
  toAbsoluteCoords,
  toPixelCenterFraction,
  type GrabbedImage,
  type MyraaHandsDriver,
} from '../src/myraa/MyraaHands.ts';
import {
  MOUSE_TAKEN,
  MyraaScreenAutomation,
  TOOK_MOUSE,
} from '../src/myraa/MyraaScreenAutomation.ts';

class MockHandsDriver implements MyraaHandsDriver {
  available = true;
  screenSize: [number, number] = [1920, 1080];
  cursor: [number, number] = [0.5, 0.5];
  rawWidth = 1920;
  rawHeight = 1080;
  events: string[] = [];
  unicodeBursts: Array<{ text: string; units: number[] }> = [];
  keyEvents: Array<{ code: number; action: 'down' | 'up'; extended: boolean }> = [];
  moves: Array<{ fx: number; fy: number; absX: number; absY: number }> = [];
  failOnMouseButton = false;

  grabScreen(): GrabbedImage {
    return {
      data: new Uint8Array([1, 2, 3]),
      width: this.rawWidth,
      height: this.rawHeight,
      mime: 'image/jpeg',
    };
  }

  resizeImage(image: GrabbedImage, targetW: number, targetH: number): GrabbedImage {
    this.events.push(`resize:${targetW}x${targetH}`);
    return { ...image, width: targetW, height: targetH };
  }

  cropImage(
    image: GrabbedImage,
    pixelBox: [number, number, number, number],
    targetW: number,
    targetH: number
  ): GrabbedImage {
    this.events.push(`crop:${pixelBox.join(',')}->${targetW}x${targetH}`);
    return { ...image, width: targetW, height: targetH };
  }

  getScreenSize(): [number, number] {
    return this.screenSize;
  }

  getCursorFraction(): [number, number] {
    return this.cursor;
  }

  moveAbsolute(fx: number, fy: number, absX: number, absY: number): void {
    this.cursor = [fx, fy];
    this.moves.push({ fx, fy, absX, absY });
    this.events.push(`move:${absX},${absY}`);
  }

  mouseButton(button: 'left' | 'right' | 'middle', action: 'down' | 'up'): void {
    if (this.failOnMouseButton && action === 'down') {
      throw new HandsError('Protected window blocked input');
    }
    this.events.push(`mouse:${button}:${action}`);
  }

  mouseScroll(direction: 'up' | 'down' | 'left' | 'right', delta: number): void {
    this.events.push(`scroll:${direction}:${delta}`);
  }

  keyEvent(vkCode: number, action: 'down' | 'up', extended: boolean): void {
    this.keyEvents.push({ code: vkCode, action, extended });
    this.events.push(`key:${vkCode}:${action}:${extended ? 'ext' : 'std'}`);
  }

  unicodeBurst(textChunk: string, units: number[]): void {
    this.unicodeBursts.push({ text: textChunk, units });
    this.events.push(`type:${textChunk}`);
  }
}

test('fitSize, toPixelCenterFraction, toAbsoluteCoords, and MyraaShot handle DPI-free geometry', () => {
  assert.deepEqual(fitSize(1920, 1080, 1280), [1280, 720]);
  // Never upscales smaller image when multiple == 1
  assert.deepEqual(fitSize(800, 600, 1280), [800, 600]);
  // UI-TARS multiple=28 snapping
  assert.deepEqual(fitSize(1920, 1080, 1024, 28), [1036, 588]);

  const [fx, fy] = toPixelCenterFraction(0, 0, 100, 200);
  assert.equal(fx, 0.005);
  assert.equal(fy, 0.0025);
  assert.deepEqual(toPixelCenterFraction(999, -5, 100, 100), [1, 0]);

  assert.deepEqual(toAbsoluteCoords(0, 0), [0, 0]);
  assert.deepEqual(toAbsoluteCoords(1, 0.5), [ABSOLUTE_COORD_MAX, Math.round(0.5 * ABSOLUTE_COORD_MAX)]);

  const shot = new MyraaShot({ data: new Uint8Array([72, 105]), width: 100, height: 50 });
  assert.equal(shot.b64(), 'SGk=');
});

test('parseKeyChords and parseModifierCodes parse chords, aliases, and enforce limits', () => {
  assert.deepEqual(parseKeyChords('ctrl + s'), [[VK_CODES.ctrl, VK_CODES.s]]);
  assert.deepEqual(parseKeyChords('Down Down Return'), [[VK_CODES.down], [VK_CODES.down], [VK_CODES.return]]);
  assert.ok(EXTENDED_VK_CODES.has(VK_CODES.down));
  assert.ok(EXTENDED_VK_CODES.has(VK_CODES.delete));

  assert.deepEqual(parseModifierCodes('ctrl+shift'), [VK_CODES.ctrl, VK_CODES.shift]);
  assert.deepEqual(parseModifierCodes(''), []);

  assert.throws(() => parseKeyChords(''), HandsError);
  assert.throws(() => parseKeyChords('unknown_key_xyz'), HandsError);
  assert.throws(() => parseKeyChords('a+b+c+d+e+f+g'), HandsError);
  assert.throws(() => parseKeyChords(Array(MAX_CHORDS + 1).fill('a').join(' ')), HandsError);
  assert.throws(() => parseModifierCodes('ctrl+a'), HandsError);
});

test('MyraaHands executes capture, zoom (3x cap & min size), click, 14-step drag, scroll, and modifier cleanup', async () => {
  const driver = new MockHandsDriver();
  const hands = new MyraaHands({ driver, timingScale: 0 });

  const shot = await hands.capture(1024, 85, 28);
  assert.equal(shot.width, 1036);
  assert.equal(shot.height, 588);

  // Small zoom caps at 3.0x
  const zoomed = await hands.zoom([0.1, 0.1, 0.15, 0.15], 1280);
  assert.equal(zoomed.width, 96 * 3);
  assert.equal(zoomed.height, 54 * 3);

  await assert.rejects(() => hands.zoom([0.1, 0.1, 0.101, 0.101], 1280), HandsError);

  // Double-click with held ctrl modifier
  await hands.click(0.5, 0.5, 'left', 2, ['ctrl']);
  const downCount = driver.events.filter((e) => e === 'mouse:left:down').length;
  const upCount = driver.events.filter((e) => e === 'mouse:left:up').length;
  assert.equal(downCount, 2);
  assert.equal(upCount, 2);
  assert.ok(driver.events.includes(`key:${VK_CODES.ctrl}:down:std`));
  assert.ok(driver.events.includes(`key:${VK_CODES.ctrl}:up:std`));

  // Modifier always releases even if mouseButton throws
  driver.failOnMouseButton = true;
  driver.keyEvents = [];
  await assert.rejects(() => hands.click(0.2, 0.2, 'left', 1, ['shift']), HandsError);
  assert.deepEqual(
    driver.keyEvents.map((k) => `${k.code}:${k.action}`),
    [`${VK_CODES.shift}:down`, `${VK_CODES.shift}:up`]
  );
  driver.failOnMouseButton = false;

  // Drag uses 14 intermediate move steps + start move = 15 moves
  driver.moves = [];
  await hands.drag([0.1, 0.1], [0.9, 0.5]);
  assert.equal(driver.moves.length, 15);
  assert.ok(Math.abs(driver.moves[driver.moves.length - 1].fx - 0.9) < 1e-6);

  // Scroll clamped to MAX_SCROLL = 30
  driver.events = [];
  await hands.scroll('up', 99, null, []);
  assert.equal(driver.events.filter((e) => e.startsWith('scroll:up:120')).length, 30);
});

test('MyraaHands handles Unicode burst typing, chord release, userMoved threshold, cancel/resume, and shared lock', async () => {
  setMouseTaken(false);
  resetSharedHands();
  const driver = new MockHandsDriver();
  const hands = new MyraaHands({ driver, timingScale: 0 });

  // Unicode Urdu + emoji + newline + tab + burst size (12)
  await hands.typeText('Assalam o Alaikum سلام دنیا 🚀\nNext\tLine');
  assert.ok(driver.unicodeBursts.length >= 3);
  assert.ok(driver.unicodeBursts.every((b) => b.text.length <= 12));
  assert.ok(driver.events.includes(`key:${VK_CODES.return}:down:std`));
  assert.ok(driver.events.includes(`key:${VK_CODES.tab}:down:std`));

  await assert.rejects(() => hands.typeText('x'.repeat(MAX_TYPE_CHARS + 1)), HandsError);

  // Key chord press holds in order and releases in reverse order
  driver.keyEvents = [];
  await hands.press(['ctrl+shift+a'], 1);
  assert.deepEqual(
    driver.keyEvents.map((e) => `${e.code}:${e.action}`),
    [
      `${VK_CODES.ctrl}:down`,
      `${VK_CODES.shift}:down`,
      `${VK_CODES.a}:down`,
      `${VK_CODES.a}:up`,
      `${VK_CODES.shift}:up`,
      `${VK_CODES.ctrl}:up`,
    ]
  );

  // userMoved stays false within threshold (~60px on 1920w) and flips true past threshold
  await hands.move(0.5, 0.5);
  driver.cursor = [0.51, 0.5]; // ~19.2px
  assert.equal(await hands.userMoved(), false);
  driver.cursor = [0.6, 0.5]; // ~192px > 60px
  assert.equal(await hands.userMoved(), true);

  hands.forgetCursor();
  assert.equal(await hands.userMoved(), false);

  // Cancel interrupts in-flight wait with HandsStopped; resume clears flag
  const realWaitHands = new MyraaHands({ driver, timingScale: 1 });
  const waiting = realWaitHands.wait(5);
  setTimeout(() => realWaitHands.cancel(), 10);
  await assert.rejects(() => waiting, HandsStopped);
  realWaitHands.resume();

  // Shared mouse lock integration with MyraaScreenAutomation
  let msgSeq = 1;
  const screen = new MyraaScreenAutomation({
    aim: 'claude',
    hands,
    limits: { maxDim: 1280, aimMaxDim: 1024, jpegQuality: 80, settleMs: 0, betweenMs: 0, holdAfterMs: 0 },
  });
  screen.bind({
    currentToolId: () => `t-${msgSeq}`,
    messageSeq: () => msgSeq,
    laterToolNames: () => [],
  });
  await screen.call('screenshot');
  setMouseTaken(true);
  const blocked = await screen.call('left_click', { coordinate: [100, 100] });
  assert.equal(blocked.is_error, true);
  assert.equal((blocked.content[0] as { text: string }).text, `NOT DONE: ${MOUSE_TAKEN}`);
  setMouseTaken(false);

  msgSeq = 2;
  const firstClick = await screen.call('left_click', { coordinate: [100, 100] });
  assert.equal(firstClick.is_error, false);

  // Move pointer away in next turn -> triggers UserTookMouse takeover lock until userSpoke
  msgSeq = 3;
  driver.cursor = [0.95, 0.95];
  const took = await screen.call('left_click', { coordinate: [100, 100] });
  assert.equal(took.is_error, true);
  assert.equal((took.content[0] as { text: string }).text, TOOK_MOUSE);

  assert.equal(sharedHands({ driver }), sharedHands());
  resetSharedHands();
});
