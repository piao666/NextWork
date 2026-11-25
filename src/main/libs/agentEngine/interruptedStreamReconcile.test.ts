/**
 * 悬空流式消息收口（interruptedStreamReconcile）单元测试。
 *
 * 场景原型：2026-11-25 会话 7d755520 —— 终稿流式输出 0.6 秒后应用被硬杀，
 * assistant 消息停在 isStreaming:true / isFinal:false，正文半截、模型名缺失。
 * 收口必须：置终态、按台账回填模型、绝不误伤本进程在飞轮与思考行。
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getAppPath: () => '/mock' },
}));

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import BetterSqlite3 from 'better-sqlite3';

import { LOCAL_ACCOUNT_OWNER_KEY } from '../../accountOwner';
import { CoworkStore, type CoworkMessageMetadata } from '../../coworkStore';
import {
  initRoutingLedger,
  resetRoutingLedgerForTest,
  type RoutingLedgerEntry,
} from './routingLedger';
import {
  reconcileInterruptedStreamingMessages,
  resetInterruptedStreamReconcileForTest,
  resolveInterruptedTurnModelFromLedger,
} from './interruptedStreamReconcile';

let db: BetterSqlite3.Database;
let store: CoworkStore;

function setupDb(): void {
  db = new BetterSqlite3(':memory:');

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
      owner_account_key TEXT NOT NULL DEFAULT '${LOCAL_ACCOUNT_OWNER_KEY}',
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
  `);

  db.exec(`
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
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS library_artifact_sessions (
      artifact_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      PRIMARY KEY (artifact_id, session_id)
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS cowork_config (
      owner_account_key TEXT NOT NULL DEFAULT 'local',
      key TEXT NOT NULL,
      value TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner_account_key, key)
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS im_session_mappings (
      im_conversation_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      cowork_session_id TEXT NOT NULL,
      agent_id TEXT NOT NULL DEFAULT 'main',
      openclaw_session_key TEXT,
      created_at INTEGER NOT NULL,
      last_active_at INTEGER NOT NULL,
      PRIMARY KEY (im_conversation_id, platform, agent_id)
    );
  `);

  // createSession / addVolume 的写入链会碰到 agents 表（coworkStore.test.ts
  // 的 setupDb 同款）。
  db.exec(`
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
      owner_account_key TEXT NOT NULL DEFAULT '${LOCAL_ACCOUNT_OWNER_KEY}',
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

  store = new CoworkStore(db);
}

const NOW = Date.now();
/** 悬空消息的“上一进程”时间戳。 */
const OLD_TS = NOW - 60_000;

function createSession(): string {
  return store.createSession('测试会话', '/tmp', '', 'local', [], 'main').id;
}

function addMessage(
  sessionId: string,
  type: 'user' | 'assistant',
  content: string,
  metadata: CoworkMessageMetadata,
  timestamp: number,
): string {
  return store.addMessage(sessionId, { type, content, metadata }, timestamp).id;
}

function readMessageMetadata(sessionId: string, messageId: string): CoworkMessageMetadata {
  const message = store
    .getRecentConversationMessages(sessionId, 200)
    .find((item) => item.id === messageId);
  if (!message) throw new Error(`message ${messageId} not found`);
  return message.metadata ?? {};
}

beforeEach(() => {
  setupDb();
  resetInterruptedStreamReconcileForTest();
});

afterEach(() => {
  resetRoutingLedgerForTest();
  resetInterruptedStreamReconcileForTest();
});

