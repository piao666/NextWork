/**
 * One-time migration: move scheduled tasks from legacy SQLite tables
 * (used in the non-openclaw release) into the OpenClaw gateway via CronJobService.
 *
 * Safe to call multiple times - a kv flag prevents re-running.
 */

import type Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

import {
  DefaultAgentId,
  DeliveryMode,
  GatewayStatus,
  MigrationKey,
  PayloadKind,
  ScheduleKind,
  SessionTarget,
  WakeMode,
} from './constants';
import type { CronJobService } from './cronJobService';
import type { Schedule, ScheduledTaskDelivery, ScheduledTaskInput } from './types';

interface LegacySchedule {
  type: 'at' | 'interval' | 'cron';
  datetime?: string;
  intervalMs?: number;
  expression?: string;
}

interface LegacyTaskRow {
  id: string;
  name: string;
  description: string;
  enabled: number;
  schedule_json: string;
  prompt: string;
  notify_platforms_json: string;
}

function formatLocalTimezoneOffset(): string {
  const offsetMinutes = -new Date().getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absMinutes = Math.abs(offsetMinutes);
  const hours = Math.floor(absMinutes / 60).toString().padStart(2, '0');
  const minutes = (absMinutes % 60).toString().padStart(2, '0');
  return `${sign}${hours}:${minutes}`;
}

function ensureTimezoneOffset(datetime: string): string {
  if (/(?:Z|[+-]\d{2}:\d{2})\s*$/.test(datetime)) return datetime;
  return `${datetime}${formatLocalTimezoneOffset()}`;
}

function convertSchedule(legacy: LegacySchedule): Schedule | null {
  if (legacy.type === 'at') {
    if (!legacy.datetime) return null;
    const withTz = ensureTimezoneOffset(legacy.datetime);
    if (new Date(withTz).getTime() <= Date.now()) return null;
    return { kind: ScheduleKind.At, at: withTz };
  }
  if (legacy.type === 'interval') {
    const ms = legacy.intervalMs;
    if (!ms || ms <= 0) return null;
    return { kind: ScheduleKind.Every, everyMs: ms };
  }
  if (legacy.type === 'cron') {
    if (!legacy.expression) return null;
    return { kind: ScheduleKind.Cron, expr: legacy.expression };
  }
  return null;
}

function convertDelivery(platformsJson: string): ScheduledTaskDelivery {
  let platforms: string[] = [];
  try {
    platforms = JSON.parse(platformsJson);
  } catch {
    // ignore malformed legacy data
  }
  if (!Array.isArray(platforms) || platforms.length === 0) {
    return { mode: DeliveryMode.None };
  }
  return { mode: DeliveryMode.Announce, channel: platforms[0] };
}

function rowToInput(row: LegacyTaskRow): ScheduledTaskInput | null {
  let legacySchedule: LegacySchedule;
  try {
    legacySchedule = JSON.parse(row.schedule_json);
  } catch {
    console.warn(`[MigrateScheduledTasks] Skipping task "${row.name}" - invalid schedule_json`);
    return null;
  }

  const schedule = convertSchedule(legacySchedule);
  if (!schedule) {
    console.warn(
      `[MigrateScheduledTasks] Skipping task "${row.name}" - cannot convert schedule`,
      legacySchedule,
    );
    return null;
  }

  return {
    name: row.name,
    description: row.description ?? '',
    enabled: row.enabled === 1,
    schedule,
    sessionTarget: SessionTarget.Isolated,
    wakeMode: WakeMode.NextHeartbeat,
    payload: { kind: PayloadKind.AgentTurn, message: row.prompt },
    delivery: convertDelivery(row.notify_platforms_json ?? '[]'),
    agentId: DefaultAgentId,
  };
}

interface MigrationDeps {
  db: Database.Database;
  getKv: (key: string) => unknown;
  setKv: (key: string, value: string) => void;
  cronJobService: CronJobService;
}

