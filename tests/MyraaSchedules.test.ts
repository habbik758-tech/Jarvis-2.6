import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CREATE_TOOL,
  DELETE_TOOL,
  FILE_PARTS,
  HOLD_SECS,
  LABELS,
  LIST_TOOL,
  MAX_FILE_BYTES,
  SCHEDULE_TOOLS,
  defaultScheduleProvider,
  dueWithin,
  filePath,
  oneShotTime,
  readSchedules,
} from '../src/myraa/MyraaSchedules';
import {
  MyraaAgentEngine,
  describeTool,
  type MyraaModelClient,
  type MyraaModelTransport,
  type MyraaTransportHooks,
} from '../src/myraa/MyraaAgentEngine';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'myraa-schedules-'));
}

function writeTasksFile(cwd: string, payload: unknown): string {
  const target = filePath(cwd);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf-8');
  return target;
}

test('MyraaSchedules constants and filePath match Stonic schedules.py', () => {
  assert.deepEqual(SCHEDULE_TOOLS, ['CronCreate', 'CronList', 'CronDelete']);
  assert.equal(CREATE_TOOL, 'CronCreate');
  assert.equal(LIST_TOOL, 'CronList');
  assert.equal(DELETE_TOOL, 'CronDelete');
  assert.equal(HOLD_SECS, 7200);
  assert.equal(MAX_FILE_BYTES, 1024 * 1024);
  assert.deepEqual(FILE_PARTS, ['.claude', 'scheduled_tasks.json']);
  assert.deepEqual(LABELS, {
    CronCreate: 'Setting a reminder',
    CronList: 'Checking your reminders',
    CronDelete: 'Removing a reminder',
  });

  assert.equal(filePath('/tmp/work'), path.join('/tmp/work', '.claude', 'scheduled_tasks.json'));
  assert.equal(filePath(''), path.join(os.homedir(), '.claude', 'scheduled_tasks.json'));
});

