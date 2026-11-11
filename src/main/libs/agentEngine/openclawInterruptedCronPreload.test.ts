/**
 * [2026-11-11] 启动预读（openclawInterruptedCronPreload）单测 + 与 reconcile
 * 的双报安全集成：真 SQLite（引擎 state 库 + CoworkStore 两份），不 mock 读法。
 */
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    getPath: () => process.cwd(),
    getVersion: () => 'test-version',
  },
  BrowserWindow: {
    getAllWindows: () => [],
  },
  net: {
    isOnline: () => true,
  },
}));

import { CoworkErrorI18nKey } from '../../../common/coworkErrorClassify';
import { listDroppedRuns } from '../../../scheduledTask/droppedRunLedger';
import { CoworkStore } from '../../coworkStore';
import {
  InterruptedCronJobSnapshot,
  isInterruptedByRestartErrorKey,
  readInterruptedCronJobsFromEngineState,
} from './openclawInterruptedCronPreload';
import { OpenClawRuntimeAdapter } from './openclawRuntimeAdapter';

const JOB_ID = '3660a796-3783-4ca1-b6ad-75c0b1065bd8';
const OTHER_JOB_ID = '8ad028c5-e6e3-42c5-8d92-a20a54a614f4';
const SESSION_ID = 'a08c8d81-58fd-45d6-b258-46d2a6348b8a';
const WAKE_AT = 1794361558666;
const LAST_RUN_AT_MS = 1794361558644;

let engineStateDir: string;
let engineDb: Database.Database;

function writeEngineJob(
  jobId: string,
  state: Record<string, unknown>,
  enabled = 1,
): void {
  engineDb.prepare(
    `INSERT INTO cron_jobs (store_key, job_id, declaration_key, owner_agent_id, name,
      description, enabled, agent_id, payload_kind, job_json, state_json,
      runtime_updated_at_ms, schedule_identity, sort_order, updated_at)
     VALUES ('x', ?, 'dk', 'main', 'job', '', ?, 'main', 'agentTurn', '{}', ?, 0, 'si', 0, 0)`,
  ).run(jobId, enabled, JSON.stringify(state));
}

let coworkDb: Database.Database;
let store: CoworkStore;
let adapter: OpenClawRuntimeAdapter;

function setupCoworkStore(): void {
  coworkDb = new Database(':memory:');
  coworkDb.exec(`
    CREATE TABLE IF NOT EXISTS cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      claude_session_id TEXT,
      scheduled_task_id TEXT,
      attributed_task_id TEXT,
      status TEXT NOT NULL DEFAULT 'idle',
      pinned INTEGER NOT NULL DEFAULT 0,
      pin_order INTEGER,
      cwd TEXT NOT NULL,
      owner_account_key TEXT NOT NULL DEFAULT 'local',
      system_prompt TEXT NOT NULL DEFAULT '',
      model_override TEXT NOT NULL DEFAULT '',
      execution_mode TEXT NOT NULL DEFAULT 'local',
      active_skill_ids TEXT,
      agent_id TEXT DEFAULT 'main',
      parent_session_id TEXT,
      forked_from_message_id TEXT,
      forked_at INTEGER,
      fork_mode TEXT NOT NULL DEFAULT 'none',
      fork_workspace_path TEXT,
      fork_git_branch TEXT,
      fork_git_base_ref TEXT,
      goal_json TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cowork_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL,
      sequence INTEGER,
      FOREIGN KEY (session_id) REFERENCES cowork_sessions(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      usage_example TEXT,
      system_prompt TEXT NOT NULL DEFAULT '',
      identity TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      working_directory TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT '',
      skill_ids TEXT NOT NULL DEFAULT '[]',
      subagent_allow_agent_ids TEXT NOT NULL DEFAULT '[]',
      owner_account_key TEXT NOT NULL DEFAULT 'local',
      enabled INTEGER NOT NULL DEFAULT 1,
      pinned INTEGER NOT NULL DEFAULT 0,
      pin_order INTEGER,
      sort_order INTEGER,
      is_default INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'custom',
      preset_id TEXT NOT NULL DEFAULT '',
      dialog_main_title TEXT,
      dialog_sub_title TEXT,
      last_used_at INTEGER,
      quick_commands TEXT,
      market_update_time TEXT,
      market_content_update_time TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  coworkDb.prepare(
    `INSERT INTO cowork_sessions (id, title, status, cwd, scheduled_task_id, agent_id, created_at, updated_at)
     VALUES (?, ?, 'completed', '', ?, 'main', ?, ?)`,
  ).run(SESSION_ID, '[定时] 会议准备', JOB_ID, WAKE_AT, WAKE_AT);

  store = new CoworkStore(coworkDb);
  adapter = new OpenClawRuntimeAdapter(store as never, {});
  adapter.on('error', () => {});
  (adapter as unknown as { channelSessionSync: unknown }).channelSessionSync = {
    findCronSessionIdByJobId: (jobId: string) =>
      (jobId === JOB_ID || jobId === OTHER_JOB_ID ? SESSION_ID : null),
  };
}

beforeEach(() => {
  engineStateDir = `${__dirname.replace(/\\/g, '/')}/.tmp-engine-state-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const fs = require('node:fs') as typeof import('node:fs');
  fs.mkdirSync(`${engineStateDir}/state`, { recursive: true });
  engineDb = new Database(`${engineStateDir}/state/openclaw.sqlite`);
  engineDb.exec(`
    CREATE TABLE IF NOT EXISTS cron_jobs (
      store_key TEXT NOT NULL,
      job_id TEXT NOT NULL,
      declaration_key TEXT,
      owner_agent_id TEXT,
      name TEXT,
      description TEXT,
      enabled INTEGER,
      agent_id TEXT,
      payload_kind TEXT,
      job_json TEXT,
      state_json TEXT,
      runtime_updated_at_ms INTEGER,
      schedule_identity TEXT,
      sort_order INTEGER,
      updated_at INTEGER,
      PRIMARY KEY (store_key, job_id)
    );
  `);
  setupCoworkStore();
});