export async function migrateScheduledTasksToOpenclaw(
  deps: MigrationDeps,
): Promise<Map<string, string>> {
  const { db, getKv, setKv, cronJobService } = deps;

  if (getKv(MigrationKey.TasksToOpenclaw) === 'true') return;

  try {
    const tableExists = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='scheduled_tasks'")
      .get() as { name: string } | undefined;
    if (!tableExists) {
      setKv(MigrationKey.TasksToOpenclaw, 'true');
      return new Map();
    }
  } catch (err) {
    console.warn('[MigrateScheduledTasks] Could not check legacy table existence, skipping:', err);
    return new Map();
  }

  let rows: LegacyTaskRow[] = [];
  try {
    rows = db
      .prepare(
        'SELECT id, name, description, enabled, schedule_json, prompt, notify_platforms_json FROM scheduled_tasks',
      )
      .all() as LegacyTaskRow[];
    if (!rows.length) {
      setKv(MigrationKey.TasksToOpenclaw, 'true');
      return new Map();
    }
  } catch (err) {
    console.warn('[MigrateScheduledTasks] Failed to read legacy tasks, skipping migration:', err);
    return new Map();
  }

  console.log(`[MigrateScheduledTasks] Migrating ${rows.length} task(s) to OpenClaw gateway...`);

  // [S3/P-16] 逐任务成功账本：每条 legacy task 用 declarationKey 声明式去重 +
  // kv 记录 newJobId——重放只重试失败项，全成功才置全量闸门。
  let succeeded = 0;
  let skipped = 0;
  let gatewayErrors = 0;
  const taskIdMap = new Map<string, string>();
  for (const row of rows) {
    // 已成功迁移过：跳过（declarationKey 去重已在引擎侧兜底，这里 kv 记账
    // 让重放路径明确知道哪些可以放心跳过）
    const existingMapping = getKv(`scheduled_task:migrated:${row.id}`);
    if (typeof existingMapping === 'string' && existingMapping) {
      taskIdMap.set(row.id, existingMapping);
      skipped++;
      continue;
    }

    const input = rowToInput(row);
    if (!input) {
      skipped++;
      continue;
    }

    // [S3/P-16] declarationKey：legacy id 派生——引擎按 key 匹配不新建
    const declarationKey = `migrated-legacy-${row.id}`;
    try {
      const task = await cronJobService.addJob({ ...input, declarationKey });
      console.log(`[MigrateScheduledTasks] Migrated task: "${row.name}" -> ${task.id}`);
      taskIdMap.set(row.id, task.id);
      setKv(`scheduled_task:migrated:${row.id}`, task.id);
      succeeded++;
    } catch (err) {
      console.error(`[MigrateScheduledTasks] Failed to migrate task "${row.name}":`, err);
      gatewayErrors++;
    }
  }

  console.log(
    `[MigrateScheduledTasks] Done. succeeded=${succeeded}, skipped=${skipped}, gatewayErrors=${gatewayErrors}`,
  );

  if (gatewayErrors === 0) {
    setKv(MigrationKey.TasksToOpenclaw, 'true');
  }
  // 返回 oldId → newJobId 映射，供运行历史迁移使用
  return taskIdMap;
}

const RUN_HISTORY_MIGRATION_KEY = MigrationKey.RunsToOpenclaw;

interface LegacyRunRow {
  id: string;
  task_id: string;
  session_id: string | null;
  status: string;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  error: string | null;
}

function toGatewayStatus(status: string): GatewayStatus {
  if (status === 'success') return GatewayStatus.Ok;
  if (status === 'error') return GatewayStatus.Error;
  return GatewayStatus.Skipped;
}

interface RunHistoryMigrationDeps {
  db: Database.Database;
  getKv: (key: string) => unknown;
  setKv: (key: string, value: string) => void;
  openclawStateDir: string;
  /** [S3/P-03] oldId → newJobId 映射（任务迁移产出）——直写 task_runs 用新 jobId。 */
  taskIdMap?: Map<string, string>;
}

