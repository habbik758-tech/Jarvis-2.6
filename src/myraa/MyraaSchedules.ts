/**
 * MyraaSchedules — Mapped from Stonic `schedules.py`
 *
 * Read-only adapter and schedule-timing utilities for the agent harness's
 * native cron/reminder tools (`CronCreate`, `CronList`, `CronDelete`):
 *   - Reads `.claude/scheduled_tasks.json` inside `cwd` (bounded by `MAX_FILE_BYTES`),
 *     leaving task creation, execution, and deletion strictly to the harness.
 *   - Computes next fire epoch (`oneShotTime`) for fixed one-shot crons (`M H D Mo *`)
 *     with leap-day / invalid-calendar protection and 120s early-fire tolerance.
 *   - Exposes `dueWithin` (`HOLD_SECS = 2 hours`) so voice sessions do not auto-idle
 *     while a one-shot reminder is imminent, and `defaultScheduleProvider` for
 *     `MyraaAgentEngine` (tool labels + `durable: true` enforcement).
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const CREATE_TOOL = 'CronCreate';
export const LIST_TOOL = 'CronList';
export const DELETE_TOOL = 'CronDelete';
export const SCHEDULE_TOOLS = [CREATE_TOOL, LIST_TOOL, DELETE_TOOL] as const;

export const LABELS: Record<string, string> = {
  [CREATE_TOOL]: 'Setting a reminder',
  [LIST_TOOL]: 'Checking your reminders',
  [DELETE_TOOL]: 'Removing a reminder',
};

export const FILE_PARTS = ['.claude', 'scheduled_tasks.json'] as const;
export const MAX_FILE_BYTES = 1024 * 1024;
export const HOLD_SECS = 2 * 60 * 60;

export interface ScheduledTaskRecord {
  id: string;
  cron: string;
  prompt: string;
  recurring: boolean;
  created_at: number;
}

export function filePath(cwd: string): string {
  return path.join(cwd || os.homedir(), ...FILE_PARTS);
}

export function readSchedules(cwd: string): ScheduledTaskRecord[] {
  const targetPath = filePath(cwd);
  let data: unknown;
  try {
    const stats = fs.statSync(targetPath);
    if (stats.size > MAX_FILE_BYTES) {
      return [];
    }
    const raw = fs.readFileSync(targetPath, 'utf-8');
    data = JSON.parse(raw);
  } catch {
    return [];
  }

  const tasks =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>).tasks
      : null;

  const out: ScheduledTaskRecord[] = [];
  for (const item of Array.isArray(tasks) ? tasks : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const jobId = rec.id;
    const cron = rec.cron;
    const prompt = rec.prompt;
    if (typeof jobId !== 'string' || typeof cron !== 'string' || typeof prompt !== 'string') {
      continue;
    }
    const created = rec.createdAt;
    const createdAtSecs =
      typeof created === 'number' && Number.isFinite(created) ? created / 1000 : 0.0;

    out.push({
      id: jobId,
      cron,
      prompt,
      recurring: rec.recurring === true,
      created_at: createdAtSecs,
    });
  }
  return out;
}

export const read = readSchedules;

export function oneShotTime(cron: string, createdAt: number, nowMs?: number): number | null {
  const parts = String(cron || '').trim().split(/\s+/);
  if (
    parts.length !== 5 ||
    parts[4] !== '*' ||
    !parts.slice(0, 4).every((part) => /^\d+$/.test(part))
  ) {
    return null;
  }

  const minute = Number(parts[0]);
  const hour = Number(parts[1]);
  const day = Number(parts[2]);
  const month = Number(parts[3]);

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }

  const base =
    createdAt > 0
      ? new Date(createdAt * 1000)
      : new Date(nowMs ?? Date.now());
  const baseYear = base.getFullYear();
  const baseSecs = base.getTime() / 1000;

  for (const year of [baseYear, baseYear + 1]) {
    const moment = new Date(year, month - 1, day, hour, minute, 0, 0);
    if (
      moment.getFullYear() !== year ||
      moment.getMonth() !== month - 1 ||
      moment.getDate() !== day ||
      moment.getHours() !== hour ||
      moment.getMinutes() !== minute
    ) {
      continue;
    }
    const momentSecs = moment.getTime() / 1000;
    if (momentSecs >= baseSecs - 120) {
      return momentSecs;
    }
  }

  return null;
}

export function dueWithin(cwd: string, secs: number, now?: number): boolean {
  const nowSecs = now === undefined ? Date.now() / 1000 : now;
  for (const job of readSchedules(cwd)) {
    if (job.recurring) {
      continue;
    }
    const at = oneShotTime(job.cron, job.created_at, nowSecs * 1000);
    if (at !== null && nowSecs - 60 <= at && at <= nowSecs + secs) {
      return true;
    }
  }
  return false;
}

export const defaultScheduleProvider = {
  createToolName: CREATE_TOOL,
  holdSecs: HOLD_SECS,
  labels: LABELS,
  dueWithin: (cwd: string, holdSecs: number): boolean => dueWithin(cwd, holdSecs),
};