test('readSchedules handles missing, oversized, corrupt, and valid tasks safely', () => {
  const dir = makeTempDir();
  try {
    assert.deepEqual(readSchedules(dir), []);

    writeTasksFile(dir, '{not valid json');
    assert.deepEqual(readSchedules(dir), []);

    writeTasksFile(dir, {
      tasks: [
        null,
        { id: 123, cron: '0 9 1 1 *', prompt: 'bad id' },
        { id: 't1', cron: '30 14 28 2 *', prompt: 'Call mom', recurring: false, createdAt: 1_700_000_000_000 },
        { id: 't2', cron: '*/5 * * * *', prompt: 'Check build', recurring: true, createdAt: true },
      ],
    });

    assert.deepEqual(readSchedules(dir), [
      {
        id: 't1',
        cron: '30 14 28 2 *',
        prompt: 'Call mom',
        recurring: false,
        created_at: 1_700_000_000,
      },
      {
        id: 't2',
        cron: '*/5 * * * *',
        prompt: 'Check build',
        recurring: true,
        created_at: 0.0,
      },
    ]);

    const bigFile = filePath(dir);
    fs.writeFileSync(bigFile, 'x'.repeat(MAX_FILE_BYTES + 1), 'utf-8');
    assert.deepEqual(readSchedules(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('oneShotTime resolves fixed M H D Mo * crons with rollover, 120s tolerance, and invalid calendar checks', () => {
  // Non-fixed crons return null
  assert.equal(oneShotTime('*/5 * * * *', 1_700_000_000), null);
  assert.equal(oneShotTime('0 9 1 1 1', 1_700_000_000), null);
  assert.equal(oneShotTime('0 9 1-5 1 *', 1_700_000_000), null);
  assert.equal(oneShotTime('0 9 31 11 *', 1_700_000_000), null); // Nov 31 does not exist

  // Same-year match after createdAt
  const baseSameYear = new Date(2026, 5, 10, 10, 0, 0, 0).getTime() / 1000;
  const targetSameYear = oneShotTime('30 14 10 6 *', baseSameYear);
  assert.equal(targetSameYear, new Date(2026, 5, 10, 14, 30, 0, 0).getTime() / 1000);

  // 120s early-fire tolerance keeps moment in same year if up to 120s before createdAt
  const baseJustAfter = new Date(2026, 5, 10, 14, 31, 30, 0).getTime() / 1000;
  const targetTolerant = oneShotTime('30 14 10 6 *', baseJustAfter);
  assert.equal(targetTolerant, new Date(2026, 5, 10, 14, 30, 0, 0).getTime() / 1000);

  // More than 120s past rolls over to next year
  const basePast = new Date(2026, 5, 10, 14, 35, 0, 0).getTime() / 1000;
  const targetNextYear = oneShotTime('30 14 10 6 *', basePast);
  assert.equal(targetNextYear, new Date(2027, 5, 10, 14, 30, 0, 0).getTime() / 1000);

  // Feb 29 skips 2027 and resolves in leap year 2028 when created in 2027
  const base2027 = new Date(2027, 2, 1, 10, 0, 0, 0).getTime() / 1000;
  assert.equal(
    oneShotTime('0 9 29 2 *', base2027),
    new Date(2028, 1, 29, 9, 0, 0, 0).getTime() / 1000
  );
});

test('dueWithin detects imminent one-shot reminders and ignores recurring or distant jobs', () => {
  const dir = makeTempDir();
  try {
    const nowDate = new Date(2026, 11, 5, 10, 0, 0, 0);
    const nowSecs = nowDate.getTime() / 1000;
    const createdMs = nowDate.getTime() - 60_000;

    // Only recurring task -> false
    writeTasksFile(dir, {
      tasks: [
        { id: 'rec-1', cron: '10 10 5 12 *', prompt: 'Ping', recurring: true, createdAt: createdMs },
      ],
    });
    assert.equal(dueWithin(dir, HOLD_SECS, nowSecs), false);

    // One-shot task 3 hours ahead (> HOLD_SECS = 2h) -> false
    writeTasksFile(dir, {
      tasks: [
        { id: 'far-1', cron: '0 13 5 12 *', prompt: 'Later', recurring: false, createdAt: createdMs },
      ],
    });
    assert.equal(dueWithin(dir, HOLD_SECS, nowSecs), false);

    // One-shot task 30 minutes ahead -> true
    writeTasksFile(dir, {
      tasks: [
        { id: 'soon-1', cron: '30 10 5 12 *', prompt: 'Take medicine', recurring: false, createdAt: createdMs },
      ],
    });
    assert.equal(dueWithin(dir, HOLD_SECS, nowSecs), true);

    // One-shot task 30 seconds ago (within 60s grace) -> true; 90s ago -> false
    assert.equal(dueWithin(dir, HOLD_SECS, nowSecs + 30 * 60 + 30), true);
    assert.equal(dueWithin(dir, HOLD_SECS, nowSecs + 30 * 60 + 90), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MyraaAgentEngine defaults schedules to MyraaSchedules, enforces durable: true on CronCreate, and reports reminderSoon', async () => {
  const dir = makeTempDir();
  try {
    const soon = new Date(Date.now() + 15 * 60_000);
    writeTasksFile(dir, {
      tasks: [
        {
          id: 'rem-soon',
          cron: `${soon.getMinutes()} ${soon.getHours()} ${soon.getDate()} ${soon.getMonth() + 1} *`,
          prompt: 'Join standup',
          recurring: false,
          createdAt: Date.now() - 10_000,
        },
      ],
    });

    assert.equal(describeTool('CronCreate', {}, { scheduleLabels: defaultScheduleProvider.labels }), 'Setting a reminder');
    assert.equal(describeTool('CronList', {}, { scheduleLabels: defaultScheduleProvider.labels }), 'Checking your reminders');
    assert.equal(describeTool('CronDelete', {}, { scheduleLabels: defaultScheduleProvider.labels }), 'Removing a reminder');

    const hooksBox: { current?: MyraaTransportHooks } = {};
    const transport: MyraaModelTransport = {
      async connect(_cfg, hooks) {
        hooksBox.current = hooks;
        const client: MyraaModelClient = {
          async *receiveMessages() {},
          async query() {},
          async interrupt() {},
          async disconnect() {},
        };
        return client;
      },
    };

    const engine = new MyraaAgentEngine(
      {
        model: 'claude-haiku-5-5',
        systemPrompt: 'test',
        cwd: dir,
        builtinTools: ['Read', ...SCHEDULE_TOOLS],
        persist: true,
        voice: false,
        floor: false,
      },
      {
        listener: async () => {},
        transport,
      }
    );

    assert.equal(engine.reminderSoon, true);

    await engine.start();
    assert.ok(hooksBox.current);
    const verdict = await hooksBox.current.preToolUse(
      'CronCreate',
      { cron: '30 14 28 2 *', prompt: 'Drink water' },
      'call-cron-1'
    );
    assert.deepEqual(verdict, {
      allowed: true,
      updatedInput: { cron: '30 14 28 2 *', prompt: 'Drink water', durable: true },
    });

    await engine.stop();
    assert.equal(engine.reminderSoon, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