// 每个用例都在 __dirname 下建一个临时引擎 state 目录（真 SQLite 文件），
// 不清理就会在源码树里堆成一片 .tmp-engine-state-*。这里收尾连同库句柄一起
// 关掉再删目录，删不掉时只告警不失败（Windows 上偶发文件占用）。
afterEach(() => {
  try {
    engineDb?.close();
  } catch {
    // 已关闭或未创建，忽略
  }
  if (!engineStateDir) return;
  const fs = require('node:fs') as typeof import('node:fs');
  try {
    fs.rmSync(engineStateDir, { recursive: true, force: true });
  } catch (error) {
    console.warn(`[test] 清理临时引擎 state 目录失败：${engineStateDir}`, error);
  }
  engineStateDir = '';
});

test('readInterruptedCronJobsFromEngineState：撞 interrupted 且 error 的 job 被召回，lastRunAtMs 缺失置 null', () => {
  writeEngineJob(JOB_ID, {
    lastStatus: 'error',
    lastError: 'cron: job interrupted by gateway restart',
    lastRunAtMs: LAST_RUN_AT_MS,
  });
  writeEngineJob(OTHER_JOB_ID, {
    lastStatus: 'ok',
    lastError: null,
    lastRunAtMs: 1,
  });

  const snapshots = readInterruptedCronJobsFromEngineState(engineStateDir);
  expect(snapshots).toEqual([
    { jobId: JOB_ID, lastRunAtMs: LAST_RUN_AT_MS, reason: 'interrupted-by-restart' },
  ]);
});

test('readInterruptedCronJobsFromEngineState：库不存在返回空数组（引擎从未跑过）', () => {
  const emptyDir = `${engineStateDir}-nope`;
  expect(readInterruptedCronJobsFromEngineState(emptyDir)).toEqual([]);
});

test('readInterruptedCronJobsFromEngineState：非 error 状态、非 interrupted 错误、禁用 job 均不召回', () => {
  writeEngineJob('job-ok', {
    lastStatus: 'ok',
    lastError: 'cron: job interrupted by gateway restart',
    lastRunAtMs: 1,
  });
  writeEngineJob('job-other-error', {
    lastStatus: 'error',
    lastError: 'LLM request failed.',
    lastRunAtMs: 1,
  });
  writeEngineJob('job-disabled', {
    lastStatus: 'error',
    lastError: 'cron: job interrupted by gateway restart',
    lastRunAtMs: 1,
  }, 0);
  writeEngineJob('job-no-run', {
    lastStatus: 'error',
    lastError: 'cron: job interrupted by gateway restart',
  });

  const snapshots = readInterruptedCronJobsFromEngineState(engineStateDir);
  expect(snapshots).toEqual([
    { jobId: 'job-no-run', lastRunAtMs: null, reason: 'interrupted-by-restart' },
  ]);
});

/**
 * 2026-11-11 二次提速现场：20:15 那轮 run 起飞后退出应用，20:17 重进。
 * 退出那一刻引擎的 startup repair 还一次都没跑 —— 库里 `lastStatus` 仍是上一轮
 * 的 ok，只有 `runningAtMs`（这一轮起飞标记）残留。首版预读只认
 * `lastStatus=error`，整条落空，错误条照样等 52 秒后的 gateway ready。
 */
