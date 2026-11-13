/**
 * [2026-11-11] 闸⑤ 集成回归：reconcileUnsurfacedInterruptedCronRun 的
 * 「唤醒条之后已有错误 system 条 → 跳过」守卫，必须用**真实 CoworkStore** 验证。
 *
 * 为什么单独立文件（openclawRuntimeAdapter.test.ts 里已有 10 条 reconcile 用例）：
 * 那批用例的 harness 把 store.getSessionMessagesFrom **mock 掉了**
 * （`store.getSessionMessagesFrom = () => messagesAfterWake`）—— 判据读法本身
 * 从来没被测过，这正是 1111 现场漏网的原因：真实现走
 * getAllConversationMessages（`type IN ('user','assistant')`）把错误 system 条
 * 滤掉，闸⑤恒放行，同一次「退出应用打断 cron run」在会话里报了两遍
 * （[定时] 会议准备，job 3660a796：09:54:46 CronRunInterruptedByRestart +
 * 09:54:59 CronRunNoResult）。修复改的是 store 的读法（SQL 含 system 行），
 * 所以回归必须落在真 store + 真 SQLite 上，一条 mock 都不能有。
 *
 * 数据全部取自诊断包实测值（messages.jsonl / main-2026-11-11.log），
 * 时间戳一字不改 —— 这是一条「现场重放」而不是「构造场景」。
 */
import Database from 'better-sqlite3';
import { beforeEach, expect, test, vi } from 'vitest';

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
import { OpenClawRuntimeAdapter } from './openclawRuntimeAdapter';

// ---------------------------------------------------------------------------
// 诊断包实测常量（定时 会议准备-报两遍错-20261111-095703.zip）
// ---------------------------------------------------------------------------
const JOB_ID = '3660a796-3783-4ca1-b6ad-75c0b1065bd8';
const SESSION_ID = 'a08c8d81-58fd-45d6-b258-46d2a6348b8a';
/** run 起飞时刻（日志 lastRunAtMs，09:45:58.644）。 */
const LAST_RUN_AT_MS = 1794361558644;
/** 唤醒条落库时刻（messages.jsonl seq 38，09:45:58.666）。 */
const WAKE_AT = 1794361558666;
/** 首条错误 system 条落库时刻（seq 39，09:54:46.300，surfaceCronRunFailureMessage 出口）。 */
const FIRST_ERROR_AT = 1794362086300;
/** 旧轮的 preflight system 条（seq 26，11-09 22:34，远在窗口之外）。 */
const STALE_SYSTEM_AT = 1794186855330;

const WAKE_MESSAGE = {
  type: 'user' as const,
  content: '请基于今日微博热搜话题，为今天的会议和重点事项做准备。列出每个会议的目标、需要提前准备的资料。',
  metadata: { pendingScheduledTaskRun: true },
};
// 2026-11-11 起 InterruptedByRestart 与 CronRunNoResult 文案统一（同句）。
const INTERRUPTED_BY_RESTART_COPY = '本次定时任务运行失败：这一轮没有跑完，也没有任何结果。常见原因是运行过程中应用退出或被重启。';
const FIRST_ERROR_MESSAGE = {
  type: 'system' as const,
  content: INTERRUPTED_BY_RESTART_COPY,
  metadata: {
    error: INTERRUPTED_BY_RESTART_COPY,
    errorKey: CoworkErrorI18nKey.CronRunInterruptedByRestart,
    cronJobId: JOB_ID,
  },
};

