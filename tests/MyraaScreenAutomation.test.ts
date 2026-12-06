import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MyraaScreenAutomation,
  NOT_LOOKED,
  NOT_EXECUTED,
  TOOK_MOUSE,
  MOUSE_TAKEN,
  STOPPED,
  labelFor,
  toolSpecs,
  toolNames,
  type MyraaHandsController,
  type ScreenShot,
  type MyraaAimer,
  type MyraaTurnView,
} from '../src/myraa/MyraaScreenAutomation.ts';
import {
  MyraaAgentEngine,
  type MyraaModelClient,
  type MyraaTransportHooks,
} from '../src/myraa/MyraaAgentEngine.ts';

function makeShot(width = 1000, height = 500): ScreenShot {
  return {
    width,
    height,
    mime: 'image/jpeg',
    b64: () => 'ZmFrZS1qcGVn',
  };
}

class FakeHands implements MyraaHandsController {
  available = true;
  mouseTaken = false;
  moved = false;
  cancelledCount = 0;
  captureCount = 0;
  actions: string[] = [];

  isMouseTaken(): boolean {
    return this.mouseTaken;
  }

  resume(): void {}
  forgetCursor(): void {}
  userMoved(): boolean {
    return this.moved;
  }
  cancel(): void {
    this.cancelledCount += 1;
  }
  capture(): ScreenShot {
    this.captureCount += 1;
    this.actions.push('capture');
    return makeShot(1200, 600);
  }
  zoom(box: [number, number, number, number]): ScreenShot {
    this.actions.push(`zoom:${box.map((n) => n.toFixed(2)).join(',')}`);
    return makeShot(600, 300);
  }
  click(fx: number, fy: number, button: 'left' | 'right', count: number): void {
    this.actions.push(`click:${button}x${count}@${fx.toFixed(2)},${fy.toFixed(2)}`);
  }
  move(fx: number, fy: number): void {
    this.actions.push(`move@${fx.toFixed(2)},${fy.toFixed(2)}`);
  }
  drag(start: [number, number], end: [number, number]): void {
    this.actions.push(`drag:${start[0].toFixed(2)},${start[1].toFixed(2)}->${end[0].toFixed(2)},${end[1].toFixed(2)}`);
  }
  scroll(direction: 'up' | 'down' | 'left' | 'right', amount: number): void {
    this.actions.push(`scroll:${direction}:${amount}`);
  }
  typeText(text: string): void {
    this.actions.push(`type:${text}`);
  }
  press(chords: string[], repeat: number): void {
    this.actions.push(`key:${chords.join('+')}x${repeat}`);
  }
  wait(durationSecs: number): void {
    this.actions.push(`wait:${durationSecs}`);
  }
}

test('labelFor and toolSpecs produce expected labels and mode-specific schemas', () => {
  assert.equal(labelFor('mcp__computer__screenshot'), 'Looking at the screen');
  assert.equal(labelFor('mcp__computer__zoom'), 'Looking closer');
  assert.equal(labelFor('mcp__computer__left_click', { target: 'Save button' }), 'Clicking Save button');
  assert.equal(labelFor('mcp__screen__type', { text: 'secret password' }), 'Typing');
  assert.equal(labelFor('mcp__computer__key', { text: 'ctrl+s' }), 'Pressing ctrl+s');
  assert.equal(labelFor('mcp__computer__scroll', { scroll_direction: 'up' }), 'Scrolling up');

  const names = toolNames('grid');
  assert.equal(names.length, 12);
  assert.ok(names.includes('screenshot') && names.includes('left_click_drag'));

  const gridClick = toolSpecs('grid').find((s) => s.name === 'left_click')!;
  assert.ok((gridClick.schema as any).properties.coordinate.description.includes('0-1000 grid'));

  const uitarsClick = toolSpecs('uitars').find((s) => s.name === 'left_click')!;
  assert.equal((uitarsClick.schema as any).properties.coordinate, undefined);
  assert.deepEqual((uitarsClick.schema as any).required, ['target']);
});

