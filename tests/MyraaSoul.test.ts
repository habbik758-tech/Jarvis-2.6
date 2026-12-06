import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BACKUP_DAYS,
  ERASE_CHARS,
  MAX_NOTE_CHARS,
  MyraaSoulManager,
  NO_ERASING,
  NO_OTHER_TOOLS,
  ONLY_NOTES,
  OUTSIDE_MEMORY,
  READ_LIMIT_TEXT,
  SOUL_MODEL_ANTHROPIC,
  SOUL_MODEL_OPENROUTER,
  SOUL_MODES,
  WRITE_LIMIT_TEXT,
  backUpMemoryNote,
  backupRoot,
  insideMemoryDir,
  parseSoulImages,
  pruneSoulBackups,
  reviewSoulTool,
  soulModel,
} from '../src/myraa/MyraaSoul.ts';
import { MyraaConfigStore } from '../src/myraa/MyraaConfig.ts';

function makeWorkConfig(overrides: Record<string, unknown> = {}) {
  return {
    mode: 'custom',
    brain: { provider: 'anthropic', model: 'claude-sonnet-5-5', thinking: 'high' },
    keys: { anthropic: 'sk-ant-test' },
    ...overrides,
  };
}

test('reviewSoulTool enforces memory containment, .md-only, non-hidden paths, read/write limits, and no-erase rules', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'myraa-soul-guard-'));
  const memDir = path.join(root, 'u-123');
  const outsideFile = path.join(root, 'secret.txt');
  const noteFile = path.join(memDir, 'family.md');
  const hiddenFile = path.join(memDir, '.talks.json');
  const dotMdFile = path.join(memDir, '.hidden', 'note.md');
  fs.mkdirSync(path.join(memDir, '.hidden'), { recursive: true });
  fs.writeFileSync(outsideFile, 'secret');
  fs.writeFileSync(noteFile, 'A'.repeat(400), 'utf-8');
  fs.writeFileSync(hiddenFile, '{}', 'utf-8');

  try {
    const limits = SOUL_MODES.moment;
    const run = { memoryDir: memDir, reads: 0, writes: [] as Array<{ file: string; action: 'created' | 'updated' }> };

    // Disallowed tools (Bash, WebSearch, etc.)
    assert.deepEqual(reviewSoulTool('Bash', { command: 'ls' }, run, limits), {
      allowed: false,
      reason: NO_OTHER_TOOLS,
    });

    // Outside memory blocked for Read, Glob, Grep, Write
    assert.deepEqual(reviewSoulTool('Read', { file_path: outsideFile }, run, limits), {
      allowed: false,
      reason: OUTSIDE_MEMORY,
    });
    assert.deepEqual(reviewSoulTool('Glob', { pattern: '../**/*.md' }, run, limits), {
      allowed: false,
      reason: OUTSIDE_MEMORY,
    });
    assert.deepEqual(reviewSoulTool('Grep', { path: root, pattern: 'secret' }, run, limits), {
      allowed: false,
      reason: OUTSIDE_MEMORY,
    });
    assert.equal(insideMemoryDir(noteFile, memDir), true);
    assert.equal(insideMemoryDir(outsideFile, memDir), false);

    // Non-.md and hidden files blocked on Write/Edit
    assert.deepEqual(reviewSoulTool('Write', { file_path: path.join(memDir, 'data.json'), content: '{}' }, run, limits), {
      allowed: false,
      reason: ONLY_NOTES,
    });
    assert.deepEqual(reviewSoulTool('Write', { file_path: dotMdFile, content: '# hi' }, run, limits), {
      allowed: false,
      reason: ONLY_NOTES,
    });

    // Shrinking existing note below 50% blocked
    assert.deepEqual(reviewSoulTool('Write', { file_path: noteFile, content: 'short' }, run, limits), {
      allowed: false,
      reason: NO_ERASING,
    });
    // Oversized note blocked
    assert.deepEqual(
      reviewSoulTool('Write', { file_path: path.join(memDir, 'new.md'), content: 'x'.repeat(MAX_NOTE_CHARS + 1) }, run, limits),
      { allowed: false, reason: 'That note would be too long. Keep notes short; start a new note for a new subject.' }
    );
    // Erasing >= 300 chars in Edit blocked
    assert.deepEqual(
      reviewSoulTool('Edit', { file_path: noteFile, old_string: 'A'.repeat(ERASE_CHARS), new_string: '' }, run, limits),
      { allowed: false, reason: NO_ERASING }
    );
    // Appending / expanding allowed
    assert.deepEqual(
      reviewSoulTool('Write', { file_path: noteFile, content: 'A'.repeat(420) }, run, limits),
      { allowed: true, reason: '' }
    );

    // Read/write limits enforced
    const maxedReads = { ...run, reads: limits.maxReads };
    assert.deepEqual(reviewSoulTool('Read', { file_path: noteFile }, maxedReads, limits), {
      allowed: false,
      reason: READ_LIMIT_TEXT,
    });
    const maxedWrites = {
      ...run,
      writes: Array.from({ length: limits.maxWrites }, (_, i) => ({ file: `n${i}.md`, action: 'created' as const })),
    };
    assert.deepEqual(reviewSoulTool('Write', { file_path: path.join(memDir, 'extra.md'), content: 'ok' }, maxedWrites, limits), {
      allowed: false,
      reason: WRITE_LIMIT_TEXT,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('backUpMemoryNote copies outside memoryDir and pruneSoulBackups removes folders older than 30 days', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'myraa-soul-bak-'));
  const memDir = path.join(root, 'u-123');
  const noteFile = path.join(memDir, 'notes', 'goals.md');
  fs.mkdirSync(path.dirname(noteFile), { recursive: true });
  fs.writeFileSync(noteFile, '# Goals\n- Ship Jarvis', 'utf-8');

  try {
    const bRoot = backupRoot(memDir);
    assert.equal(insideMemoryDir(bRoot, memDir), false);

    const now = new Date(2026, 11, 5, 10, 0, 0, 123);
    const dest = backUpMemoryNote(noteFile, memDir, now);
    assert.ok(dest.startsWith(bRoot));
    assert.equal(fs.readFileSync(dest, 'utf-8'), '# Goals\n- Ship Jarvis');

    // Create an expired backup folder (BACKUP_DAYS + 5 days old)
    const oldFolder = path.join(bRoot, '2026-10-01');
    fs.mkdirSync(oldFolder, { recursive: true });
    fs.writeFileSync(path.join(oldFolder, 'old.md'), 'old');

    const removed = pruneSoulBackups(memDir, now);
    assert.equal(removed, 1);
    assert.equal(fs.existsSync(oldFolder), false);
    assert.equal(fs.existsSync(dest), true);
    assert.equal(BACKUP_DAYS, 30);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('soulModel and parseSoulImages select Haiku for soul and validate data URLs', () => {
  const store = new MyraaConfigStore();
  const ant = store.workSettings(makeWorkConfig());
  assert.equal(soulModel(ant), SOUL_MODEL_ANTHROPIC);

  const or = store.workSettings(
    makeWorkConfig({
      brain: { provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' },
      keys: { openrouter: 'or-key' },
    })
  );
  assert.equal(soulModel(or), SOUL_MODEL_OPENROUTER);

  const validImg = `data:image/jpeg;base64,${Buffer.from('hello').toString('base64')}`;
  const badMime = `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`;
  const filtered = parseSoulImages([validImg, badMime, 'not-a-data-url', validImg]);
  assert.equal(filtered.length, 2);
  const capped = parseSoulImages([validImg, validImg, validImg, validImg, validImg]);
  assert.equal(capped.length, 4);
  assert.equal(capped[0].source.media_type, 'image/jpeg');
});

test('MyraaSoulManager executes think, backs up before write, emits soul events, handles busy/duplicate/stop', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'myraa-soul-mgr-'));
  const memDir = path.join(root, 'u-1');
  const existingNote = path.join(memDir, 'daily.md');
  fs.mkdirSync(memDir, { recursive: true });
  fs.writeFileSync(existingNote, '# Daily\nInitial memory line.', 'utf-8');

  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  const manager = new MyraaSoulManager({
    host: {
      emit(event, data) {
        events.push({ event, data });
      },
    },
    executor: async (ctx) => {
      if (ctx.run.id === 'run-stop') {
        await new Promise((resolve) => {
          ctx.run.abortController.signal.addEventListener('abort', resolve, { once: true });
        });
        return { status: 'stopped', turns: 1 };
      }
      // Simulate Read + Write with backup
      const r1 = ctx.decideTool('Read', { file_path: existingNote });
      assert.equal(r1.allowed, true);
      const w1 = ctx.decideTool('Write', {
        file_path: existingNote,
        content: '# Daily\nInitial memory line.\nAdded new insight.',
      });
      assert.equal(w1.allowed, true);
      fs.writeFileSync(existingNote, '# Daily\nInitial memory line.\nAdded new insight.', 'utf-8');
      return {
        status: 'done',
        text: JSON.stringify({ action: 'silent' }),
        turns: 2,
        usage: { input_tokens: 120, output_tokens: 45 },
      };
    },
  });

  try {
    // Missing memory dir returns no_memory
    const noMem = await manager.think({
      run: 'r-nomem',
      mode: 'moment',
      system: 'Soul system prompt.',
      prompt: 'Observe.',
      config: makeWorkConfig(),
      memory_dir: path.join(root, 'missing-dir'),
    });
    assert.deepEqual(noMem, { ok: false, code: 'no_memory' });

    // Valid moment run
    const started = await manager.think({
      run: 'run-1',
      mode: 'moment',
      system: 'Soul system prompt.',
      prompt: 'Observe.',
      config: makeWorkConfig(),
      memory_dir: memDir,
    });
    assert.deepEqual(started, { ok: true, run: 'run-1', mode: 'moment' });

    // Wait for natural completion
    await manager.waitAll();

    const kinds = events.map((e) => e.data.kind);
    assert.deepEqual(kinds, ['started', 'step', 'step', 'done']);
    const doneData = events[events.length - 1].data;
    assert.equal(doneData.status, 'done');
    assert.equal(doneData.reads, 1);
    assert.equal(doneData.turns, 2);
    assert.deepEqual(doneData.writes, [{ file: 'daily.md', action: 'updated' }]);
    assert.equal(fs.existsSync(backupRoot(memDir)), true);
    assert.deepEqual(manager.status(), { runs: [] });

    // Duplicate & explicit stop check
    await manager.think({
      run: 'run-stop',
      mode: 'sleep',
      system: 'Sleep prompt.',
      prompt: 'Consolidate.',
      config: makeWorkConfig(),
      memory_dir: memDir,
    });
    const dup = await manager.think({
      run: 'run-stop',
      mode: 'sleep',
      system: 'Sleep prompt.',
      prompt: 'Consolidate.',
      config: makeWorkConfig(),
      memory_dir: memDir,
    });
    assert.deepEqual(dup, { ok: false, code: 'duplicate' });
    const busy = await manager.think({
      run: 'run-2',
      mode: 'moment',
      system: 'Moment prompt.',
      prompt: 'Check.',
      config: makeWorkConfig(),
      memory_dir: memDir,
    });
    assert.deepEqual(busy, { ok: false, code: 'busy' });

    assert.equal(await manager.stop('run-stop'), true);
    await manager.closeAll();
    assert.equal(events[events.length - 1].data.status, 'stopped');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