// ---------------------------------------------------------------------------
// 真实链路 harness：真 SQLite + 真 CoworkStore + 真 adapter，
// 只有 jobId→sessionId 的归属查找（channelSessionSync，① 层）是假的。
// ---------------------------------------------------------------------------
let db: Database.Database;
let store: CoworkStore;
let adapter: OpenClawRuntimeAdapter;
let statusEvents: Array<{ sessionId: string; status: string }>;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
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
  db.prepare(
    `INSERT INTO cowork_sessions (id, title, status, cwd, created_at, updated_at)
     VALUES (?, ?, 'completed', '', ?, ?)`,
  ).run(SESSION_ID, '[定时] 会议准备', WAKE_AT, WAKE_AT);

  store = new CoworkStore(db);
  adapter = new OpenClawRuntimeAdapter(store as never, {});
  adapter.on('error', () => {});
  statusEvents = [];
  adapter.on('sessionStatus', (sessionId: string, status: string) => {
    statusEvents.push({ sessionId, status });
  });
  (adapter as unknown as { channelSessionSync: unknown }).channelSessionSync = {
    findCronSessionIdByJobId: (jobId: string) => (jobId === JOB_ID ? SESSION_ID : null),
  };
});

function countSystemMessages(): number {
  return (
    db.prepare('SELECT COUNT(*) AS c FROM cowork_messages WHERE session_id = ? AND type = ?')
      .get(SESSION_ID, 'system') as { c: number }
  ).c;
}

// ---------------------------------------------------------------------------

test('1111 现场重放：首条出口已落错误 system 条后，reconcile 闸⑤ 能看见并拦下，不再补第二条', () => {
  // 现场时序：09:45:58.666 唤醒条 → 09:54:46.300 surfaceCronRunFailureMessage
  // 落 CronRunInterruptedByRestart（ws 在场、事件正常送达）→ 09:54:46.31 会话置
  // error → 13 秒后 CronJobService 轮询触发 reconcile。
  store.addMessage(SESSION_ID, WAKE_MESSAGE, WAKE_AT);
  store.addMessage(SESSION_ID, FIRST_ERROR_MESSAGE, FIRST_ERROR_AT);
  store.updateSession(SESSION_ID, { status: 'error' });

  (adapter as unknown as { reconcileUnsurfacedInterruptedCronRun: (j: string, t: number) => void })
    .reconcileUnsurfacedInterruptedCronRun(JOB_ID, LAST_RUN_AT_MS);

  // 拦截三断言：不落兜底条、不改会话状态、不写台账。
  expect(countSystemMessages()).toBe(1);
  expect(statusEvents).toEqual([]);
  expect(listDroppedRuns(db, JOB_ID)).toEqual([]);
  const session = store.getSession(SESSION_ID);
  expect(session?.status).toBe('error');
});

test('对照（真失败形态）：播报确实丢了时 reconcile 仍正常补条——证明上面拦的是闸⑤而不是路径没走到', () => {
  // 1109 原始现场：事件先于 ws 握手发出、必丢 —— 会话里只有唤醒条，一个字的报错
  // 都没有。reconcile 必须照常落 CronRunNoResult + 置 error + 写台账。
  store.addMessage(SESSION_ID, WAKE_MESSAGE, WAKE_AT);

  (adapter as unknown as { reconcileUnsurfacedInterruptedCronRun: (j: string, t: number) => void })
    .reconcileUnsurfacedInterruptedCronRun(JOB_ID, LAST_RUN_AT_MS);

  expect(countSystemMessages()).toBe(1);
  expect(statusEvents).toEqual([{ sessionId: SESSION_ID, status: 'error' }]);

  const notice = store.getRecentSessionMessages(SESSION_ID, 1)[0];
  expect(notice.type).toBe('system');
  expect(notice.metadata?.errorKey).toBe(CoworkErrorI18nKey.CronRunNoResult);
  expect(notice.metadata?.cronJobId).toBe(JOB_ID);

  const ledger = listDroppedRuns(db, JOB_ID);
  expect(ledger).toHaveLength(1);
  expect(ledger[0]).toMatchObject({
    jobId: JOB_ID,
    runId: null,
    sessionId: SESSION_ID,
    startedAtMs: LAST_RUN_AT_MS,
    errorKey: CoworkErrorI18nKey.CronRunNoResult,
  });
});