test('NOT_LOOKED recovery attaches fresh screenshot when clicking before screenshot, and grid scaling works', async () => {
  const hands = new FakeHands();
  const hud: Array<Record<string, unknown>> = [];
  let seq = 1;

  const screen = new MyraaScreenAutomation({
    aim: 'grid',
    hands,
    limits: { maxDim: 1280, aimMaxDim: 1024, jpegQuality: 80, settleMs: 1, betweenMs: 1, holdAfterMs: 10 },
    emit: (_ev, fields) => hud.push(fields),
  });
  screen.bind({
    currentToolId: () => 't1',
    messageSeq: () => seq,
    laterToolNames: () => [],
  });

  // 1. Click before looking -> fails with NOT_LOOKED AND provides fresh screenshot
  const blindClick = await screen.call('mcp__computer__left_click', { coordinate: [500, 250], target: 'Play' });
  assert.equal(blindClick.is_error, true);
  assert.equal(blindClick.content[0].type, 'text');
  assert.equal((blindClick.content[0] as any).text, NOT_LOOKED);
  assert.equal(blindClick.content[1].type, 'image');

  // Same message sequence subsequent call is skipped with NOT_EXECUTED
  const sameSeqClick = await screen.call('mcp__computer__left_click', { coordinate: [500, 250], target: 'Play' });
  assert.equal(sameSeqClick.is_error, true);
  assert.equal((sameSeqClick.content[0] as any).text, NOT_EXECUTED);

  // 2. Next assistant message uses the screenshot already loaded -> grid [500, 250] => 0.50, 0.25
  seq = 2;
  const okClick = await screen.call('mcp__computer__left_click', { coordinate: [500, 250], target: 'Play' });
  assert.equal(okClick.is_error, false);
  assert.ok(hands.actions.includes('click:leftx1@0.50,0.25'));
  assert.equal(okClick.content.length, 2); // final step attaches updated screenshot

  screen.turnEnded(false);
  assert.ok(hud.some((e) => e.phase === 'start'));
  assert.ok(hud.some((e) => e.phase === 'end' && e.status === 'done'));
});

test('batch multi-step optimization skips intermediate screenshots and uitars locates targets', async () => {
  const hands = new FakeHands();
  const aimer: MyraaAimer = {
    async locate(_desc, shot) {
      return [shot.width * 0.25, shot.height * 0.75];
    },
    close() {},
  };

  let currentId: string | null = 't1';
  const laterMap: Record<string, string[]> = {
    t1: ['mcp__computer__type', 'mcp__computer__key'],
    t2: ['mcp__computer__key'],
    t3: [],
  };
  const turn: MyraaTurnView = {
    currentToolId: () => currentId,
    messageSeq: () => 1,
    laterToolNames: (id) => (id ? laterMap[id] ?? [] : []),
  };

  const screen = new MyraaScreenAutomation({
    aim: 'uitars',
    hands,
    aimer,
    limits: { maxDim: 1280, aimMaxDim: 1024, jpegQuality: 80, settleMs: 1, betweenMs: 1, holdAfterMs: 10 },
  });
  screen.bind(turn);

  // Step 1 (t1): click search bar -> NOT last, so no post-action screenshot!
  const step1 = await screen.call('left_click', { target: 'the white Search box at the top' });
  assert.equal(step1.is_error, false);
  assert.equal(step1.content.length, 1);
  assert.ok((step1.content[0] as any).text.includes('Clicked at (320, 540)'));
  assert.equal(hands.captureCount, 1); // only the capture used for aimer.locate

  // Step 2 (t2): type -> NOT last, no post-action screenshot
  currentId = 't2';
  const step2 = await screen.call('type', { text: 'Myraa AI' });
  assert.equal(step2.is_error, false);
  assert.equal(step2.content.length, 1);
  assert.equal(hands.captureCount, 1);

  // Step 3 (t3): key -> IS last, captures post-action screenshot!
  currentId = 't3';
  const step3 = await screen.call('key', { text: 'Return' });
  assert.equal(step3.is_error, false);
  assert.equal(step3.content.length, 2);
  assert.equal(hands.captureCount, 2);
});