test('readInterruptedCronJobsFromEngineState：runningAtMs 残留且早于本进程启动 → 按起飞时刻召回', () => {
  const RUNNING_AT = 1794361558644;
  writeEngineJob(JOB_ID, {
    // 上一轮成功留下的收尾状态 —— 不是 error。
    lastStatus: 'ok',
    lastError: null,
    lastRunAtMs: RUNNING_AT - 3_600_000,
    runningAtMs: RUNNING_AT,
  });

  const snapshots = readInterruptedCronJobsFromEngineState(engineStateDir, {
    processStartedAtMs: RUNNING_AT + 120_000,
  });
  // 锚点必须是 runningAtMs（这一轮起飞时刻），不是 lastRunAtMs（上一轮收尾）。
  expect(snapshots).toEqual([
    { jobId: JOB_ID, lastRunAtMs: RUNNING_AT, reason: 'abandoned-running' },
  ]);
});

test('readInterruptedCronJobsFromEngineState：runningAtMs 晚于本进程启动 → 不是残留，不召回', () => {
  const RUNNING_AT = 1794361558644;
  writeEngineJob(JOB_ID, {
    lastStatus: 'ok',
    lastError: null,
    runningAtMs: RUNNING_AT,
  });

  // 本进程比这个 run 起得早（同一进程里引擎重启过） —— 由引擎自己的
  // startup repair 收口，客户端预读不抢答。
  expect(
    readInterruptedCronJobsFromEngineState(engineStateDir, {
      processStartedAtMs: RUNNING_AT - 60_000,
    }),
  ).toEqual([]);
});

test('readInterruptedCronJobsFromEngineState：两条判据同时命中时只召回一次（不双报）', () => {
  const RUNNING_AT = 1794361558644;
  writeEngineJob(JOB_ID, {
    lastStatus: 'error',
    lastError: 'cron: job interrupted by gateway restart',
    lastRunAtMs: RUNNING_AT,
    runningAtMs: RUNNING_AT,
  });

  const snapshots = readInterruptedCronJobsFromEngineState(engineStateDir, {
    processStartedAtMs: RUNNING_AT + 120_000,
  });
  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]).toMatchObject({ jobId: JOB_ID, lastRunAtMs: RUNNING_AT });
});

test('isInterruptedByRestartErrorKey 判据', () => {
  expect(isInterruptedByRestartErrorKey(CoworkErrorI18nKey.CronRunInterruptedByRestart)).toBe(true);
  expect(isInterruptedByRestartErrorKey(CoworkErrorI18nKey.CronRunNoResult)).toBe(false);
});

test('双报安全（核心）：预读先落条，正式对账后到被闸⑤ 拦下 —— 两路谁先谁后都只有一条', () => {
  // 模拟启动预读路径：唤醒条在库（run 起飞时已落），引擎 state 记录该轮
  // error + interrupted。预读 → reconcile → 落条。之后「正式链路」（15s 轮询
  // 触发的同一次对账）再跑一遍 → 必须被 hasErrorNotice 拦下。
  store.addMessage(SESSION_ID, {
    type: 'user',
    content: '请基于今日微博热搜话题，为今天的会议和重点事项做准备。',
    metadata: { pendingScheduledTaskRun: true },
  }, WAKE_AT);

  const snapshot: InterruptedCronJobSnapshot = {
    jobId: JOB_ID,
    lastRunAtMs: LAST_RUN_AT_MS,
    reason: 'interrupted-by-restart',
  };
  // 预读路径（启动早期）：
  adapter.reconcileUnsurfacedInterruptedCronRun(snapshot.jobId, snapshot.lastRunAtMs!);

  const countAfterPreload = coworkDb.prepare(
    'SELECT COUNT(*) AS c FROM cowork_messages WHERE session_id = ? AND type = ?',
  ).get(SESSION_ID, 'system') as { c: number };
  expect(countAfterPreload.c).toBe(1);
  const notice = store.getRecentSessionMessages(SESSION_ID, 1)[0];
  expect(notice.metadata?.errorKey).toBe(CoworkErrorI18nKey.CronRunNoResult);
  expect(listDroppedRuns(coworkDb, JOB_ID)).toHaveLength(1);

  // 正式链路（15s 轮询后再对账同一轮）：
  adapter.reconcileUnsurfacedInterruptedCronRun(JOB_ID, LAST_RUN_AT_MS);
  const countAfterFormal = coworkDb.prepare(
    'SELECT COUNT(*) AS c FROM cowork_messages WHERE session_id = ? AND type = ?',
  ).get(SESSION_ID, 'system') as { c: number };
  expect(countAfterFormal.c).toBe(1);
});