test('时间下界不放宽：窗口之外的旧轮 system 错误条（seq 26 形态）不构成拦护理由', () => {
  // 时间下界下沉到 SQL 后顺带钉住语义：只有「这一轮唤醒之后」的错误条才说明播报
  // 没丢；隔了两天的旧轮 preflight 条（诊断包 seq 26）在窗口外，看见了也不能拦。
  store.addMessage(SESSION_ID, {
    type: 'system',
    content: '本轮定时任务未执行：模型服务暂时无响应，将在下一次调度时重试。',
    metadata: { errorKey: 'coworkErrorCronModelPreflightSkipped' },
  }, STALE_SYSTEM_AT);
  store.addMessage(SESSION_ID, WAKE_MESSAGE, WAKE_AT);

  (adapter as unknown as { reconcileUnsurfacedInterruptedCronRun: (j: string, t: number) => void })
    .reconcileUnsurfacedInterruptedCronRun(JOB_ID, LAST_RUN_AT_MS);

  expect(countSystemMessages()).toBe(2);
  expect(statusEvents).toEqual([{ sessionId: SESSION_ID, status: 'error' }]);
  expect(listDroppedRuns(db, JOB_ID)).toHaveLength(1);
});

test('1111 娱乐推荐现场重放（半截产出被杀）：执行中被退出必须报错，落 CronRunInterruptedByRestart 而非 CronRunNoResult', () => {
  // [2026-11-11 用户拍板「执行中被退出就要报」] 本地现场（job 955dccb3，会话
  // 64d252ae）：10:48:59 run 起飞、模型流式吐了字（半截产出）、10:49:07 退出
  // 硬杀。中断事件早于 ws 握手 6 秒必丢（首条出口收不到），reconcile 闸⑤ 后半
  // 检出 assistant 有字 —— 原先静默跳过（用户看到 turn 头「已完成 · 4s」、无
  // 任何报错）。现在必须落中断条；但 CronRunNoResult 那句「也没有任何结果」在
  // 正文已在眼前的场景是谎话，故用 CronRunInterruptedByRestart。
  store.addMessage(SESSION_ID, WAKE_MESSAGE, WAKE_AT);
  store.addMessage(SESSION_ID, {
    type: 'assistant',
    content: '✨ 今日娱乐推荐已完成 ✨ 🎯 2 条热点已送达（半截流式产出，终态从未发生）',
    metadata: { isStreaming: false, isFinal: false },
  }, WAKE_AT + 5_000);

  (adapter as unknown as { reconcileUnsurfacedInterruptedCronRun: (j: string, t: number) => void })
    .reconcileUnsurfacedInterruptedCronRun(JOB_ID, LAST_RUN_AT_MS);

  // 必须报错：会话置 error + 广播 + 落中断 system 条。
  expect(statusEvents).toEqual([{ sessionId: SESSION_ID, status: 'error' }]);
  expect(store.getSession(SESSION_ID)?.status).toBe('error');
  const notice = store.getRecentSessionMessages(SESSION_ID, 1)[0];
  expect(notice.type).toBe('system');
  expect(notice.metadata?.errorKey).toBe(CoworkErrorI18nKey.CronRunInterruptedByRestart);
  expect(notice.metadata?.cronJobId).toBe(JOB_ID);
  expect(notice.content).toBe(INTERRUPTED_BY_RESTART_COPY);
  // 不写 kv 台账：引擎 startup repair 已有 interrupted receipt，合成会双记。
  expect(listDroppedRuns(db, JOB_ID)).toEqual([]);

  // 幂等：同轮再 reconcile，闸⑤前半 hasErrorNotice 看见这条 system（system 行
  // 可见性同日修复）拦下，不重落。
  (adapter as unknown as { reconcileUnsurfacedInterruptedCronRun: (j: string, t: number) => void })
    .reconcileUnsurfacedInterruptedCronRun(JOB_ID, LAST_RUN_AT_MS);
  expect(countSystemMessages()).toBe(1);
  expect(statusEvents).toHaveLength(1);
});
