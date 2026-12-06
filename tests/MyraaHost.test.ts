import assert from 'node:assert/strict';
import test from 'node:test';
import { MyraaHost, formatHostEventLine } from '../src/myraa/MyraaHost';

test('formatHostEventLine serializes single-line JSON with event first and Unicode intact', () => {
  const readyLine = formatHostEventLine('ready', { port: 51234 });
  assert.equal(readyLine, '{"event":"ready","port":51234}');

  const screenLine = formatHostEventLine('screen', { phase: 'start', note: 'khabar\nek line\rmein' });
  assert.equal(screenLine.includes('\n'), false);
  assert.equal(screenLine.includes('\r'), false);
  assert.deepEqual(JSON.parse(screenLine), {
    event: 'screen',
    phase: 'start',
    note: 'khabar\nek line\rmein',
  });

  const unicodeLine = formatHostEventLine('work', { text: 'नमस्ते boss' });
  assert.equal(unicodeLine.includes('नमस्ते boss'), true);
});

test('MyraaHost emits newline-delimited JSON to writer, records history, and notifies subscribers', () => {
  const chunks: string[] = [];
  const host = new MyraaHost({
    writer: {
      write(chunk: string) {
        chunks.push(chunk);
        return true;
      },
    },
    maxHistory: 3,
  });

  const received: Array<{ event: string; data: Record<string, unknown> }> = [];
  const unsub = host.subscribe((rec) => {
    received.push({ event: rec.event, data: rec.data });
  });

  host.emit('ready', { port: 51234 });
  host.emit('screen', { phase: 'start' });
  host.emit('work', { desk: 'main', kind: 'started' });
  host.emit('run', { tool_calls: 2 });

  assert.equal(chunks.length, 4);
  assert.equal(chunks[0], '{"event":"ready","port":51234}\n');
  assert.equal(chunks[1], '{"event":"screen","phase":"start"}\n');
  assert.equal(received.length, 4);

  // Bounded ring buffer keeps only last 3 events
  const history = host.events();
  assert.equal(history.length, 3);
  assert.equal(history[0].event, 'screen');
  assert.equal(history[2].event, 'run');

  unsub();
  host.emit('after_unsub', { ok: true });
  assert.equal(received.length, 4);
});

test('MyraaHost swallows broken pipe / closed stdout write errors safely', () => {
  const host = new MyraaHost({
    writer: {
      write() {
        const err = new Error('EPIPE: broken pipe') as NodeJS.ErrnoException;
        err.code = 'EPIPE';
        throw err;
      },
    },
  });

  assert.doesNotThrow(() => {
    host.emit('ready', { port: 3000 });
    host.emit('screen', { phase: 'stop' });
  });
  assert.equal(host.events().length, 2);
});