test('user takeover, shared mouse conflict, and stop during speech pause enforce guards', async () => {
  const hands = new FakeHands();
  const screen = new MyraaScreenAutomation({
    aim: 'claude',
    hands,
    limits: { maxDim: 1280, aimMaxDim: 1024, jpegQuality: 80, settleMs: 1, betweenMs: 1, holdAfterMs: 5 },
  });
  let seq = 1;
  screen.bind({
    currentToolId: () => 't1',
    messageSeq: () => seq,
    laterToolNames: () => [],
  });

  await screen.call('screenshot', {});

  // 1. User moved mouse -> TOOK_MOUSE locks screen until userSpoke()
  hands.moved = true;
  const tookRes = await screen.call('left_click', { coordinate: [100, 100], target: 'OK' });
  assert.equal(tookRes.is_error, true);
  assert.equal((tookRes.content[0] as any).text, TOOK_MOUSE);
  assert.equal(screen.halted, true);

  seq = 2;
  hands.moved = false;
  const stillHalted = await screen.call('type', { text: 'hello' });
  assert.equal(stillHalted.is_error, true);
  assert.equal((stillHalted.content[0] as any).text, TOOK_MOUSE);

  // User speaks again -> unlocks halt
  screen.userSpoke('Continue clicking OK');
  assert.equal(screen.halted, false);

  // 2. Another screen agent active -> MOUSE_TAKEN
  hands.mouseTaken = true;
  const takenRes = await screen.call('type', { text: 'hello' });
  assert.equal(takenRes.is_error, true);
  assert.equal((takenRes.content[0] as any).text, `NOT DONE: ${MOUSE_TAKEN}`);
  hands.mouseTaken = false;

  // 3. User speaking pauses execution, then stop() cancels mid-hold
  seq = 3;
  screen.userSpeaking(true);
  const pausedCall = screen.call('type', { text: 'delayed' });
  await new Promise((r) => setTimeout(r, 20));
  screen.stop();
  const stoppedRes = await pausedCall;
  assert.equal(stoppedRes.is_error, true);
  assert.equal((stoppedRes.content[0] as any).text, STOPPED);
});

test('MyraaScreenAutomation integrates with MyraaAgentEngine lifecycle and onScreen tracking', async () => {
  const hands = new FakeHands();
  const screen = new MyraaScreenAutomation({
    aim: 'grid',
    hands,
    limits: { maxDim: 1280, aimMaxDim: 1024, jpegQuality: 80, settleMs: 1, betweenMs: 1, holdAfterMs: 5 },
  });

  let capturedHooks!: MyraaTransportHooks;
  const client: MyraaModelClient = {
    async *receiveMessages() {},
    async query() {},
    async interrupt() {},
    async disconnect() {},
  };

  const engine = new MyraaAgentEngine(
    {
      model: 'gemini-3.8-flash',
      systemPrompt: 'You are Myraa.',
      voice: false,
    },
    {
      listener: () => {},
      screen,
      transport: {
        async connect(_cfg, hooks) {
          capturedHooks = hooks;
          return client;
        },
      },
    }
  );

  await engine.start();
  await engine.say('Open settings');
  const preRes = await capturedHooks.preToolUse('mcp__computer__left_click', { coordinate: [100, 100], target: 'Settings' }, 'tc-1');
  assert.equal(preRes.allowed, true);
  assert.equal(engine.onScreen, true);

  await engine.interrupt();
  assert.equal(hands.cancelledCount, 1);

  await engine.stop({ touchHands: false });
});