describe('reconcileInterruptedStreamingMessages', () => {
  test('悬空流式消息收口成终态并回填台账里的本轮模型', () => {
    const sessionId = createSession();
    addMessage(sessionId, 'user', '分别画登录流程图和退款流程图', {}, OLD_TS - 5_000);
    const danglingId = addMessage(
      sessionId,
      'assistant',
      '主路径是「输入账号密码 → 格式校验 → 提交请求 → 账密校验 → 生成',
      { isStreaming: true, isFinal: false },
      OLD_TS,
    );

    const count = reconcileInterruptedStreamingMessages(store, sessionId, {
      nowMs: NOW,
      resolveTurnModel: () => 'lobsterai-server/deepseek-v4.1-flash-1017',
    });

    expect(count).toBe(1);
    const metadata = readMessageMetadata(sessionId, danglingId);
    expect(metadata.isStreaming).toBe(false);
    expect(metadata.isFinal).toBe(true);
    expect(metadata.interruptedByRestart).toBe(true);
    expect(metadata.model).toBe('lobsterai-server/deepseek-v4.1-flash-1017');
  });

  test('台账查不到模型也照样收口，模型名保持空（诚实缺省）', () => {
    const sessionId = createSession();
    const danglingId = addMessage(
      sessionId,
      'assistant',
      '半截正文',
      { isStreaming: true, isFinal: false },
      OLD_TS,
    );

    const count = reconcileInterruptedStreamingMessages(store, sessionId, {
      nowMs: NOW,
      resolveTurnModel: () => null,
    });

    expect(count).toBe(1);
    const metadata = readMessageMetadata(sessionId, danglingId);
    expect(metadata.isFinal).toBe(true);
    expect(metadata.interruptedByRestart).toBe(true);
    expect(metadata.model).toBeUndefined();
  });

  test('本进程在飞轮的消息（timestamp >= nowMs）绝不碰', () => {
    const sessionId = createSession();
    const liveId = addMessage(
      sessionId,
      'assistant',
      '正在流式的正文',
      { isStreaming: true, isFinal: false },
      NOW + 1_000,
    );

    const count = reconcileInterruptedStreamingMessages(store, sessionId, {
      nowMs: NOW,
      resolveTurnModel: () => 'some-model',
    });

    expect(count).toBe(0);
    const metadata = readMessageMetadata(sessionId, liveId);
    expect(metadata.isStreaming).toBe(true);
    expect(metadata.isFinal).toBe(false);
    expect(metadata.interruptedByRestart).toBeUndefined();
  });

  test('思考行 / 过渡正文 / 已收口的消息都不在收口范围', () => {
    const sessionId = createSession();
    const thinkingId = addMessage(
      sessionId,
      'assistant',
      '一段思考',
      { isStreaming: true, isFinal: false, isThinking: true },
      OLD_TS,
    );
    const commentaryId = addMessage(
      sessionId,
      'assistant',
      '过渡正文',
      { isStreaming: true, isFinal: false, isCommentary: true },
      OLD_TS,
    );
    const finalId = addMessage(
      sessionId,
      'assistant',
      '正常终稿',
      { isStreaming: false, isFinal: true, model: 'm-1' },
      OLD_TS,
    );

    const count = reconcileInterruptedStreamingMessages(store, sessionId, {
      nowMs: NOW,
      resolveTurnModel: () => 'some-model',
    });

    expect(count).toBe(0);
    expect(readMessageMetadata(sessionId, thinkingId).isFinal).toBe(false);
    expect(readMessageMetadata(sessionId, commentaryId).isFinal).toBe(false);
    expect(readMessageMetadata(sessionId, finalId).model).toBe('m-1');
  });

  test('消息自带的 model 优先于台账回填（before 保真）', () => {
    const sessionId = createSession();
    const danglingId = addMessage(
      sessionId,
      'assistant',
      '半截正文',
      { isStreaming: true, isFinal: false, model: 'existing-model' },
      OLD_TS,
    );

    reconcileInterruptedStreamingMessages(store, sessionId, {
      nowMs: NOW,
      resolveTurnModel: () => 'ledger-model',
    });

    expect(readMessageMetadata(sessionId, danglingId).model).toBe('existing-model');
  });

  test('流式阶段残留的空串 model 不会穿过守卫活到终态', () => {
    const sessionId = createSession();
    const danglingId = addMessage(
      sessionId,
      'assistant',
      '半截正文',
      { isStreaming: true, isFinal: false, model: '' },
      OLD_TS,
    );

    reconcileInterruptedStreamingMessages(store, sessionId, {
      nowMs: NOW,
      resolveTurnModel: () => null,
    });

    expect(readMessageMetadata(sessionId, danglingId).model).toBeUndefined();
  });

  test('幂等：进程内 Set 挡第二次，重置后库层 isFinal 也挡', () => {
    const sessionId = createSession();
    addMessage(
      sessionId,
      'assistant',
      '半截正文',
      { isStreaming: true, isFinal: false },
      OLD_TS,
    );

    const first = reconcileInterruptedStreamingMessages(store, sessionId, { nowMs: NOW });
    const second = reconcileInterruptedStreamingMessages(store, sessionId, { nowMs: NOW });
    expect(first).toBe(1);
    expect(second).toBe(0);

    resetInterruptedStreamReconcileForTest();
    const third = reconcileInterruptedStreamingMessages(store, sessionId, { nowMs: NOW });
    expect(third).toBe(0);
  });

  test('不存在的会话安全返回 0 且不抛', () => {
    const count = reconcileInterruptedStreamingMessages(store, 'no-such-session', { nowMs: NOW });
    expect(count).toBe(0);
  });
});