export async function migrateScheduledTaskRunsToOpenclaw(
  deps: RunHistoryMigrationDeps,
): Promise<void> {
  const { db, getKv, setKv, openclawStateDir } = deps;

  if (getKv(RUN_HISTORY_MIGRATION_KEY) === 'true') return;

  try {
    const tableExists = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='scheduled_task_runs'")
      .get() as { name: string } | undefined;
    if (!tableExists) {
      setKv(RUN_HISTORY_MIGRATION_KEY, 'true');
      return;
    }
  } catch (err) {
    console.warn('[MigrateRunHistory] Could not check legacy tables, skipping:', err);
    return;
  }

  let runs: LegacyRunRow[] = [];
  try {
    runs = db
      .prepare(
        'SELECT id, task_id, session_id, status, started_at, finished_at, duration_ms, error FROM scheduled_task_runs ORDER BY started_at ASC',
      )
      .all() as LegacyRunRow[];
    if (!runs.length) {
      setKv(RUN_HISTORY_MIGRATION_KEY, 'true');
      return;
    }
  } catch (err) {
    console.warn('[MigrateRunHistory] Failed to read legacy runs:', err);
    return;
  }

  const taskIdToName = new Map<string, string>();
  try {
    const taskRows = db.prepare('SELECT id, name FROM scheduled_tasks').all() as Array<{
      id: string;
      name: string;
    }>;
    for (const row of taskRows) {
      if (row.id && row.name) taskIdToName.set(row.id, row.name);
    }
  } catch {
    // Non-fatal: names are optional in migrated run history.
  }

  console.log(`[MigrateRunHistory] Migrating ${runs.length} run(s) to OpenClaw cron/runs/...`);

  const runsDir = path.join(openclawStateDir, 'cron', 'runs');
  try {
    fs.mkdirSync(runsDir, { recursive: true });
  } catch (err) {
    console.warn('[MigrateRunHistory] Failed to create runs directory:', err);
    return;
  }

  let succeeded = 0;
  let skipped = 0;
  const runsByTaskId = new Map<string, LegacyRunRow[]>();
  for (const run of runs) {
    const arr = runsByTaskId.get(run.task_id) ?? [];
    arr.push(run);
    runsByTaskId.set(run.task_id, arr);
  }

  for (const [taskId, taskRuns] of runsByTaskId.entries()) {
    const jsonlPath = path.join(runsDir, `${taskId}.jsonl`);
    const existingTs = new Set<number>();

    try {
      const existing = fs.readFileSync(jsonlPath, 'utf-8');
      for (const line of existing.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const entry = JSON.parse(trimmed) as { ts?: number };
          if (typeof entry.ts === 'number') existingTs.add(entry.ts);
        } catch {
          // ignore malformed historical lines
        }
      }
    } catch {
      // file does not exist yet
    }

    const lines: string[] = [];
    for (const run of taskRuns) {
      const startedMs = new Date(run.started_at).getTime();
      const finishedMs = run.finished_at ? new Date(run.finished_at).getTime() : startedMs;

      if (existingTs.has(finishedMs)) {
        skipped++;
        continue;
      }

      const entry: Record<string, unknown> = {
        ts: finishedMs,
        jobId: taskId,
        action: 'finished',
        status: toGatewayStatus(run.status),
        runAtMs: startedMs,
      };
      if (typeof run.duration_ms === 'number') entry.durationMs = run.duration_ms;
      if (run.error) entry.error = run.error;
      if (run.session_id) entry.sessionId = run.session_id;
      const jobName = taskIdToName.get(taskId);
      if (jobName) entry.summary = jobName;

      lines.push(JSON.stringify(entry));
      succeeded++;
    }

    if (lines.length > 0) {
      try {
        fs.appendFileSync(jsonlPath, `${lines.join('\n')}\n`, 'utf-8');
      } catch (err) {
        console.error(`[MigrateRunHistory] Failed to write runs for task ${taskId}:`, err);
      }
    }
  }

  console.log(`[MigrateRunHistory] Done. succeeded=${succeeded}, skipped=${skipped}`);
  setKv(RUN_HISTORY_MIGRATION_KEY, 'true');
}