describe('resolveInterruptedTurnModelFromLedger', () => {
  let ledgerDir: string;

  function writeLedger(entries: Array<Partial<RoutingLedgerEntry>>): void {
    // initRoutingLedger 内部是 path.join(userDataPath, 'routing-ledger')：
    // 台账切片必须写进这个子目录，读取方才找得到（本次调试踩过的坑）。
    const sliceDir = path.join(ledgerDir, 'routing-ledger');
    fs.mkdirSync(sliceDir, { recursive: true });
    const file = path.join(sliceDir, 'ledger-20261125.jsonl');
    const lines = entries.map((entry) => JSON.stringify({
      ts: '2026-11-25T06:00:00.000Z',
      sessionId: 'ledger-session',
      channel: 'engine',
      enginePhase: 'running',
      input: { recentUserMessages: [] },
      result: null,
      nullReason: null,
      model: 'classifier-model',
      tookMs: 1,
      tier: 'default',
      pinned: false,
      ...entry,
    })).join('\n');
    fs.writeFileSync(file, lines, 'utf8');
  }

  beforeEach(() => {
    ledgerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'interrupted-stream-reconcile-'));
    initRoutingLedger(ledgerDir);
  });

  afterEach(() => {
    fs.rmSync(ledgerDir, { recursive: true, force: true });
  });

  test('窗口内的最新一条返回 effectiveModel（不是分类器 model）', () => {
    const messageTs = Date.parse('2026-11-25T06:13:32.000Z');
    writeLedger([
      { ts: '2026-11-25T06:11:18.000Z', effectiveModel: 'lobsterai-server/deepseek-v4.1-flash-1017' },
    ]);
    expect(resolveInterruptedTurnModelFromLedger('ledger-session', messageTs))
      .toBe('lobsterai-server/deepseek-v4.1-flash-1017');
  });

  test('消息之后才开始的新轮被窗口排除，取更早的所属轮', () => {
    const messageTs = Date.parse('2026-11-25T06:13:32.000Z');
    // 台账按时间顺序追加（旧在前），读取方倒序扫。
    writeLedger([
      { ts: '2026-11-25T06:11:18.000Z', effectiveModel: 'owning-run-model' },
      { ts: '2026-11-25T06:30:00.000Z', effectiveModel: 'newer-run-model' },
    ]);
    expect(resolveInterruptedTurnModelFromLedger('ledger-session', messageTs))
      .toBe('owning-run-model');
  });

  test('最新可用行缺 effectiveModel 时返回 null，不拿更早轮冒充', () => {
    const messageTs = Date.parse('2026-11-25T06:13:32.000Z');
    writeLedger([
      { ts: '2026-11-25T06:00:00.000Z', effectiveModel: 'older-run-model' },
      { ts: '2026-11-25T06:11:18.000Z', effectiveModel: null },
    ]);
    expect(resolveInterruptedTurnModelFromLedger('ledger-session', messageTs)).toBeNull();
  });

  test('记账标记模型（delivery-mirror 等）不外显，返回 null', () => {
    const messageTs = Date.parse('2026-11-25T06:13:32.000Z');
    writeLedger([
      { ts: '2026-11-25T06:11:18.000Z', effectiveModel: 'delivery-mirror' },
    ]);
    expect(resolveInterruptedTurnModelFromLedger('ledger-session', messageTs)).toBeNull();
  });
});
