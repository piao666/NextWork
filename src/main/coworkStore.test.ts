/**
 * Unit tests for CoworkStore – resilient metadata parsing.
 *
 * Verifies that corrupt JSON in the metadata column of cowork_messages does NOT
 * prevent a session from loading.  Valid/null metadata must still work correctly.
 *
 * Mocks the `electron` module so CoworkStore can be imported outside Electron.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mock electron so the import of coworkStore.ts succeeds in Node
// ---------------------------------------------------------------------------
vi.mock('electron', () => ({
  app: { getAppPath: () => '/mock' },
}));

// ---------------------------------------------------------------------------
// Now import the class under test
// ---------------------------------------------------------------------------
import BetterSqlite3 from 'better-sqlite3';

import { CoworkErrorI18nKey } from '../common/coworkErrorClassify';
import { CoworkSystemMessageKind } from '../common/coworkSystemMessages';
import { AgentAvatarSvg, DefaultAgentAvatarIcon, encodeAgentAvatarIcon } from '../shared/agent/avatar';
import { CoworkForkMode } from '../shared/cowork/constants';
import {
  DEFAULT_SKILL_WORKSHOP_SCAN_INTERVAL_DAYS,
  SKILL_WORKSHOP_SCAN_INTERVAL_DAY_OPTIONS,
  SKILL_WORKSHOP_SCAN_INTERVAL_MINUTE_OPTIONS,
} from '../shared/skills/workshop';
import { LOCAL_ACCOUNT_OWNER_KEY } from './accountOwner';
import { CoworkStore } from './coworkStore';
import { ContinuityCapsuleSource } from './libs/agentEngine/coworkContinuityCapsule';
import type { SessionProjectionChanges } from './libs/sessionProjectionNotifications';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let db: BetterSqlite3.Database;
let store: CoworkStore;

/** Initialise a fresh in-memory database with the minimum schema. */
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

  db.exec(`
    CREATE TABLE IF NOT EXISTS user_memories (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.75,
      is_explicit INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'created',
      owner_account_key TEXT NOT NULL DEFAULT 'local',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_used_at INTEGER
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS user_memory_sources (
      id TEXT PRIMARY KEY,
      memory_id TEXT NOT NULL,
      session_id TEXT,
      message_id TEXT,
      role TEXT NOT NULL DEFAULT 'system',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS cowork_user_memories (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      fingerprint TEXT NOT NULL DEFAULT '',
      confidence REAL NOT NULL DEFAULT 0.5,
      is_explicit INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL
    );
  `);

  // CoworkStore only needs (db)
  store = new CoworkStore(db);
}

/** Insert a session row directly. */
function insertSession(
  id: string,
  agentId: string | null = 'main',
  title = 'test',
  updatedAt = Date.now(),
  pinned = 0,
  pinOrder: number | null = null,
): void {
  const now = updatedAt;
  db.prepare(
    `INSERT INTO cowork_sessions (id, title, claude_session_id, status, pinned, pin_order, cwd, system_prompt, execution_mode, active_skill_ids, agent_id, created_at, updated_at)
     VALUES (?, ?, NULL, 'idle', ?, ?, '/tmp', '', 'local', '[]', ?, ?, ?)`,
  ).run(id, title, pinned, pinOrder, agentId, now, now);
}

/** Insert a message row directly, bypassing CoworkStore.addMessage. */
function insertMessage(
  id: string,
  sessionId: string,
  type: string,
  content: string,
  metadata: string | null,
  sequence: number,
  createdAt = Date.now(),
): void {
  db.prepare(
    `INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, sessionId, type, content, metadata, createdAt, sequence);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  setupDb();
});

test('getSession returns all messages when one has corrupt metadata', () => {
  const sid = 'sess-1';
  insertSession(sid);

  insertMessage('msg-valid', sid, 'user', 'hello', '{"key":"value"}', 1);
  insertMessage('msg-corrupt', sid, 'tool_use', 'do something', '{broken', 2);
  insertMessage('msg-null', sid, 'assistant', 'reply', null, 3);

  const session = store.getSession(sid);
  expect(session).not.toBeNull();
  expect(session!.messages).toHaveLength(3);

  // Valid metadata preserved
  const validMsg = session!.messages.find((m) => m.id === 'msg-valid')!;
  expect(validMsg.metadata).toEqual({ key: 'value' });

  // Corrupt metadata discarded
  const corruptMsg = session!.messages.find((m) => m.id === 'msg-corrupt')!;
  expect(corruptMsg.metadata).toBeUndefined();
  expect(corruptMsg.content).toBe('do something');
  expect(corruptMsg.type).toBe('tool_use');

  // Null metadata → undefined
  const nullMsg = session!.messages.find((m) => m.id === 'msg-null')!;
  expect(nullMsg.metadata).toBeUndefined();
});

test('searchSessions finds matching titles beyond the recent page', () => {
  for (let index = 0; index < 105; index += 1) {
    insertSession(`recent-${index}`, 'main', `Recent filler ${index}`, 2000 + index);
  }
  insertSession('deep-match', 'main', 'Deep history search needle', 1000);

  expect(store.listSessions(100, 0).some((session) => session.id === 'deep-match')).toBe(false);

  const results = store.searchSessions({
    query: 'history search needle',
    limit: 10,
    offset: 0,
  });

  expect(results.map((session) => session.id)).toEqual(['deep-match']);
  expect(store.countSearchSessions({ query: 'history search needle' })).toBe(1);
});

test('scheduled task sessions preserve their task id in session details and list summaries', () => {
  const session = store.createSession(
    'Daily summary',
    '/tmp',
    '',
    'local',
    [],
    'main',
    '',
    { scheduledTaskId: 'job-daily-summary' },
  );

  expect(session.scheduledTaskId).toBe('job-daily-summary');
  expect(store.getSession(session.id)?.scheduledTaskId).toBe('job-daily-summary');
  expect(store.listSessions(10, 0, 'main')[0]?.scheduledTaskId).toBe('job-daily-summary');
  expect(store.searchSessions({ query: 'Daily summary' })[0]?.scheduledTaskId).toBe(
    'job-daily-summary',
  );

  insertSession('newer-fork', 'main', 'Forked daily summary', Date.now() + 10_000);
  db.prepare(
    `UPDATE cowork_sessions
     SET scheduled_task_id = ?, parent_session_id = ?
     WHERE id = ?`,
  ).run('job-daily-summary', session.id, 'newer-fork');

  expect(store.getSessionIdByScheduledTaskId('job-daily-summary', 'main')).toBe(session.id);
  expect(store.getSessionIdByScheduledTaskId('job-daily-summary', 'other-agent')).toBeNull();
});

const sessionParentId = (id: string): string | null => {
  const row = db
    .prepare('SELECT parent_session_id AS parent FROM cowork_sessions WHERE id = ?')
    .get(id) as { parent: string | null } | undefined;
  return row?.parent ?? null;
};

/**
 * 2026-10-14 用户报的 bug 3：超限卡片上选了「新建对话」，任务下一次运行却还是落回
 * 那个已经装不下的旧会话 —— 因为 fork 出来的会话 parent 非空、scheduled_task_id
 * 为空，`getSessionIdByScheduledTaskId`（要求 parent IS NULL）根本不认它。
 */
test('rebindScheduledTaskSession 把任务归属换到新会话，并把它提升为顶层会话', () => {
  const source = store.createSession(
    '[定时] 娱乐新闻',
    '/tmp',
    '',
    'local',
    [],
    'main',
    '',
    { scheduledTaskId: 'job-ent' },
  );
  const forked = store.forkSession({
    sourceSessionId: source.id,
    forkMode: CoworkForkMode.CapsuleOnly,
  });

  // fork 出来的形状：parent 指向源会话、没有任务绑定 —— 换绑前它不算任务的会话。
  expect(sessionParentId(forked.id)).toBe(source.id);
  expect(forked.scheduledTaskId).toBeNull();
  expect(store.getSessionIdByScheduledTaskId('job-ent', 'main')).toBe(source.id);

  const previousSessionId = store.rebindScheduledTaskSession({
    scheduledTaskId: 'job-ent',
    agentId: 'main',
    newSessionId: forked.id,
  });

  expect(previousSessionId).toBe(source.id);
  expect(store.getSessionIdByScheduledTaskId('job-ent', 'main')).toBe(forked.id);
  // **必须提升**（清 parent_session_id）：重启后内存缓存转冷，解析只能走这条 SQL，
  // 没清的话它查不到新会话，会再建一个 `[定时]` 壳 —— 正是这个 bug。
  expect(sessionParentId(forked.id)).toBeNull();
  // 旧会话**保留**（用户拍板：留作普通历史），只是不再挂这个任务。
  expect(store.getSession(source.id)).not.toBeNull();
  expect(store.getSession(source.id)?.scheduledTaskId ?? null).toBeNull();
});

test('再次换绑会把上一次接任的会话一并摘掉绑定', () => {
  const source = store.createSession(
    '[定时] 娱乐新闻',
    '/tmp',
    '',
    'local',
    [],
    'main',
    '',
    { scheduledTaskId: 'job-ent' },
  );
  const first = store.forkSession({
    sourceSessionId: source.id,
    forkMode: CoworkForkMode.CapsuleOnly,
  });
  store.rebindScheduledTaskSession({
    scheduledTaskId: 'job-ent',
    agentId: 'main',
    newSessionId: first.id,
  });

  // 用户又点了一次「新建对话」：第二次的源会话就是第一次接任的那个。
  const second = store.forkSession({
    sourceSessionId: first.id,
    forkMode: CoworkForkMode.CapsuleOnly,
  });
  const previousSessionId = store.rebindScheduledTaskSession({
    scheduledTaskId: 'job-ent',
    agentId: 'main',
    newSessionId: second.id,
  });

  expect(previousSessionId).toBe(first.id);
  expect(store.getSessionIdByScheduledTaskId('job-ent', 'main')).toBe(second.id);
  // 第一次接任的那个已经被摘掉：留着它，缓存转冷时仍可能被解析回来。
  expect(store.getSession(first.id)?.scheduledTaskId ?? null).toBeNull();
  expect(store.listSessionIdsByScheduledTaskId('job-ent', 'main')).toEqual([second.id]);
});

test('换绑到同一条会话时不改动任何东西', () => {
  const source = store.createSession(
    '[定时] 娱乐新闻',
    '/tmp',
    '',
    'local',
    [],
    'main',
    '',
    { scheduledTaskId: 'job-ent' },
  );

  const previousSessionId = store.rebindScheduledTaskSession({
    scheduledTaskId: 'job-ent',
    agentId: 'main',
    newSessionId: source.id,
  });

  expect(previousSessionId).toBe(source.id);
  expect(store.getSessionIdByScheduledTaskId('job-ent', 'main')).toBe(source.id);
});

describe('getMainAgentLastWorkingDirectory（主 agent 上次工作目录，2026-11-28）', () => {
  const insertWithCwd = (
    id: string,
    cwd: string,
    options: {
      agentId?: string | null;
      updatedAt?: number;
      createdAt?: number;
      parentSessionId?: string | null;
      forkMode?: string;
      scheduledTaskId?: string | null;
    } = {},
  ): void => {
    const now = options.updatedAt ?? Date.now();
    db.prepare(
      `INSERT INTO cowork_sessions (
        id, title, claude_session_id, scheduled_task_id, status, pinned, pin_order, cwd,
        system_prompt, model_override, execution_mode, active_skill_ids, agent_id,
        parent_session_id, fork_mode, created_at, updated_at
      ) VALUES (?, 't', NULL, ?, 'idle', 0, NULL, ?, '', '', 'local', '[]', ?, ?, ?, ?, ?)`,
    ).run(
      id,
      options.scheduledTaskId ?? null,
      cwd,
      options.agentId === undefined ? 'main' : options.agentId,
      options.parentSessionId ?? null,
      options.forkMode ?? 'none',
      options.createdAt ?? now,
      now,
    );
  };

  test('没有历史对话时为空串', () => {
    expect(store.getMainAgentLastWorkingDirectory()).toBe('');
  });

  test('取 updated_at 最新的主 agent 对话的 cwd（不看创建时间）', () => {
    // 好几天前建的旧对话，最近一直在用 ⇒ updated_at 最新 ⇒ 取它。
    insertWithCwd('old-but-active', 'D:\\test', { createdAt: 1_000, updatedAt: 9_000 });
    // 昨天新建、但没在用的对话 ⇒ 不取它。
    insertWithCwd('new-but-idle', 'E:\\other', { createdAt: 8_000, updatedAt: 5_000 });
    insertWithCwd('older', 'F:\\older', { createdAt: 500, updatedAt: 3_000 });

    expect(store.getMainAgentLastWorkingDirectory()).toBe('D:\\test');
  });

  test('子任务会话、定时任务会话、数字员工会话都不算', () => {
    insertWithCwd('real', 'D:\\real', { updatedAt: 1_000 });
    insertWithCwd('child', 'D:\\child', { updatedAt: 5_000, parentSessionId: 'real' });
    insertWithCwd('cron', 'D:\\cron', { updatedAt: 6_000, scheduledTaskId: 'job-1' });
    insertWithCwd('employee', 'D:\\employee', { updatedAt: 7_000, agentId: 'writer' });

    expect(store.getMainAgentLastWorkingDirectory()).toBe('D:\\real');
  });

  test('agent_id 为空的旧会话按主 agent 算', () => {
    insertWithCwd('legacy', 'D:\\legacy', { updatedAt: 1_000, agentId: null });

    expect(store.getMainAgentLastWorkingDirectory()).toBe('D:\\legacy');
  });

  test('cwd 为空的会话被跳过', () => {
    insertWithCwd('no-cwd', '   ', { updatedAt: 5_000 });
    insertWithCwd('has-cwd', 'D:\\has-cwd', { updatedAt: 1_000 });

    expect(store.getMainAgentLastWorkingDirectory()).toBe('D:\\has-cwd');
  });
});

test('list and search session summaries include IM platform from mappings', () => {
  insertSession('weixin-session', 'main', '[微信] group:o9cq', 2_000);
  insertSession('regular-session', 'main', '[微信] user-written title', 1_000);
  db.prepare(
    `INSERT INTO im_session_mappings (
      im_conversation_id,
      platform,
      cowork_session_id,
      agent_id,
      openclaw_session_key,
      created_at,
      last_active_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'group:o9cq',
    'weixin',
    'weixin-session',
    'main',
    'agent:main:openclaw-weixin:group:o9cq',
    1_000,
    2_000,
  );

  const listed = store.listSessions(10, 0);
  expect(listed.find((session) => session.id === 'weixin-session')?.imPlatform).toBe('weixin');
  expect(listed.find((session) => session.id === 'regular-session')?.imPlatform).toBeNull();

  const searched = store.searchSessions({ query: 'group:o9cq', limit: 10, offset: 0 });
  expect(searched[0]?.imPlatform).toBe('weixin');
});

test('scheduled task session lookup uses a stable newest-created top-level session', () => {
  insertSession('older-session', 'main', 'Older daily summary', 1_000);
  insertSession('newer-session', 'main', 'Newer daily summary', 2_000);
  db.prepare(
    `UPDATE cowork_sessions
     SET scheduled_task_id = ?
     WHERE id IN (?, ?)`,
  ).run('job-daily-summary', 'older-session', 'newer-session');

  // A user interaction may update an older history row. It must not change the
  // canonical destination chosen for future scheduled runs.
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?')
    .run(3_000, 'older-session');

  expect(store.getSessionIdByScheduledTaskId('job-daily-summary', 'main'))
    .toBe('newer-session');
});

test('searchSessions preserves pinned ordering and pagination', () => {
  insertSession('unpinned-old', 'main', 'Shared searchable task', 1000);
  insertSession('unpinned-new', 'main', 'Shared searchable task', 3000);
  insertSession('pinned-second', 'main', 'Shared searchable task', 2000, 1, 20);
  insertSession('pinned-first', 'main', 'Shared searchable task', 1500, 1, 10);

  const firstPage = store.searchSessions({
    query: 'searchable',
    limit: 3,
    offset: 0,
  });
  const secondPage = store.searchSessions({
    query: 'searchable',
    limit: 3,
    offset: 3,
  });

  expect(firstPage.map((session) => session.id)).toEqual([
    'pinned-first',
    'pinned-second',
    'unpinned-new',
  ]);
  expect(secondPage.map((session) => session.id)).toEqual(['unpinned-old']);
});

test('searchSessions treats LIKE wildcard characters as literal input', () => {
  insertSession('literal-wildcards', 'main', 'Report 100%_complete marker', 1000);
  insertSession('expanded-match', 'main', 'Report 100AAcomplete marker', 2000);

  const results = store.searchSessions({
    query: '100%_complete',
    limit: 10,
    offset: 0,
  });

  expect(results.map((session) => session.id)).toEqual(['literal-wildcards']);
  expect(store.countSearchSessions({ query: '100%_complete' })).toBe(1);
});

test('searchSessions can be limited to one agent', () => {
  insertSession('main-task', 'main', 'Agent scoped search task', 1000);
  insertSession('writer-task', 'writer', 'Agent scoped search task', 2000);

  const results = store.searchSessions({
    query: 'scoped search',
    agentId: 'writer',
    limit: 10,
    offset: 0,
  });

  expect(results.map((session) => session.id)).toEqual(['writer-task']);
  expect(store.countSearchSessions({ query: 'scoped search', agentId: 'writer' })).toBe(1);
});

test('continuity capsule upsert stores one rolling capsule per session', () => {
  const sid = 'capsule-session';
  insertSession(sid);

  store.upsertContinuityCapsule(sid, {
    version: 1,
    sessionId: sid,
    revision: 1,
    updatedAt: 100,
    lastSource: ContinuityCapsuleSource.UserMessage,
    currentObjective: 'Improve compaction continuity.',
    userConstraints: ['Do not change user model.'],
    decisions: [],
    recentActions: [],
    touchedFiles: [],
    keySymbols: [],
    verification: [],
    nextSteps: ['Add bridge injection.'],
    recentFailures: [],
    activeCapabilities: [],
    openQuestions: [],
  });
  store.upsertContinuityCapsule(sid, {
    version: 1,
    sessionId: sid,
    revision: 2,
    updatedAt: 200,
    lastSource: ContinuityCapsuleSource.PreCompaction,
    lastCompactedAt: 200,
    currentObjective: 'Improve compaction continuity.',
    userConstraints: ['Do not change user model.'],
    decisions: ['Use a session capsule row.'],
    recentActions: [],
    touchedFiles: [{ path: 'src/main/coworkStore.ts' }],
    keySymbols: [],
    verification: [],
    nextSteps: ['Inject bridge.'],
    recentFailures: [],
    activeCapabilities: [],
    openQuestions: [],
  });

  const rows = db.prepare('SELECT COUNT(*) AS count FROM cowork_session_capsules WHERE session_id = ?').get(sid) as { count: number };
  const capsule = store.getContinuityCapsule(sid);

  expect(rows.count).toBe(1);
  expect(capsule?.revision).toBe(2);
  expect(capsule?.lastCompactedAt).toBe(200);
  expect(capsule?.touchedFiles[0]?.path).toBe('src/main/coworkStore.ts');
});

test('deleteSession removes the continuity capsule row', () => {
  const sid = 'capsule-delete';
  insertSession(sid);
  store.upsertContinuityCapsule(sid, {
    version: 1,
    sessionId: sid,
    revision: 1,
    updatedAt: 100,
    lastSource: ContinuityCapsuleSource.UserMessage,
    userConstraints: [],
    decisions: [],
    recentActions: [],
    touchedFiles: [],
    keySymbols: [],
    verification: [],
    nextSteps: [],
    recentFailures: [],
    activeCapabilities: [],
    openQuestions: [],
  });

  store.deleteSession(sid);

  const rows = db.prepare('SELECT COUNT(*) AS count FROM cowork_session_capsules WHERE session_id = ?').get(sid) as { count: number };
  expect(rows.count).toBe(0);
});

test('forkSession copies the source continuity capsule to the forked session', () => {
  const source = store.createSession('Source', '/tmp');
  store.upsertContinuityCapsule(source.id, {
    version: 1,
    sessionId: source.id,
    revision: 3,
    updatedAt: 100,
    lastSource: ContinuityCapsuleSource.PostRun,
    currentObjective: 'Keep context after compaction.',
    userConstraints: [],
    decisions: ['Use a dedicated capsule table.'],
    recentActions: [],
    touchedFiles: [{ path: 'src/main/libs/agentEngine/openclawRuntimeAdapter.ts' }],
    keySymbols: [],
    verification: [],
    nextSteps: ['Inject capsule bridge.'],
    recentFailures: [],
    activeCapabilities: [],
    openQuestions: [],
  });

  const forked = store.forkSession({
    sourceSessionId: source.id,
    forkMode: CoworkForkMode.Conversation,
  });
  const capsule = store.getContinuityCapsule(forked.id);

  expect(capsule?.sessionId).toBe(forked.id);
  expect(capsule?.revision).toBe(1);
  expect(capsule?.lastSource).toBe(ContinuityCapsuleSource.Fork);
  expect(capsule?.currentObjective).toBe('Keep context after compaction.');
});

test('forkSession in capsule-only mode carries the capsule but no history', () => {
  const source = store.createSession('Week-long task', '/tmp');
  insertMessage('msg-handoff-1', source.id, 'user', 'first ask', null, 1, 1000);
  insertMessage('msg-handoff-2', source.id, 'assistant', 'first answer', null, 2, 2000);
  // 源会话自己带一条隐藏压缩桥：交接模式**不许**把它继承过去
  // （这正是「传空 contextMessages 反而会带过来」的那条回退路径）。
  insertMessage(
    'msg-handoff-summary',
    source.id,
    'system',
    'Old compacted context that must not follow the handoff.',
    JSON.stringify({ hidden: true, kind: CoworkSystemMessageKind.ForkCompactionSummary }),
    3,
    3000,
  );
  store.upsertContinuityCapsule(source.id, {
    version: 1,
    sessionId: source.id,
    revision: 4,
    updatedAt: 3000,
    lastSource: ContinuityCapsuleSource.PostRun,
    lastCompactedAt: 3000,
    currentObjective: 'Finish the week-long migration.',
    userConstraints: [],
    decisions: ['Keep the capsule bridge.'],
    recentActions: [],
    touchedFiles: [],
    keySymbols: [],
    verification: [],
    nextSteps: ['Start the new task.'],
    recentFailures: [],
    activeCapabilities: [],
    openQuestions: [],
  });

  const forked = store.forkSession({
    sourceSessionId: source.id,
    forkMode: CoworkForkMode.CapsuleOnly,
  });

  // 历史与压缩桥一律不带：新任务只有胶囊。
  expect(forked.messages).toHaveLength(0);
  expect(forked.title).toBe('Week-long task（续1）');
  expect(forked.forkMode).toBe(CoworkForkMode.CapsuleOnly);

  // 精华随胶囊过去，且 lastCompactedAt 保留 —— 新任务首轮注入胶囊的放行依据。
  const capsule = store.getContinuityCapsule(forked.id);
  expect(capsule?.currentObjective).toBe('Finish the week-long migration.');
  expect(capsule?.lastCompactedAt).toBe(3000);
  expect(capsule?.lastSource).toBe(ContinuityCapsuleSource.Fork);
});

test('续接会话的标题按编号递增，不再叠加「（续）」', () => {
  // 2026-10-15 用户报障：超限卡片上连点两次「新建对话」，侧边栏长出「科技早报（续）（续）」。
  const source = store.createSession('科技早报', '/tmp');

  const first = store.forkSession({
    sourceSessionId: source.id,
    forkMode: CoworkForkMode.CapsuleOnly,
  });
  expect(first.title).toBe('科技早报（续1）');

  const second = store.forkSession({
    sourceSessionId: first.id,
    forkMode: CoworkForkMode.CapsuleOnly,
  });
  expect(second.title).toBe('科技早报（续2）');

  const third = store.forkSession({
    sourceSessionId: second.id,
    forkMode: CoworkForkMode.CapsuleOnly,
  });
  expect(third.title).toBe('科技早报（续3）');
});

test('旧版「（续）」累积出来的脏标题会被剥掉再编号', () => {
  // 老库里现存两种形态：单层「（续）」（旧版第一次续接写的）与多层「（续）（续）」。
  // 从它们再 fork 时必须收敛，否则编号会跟着脏标题一起变长。
  const single = store.createSession('竞品雷达（续）', '/tmp');
  expect(
    store.forkSession({ sourceSessionId: single.id, forkMode: CoworkForkMode.CapsuleOnly }).title,
  ).toBe('竞品雷达（续2）');

  const multi = store.createSession('竞品雷达（续）（续）', '/tmp');
  expect(
    store.forkSession({ sourceSessionId: multi.id, forkMode: CoworkForkMode.CapsuleOnly }).title,
  ).toBe('竞品雷达（续2）');
});

test('main agent lists legacy sessions with null agent id', () => {
  insertSession('legacy-main', null);
  insertSession('empty-main', '');
  insertSession('explicit-main', 'main');

  expect(store.countSessions('main')).toBe(3);
  expect(store.listSessions(20, 0, 'main').map(session => session.id).sort()).toEqual([
    'empty-main',
    'explicit-main',
    'legacy-main',
  ]);
});

test('replaceConversationMessages preserves existing timestamps and uses gateway timestamps', () => {
  const sid = 'sess-replace-timestamps';
  insertSession(sid, 'main', 'test', 500);

  insertMessage('msg-user', sid, 'user', 'old user', '{}', 1, 1000);
  insertMessage('msg-assistant', sid, 'assistant', 'old assistant', '{}', 2, 2000);

  store.replaceConversationMessages(sid, [
    { role: 'user', text: 'old user' },
    { role: 'assistant', text: 'old assistant' },
    { role: 'user', text: 'new user', timestamp: 3000 },
  ]);

  const session = store.getSession(sid);
  expect(session?.messages.map((message) => ({
    type: message.type,
    content: message.content,
    timestamp: message.timestamp,
  }))).toEqual([
    { type: 'user', content: 'old user', timestamp: 1000 },
    { type: 'assistant', content: 'old assistant', timestamp: 2000 },
    { type: 'user', content: 'new user', timestamp: 3000 },
  ]);
  expect(session?.updatedAt).toBe(3000);
});

// 产物的 id 是 `artifact-local-service-${messageId}-${index}`：messageId 一漂移，
// artifact id 就变，渲染层 `turnMessageIds.has(a.messageId)` 的归属闸门就再也挂不上
// —— 卡片整片消失（2026-11-13 钉钉私聊 0007ba52 用户报的「之前产出的本地文件结果
// 不显示了」）。full replace 每次重插都必须沿用本地原 id。
test('replaceConversationMessages reuses the existing message id for identical content', () => {
  const sid = 'sess-replace-reuse-id';
  insertSession(sid, 'main', 'test', 500);

  insertMessage('msg-user-keep', sid, 'user', '帮我看看这个文件', '{}', 1, 1000);
  insertMessage('msg-assistant-keep', sid, 'assistant', '好的，已生成 http://127.0.0.1:8923/x.html', '{}', 2, 2000);

  store.replaceConversationMessages(sid, [
    { role: 'user', text: '帮我看看这个文件' },
    { role: 'assistant', text: '好的，已生成 http://127.0.0.1:8923/x.html' },
  ]);

  expect(store.getSession(sid)?.messages.map((message) => message.id)).toEqual([
    'msg-user-keep',
    'msg-assistant-keep',
  ]);
});

test('replaceConversationMessages aligns duplicate content by queue order', () => {
  const sid = 'sess-replace-dup-id';
  insertSession(sid, 'main', 'test', 500);

  // 同一 role + 同一正文出现两次（用户连问两遍「继续」是常态）。
  insertMessage('msg-dup-1', sid, 'user', '继续', '{}', 1, 1000);
  insertMessage('msg-dup-2', sid, 'user', '继续', '{}', 2, 2000);

  store.replaceConversationMessages(sid, [
    { role: 'user', text: '继续' },
    { role: 'user', text: '继续' },
  ]);

  // 队列语义：按本地原有顺序逐条对位，不串号、不重复消费。
  expect(store.getSession(sid)?.messages.map((message) => message.id)).toEqual([
    'msg-dup-1',
    'msg-dup-2',
  ]);
});

test('replaceConversationMessages mints new ids for entries with no local counterpart', () => {
  const sid = 'sess-replace-new-id';
  insertSession(sid, 'main', 'test', 500);

  insertMessage('msg-local-only', sid, 'user', '本地旧消息', '{}', 1, 1000);

  store.replaceConversationMessages(sid, [
    { role: 'user', text: '本地旧消息' },
    { role: 'assistant', text: '权威侧新增的回复' },
  ]);

  const ids = store.getSession(sid)?.messages.map((message) => message.id) ?? [];
  expect(ids[0]).toBe('msg-local-only');
  // 没有本地对应项时仍发新 id，且不能与本地 id 撞。
  expect(ids[1]).not.toBe('msg-local-only');
  expect(ids[1]).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  );
});

test('replaceConversationMessages never reuses a preserved (tool/system) message id', () => {
  const sid = 'sess-replace-preserved-id';
  insertSession(sid, 'main', 'test', 500);

  // 保留行的 id 不能进复用索引：否则新条目撞上 tool_use 主键，替换直接抛错。
  insertMessage('msg-user', sid, 'user', '继续', '{}', 1, 1000);
  insertMessage('tool-1', sid, 'tool_use', '继续', '{}', 2, 1500);

  store.replaceConversationMessages(sid, [
    { role: 'user', text: '继续' },
    { role: 'assistant', text: '继续' },
  ]);

  const messages = store.getSession(sid)?.messages ?? [];
  expect(new Set(messages.map((message) => message.id)).size).toBe(messages.length);
  expect(messages.find((message) => message.type === 'tool_use')?.id).toBe('tool-1');
});

test('replaceConversationMessages never moves the session updated time backwards', () => {
  const sid = 'sess-replace-backwards';
  insertSession(sid, 'main', 'test', 5000);

  store.replaceConversationMessages(sid, [
    { role: 'user', text: 'old prompt', timestamp: 3000 },
    { role: 'assistant', text: 'old reply', timestamp: 3500 },
  ]);

  expect(store.getSession(sid)?.updatedAt).toBe(5000);
});

test('replaceConversationMessages ignores assistant-only entries for the updated time', () => {
  const sid = 'sess-replace-assistant-only';
  insertSession(sid, 'main', 'test', 2000);

  store.replaceConversationMessages(sid, [
    { role: 'assistant', text: 'streamed reply', timestamp: 9000 },
  ]);

  expect(store.getSession(sid)?.updatedAt).toBe(2000);
});

test('getRecentConversationMessages reads beyond the session page and excludes non-conversation messages', () => {
  const sid = 'sess-recent-conversation';
  insertSession(sid);

  for (let index = 1; index <= 31; index += 1) {
    insertMessage(
      `msg-${index}`,
      sid,
      index % 2 === 0 ? 'assistant' : 'user',
      `message ${index}`,
      '{}',
      index,
      index,
    );
  }
  insertMessage('tool-32', sid, 'tool_use', 'ignored tool', '{}', 32, 32);

  expect(store.getSession(sid)?.messages).toHaveLength(30);
  expect(store.getRecentConversationMessages(sid, 50).map(message => message.content)).toEqual(
    Array.from({ length: 31 }, (_, index) => `message ${index + 1}`),
  );
  expect(store.getRecentConversationMessages(sid, 3).map(message => message.content)).toEqual([
    'message 29',
    'message 30',
    'message 31',
  ]);
  expect(store.getAllConversationMessages(sid).map(message => message.content)).toEqual(
    Array.from({ length: 31 }, (_, index) => `message ${index + 1}`),
  );
  expect(store.getRecentConversationMessages(sid, 0)).toEqual([]);
  expect(store.getRecentConversationMessages(sid, Number.POSITIVE_INFINITY)).toEqual([]);
});

// 上面的 getRecentConversationMessages 刻意排掉 system，因为它的用途是跟网关的
// user/assistant 窗口逐条比对。但「会话尾部是不是已经挂着这条报错」这类判断正好
// 需要看到 system —— 用被过滤的读法去匹配 system，`last.type === 'system'` 永远为假，
// 去重从写下的那天起就没生效（2026-09-27：一次 cron 失败在 8ms 内落下两条一模一样的
// 「模型请求失败」system 消息，seq 25 / 26，metadata 全同）。
test('getRecentSessionMessages includes system rows, unlike the conversation reader', () => {
  const sid = 'sess-recent-including-system';
  insertSession(sid);

  insertMessage('u-1', sid, 'user', 'prompt', '{}', 1, 1);
  insertMessage('a-2', sid, 'assistant', 'reply', '{}', 2, 2);
  insertMessage('s-3', sid, 'system', '模型请求失败，请重试。', '{"error":"模型请求失败，请重试。"}', 3, 3);
  // 双写的第二条：内容和 metadata 与上一条完全相同，只有 seq 和 id 不同。
  insertMessage('s-4', sid, 'system', '模型请求失败，请重试。', '{"error":"模型请求失败，请重试。"}', 3, 4);

  // 尾部一条：含 system 的读法拿到的是那条报错，去重因此能命中。
  expect(store.getRecentSessionMessages(sid, 1).map(message => message.type)).toEqual(['system']);
  expect(store.getRecentSessionMessages(sid, 1)[0].content).toBe('模型请求失败，请重试。');

  // 同一下标用被过滤的读法拿到的是 assistant —— 这正是原先去重失效的原因。
  expect(store.getRecentConversationMessages(sid, 1).map(message => message.type)).toEqual([
    'assistant',
  ]);

  expect(store.getRecentSessionMessages(sid, 10).map(message => message.type)).toEqual([
    'user',
    'assistant',
    'system',
    'system',
  ]);

  // 边界与既有读法保持一致。
  expect(store.getRecentSessionMessages(sid, 0)).toEqual([]);
  expect(store.getRecentSessionMessages(sid, Number.POSITIVE_INFINITY)).toEqual([]);
});

// 2026-11-11（[定时] 会议准备，job 3660a796）：同一次「退出应用打断 cron run」
// 在会话里报了两遍 —— 09:54:46 的 CronRunInterruptedByRestart 已正常落库，13 秒
// 后 reconcileUnsurfacedInterruptedCronRun 的闸⑤看不见它，又补了一条
// CronRunNoResult。原因就是它的判据读法同样排掉了 system 行（与上面 2026-09-27
// 同款坑，1109 新加的方法又踩了一次）。这里把「能看见 system」钉死。
test('getSessionMessagesFrom includes system rows and honors the fromMs lower bound', () => {
  const sid = 'sess-from-including-system';
  insertSession(sid);

  const base = 1_794_362_000_000;
  insertMessage('u-1', sid, 'user', '唤醒条', '{"pendingScheduledTaskRun":true}', 1, base);
  insertMessage(
    's-2',
    sid,
    'system',
    '本次定时任务运行失败：这一轮没有跑完，也没有任何结果。常见原因是运行过程中应用退出或被重启。',
    '{"errorKey":"coworkErrorCronRunInterruptedByRestart"}',
    2,
    base + 13_459,
  );
  insertMessage('a-3', sid, 'assistant', '半截产出', '{}', 3, base + 20_000);

  // 从唤醒条起算：system 行必须在结果里（否则错误条去重闸静默失效）。
  expect(store.getSessionMessagesFrom(sid, base)?.map(message => message.type)).toEqual([
    'user',
    'system',
    'assistant',
  ]);

  // 时间下界是闭区间：fromMs 正好等于某条消息的 created_at 时该条命中。
  expect(store.getSessionMessagesFrom(sid, base + 13_459)?.map(message => message.id)).toEqual([
    's-2',
    'a-3',
  ]);

  // 窗口之后没有消息 → 空数组（不是 null：查得到、只是空）。
  expect(store.getSessionMessagesFrom(sid, base + 99_999)).toEqual([]);

  // 入参非法与读库失败都退化成 null（调用方按「查不到 = 不补」处理）。
  expect(store.getSessionMessagesFrom('', base)).toBeNull();
  expect(store.getSessionMessagesFrom(sid, Number.NaN)).toBeNull();
});

test('getSession returns all messages when ALL have corrupt metadata', () => {
  const sid = 'sess-2';
  insertSession(sid);

  insertMessage('m1', sid, 'user', 'one', '{bad1', 1);
  insertMessage('m2', sid, 'assistant', 'two', '{{bad2', 2);
  insertMessage('m3', sid, 'tool_use', 'three', 'not json at all', 3);

  const session = store.getSession(sid);
  expect(session).not.toBeNull();
  expect(session!.messages).toHaveLength(3);

  for (const msg of session!.messages) {
    expect(msg.metadata).toBeUndefined();
    expect(msg.id).toBeTruthy();
    expect(msg.content).toBeTruthy();
  }
});

test('console.warn is called exactly once for single corrupt metadata row', () => {
  const sid = 'sess-3';
  insertSession(sid);

  insertMessage('msg-ok', sid, 'user', 'hi', '{"a":1}', 1);
  insertMessage('msg-bad', sid, 'tool_use', 'oops', '{broken', 2);
  insertMessage('msg-nil', sid, 'assistant', 'reply', null, 3);

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

  store.getSession(sid);

  expect(warnSpy).toHaveBeenCalledTimes(1);

  const warnMessage = warnSpy.mock.calls[0][0] as string;
  expect(warnMessage).toContain('[CoworkStore]');
  expect(warnMessage).toContain('msg-bad');
  expect(warnMessage).toContain(sid);

  warnSpy.mockRestore();
});

test('no console.warn when all metadata is valid or null', () => {
  const sid = 'sess-4';
  insertSession(sid);

  insertMessage('m1', sid, 'user', 'hi', '{"ok":true}', 1);
  insertMessage('m2', sid, 'assistant', 'reply', null, 2);

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

  store.getSession(sid);

  expect(warnSpy).not.toHaveBeenCalled();

  warnSpy.mockRestore();
});

test('updateMessage preserves the session updated time', () => {
  const sid = 'sess-update-time';
  insertSession(sid);
  insertMessage('msg-edit', sid, 'assistant', 'draft', null, 1);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);
  db.prepare('UPDATE cowork_messages SET created_at = ? WHERE id = ?').run(1000, 'msg-edit');

  store.updateMessage(sid, 'msg-edit', { content: 'final' });

  const session = store.getSession(sid);
  expect(session?.updatedAt).toBe(1000);
  expect(session?.messages[0]?.content).toBe('final');
});

test('addMessage refreshes the session updated time only for user messages', () => {
  const sid = 'sess-add-message-time';
  insertSession(sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  store.addMessage(sid, { type: 'assistant', content: 'streamed reply' });
  expect(store.getSession(sid)?.updatedAt).toBe(1000);

  store.addMessage(sid, { type: 'tool_use', content: 'tool call' });
  expect(store.getSession(sid)?.updatedAt).toBe(1000);

  const beforeUserMessage = Date.now();
  store.addMessage(sid, { type: 'user', content: 'follow up' });
  expect(store.getSession(sid)?.updatedAt).toBeGreaterThanOrEqual(beforeUserMessage);
});

test('updateSession refreshes the session updated time on a status transition', () => {
  const sid = 'sess-update-session-time';
  insertSession(sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  const beforeUpdate = Date.now();

  store.updateSession(sid, { status: 'completed' });

  const session = store.getSession(sid);
  expect(session?.status).toBe('completed');
  expect(session?.updatedAt).toBeGreaterThanOrEqual(beforeUpdate);
});

test('updateSession keeps the session updated time when status is unchanged', () => {
  const sid = 'sess-status-noop';
  insertSession(sid);
  db.prepare("UPDATE cowork_sessions SET status = 'running', updated_at = ? WHERE id = ?").run(1000, sid);

  store.updateSession(sid, { status: 'running' });

  const session = store.getSession(sid);
  expect(session?.status).toBe('running');
  expect(session?.updatedAt).toBe(1000);
});

test('updateSession leaves the session updated time by default for non-status updates', () => {
  const sid = 'sess-title-default';
  insertSession(sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  store.updateSession(sid, { title: 'Renamed without touch' });

  const session = store.getSession(sid);
  expect(session?.title).toBe('Renamed without touch');
  expect(session?.updatedAt).toBe(1000);
});

test('updateSession can patch model override without refreshing the session updated time', () => {
  const sid = 'sess-model-only';
  insertSession(sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  store.updateSession(
    sid,
    { modelOverride: 'lobsterai-server/qwen3.6-plus-YoudaoInner' },
    { touchUpdatedAt: false },
  );

  const session = store.getSession(sid);
  expect(session?.modelOverride).toBe('lobsterai-server/qwen3.6-plus-YoudaoInner');
  expect(session?.updatedAt).toBe(1000);
});

test('updateSession can rename without refreshing the session updated time', () => {
  const sid = 'sess-title-only';
  insertSession(sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  store.updateSession(sid, { title: 'Renamed task' }, { touchUpdatedAt: false });

  const session = store.getSession(sid);
  expect(session?.title).toBe('Renamed task');
  expect(session?.updatedAt).toBe(1000);
});

test('deleteSession removes messages without relying on foreign key cascade', () => {
  const sid = 'sess-delete-hard';
  insertSession(sid);
  insertMessage('msg-delete-hard', sid, 'user', 'remove me', '{}', 1);
  db.prepare(`
    INSERT INTO library_artifact_sessions (artifact_id, session_id) VALUES (?, ?)
  `).run('artifact-delete-hard', sid);

  const affectedArtifactIds = store.deleteSession(sid);

  expect(store.getSession(sid)).toBeNull();
  const messageCount = db
    .prepare('SELECT COUNT(*) AS count FROM cowork_messages WHERE session_id = ?')
    .get(sid) as { count: number };
  expect(messageCount.count).toBe(0);
  const relationCount = db
    .prepare('SELECT COUNT(*) AS count FROM library_artifact_sessions WHERE session_id = ?')
    .get(sid) as { count: number };
  expect(relationCount.count).toBe(0);
  expect(affectedArtifactIds).toEqual(['artifact-delete-hard']);
});

test('forkSession copies stable history and records fork metadata', () => {
  const sid = 'sess-fork-source';
  insertSession(sid);
  insertMessage('msg-user', sid, 'user', 'start here', '{"keep":true}', 1, 1000);
  insertMessage(
    'msg-streaming',
    sid,
    'assistant',
    'unfinished draft',
    '{"isStreaming":true,"toolUseId":"tool-live"}',
    2,
    2000,
  );
  insertMessage(
    'msg-assistant',
    sid,
    'assistant',
    'finished answer',
    '{"toolUseId":"tool-done","requestId":"req-1","keep":"yes"}',
    3,
    3000,
  );

  const fork = store.forkSession({
    sourceSessionId: sid,
    forkedFromMessageId: 'msg-assistant',
  });

  expect(fork.id).not.toBe(sid);
  expect(fork.title).toBe('test (分支)');
  expect(fork.cwd).toBe('/tmp');
  expect(fork.status).toBe('idle');
  expect(fork.parentSessionId).toBe(sid);
  expect(fork.forkedFromMessageId).toBe('msg-assistant');
  expect(fork.forkMode).toBe(CoworkForkMode.Conversation);
  expect(fork.messages).toHaveLength(2);
  expect(fork.messages.map((message) => message.content)).toEqual(['start here', 'finished answer']);
  expect(fork.messages.every((message) => !['msg-user', 'msg-assistant'].includes(message.id))).toBe(true);
  expect(fork.messages[0].metadata).toEqual({ keep: true });
  expect(fork.messages[1].metadata).toEqual({ keep: 'yes' });

  const forkRows = db
    .prepare('SELECT content, sequence FROM cowork_messages WHERE session_id = ? ORDER BY sequence ASC')
    .all(fork.id) as Array<{ content: string; sequence: number | null }>;
  expect(forkRows).toEqual([
    { content: 'start here', sequence: 1 },
    { content: 'finished answer', sequence: 3 },
  ]);
});

test('forkSession keeps the selected plan message when its streaming flag is stale', () => {
  const sid = 'sess-fork-stale-plan';
  insertSession(sid);
  insertMessage('msg-user-plan', sid, 'user', 'Create a plan', null, 1, 1000);
  insertMessage(
    'msg-plan',
    sid,
    'assistant',
    '<proposed_plan>\n## Summary\n- Build the page.\n</proposed_plan>',
    '{"isStreaming":true,"isFinal":false}',
    2,
    2000,
  );

  const fork = store.forkSession({
    sourceSessionId: sid,
    forkedFromMessageId: 'msg-plan',
  });

  expect(fork.messages).toHaveLength(2);
  expect(fork.messages[1].content).toContain('<proposed_plan>');
  expect(fork.messages[1].metadata).toEqual({ isFinal: true });
});

test('forkSession remaps selected text source message ids', () => {
  const sid = 'sess-fork-selected-text';
  insertSession(sid);
  insertMessage('msg-assistant-source', sid, 'assistant', 'source answer', null, 1, 1000);
  insertMessage(
    'msg-user-selected-text',
    sid,
    'user',
    'follow up',
    JSON.stringify({
      selectedTextSnippets: [{
        id: 'snippet-1',
        text: 'source answer',
        sourceMessageId: 'msg-assistant-source',
        sourceMessageType: 'assistant',
        createdAt: 2000,
      }],
    }),
    2,
    2000,
  );

  const fork = store.forkSession({
    sourceSessionId: sid,
    forkedFromMessageId: 'msg-user-selected-text',
  });

  expect(fork.messages[1].metadata?.selectedTextSnippets?.[0].sourceMessageId).toBe(fork.messages[0].id);
});

test('forkSession can persist hidden compaction bridge messages', () => {
  const sid = 'sess-fork-compacted-source';
  insertSession(sid);
  insertMessage('msg-user', sid, 'user', 'continue the plan', null, 1, 1000);

  const fork = store.forkSession({
    sourceSessionId: sid,
    contextMessages: [{
      content: 'The source session was compacted after deciding the implementation plan.',
      metadata: {
        kind: CoworkSystemMessageKind.ForkCompactionSummary,
        sourceSessionId: sid,
        sourceSessionKey: 'agent:main:session:sess-fork-compacted-source',
        checkpointId: 'checkpoint-1',
      },
    }],
  });

  expect(fork.messages).toHaveLength(2);
  const summaryMessage = fork.messages.find((message) => (
    message.metadata?.kind === CoworkSystemMessageKind.ForkCompactionSummary
  ));
  expect(summaryMessage?.type).toBe('system');
  expect(summaryMessage?.content).toContain('source session was compacted');
  expect(summaryMessage?.metadata).toMatchObject({
    hidden: true,
    kind: CoworkSystemMessageKind.ForkCompactionSummary,
    sourceSessionId: sid,
    checkpointId: 'checkpoint-1',
  });
  expect(fork.messages.some((message) => message.content === 'continue the plan')).toBe(true);
});

test('forkSession skips compaction bridge messages newer than the fork point', () => {
  const sid = 'sess-fork-compaction-boundary';
  insertSession(sid);
  insertMessage('msg-early', sid, 'assistant', 'early answer', null, 1, 1000);
  insertMessage('msg-late', sid, 'assistant', 'late answer', null, 2, 3000);

  const fork = store.forkSession({
    sourceSessionId: sid,
    forkedFromMessageId: 'msg-early',
    contextMessages: [{
      content: 'This summary was created after the selected fork point.',
      metadata: {
        kind: CoworkSystemMessageKind.ForkCompactionSummary,
        checkpointCreatedAt: 2000,
      },
    }],
  });

  expect(fork.messages.map((message) => message.content)).toEqual(['early answer']);
  expect(fork.messages.every((message) => (
    message.metadata?.kind !== CoworkSystemMessageKind.ForkCompactionSummary
  ))).toBe(true);
});

test('forkSession inherits one compaction bridge message when a fork is forked again', () => {
  const sid = 'sess-fork-compaction-inheritance';
  insertSession(sid);
  insertMessage('msg-answer', sid, 'assistant', 'original answer', null, 1, 1000);

  const firstFork = store.forkSession({
    sourceSessionId: sid,
    contextMessages: [{
      content: 'Inherited compacted context.',
      metadata: {
        kind: CoworkSystemMessageKind.ForkCompactionSummary,
        checkpointCreatedAt: 500,
      },
    }],
  });

  const secondFork = store.forkSession({
    sourceSessionId: firstFork.id,
    forkedFromMessageId: firstFork.messages.find((message) => message.content === 'original answer')?.id,
  });
  const summaries = secondFork.messages.filter((message) => (
    message.metadata?.kind === CoworkSystemMessageKind.ForkCompactionSummary
  ));

  expect(summaries).toHaveLength(1);
  expect(summaries[0].content).toBe('Inherited compacted context.');
});

test('forkSession prefers a new compaction bridge over an inherited summary', () => {
  const sid = 'sess-fork-compaction-replacement';
  insertSession(sid);
  insertMessage('msg-answer', sid, 'assistant', 'original answer', null, 1, 1000);

  const firstFork = store.forkSession({
    sourceSessionId: sid,
    contextMessages: [{
      content: 'Older compacted context.',
      metadata: {
        kind: CoworkSystemMessageKind.ForkCompactionSummary,
        checkpointCreatedAt: 500,
      },
    }],
  });
  const secondFork = store.forkSession({
    sourceSessionId: firstFork.id,
    contextMessages: [{
      content: 'Newer compacted context.',
      metadata: {
        kind: CoworkSystemMessageKind.ForkCompactionSummary,
        checkpointCreatedAt: 1500,
      },
    }],
  });
  const summaries = secondFork.messages.filter((message) => (
    message.metadata?.kind === CoworkSystemMessageKind.ForkCompactionSummary
  ));

  expect(summaries).toHaveLength(1);
  expect(summaries[0].content).toBe('Newer compacted context.');
});

test('agent CRUD stores working directory independently', () => {
  const agent = store.createAgent({
    name: 'Docs Agent',
    model: 'openai/gpt-4o',
    workingDirectory: '/tmp/docs-project',
  });

  expect(agent.workingDirectory).toBe('/tmp/docs-project');

  const updated = store.updateAgent(agent.id, {
    workingDirectory: '/tmp/docs-next',
  });

  expect(updated?.workingDirectory).toBe('/tmp/docs-next');
  expect(store.getAgent(agent.id)?.workingDirectory).toBe('/tmp/docs-next');
});

test('the main agent never keeps a per-agent working directory', () => {
  // 主 agent 新建对话一律用全局默认目录（2026-11-19 拍板）。agents.working_directory
  // 对它没有含义，数据层不接受任何非空值——包括 profileService.save 那种拿库里
  // 现值整行写回的调用。
  //
  // 2026-11-27 测试机现场：主 agent 那行存着旧首页逻辑留下的 D:\app，设置面板里
  // 早已没有工作目录入口，用户看不到也改不掉，每次保存还被再写一遍。
  // 预置主 agent 时夹带目录：不落库。
  const seeded = store.createAgent({ id: 'main', name: 'Main', workingDirectory: 'D:\\app' });
  expect(seeded.workingDirectory).toBe('');

  // 更新时夹带目录：不落库，同一次更新里的其它字段照常生效。
  const updated = store.updateAgent('main', { name: 'Renamed', workingDirectory: 'D:\\app' });
  expect(updated?.workingDirectory).toBe('');
  expect(updated?.name).toBe('Renamed');
  expect(store.getAgent('main')?.workingDirectory).toBe('');

  // 存量脏值：只要这一行再被保存一次（哪怕传的就是脏值本身），就被清成空。
  db.prepare('UPDATE agents SET working_directory = ? WHERE id = ?').run('D:\\app', 'main');
  expect(store.getAgent('main')?.workingDirectory).toBe('D:\\app');
  store.updateAgent('main', { workingDirectory: 'D:\\app' });
  expect(store.getAgent('main')?.workingDirectory).toBe('');

  // 数字员工不受影响：预设目录照常读写。
  const employee = store.createAgent({ name: 'Employee', workingDirectory: '/tmp/employee-project' });
  expect(employee.workingDirectory).toBe('/tmp/employee-project');
  expect(store.updateAgent(employee.id, { workingDirectory: '/tmp/employee-next' })?.workingDirectory)
    .toBe('/tmp/employee-next');
});

test('deleteAgent removes its task history before an agent with the same name is recreated', () => {
  const agent = store.createAgent({ name: 'Docs Agent' });
  const session = store.createSession('Old Docs Task', '/tmp/docs-project', '', 'local', [], agent.id);
  insertMessage('msg-agent-delete', session.id, 'assistant', 'old result', '{}', 1);

  expect(store.listSessionIdsByAgent(agent.id)).toEqual([session.id]);
  expect(store.deleteAgent(agent.id)).toBe(true);

  expect(store.getAgent(agent.id)).toBeNull();
  expect(store.listSessions(20, 0, agent.id)).toEqual([]);
  const messageCount = db
    .prepare('SELECT COUNT(*) AS count FROM cowork_messages WHERE session_id = ?')
    .get(session.id) as { count: number };
  expect(messageCount.count).toBe(0);

  const recreated = store.createAgent({ name: 'Docs Agent' });
  expect(recreated.id).toBe(agent.id);
  expect(store.listSessions(20, 0, recreated.id)).toEqual([]);
});

test('deleteOrphanAgentSessions clears task history of agents that no longer exist', () => {
  // 复刻 2026-09-21 的现场：数字员工先被删掉，会话是在删除动作之后才建出来的，
  // 所以 deleteAgent 那一步没机会清它，库里只剩一条没有归属的孤儿会话 ——
  // 引擎随后拿它的 agent 去打 model patch，必然回 `Session patch failed unexpectedly`。
  // 默认 agent 恒在（生产库里它不可删除），它是「agents 表已播种」的信号。
  const seededAt = Date.now();
  db.prepare(
    `INSERT INTO agents (id, name, model, icon, skill_ids, enabled, is_default, source, preset_id, description, system_prompt, identity, created_at, updated_at)
     VALUES ('main', 'main', '', '', '[]', 1, 1, 'custom', '', '', '', '', ?, ?)`,
  ).run(seededAt, seededAt);

  const agent = store.createAgent({ name: 'zz 237384' });
  // 顺带锁住 id 规则：名字里的 ASCII 会被 slug 化，中文才回落 uuid（见 createAgent）。
  expect(agent.id).toBe('zz-237384');
  db.prepare('DELETE FROM agents WHERE id = ?').run(agent.id);
  const orphan = store.createSession('Orphan Task', '/tmp/docs-project', '', 'local', [], agent.id);
  insertMessage('msg-orphan', orphan.id, 'assistant', 'never delivered', '{}', 1);
  const kept = store.createSession('Main Task', '/tmp/docs-project', '', 'local', [], 'main');

  expect(store.deleteOrphanAgentSessions()).toContain(orphan.id);

  const messageCount = db
    .prepare('SELECT COUNT(*) AS count FROM cowork_messages WHERE session_id = ?')
    .get(orphan.id) as { count: number };
  expect(messageCount.count).toBe(0);
  expect(store.listSessions(20, 0, 'main').map(session => session.id)).toContain(kept.id);
});

test('deleteOrphanAgentSessions keeps everything when no agent has been seeded yet', () => {
  // agents 表为空是「还没播种完」的中间态，不能据此判定 agent 不存在而误删用户数据。
  db.prepare('DELETE FROM agents').run();
  const session = store.createSession('Main Task', '/tmp/docs-project', '', 'local', [], 'main');

  expect(store.deleteOrphanAgentSessions()).toEqual([]);
  expect(store.listSessions(20, 0, 'main').map(item => item.id)).toContain(session.id);
});

test('createAgent clears orphaned task history left by legacy agent deletion', () => {
  const agent = store.createAgent({ name: 'Legacy Deleted Agent' });
  const session = store.createSession('Legacy Orphan Task', '/tmp/docs-project', '', 'local', [], agent.id);
  insertMessage('msg-legacy-orphan', session.id, 'assistant', 'legacy result', '{}', 1);
  db.prepare('DELETE FROM agents WHERE id = ?').run(agent.id);

  const recreated = store.createAgent({ name: 'Legacy Deleted Agent' });

  expect(recreated.id).toBe(agent.id);
  expect(store.listSessions(20, 0, recreated.id)).toEqual([]);
  const messageCount = db
    .prepare('SELECT COUNT(*) AS count FROM cowork_messages WHERE session_id = ?')
    .get(session.id) as { count: number };
  expect(messageCount.count).toBe(0);
});

test('agent CRUD normalizes legacy icons to the default svg avatar', () => {
  const designedIcon = encodeAgentAvatarIcon({
    svg: AgentAvatarSvg.Artboard,
  });

  const missingIconAgent = store.createAgent({ name: 'Missing Icon Agent' });
  const legacyIconAgent = store.createAgent({ name: 'Legacy Icon Agent', icon: 'legacy-icon' });
  const legacyDesignedIconAgent = store.createAgent({
    name: 'Legacy Designed Icon Agent',
    icon: 'agent-avatar:blue:code',
  });
  const designedIconAgent = store.createAgent({ name: 'Designed Icon Agent', icon: designedIcon });

  expect(missingIconAgent.icon).toBe(DefaultAgentAvatarIcon);
  expect(legacyIconAgent.icon).toBe(DefaultAgentAvatarIcon);
  expect(legacyDesignedIconAgent.icon).toBe(DefaultAgentAvatarIcon);
  expect(designedIconAgent.icon).toBe(designedIcon);

  const updated = store.updateAgent(designedIconAgent.id, { icon: 'legacy-icon' });
  expect(updated?.icon).toBe(DefaultAgentAvatarIcon);
});

test('agent pinning stores first-pinned-first order', () => {
  const first = store.createAgent({ name: 'First Agent' });
  const second = store.createAgent({ name: 'Second Agent' });

  const pinnedFirst = store.updateAgent(first.id, { pinned: true });
  const pinnedSecond = store.updateAgent(second.id, { pinned: true });

  expect(pinnedFirst?.pinned).toBe(true);
  expect(pinnedSecond?.pinned).toBe(true);
  expect(pinnedFirst?.pinOrder).toBe(1);
  expect(pinnedSecond?.pinOrder).toBe(2);
});

test('agent unpinning clears pin order', () => {
  const agent = store.createAgent({ name: 'Pinned Agent' });
  store.updateAgent(agent.id, { pinned: true });

  const unpinned = store.updateAgent(agent.id, { pinned: false });

  expect(unpinned?.pinned).toBe(false);
  expect(unpinned?.pinOrder).toBeNull();
});

test('reorderAgents persists explicit agent order', () => {
  const first = store.createAgent({ name: 'First Sort Agent' });
  const second = store.createAgent({ name: 'Second Sort Agent' });
  const third = store.createAgent({ name: 'Third Sort Agent' });

  const reordered = store.reorderAgents([third.id, first.id, second.id]);

  expect(reordered.map(agent => agent.id).slice(0, 3)).toEqual([third.id, first.id, second.id]);
  expect(reordered.find(agent => agent.id === third.id)?.sortOrder).toBe(1);
  expect(reordered.find(agent => agent.id === first.id)?.sortOrder).toBe(2);
  expect(reordered.find(agent => agent.id === second.id)?.sortOrder).toBe(3);
});

test('getConfig defaults skipMissedJobs to true when config is missing', () => {
  const config = store.getConfig();

  expect(config.skipMissedJobs).toBe(true);
});

test('getConfig defaults OpenClaw heartbeat to disabled when config is missing', () => {
  const config = store.getConfig();

  expect(config.openClawHeartbeatEnabled).toBe(false);
});

/**
 * 自进化扫描周期的读回口径。
 *
 * 沿革（同一个值来回改过三轮，别再第四次）：
 *   · 11-01：调试分钟档删除，(0, 1) 归一到 1 天，清存量残留；
 *   · 11-22：恢复调试档，归一撤掉；
 *   · 11-28：再次删除，归一加回，本组用例当时钉的是「归一到 1 天」；
 *   · **11-30：第三次恢复，换成 1/3/5 分钟，且这次是长驻的测试档位** —— 归一**必须撤掉**，
 *     否则「选 5 分钟 → 存 0.00347 天 → 读回变 1 天」，分钟档形同虚设。
 *
 * 现在的口径：(0, 1) 的小数天**原样读回**；0 原样保留（「不扫」）；天档原样；上限 30。
 */
describe('skillWorkshopScanIntervalDays 读回', () => {
  const readBack = (raw: string) => {
    store.setConfig({ skillWorkshopScanIntervalDays: Number(raw) });
    return store.getConfig().skillWorkshopScanIntervalDays;
  };

  test('未设置时默认 1 天（不是 0 —— 0 是「不扫」；也不是分钟档）', () => {
    expect(store.getConfig().skillWorkshopScanIntervalDays).toBe(1);
  });

  test('1 / 3 / 5 分钟档原样读回（1130 长驻测试档，不再归一到 1 天）', () => {
    for (const minutes of SKILL_WORKSHOP_SCAN_INTERVAL_MINUTE_OPTIONS) {
      expect(readBack(String(minutes / 1440))).toBe(minutes / 1440);
    }
  });

  test('分钟档读回后换算成分钟仍是整数（不会漂成 0.9999…）', () => {
    for (const minutes of SKILL_WORKSHOP_SCAN_INTERVAL_MINUTE_OPTIONS) {
      expect(Math.round(readBack(String(minutes / 1440)) * 1440)).toBe(minutes);
    }
  });

  test('其它 (0, 1) 的小数天同样原样读回（引擎允许 0-30 任意数）', () => {
    expect(readBack('0.5')).toBe(0.5);
    expect(readBack('0.999')).toBe(0.999);
  });

  test('0 原样保留 —— 它是「不扫」，是关掉自主进化时下发的合法值', () => {
    expect(readBack('0')).toBe(0);
  });

  test('天档 1 / 3 / 7 原样读回', () => {
    expect(readBack('1')).toBe(1);
    expect(readBack('3')).toBe(3);
    expect(readBack('7')).toBe(7);
  });

  test('超过上限 30 夹到 30；负数夹到 0', () => {
    expect(readBack('45')).toBe(30);
    expect(readBack('-2')).toBe(0);
  });

  test('档位列表：1/3/5 分钟在前，1/3/7 天在后，默认值是 1 天', () => {
    // 【1130】默认值必须是 1 天，不能拿列表首项（现在是「1 分钟」）当默认 ——
    // 否则所有用户的默认扫描频率会被偷偷从 1 天改成 1 分钟。
    expect(SKILL_WORKSHOP_SCAN_INTERVAL_DAY_OPTIONS[0]).toBe(1 / 1440);
    expect(SKILL_WORKSHOP_SCAN_INTERVAL_DAY_OPTIONS.slice(-3)).toEqual([1, 3, 7]);
    expect(DEFAULT_SKILL_WORKSHOP_SCAN_INTERVAL_DAYS).toBe(1);
  });
});

// 原 `backfillEmptyAgentModels assigns the current default model to empty agents only`
// 于 2026-10-26 删除：该方法连同 main.ts 里的启动调用一起下线（`agents.model` 空
// 现在的语义是「这个员工跟随 auto」，回填会让那条口径每次重启就作废，见
// coworkStore.ts 里那段说明）。

test('session projection notifications cover creation, fork and listener disposal after commit', () => {
  const events: SessionProjectionChanges[] = [];
  const unsubscribe = store.onSessionProjectionChanges(changes => {
    expect(db.inTransaction).toBe(false);
    events.push(changes);
  });
  const source = store.createSession('Source', '/tmp');
  const fork = store.forkSession({ sourceSessionId: source.id });
  expect(events.map(event => event.changedSessionIds)).toEqual([[source.id], [fork.id]]);
  unsubscribe();
  store.updateSession(source.id, { title: 'After unsubscribe' });
  expect(events).toHaveLength(2);
});

test('projection notifications follow actual changes, including forced touches and backward user times', () => {
  insertSession('projection', 'main', 'Original', 1000);
  const events: SessionProjectionChanges[] = [];
  store.onSessionProjectionChanges(changes => events.push(changes));
  store.updateSession('projection', { status: 'idle' });
  store.updateSession('projection', { modelOverride: 'other' });
  store.addMessage('projection', { type: 'assistant', content: 'stream' });
  store.addMessage('projection', { type: 'tool_use', content: 'tool' });
  store.setSessionPinned('projection', true);
  expect(events).toHaveLength(0);
  store.updateSession('projection', { title: 'Renamed' });
  expect(store.getSession('projection')?.updatedAt).toBe(1000);
  store.updateSession('projection', {}, { touchUpdatedAt: true });
  store.addMessage('projection', { type: 'user', content: 'backwards' }, 500.25);
  expect(store.getSession('projection')?.updatedAt).toBe(500.25);
  store.updateSession('projection', { status: 'completed' });
  expect(events.map(event => event.changedSessionIds)).toEqual(
    Array.from({ length: 4 }, () => ['projection']),
  );
});

test.each([true, false])('insertMessageBeforeId notifies once with existing target=%s', existing => {
  insertSession('insert-projection', 'main', 'Original', 1000);
  if (existing) insertMessage('target', 'insert-projection', 'assistant', 'reply', null, 1);
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  store.insertMessageBeforeId('insert-projection', 'target', { type: 'user', content: 'prompt' });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener.mock.calls[0][0].changedSessionIds).toEqual(['insert-projection']);
});

test.each([true, false])('history replacement only notifies newer fractional user times (conversation=%s)', conversation => {
  insertSession('history-projection', 'main', 'Original', 5000);
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  const replace = (timestamp: number) => {
    if (conversation) {
      store.replaceConversationMessages('history-projection', [{ role: 'user', text: 'prompt', timestamp }]);
    } else {
      store.replaceSessionMessages('history-projection', [{ type: 'user', content: 'prompt', timestamp }]);
    }
  };
  replace(3000.25);
  expect(listener).not.toHaveBeenCalled();
  replace(6000.75);
  expect(store.getSession('history-projection')?.updatedAt).toBe(6000.75);
  expect(listener).toHaveBeenCalledTimes(1);
});

test('resetRunningSessions batches changed projections and leaves no-op reset silent', () => {
  insertSession('reset-a', 'main', 'A', 1);
  insertSession('reset-b', 'main', 'B', 1);
  db.prepare("UPDATE cowork_sessions SET status = 'running'").run();
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  expect(store.resetRunningSessions()).toBe(2);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener.mock.calls[0][0].changedSessionIds.sort()).toEqual(['reset-a', 'reset-b']);
  expect(store.resetRunningSessions()).toBe(0);
  expect(listener).toHaveBeenCalledTimes(1);
});

// 2026-12-02 改判：硬杀（会话仍是 running）与正常退出打断（会话已是 idle）走同一条补标
// 路径。此前 resetRunningSessions 抢先补一条只带 kind 的中性灰字，随后启动对账的
// markInterruptedTurns 见「本轮已有 InterruptedTurn」就跳过 —— 硬杀场景永远只落灰字，
// 没有 warning 组件也没有重试入口（诊断包 b4a96931 同机现场「[任务被中断]…」）。
test('resetRunningSessions 只复位状态；硬杀打断的轮由 markInterruptedTurns 补可重试报错', () => {
  // A turn never ends on a tool_use — that shape means the process died while
  // the tool was still running (2026-09-21: an app restart swallowed a
  // `node convert.js` result and the next turn had no way to know).
  insertSession('cut-mid-tool', 'main', 'A', 1);
  store.addMessage('cut-mid-tool', { type: 'user', content: '做一个pptx' });
  store.addMessage('cut-mid-tool', { type: 'tool_use', content: 'Using tool: exec' });
  // A completed turn ends on an assistant message and must stay unmarked.
  insertSession('ended-clean', 'main', 'B', 1);
  store.addMessage('ended-clean', { type: 'assistant', content: '已完成' });
  db.prepare("UPDATE cowork_sessions SET status = 'running'").run();

  // 启动顺序与 main.ts initApp 一致：先复位，再补标。
  expect(store.resetRunningSessions()).toBe(2);
  // 复位本身不落任何标记 —— 灰字不能抢在补标之前落库。
  const afterReset = db.prepare(
    'SELECT COUNT(*) AS count FROM cowork_messages WHERE session_id = ?',
  ).get('cut-mid-tool') as { count: number };
  expect(afterReset.count).toBe(2);
  expect(store.markInterruptedTurns()).toEqual(['cut-mid-tool']);

  const marked = lastRowOf('cut-mid-tool');
  expect(marked?.type).toBe('system');
  const metadata = JSON.parse(marked?.metadata ?? '{}') as Record<string, unknown>;
  expect(metadata.kind).toBe(CoworkSystemMessageKind.InterruptedTurn);
  expect(metadata.isError).toBe(true);
  expect(metadata.errorKey).toBe(CoworkErrorI18nKey.TurnInterruptedByAppRestart);
  // 旧的中性灰字不应再出现。
  expect(marked?.content).not.toContain('[任务被中断]');
  // 补标会把会话标成 error：左侧列表的红叉与其它失败轮同一个样子。
  expect(store.getSession('cut-mid-tool')?.status).toBe('error');

  const clean = lastRowOf('ended-clean');
  expect(clean?.type).toBe('assistant');
  expect(clean?.metadata).toBeNull();
});

// ---------------------------------------------------------------------------
// markInterruptedTurns —— 被应用退出打断、没出结果的对话轮补「可重试」的报错
//（2026-12-01 诊断包 4eab20b0「任务没产出就完成了？」）
// ---------------------------------------------------------------------------

/** 取会话最后一条消息的原始行。函数声明（有提升）：上方 resetRunningSessions 的用例也要用它。 */
function lastRowOf(id: string) {
  return db.prepare(
    'SELECT type, content, metadata FROM cowork_messages WHERE session_id = ? ORDER BY sequence DESC LIMIT 1',
  ).get(id) as { type: string; content: string; metadata: string | null } | undefined;
}

const lastMetadataOf = (id: string) => JSON.parse(lastRowOf(id)?.metadata ?? '{}') as Record<string, unknown>;

test('markInterruptedTurns 补报错：正常退出打断的轮（会话已是 idle，尾部 thinking + tool_use）', () => {
  // 现场 4eab20b0 的真实形状：退出流程 stopSession 把会话改成 idle，
  // resetRunningSessions 只扫 running → 一条标记都没有。
  insertSession('quit-cut', 'main', 'A', 1);
  store.addMessage('quit-cut', { type: 'user', content: '结合视频写个朋友圈文案' });
  store.addMessage('quit-cut', {
    type: 'assistant',
    content: '用户要结合视频写朋友圈文案。需要先看视频内容。',
    metadata: { isThinking: true, isStreaming: false, isFinal: true },
  });
  store.addMessage('quit-cut', {
    type: 'tool_use',
    content: 'Using tool: exec',
    metadata: { toolName: 'exec', toolInput: { command: 'Get-ChildItem' } },
  });

  expect(store.markInterruptedTurns()).toEqual(['quit-cut']);

  const marked = lastRowOf('quit-cut');
  expect(marked?.type).toBe('system');
  const metadata = lastMetadataOf('quit-cut');
  expect(metadata.errorKey).toBe(CoworkErrorI18nKey.TurnInterruptedByAppRestart);
  expect(metadata.isError).toBe(true);
  expect(metadata.error).toBe(marked?.content);
  expect(metadata.kind).toBe(CoworkSystemMessageKind.InterruptedTurn);
  // 没有任何东西会替用户补跑这一轮 —— 报错必须带「重试」出路。
  expect(marked?.content).toContain('重试');
  // 左侧列表的红叉只认会话状态。
  expect(store.getSession('quit-cut')?.status).toBe('error');
});

test('markInterruptedTurns 补的那条时间戳回填为被打断那一刻，不含停机时间', () => {
  // turn 头耗时 = user 消息 → 本轮最后一条消息。用补标时刻的话，用户第二天才开机
  // 就会看到「执行失败 · 16h」，而那一轮其实只跑了 4m 27s。
  const startedAt = Date.UTC(2026, 10, 30, 10, 22, 10); // 2026-12-01 18:22:10 北京时间
  const cutAt = startedAt + 267_044;                    // 4m 27s 后被打断
  const reopenedNextDay = cutAt + 20 * 60 * 60 * 1000;
  insertSession('quit-ts', 'main', 'A', 1);
  store.addMessage('quit-ts', { type: 'user', content: '写个文案' }, startedAt);
  store.addMessage('quit-ts', { type: 'tool_use', content: 'Using tool: exec' }, cutAt);

  const realNow = Date.now;
  Date.now = () => reopenedNextDay;
  try {
    expect(store.markInterruptedTurns()).toEqual(['quit-ts']);
  } finally {
    Date.now = realNow;
  }

  const notice = store.getRecentSessionMessages('quit-ts', 1)[0];
  expect(notice.timestamp).toBe(cutAt);
  expect(notice.timestamp - startedAt).toBe(267_044);
});

test('markInterruptedTurns 幂等：同一会话再跑一次不重复补', () => {
  insertSession('quit-idem', 'main', 'A', 1);
  store.addMessage('quit-idem', { type: 'user', content: '做个pptx' });
  store.addMessage('quit-idem', { type: 'tool_use', content: 'Using tool: exec' });

  expect(store.markInterruptedTurns()).toEqual(['quit-idem']);
  expect(store.markInterruptedTurns()).toEqual([]);
  expect(db.prepare("SELECT COUNT(*) AS n FROM cowork_messages WHERE session_id = 'quit-idem'").get()
    .valueOf().n).toBe(3);
});

test('markInterruptedTurns：尾部只有已收尾的 thinking（模型卡在想和做之间）也算被打断', () => {
  // 现场 18:24:48 → 18:26:37 那一分半模型毫无输出；退出再早几秒就是这个形状。
  insertSession('quit-thinking', 'main', 'A', 1);
  store.addMessage('quit-thinking', { type: 'user', content: '写个文案' });
  store.addMessage('quit-thinking', {
    type: 'assistant',
    content: '先检查文件存在。',
    metadata: { isThinking: true, isFinal: true },
  });

  expect(store.markInterruptedTurns()).toEqual(['quit-thinking']);
});

test('markInterruptedTurns 不误伤：用户亲手点停止的轮', () => {
  // 与被打断的轮尾部形状一模一样，靠 stopSession 落的 stoppedByUser 区分。
  insertSession('user-stopped', 'main', 'A', 1);
  store.addMessage('user-stopped', { type: 'user', content: '做个pptx' });
  store.addMessage('user-stopped', {
    type: 'tool_use',
    content: 'Using tool: exec',
    metadata: { toolName: 'exec', stoppedByUser: true },
  });

  expect(store.markInterruptedTurns()).toEqual([]);
  expect(lastRowOf('user-stopped')?.type).toBe('tool_use');
  expect(store.getSession('user-stopped')?.status).toBe('idle');
});

test('markInterruptedTurns 不误伤：正常跑完的轮 / 已落过报错的轮 / 定时任务会话', () => {
  // 正常收尾：尾部是有正文的 assistant。
  insertSession('ok-turn', 'main', 'A', 1);
  store.addMessage('ok-turn', { type: 'user', content: '你好' });
  store.addMessage('ok-turn', { type: 'assistant', content: '你好！有什么可以帮你' });

  // 已落过报错：再补一条是同一件事报两遍。
  insertSession('failed-turn', 'main', 'B', 1);
  store.addMessage('failed-turn', { type: 'user', content: '查天气' });
  store.addMessage('failed-turn', {
    type: 'tool_use',
    content: 'Using tool: exec',
    metadata: { toolName: 'exec', isError: true, errorKey: CoworkErrorI18nKey.ModelRequestFailed },
  });

  // 定时任务会话：各有各的终态对账。
  insertSession('cron-turn', 'main', 'C', 1);
  db.prepare("UPDATE cowork_sessions SET scheduled_task_id = 'job-1' WHERE id = 'cron-turn'").run();
  store.addMessage('cron-turn', { type: 'user', content: '每日早报' });
  store.addMessage('cron-turn', { type: 'tool_use', content: 'Using tool: exec' });

  // 尾部是工具结果（工具跑完了，只是没有后续正文）—— 不是「工具还在跑」的形状。
  insertSession('tool-done', 'main', 'D', 1);
  store.addMessage('tool-done', { type: 'user', content: '读文件' });
  store.addMessage('tool-done', { type: 'tool_use', content: 'Using tool: read' });
  store.addMessage('tool-done', { type: 'tool_result', content: '文件内容' });

  expect(store.markInterruptedTurns()).toEqual([]);
  for (const id of ['ok-turn', 'failed-turn', 'cron-turn', 'tool-done']) {
    expect(store.getSession(id)?.status).toBe('idle');
  }
  expect(lastRowOf('failed-turn')?.type).toBe('tool_use');
});

test('markInterruptedTurns 不误伤：本轮已收尾的三种标记各自独立生效', () => {
  // 每种排除项单独钉一根钉子：标记落在**本轮靠前**的消息上，尾部仍是裸的 tool_use
  // —— 去掉任何一条排除项，对应的会话都会被误补。
  const cases: Array<[id: string, metadata: Record<string, unknown>]> = [
    // 只有 isError（没带 errorKey）。
    ['only-is-error', { isError: true }],
    // 只有 errorKey（没带 isError）。
    ['only-error-key', { errorKey: CoworkErrorI18nKey.ModelRequestFailed }],
    // 只有 metadata.error 文本。
    ['only-error-text', { error: '模型请求失败' }],
    // 旧版已经补过的中性告知（只有 kind，没有 errorKey）。
    ['legacy-interrupted', { kind: CoworkSystemMessageKind.InterruptedTurn }],
    // 用户亲手停的（标记打在工具调用上，后面还可以再跟一条思考）。
    ['user-stopped-early', { stoppedByUser: true }],
  ];
  for (const [id, metadata] of cases) {
    insertSession(id, 'main', 'A', 1);
    store.addMessage(id, { type: 'user', content: '做一个pptx' });
    store.addMessage(id, { type: 'tool_use', content: 'Using tool: exec', metadata });
    store.addMessage(id, {
      type: 'assistant',
      content: '正在处理',
      metadata: { isThinking: true, isFinal: true },
    });
  }

  expect(store.markInterruptedTurns()).toEqual([]);
  for (const [id] of cases) {
    expect(lastRowOf(id)?.type, id).toBe('assistant');
    expect(store.getSession(id)?.status, id).toBe('idle');
  }
});

test('markInterruptedTurns 排除项要扫本轮全部消息：尾部裸 tool_use 之前有报错的轮不补', () => {
  // 报错落在本轮靠前（例如自愈链失败后引擎又在同一轮起了新尝试），尾部又跟了一条
  // 裸 tool_use —— 这一轮已经以失败收场过，不能再补一条。
  insertSession('error-then-tool', 'main', 'A', 1);
  store.addMessage('error-then-tool', { type: 'user', content: '查天气' });
  store.addMessage('error-then-tool', {
    type: 'system',
    content: '当前余额不足',
    metadata: { isError: true, error: '当前余额不足', errorKey: CoworkErrorI18nKey.CreditQuotaExhausted },
  });
  store.addMessage('error-then-tool', { type: 'tool_use', content: 'Using tool: exec' });

  expect(store.markInterruptedTurns()).toEqual([]);
  expect(lastRowOf('error-then-tool')?.type).toBe('tool_use');
  expect(store.getSession('error-then-tool')?.status).toBe('idle');
});

// ---------------------------------------------------------------------------
// markInterruptedTurns 存量升级（2026-12-02）：旧版只落了中性灰字的轮 → 原地改成报错条
// ---------------------------------------------------------------------------

/** 旧版 resetRunningSessions 落的灰字：只带 kind，没有 error / errorKey。 */
const addLegacyGrayNotice = (id: string) => {
  store.addMessage(id, {
    type: 'system',
    content: '[任务被中断] 上一轮任务执行到一半时应用退出了，这一轮没有跑完（工具结果没有返回）。可以回复「继续」让我接着做。',
    metadata: { kind: CoworkSystemMessageKind.InterruptedTurn },
  });
};

test('存量升级：尾部是旧灰字（前面是裸 tool_use）→ 原地改成可重试报错，不新增消息', () => {
  insertSession('legacy-gray', 'main', 'A', 1);
  store.addMessage('legacy-gray', { type: 'user', content: '做说唱歌曲' });
  store.addMessage('legacy-gray', { type: 'tool_use', content: 'Using tool: exec' });
  addLegacyGrayNotice('legacy-gray');
  const countBefore = db.prepare(
    'SELECT COUNT(*) AS count FROM cowork_messages WHERE session_id = ?',
  ).get('legacy-gray') as { count: number };

  expect(store.markInterruptedTurns()).toEqual(['legacy-gray']);

  // 原地改：消息条数不变，灰字那一行自己变成了报错条。
  const countAfter = db.prepare(
    'SELECT COUNT(*) AS count FROM cowork_messages WHERE session_id = ?',
  ).get('legacy-gray') as { count: number };
  expect(countAfter.count).toBe(countBefore.count);
  const last = lastRowOf('legacy-gray');
  expect(last?.type).toBe('system');
  expect(last?.content).not.toContain('[任务被中断]');
  const metadata = JSON.parse(last?.metadata ?? '{}') as Record<string, unknown>;
  expect(metadata.errorKey).toBe(CoworkErrorI18nKey.TurnInterruptedByAppRestart);
  expect(metadata.isError).toBe(true);
  expect(store.getSession('legacy-gray')?.status).toBe('error');

  // 幂等：升级后它已带 errorKey，落入排除项，再跑不会重复处理。
  expect(store.markInterruptedTurns()).toEqual([]);
});

test('存量升级：灰字前面是已收尾的 thinking 同样算被打断的形状', () => {
  insertSession('legacy-thinking', 'main', 'A', 1);
  store.addMessage('legacy-thinking', { type: 'user', content: '做说唱歌曲' });
  store.addMessage('legacy-thinking', {
    type: 'assistant',
    content: '用户要做说唱歌曲，先读技能',
    metadata: { isThinking: true, isFinal: true },
  });
  addLegacyGrayNotice('legacy-thinking');

  expect(store.markInterruptedTurns()).toEqual(['legacy-thinking']);
  expect(lastMetadataOf('legacy-thinking').errorKey).toBe(CoworkErrorI18nKey.TurnInterruptedByAppRestart);
});

// ---------------------------------------------------------------------------
// markInterruptedTurns 形态 C（2026-12-03 诊断包 26081fbc「你好」）：零产出被打断的轮
//
// 引擎 14:09:05 才发出模型请求，14:09:40 用户退出应用 —— 模型一个字都没回来，库里本轮
// 只有那条 user 消息。前两种形态靠尾部形状认，这一种形状上与「刚发出去、还没开始跑」
// 没有区别，所以由退出流程当场在 user 消息上落 cutOffByAppQuit，对账只认标记。
// ---------------------------------------------------------------------------

test('形态 C：零产出被退出打断的轮（库里只有 user）→ 补可重试报错', () => {
  // 取自诊断包 messages.jsonl 的原值：user 消息 14:06:38，用户 14:09:40 确认退出。
  const askedAt = 1796277998109;
  const cutOffAt = 1796278180771;
  insertSession('zero-output', 'main', 'A', 1);
  store.addMessage('zero-output', {
    type: 'user',
    content: '你好',
    metadata: { cutOffByAppQuit: true, cutOffAt },
  }, askedAt);

  expect(store.markInterruptedTurns()).toEqual(['zero-output']);

  const marked = lastRowOf('zero-output');
  expect(marked?.type).toBe('system');
  const metadata = JSON.parse(marked?.metadata ?? '{}') as Record<string, unknown>;
  expect(metadata.errorKey).toBe(CoworkErrorI18nKey.TurnInterruptedByAppRestart);
  expect(metadata.isError).toBe(true);
  expect(store.getSession('zero-output')?.status).toBe('error');
  // 报错的时间戳 = 被打断的那一刻（不含停机时间）。
  const row = db.prepare('SELECT created_at FROM cowork_messages WHERE session_id = ? ORDER BY sequence DESC LIMIT 1')
    .get('zero-output') as { created_at: number };
  expect(row.created_at).toBe(cutOffAt);

  // 幂等。
  expect(store.markInterruptedTurns()).toEqual([]);
});

test('形态 C 不误伤：没有退出打断标记的 user 尾部不动（可能只是还没开始跑）', () => {
  insertSession('user-tail-unmarked', 'main', 'A', 1);
  store.addMessage('user-tail-unmarked', { type: 'user', content: '你好' });

  expect(store.markInterruptedTurns()).toEqual([]);
  expect(lastRowOf('user-tail-unmarked')?.type).toBe('user');
  expect(store.getSession('user-tail-unmarked')?.status).toBe('idle');
});

test('形态 C：用户手停优先 —— 同时带 stoppedByUser 的轮不补报错', () => {
  insertSession('zero-output-stopped', 'main', 'A', 1);
  store.addMessage('zero-output-stopped', {
    type: 'user',
    content: '你好',
    metadata: { cutOffByAppQuit: true, stoppedByUser: true },
  });

  expect(store.markInterruptedTurns()).toEqual([]);
  expect(lastRowOf('zero-output-stopped')?.type).toBe('user');
});

test('形态 C：cutOffAt 缺失时退回 user 消息的时间戳', () => {
  insertSession('zero-output-no-at', 'main', 'A', 1);
  store.addMessage('zero-output-no-at', {
    type: 'user',
    content: '你好',
    metadata: { cutOffByAppQuit: true },
  });

  expect(store.markInterruptedTurns()).toEqual(['zero-output-no-at']);
  const row = db.prepare('SELECT created_at FROM cowork_messages WHERE session_id = ? ORDER BY sequence DESC LIMIT 1')
    .get('zero-output-no-at') as { created_at: number };
  const userRow = db.prepare('SELECT created_at FROM cowork_messages WHERE session_id = ? AND type = ?')
    .get('zero-output-no-at', 'user') as { created_at: number };
  expect(row.created_at).toBe(userRow.created_at);
});

test('存量升级不误伤：灰字前面不是被打断形状的轮不动', () => {
  // 工具跑完了，只差后续正文 —— 不是「进程死在工具还在跑」的形状。
  insertSession('gray-after-tool-result', 'main', 'A', 1);
  store.addMessage('gray-after-tool-result', { type: 'user', content: '做一个pptx' });
  store.addMessage('gray-after-tool-result', { type: 'tool_use', content: 'Using tool: read' });
  store.addMessage('gray-after-tool-result', { type: 'tool_result', content: '文件内容' });
  addLegacyGrayNotice('gray-after-tool-result');

  // 灰字前有最终正文：那一轮其实已经收尾。
  insertSession('gray-after-final', 'main', 'B', 1);
  store.addMessage('gray-after-final', { type: 'user', content: '做一个pptx' });
  store.addMessage('gray-after-final', { type: 'assistant', content: '已经做完了', metadata: { isFinal: true } });
  addLegacyGrayNotice('gray-after-final');

  // 灰字前已经落过报错：那一轮早已以失败收场，不改。
  insertSession('gray-after-error', 'main', 'C', 1);
  store.addMessage('gray-after-error', { type: 'user', content: '查天气' });
  store.addMessage('gray-after-error', {
    type: 'system',
    content: '当前余额不足',
    metadata: { isError: true, error: '当前余额不足', errorKey: CoworkErrorI18nKey.CreditQuotaExhausted },
  });
  store.addMessage('gray-after-error', { type: 'tool_use', content: 'Using tool: exec' });
  addLegacyGrayNotice('gray-after-error');

  // 会话里只有一条灰字，前面什么都没有。
  insertSession('gray-only', 'main', 'D', 1);
  addLegacyGrayNotice('gray-only');

  expect(store.markInterruptedTurns()).toEqual([]);
  for (const id of ['gray-after-tool-result', 'gray-after-final', 'gray-after-error', 'gray-only']) {
    const last = lastRowOf(id);
    expect(last?.content, id).toContain('[任务被中断]');
    expect(JSON.parse(last?.metadata ?? '{}').errorKey, id).toBeUndefined();
    expect(store.getSession(id)?.status, id).toBe('idle');
  }
});

test('存量升级：灰字之后用户又发了消息的不动 —— 那一轮已是历史', () => {
  // 灰字不在尾部：候选 SQL 的「最后一条是 system/tool_use/assistant」就不会选中，
  // 即使选中也会因尾型不符而跳过。旧行为保持不变。
  insertSession('gray-moved-on', 'main', 'A', 1);
  store.addMessage('gray-moved-on', { type: 'user', content: '做说唱歌曲' });
  store.addMessage('gray-moved-on', { type: 'tool_use', content: 'Using tool: exec' });
  addLegacyGrayNotice('gray-moved-on');
  store.addMessage('gray-moved-on', { type: 'user', content: '算了，换个话题' });
  store.addMessage('gray-moved-on', { type: 'assistant', content: '好的', metadata: { isFinal: true } });

  expect(store.markInterruptedTurns()).toEqual([]);
  expect(store.getSession('gray-moved-on')?.status).toBe('idle');
});

test('存量升级不误伤：灰字之前的本轮里有 stoppedByUser 的轮不动', () => {
  insertSession('gray-user-stopped', 'main', 'A', 1);
  store.addMessage('gray-user-stopped', { type: 'user', content: '做说唱歌曲' });
  store.addMessage('gray-user-stopped', { type: 'tool_use', content: 'Using tool: exec', metadata: { stoppedByUser: true } });
  addLegacyGrayNotice('gray-user-stopped');

  expect(store.markInterruptedTurns()).toEqual([]);
  expect(lastRowOf('gray-user-stopped')?.content).toContain('[任务被中断]');
});

test('存量升级端到端：升级前渲染层没有报错条，升级后弹 warning 且重试载荷是原用户消息', async () => {
  // 渲染层与主进程各有一份 CoworkMessage 类型，结构兼容；这里故意原样透传。
  const { resolveActiveCoworkError } = await import('../renderer/components/cowork/coworkActiveError');
  insertSession('legacy-e2e', 'main', 'A', 1);
  store.addMessage('legacy-e2e', { type: 'user', content: '做说唱歌曲' });
  store.addMessage('legacy-e2e', {
    type: 'assistant',
    content: '用户要做说唱歌曲，先读技能',
    metadata: { isThinking: true, isFinal: true },
  });
  store.addMessage('legacy-e2e', { type: 'tool_use', content: 'Using tool: read' });
  addLegacyGrayNotice('legacy-e2e');

  // 升级前：就是用户截图里的样子 —— 只有一行灰字，没有任何 warning。
  const before = store.getSessionMessages('legacy-e2e') as unknown as Parameters<typeof resolveActiveCoworkError>[0];
  expect(resolveActiveCoworkError(before)).toBeNull();

  expect(store.markInterruptedTurns()).toEqual(['legacy-e2e']);

  const after = store.getSessionMessages('legacy-e2e') as unknown as Parameters<typeof resolveActiveCoworkError>[0];
  const active = resolveActiveCoworkError(after);
  expect(active).not.toBeNull();
  expect(active?.retryPrompt).toContain('做说唱歌曲');
  // 旧灰字那一行被 warning 接管，不再在对话流里重复显示。
  expect(active?.suppressedMessageIds).toEqual([after[after.length - 1].id]);
  expect(active?.title).not.toContain('[任务被中断]');
});

test('markInterruptedTurns 只看最后一轮：上一轮被打断、用户后来又发了新消息的不补', () => {
  // 旧轮之后对话已推进 —— 那轮已是历史，不该在输入框上方弹报错。
  insertSession('moved-on', 'main', 'A', 1);
  store.addMessage('moved-on', { type: 'user', content: '第一个任务' });
  store.addMessage('moved-on', { type: 'tool_use', content: 'Using tool: exec' });
  store.addMessage('moved-on', { type: 'user', content: '第二个任务' });
  store.addMessage('moved-on', { type: 'assistant', content: '第二个任务做完了' });

  expect(store.markInterruptedTurns()).toEqual([]);
});

test('subagent upsert notifies creation and actual repeated running timestamp writes', () => {
  insertSession('parent-projection');
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  const options = {
    id: 'child-projection',
    parentSessionId: 'parent-projection',
    childSessionKey: 'child-key',
    title: 'Child',
    agentId: 'main',
  };
  store.upsertSubagentChildSession(options);
  db.prepare('UPDATE cowork_sessions SET updated_at = 1 WHERE id = ?').run(options.id);
  store.upsertSubagentChildSession(options);
  expect(listener).toHaveBeenCalledTimes(2);
  expect(listener.mock.calls.map(call => call[0].changedSessionIds)).toEqual([[options.id], [options.id]]);
});

/**
 * 物化的子 agent 会话只应活在主会话的右侧「子智能体」面板里，不该以平级会话的
 * 身份出现在会话列表（见 coworkStore.ts 的 VISIBLE_SESSION_PREDICATE）。
 */
test('materialized subagent child sessions are hidden from the session lists', () => {
  insertSession('visible-parent', 'main', 'Parent task');
  insertSession('visible-plain', 'main', 'Plain task');
  store.upsertSubagentChildSession({
    id: 'hidden-child',
    parentSessionId: 'visible-parent',
    childSessionKey: 'agent:helper:subagent:run-1',
    title: 'Child task',
    agentId: 'main',
  });

  // 无 agentId 分支
  const allIds = store.listSessions(50, 0).map(session => session.id);
  expect(allIds).toEqual(expect.arrayContaining(['visible-parent', 'visible-plain']));
  expect(allIds).not.toContain('hidden-child');
  expect(store.countSessions()).toBe(2);
  // 带 agentId 分支
  expect(store.listSessions(50, 0, 'main').map(session => session.id)).not.toContain('hidden-child');
  expect(store.countSessions('main')).toBe(2);
  // 搜索两个分支
  expect(store.searchSessions({ query: 'Child', limit: 50, offset: 0 })).toEqual([]);
  expect(store.searchSessions({ query: 'Child', limit: 50, offset: 0, agentId: 'main' })).toEqual([]);
  expect(store.countSearchSessions({ query: 'Child' })).toBe(0);
  expect(store.countSearchSessions({ query: 'Child', agentId: 'main' })).toBe(0);
  // library 历史回填走的是遍历口径，仍要能拿到它
  expect(
    store.listSessions(50, 0, undefined, { includeSubagentChildren: true }).map(session => session.id),
  ).toContain('hidden-child');
});

/** fork 出来的会话同样 parent 非空，但它是用户主动建的，必须留在列表里。 */
test('forked sessions stay visible in the session lists', () => {
  insertSession('fork-source', 'main', 'Fork source');
  const fork = store.forkSession({ sourceSessionId: 'fork-source' });

  expect(store.listSessions(50, 0).map(session => session.id)).toContain(fork.id);
  expect(store.countSessions()).toBe(2);
  expect(store.searchSessions({ query: '分支', limit: 50, offset: 0 }).map(session => session.id))
    .toContain(fork.id);
});

test('outer session transaction publishes final values once and drops rollback or reverted writes', () => {
  insertSession('transaction-projection', 'main', 'Original', 1000);
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  store.runSessionTransaction(() => {
    store.updateSession('transaction-projection', { title: 'Temporary' });
    store.runSessionTransaction(() => store.updateSession('transaction-projection', { title: 'Original' }));
    expect(listener).not.toHaveBeenCalled();
  });
  expect(listener).not.toHaveBeenCalled();
  expect(() => store.runSessionTransaction(() => {
    store.updateSession('transaction-projection', { title: 'Rolled back' });
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(store.getSession('transaction-projection')?.title).toBe('Original');
  expect(listener).not.toHaveBeenCalled();
  store.runSessionTransaction(() => {
    store.updateSession('transaction-projection', { title: 'Committed' });
    store.addMessage('transaction-projection', { type: 'user', content: 'New' }, 2000);
    expect(listener).not.toHaveBeenCalled();
  });
  expect(listener).toHaveBeenCalledTimes(1);
});

test.each([false, true])('single and batch deletions publish unique artifact/session IDs once (batch=%s)', batch => {
  insertSession('delete-a');
  insertSession('delete-b');
  db.prepare('INSERT INTO library_artifact_sessions (artifact_id, session_id) VALUES (?, ?)').run('shared-file', 'delete-a');
  db.prepare('INSERT INTO library_artifact_sessions (artifact_id, session_id) VALUES (?, ?)').run('shared-file', 'delete-b');
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  if (batch) store.deleteSessions(['delete-a', 'delete-a', 'delete-b']);
  else store.deleteSession('delete-a');
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener.mock.calls[0][0]).toEqual({
    changedSessionIds: [],
    deletedSessionIds: batch ? ['delete-a', 'delete-b'] : ['delete-a'],
    affectedArtifactIds: ['shared-file'],
  });
});

test.each([false, true])('agent transaction preserves deleted artifact IDs (orphan cleanup=%s)', orphanCleanup => {
  if (!orphanCleanup) store.createAgent({ id: 'projection-agent', name: 'Agent' });
  insertSession('agent-session', 'projection-agent');
  db.prepare('INSERT INTO library_artifact_sessions (artifact_id, session_id) VALUES (?, ?)').run('agent-file', 'agent-session');
  const listener = vi.fn(changes => {
    expect(db.inTransaction).toBe(false);
    expect(store.getSession('agent-session')).toBeNull();
    expect(Boolean(store.getAgent('projection-agent'))).toBe(orphanCleanup);
    return changes;
  });
  store.onSessionProjectionChanges(listener);
  if (orphanCleanup) store.createAgent({ id: 'projection-agent', name: 'Agent' });
  else expect(store.deleteAgent('projection-agent')).toBe(true);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener.mock.calls[0][0]).toEqual({
    changedSessionIds: [],
    deletedSessionIds: ['agent-session'],
    affectedArtifactIds: ['agent-file'],
  });
});

// ---------------------------------------------------------------------------
// 定时任务归属（2026-09-28 用户报障）
//
// 场景：定时任务跑完把结果播报进一个 IM 会话（科技早报 → 钉钉私聊），用户在钉钉
// 里看的正是那个会话，输入框底部要显示任务真正在跑的模型，而不是 Auto。IM 会话
// 自己的 model_override 是空的，scheduled_task_id 又必须留空（留空是为了保住钉钉
// 图标和平台标签，见 AgentTaskRow 的三元判），所以归属只能落在独立的一列上。
// ---------------------------------------------------------------------------

test('records which cron task an IM session carries, readable from both paths', () => {
  const session = store.createSession('[钉钉] 私聊', '/tmp', '', 'local', [], 'main');

  store.setSessionAttributedTaskId(session.id, 'job-keji');

  // 两条读路径都要带上：会话详情（getSession —— 输入框用的就是它）与列表。
  expect(store.getSession(session.id)?.attributedTaskId).toBe('job-keji');
  expect(store.listSessions().find((item) => item.id === session.id)?.attributedTaskId)
    .toBe('job-keji');
});

test('attribution never touches scheduled_task_id', () => {
  const session = store.createSession('[钉钉] 私聊', '/tmp', '', 'local', [], 'main');

  store.setSessionAttributedTaskId(session.id, 'job-keji');

  // 一旦写进 scheduled_task_id，侧边栏就把这个钉钉会话当成任务会话，钉钉图标和
  // 平台标签一起消失 —— 所以归属必须是另一个字段。
  expect(store.getSession(session.id)?.scheduledTaskId ?? null).toBeNull();
});

test('a task-owned session keeps its own binding while also carrying an attribution', () => {
  const own = store.createSession(
    '[定时] job-keji', '/tmp', '', 'local', [], 'main', '',
    { scheduledTaskId: 'job-keji' },
  );

  store.setSessionAttributedTaskId(own.id, 'job-other');

  const reloaded = store.getSession(own.id);
  expect(reloaded?.scheduledTaskId).toBe('job-keji');
  expect(reloaded?.attributedTaskId).toBe('job-other');
});

test('a later announcement from another task replaces the attribution', () => {
  const session = store.createSession('[钉钉] 私聊', '/tmp', '', 'local', [], 'main');
  store.setSessionAttributedTaskId(session.id, 'job-keji');
  store.setSessionAttributedTaskId(session.id, 'job-gucheng');

  // 输入框底部只有一个位置，显示最近播报的那个任务。
  expect(store.getSession(session.id)?.attributedTaskId).toBe('job-gucheng');
});

test('blank ids neither throw nor clear an existing attribution', () => {
  const session = store.createSession('[钉钉] 私聊', '/tmp', '', 'local', [], 'main');
  store.setSessionAttributedTaskId(session.id, 'job-keji');

  expect(() => {
    store.setSessionAttributedTaskId(session.id, '   ');
    store.setSessionAttributedTaskId('', 'job-other');
  }).not.toThrow();
  expect(store.getSession(session.id)?.attributedTaskId).toBe('job-keji');
});

test('re-attributing the same task does not write the row again', () => {
  const session = store.createSession('[钉钉] 私聊', '/tmp', '', 'local', [], 'main');
  // 会话投影只含 title/agentId/createdAt/updatedAt，写归属本来就不会产生投影通知，
  // 所以这里数的是**真正落库的行数**（连接级 total_changes），不是通知次数。
  const writeCount = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;

  const before = writeCount();
  store.setSessionAttributedTaskId(session.id, 'job-keji');
  const afterFirst = writeCount();
  // ChannelSessionSync 的轮询每 10 秒对同一个 run 重新归属一次（实机日志见
  // setSessionAttributedTaskId 的注释），后两次是同值，不该再落一行。
  store.setSessionAttributedTaskId(session.id, 'job-keji');
  store.setSessionAttributedTaskId(session.id, 'job-keji');

  expect(afterFirst).toBeGreaterThan(before);
  expect(writeCount()).toBe(afterFirst);
});

// 2026-11-06 客户实机：定时任务列表行写「当前余额不足」，点进去的运行历史弹窗却写
// 「模型这一轮没有生成回复」。弹窗手里只有引擎给的 run sessionKey，靠这条反查回到
// 真正落库的 IM 会话（里面才有客户端写的 system 报错）；查不到就只能让引擎现造一份
// 只有 user/assistant 的 transient 会话，两句话就对不上了。
test('attributes are readable back to a session id', () => {
  const session = store.createSession('[钉钉] 私聊', '/tmp', '', 'local', [], 'main');
  store.setSessionAttributedTaskId(session.id, 'job-keji');

  expect(store.getSessionIdByAttributedTaskId('job-keji')).toBe(session.id);
  expect(store.getSessionIdByAttributedTaskId('  job-keji  ')).toBe(session.id);
  expect(store.getSessionIdByAttributedTaskId('job-never-ran')).toBeNull();
  expect(store.getSessionIdByAttributedTaskId('   ')).toBeNull();
});

test('attribution lookup ignores forked sessions and prefers the freshest carrier', () => {
  const source = store.createSession('[钉钉] 私聊', '/tmp', '', 'local', [], 'main');
  const other = store.createSession('[钉钉] 另一个私聊', '/tmp', '', 'local', [], 'main');
  store.setSessionAttributedTaskId(source.id, 'job-keji');

  // fork 出来的会话继承归属列但不该被选中：与 getSessionIdByScheduledTaskId 同口径
  // （parent_session_id IS NULL），否则弹窗会指到一条用户随手复制出来的分支上。
  insertSession('forked-carrier', 'main', 'Forked chat', Date.now() + 20_000);
  db.prepare('UPDATE cowork_sessions SET attributed_task_id = ?, parent_session_id = ? WHERE id = ?')
    .run('job-keji', source.id, 'forked-carrier');
  // 一个 IM 会话只记最近一次归属；同一任务被另一条会话接管时，取最近更新的那条。
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?')
    .run(Date.now() + 10_000, other.id);
  store.setSessionAttributedTaskId(other.id, 'job-keji');

  expect(store.getSessionIdByAttributedTaskId('job-keji')).toBe(other.id);
});

// 2026-11-07「照杀但补记录」：run 被登出重启硬杀丢终态时，adapter 靠这两条
// 出口回捞 cronJobId/runId 并把记录写进 kv 台账（src/scheduledTask/droppedRunLedger.ts）。
// 回捞依据是 run 起飞时写进会话的唤醒 user 消息（metadata.openclawCronRunSessionKey）。
describe('getCronRunKeyFromSessionWindow (2026-11-07)', () => {
  test('returns the earliest cron run key inside the window', () => {
    const sid = 'sess-cron-window';
    insertSession(sid);
    const t = 1_700_000_000_000;
    insertMessage('wakeup-a', sid, 'user', '该干活了',
      JSON.stringify({ openclawCronRunSessionKey: 'agent:main:cron:job-1:run:run-a' }), 1, t);
    insertMessage('wakeup-b', sid, 'user', '该干活了 again',
      JSON.stringify({ openclawCronRunSessionKey: 'cron:job-1:run:run-b' }), 2, t + 30_000);

    expect(store.getCronRunKeyFromSessionWindow(sid, t - 5_000, t + 60_000))
      .toBe('agent:main:cron:job-1:run:run-a');
    // 窗口挪到第二条的落点，取到的就是第二条 —— 证明不是无条件取第一条。
    expect(store.getCronRunKeyFromSessionWindow(sid, t + 10_000, t + 60_000))
      .toBe('cron:job-1:run:run-b');
  });

  test('messages outside the window or without a key are ignored', () => {
    const sid = 'sess-cron-window-outer';
    insertSession(sid);
    const t = 1_700_000_000_000;
    // 早于窗口：上一轮的唤醒消息（17:00 的 run 不该被 17:15 的反查捞走）。
    insertMessage('wakeup-prev', sid, 'user', '上一轮',
      JSON.stringify({ openclawCronRunSessionKey: 'cron:job-1:run:run-prev' }), 1, t - 600_000);
    // 窗口内但没有 key：正常对话消息。
    insertMessage('plain-reply', sid, 'assistant', '普通回复', null, 2, t + 1_000);
    // 晚于窗口：兜底消息落库之后才写的消息。
    insertMessage('wakeup-late', sid, 'user', '更晚的一轮',
      JSON.stringify({ openclawCronRunSessionKey: 'cron:job-1:run:run-late' }), 3, t + 10 * 60_000);

    expect(store.getCronRunKeyFromSessionWindow(sid, t - 5_000, t + 60_000)).toBeNull();
  });

  test('non-string / blank / corrupt metadata never produces a key', () => {
    const sid = 'sess-cron-window-junk';
    insertSession(sid);
    const t = 1_700_000_000_000;
    insertMessage('wakeup-num', sid, 'user', '数字型 key',
      JSON.stringify({ openclawCronRunSessionKey: 42 }), 1, t);
    insertMessage('wakeup-blank', sid, 'user', '空白 key',
      JSON.stringify({ openclawCronRunSessionKey: '   ' }), 2, t + 1_000);
    insertMessage('wakeup-corrupt', sid, 'user', '损坏 metadata', '{not json', 3, t + 2_000);

    expect(store.getCronRunKeyFromSessionWindow(sid, t - 5_000, t + 60_000)).toBeNull();
  });

  test('unknown session, invalid window, and tool/system rows are rejected', () => {
    const sid = 'sess-cron-window-gate';
    insertSession(sid);
    const t = 1_700_000_000_000;
    // system/tool 行即使带 key 也轮不到它：查询只认 user/assistant。
    insertMessage('wakeup-tool', sid, 'tool_use', '工具调用',
      JSON.stringify({ openclawCronRunSessionKey: 'cron:job-1:run:run-x' }), 1, t);

    expect(store.getCronRunKeyFromSessionWindow('sess-never-created', t - 5_000, t)).toBeNull();
    expect(store.getCronRunKeyFromSessionWindow(sid, t + 60_000, t - 5_000)).toBeNull();
    expect(store.getCronRunKeyFromSessionWindow(sid, Number.NaN, t)).toBeNull();
    expect(store.getCronRunKeyFromSessionWindow('  ', t - 5_000, t)).toBeNull();
    expect(store.getCronRunKeyFromSessionWindow(sid, t - 5_000, t + 60_000)).toBeNull();
  });

  test('getDatabase hands out the live handle (kv-only ledger contract)', () => {
    // droppedRunLedger 只许写自家 kv 行，但确实写在同一个连接上：拿句柄建 kv 表
    // 写一条，再用测试侧持有的同一连接读得回来，证明不是开了一个平行库。
    const handle = store.getDatabase();
    expect(store.getDatabase()).toBe(handle);
    handle.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)');
    handle.prepare(
      "INSERT INTO kv (key, value, updated_at) VALUES ('scheduled_task:dropped_run:job-1:run-a', '{}', 1)",
    ).run();
    const row = db.prepare("SELECT value FROM kv WHERE key = 'scheduled_task:dropped_run:job-1:run-a'").get();
    expect(row).toEqual({ value: '{}' });
  });
});

// 2026-11-07：进程重启丢追踪标记（cronRunsInFlight 是内存 Map，被清空 →
// startedAtMs undefined）时，surfaceDroppedCronRunNotice 没有窗口可查，改为从
// 会话尾部反查最后一条带 openclawCronRunSessionKey 的唤醒消息 —— 1106 现场
// 三个任务全走这条路，之前纠正因「没有窗口」直接放弃归属与台账。
describe('getLatestCronRunFromSessionTail (2026-11-07)', () => {
  test('returns the newest cron run key together with its timestamp', () => {
    const sid = 'sess-cron-tail';
    insertSession(sid);
    const t = 1_700_000_000_000;
    insertMessage('wakeup-old', sid, 'user', '上一轮',
      JSON.stringify({ openclawCronRunSessionKey: 'cron:job-1:run:run-old' }), 1, t);
    insertMessage('answer', sid, 'assistant', '结果', null, 2, t + 30_000);
    // 最后一条带 key 的就是这一轮的唤醒消息（重启前刚起飞的那轮）。
    insertMessage('wakeup-new', sid, 'user', '这一轮',
      JSON.stringify({ openclawCronRunSessionKey: 'agent:main:cron:job-1:run:run-new' }), 3, t + 900_000);
    insertMessage('answer-2', sid, 'assistant', '还在跑', null, 4, t + 910_000);

    expect(store.getLatestCronRunFromSessionTail(sid)).toEqual({
      runKey: 'agent:main:cron:job-1:run:run-new',
      timestamp: t + 900_000,
    });
    // 对照：窗口反查取的是**最早**一条，两者语义不同、不能互相替代
    // （coworkStore.test.ts 上面那条用例钉住窗口语义）。
    expect(store.getCronRunKeyFromSessionWindow(sid, t - 5_000, t + 10 * 60_000))
      .toBe('cron:job-1:run:run-old');
  });

  test('returns null when the session has no cron run key at all', () => {
    const sid = 'sess-cron-tail-empty';
    insertSession(sid);
    const t = 1_700_000_000_000;
    insertMessage('plain-user', sid, 'user', '普通提问', null, 1, t);
    insertMessage('plain-answer', sid, 'assistant', '普通回复', JSON.stringify({ foo: 'bar' }), 2, t + 1_000);

    expect(store.getLatestCronRunFromSessionTail(sid)).toBeNull();
    expect(store.getLatestCronRunFromSessionTail('sess-never-created')).toBeNull();
    expect(store.getLatestCronRunFromSessionTail('')).toBeNull();
  });

  test('skips junk keys and non-conversation rows', () => {
    const sid = 'sess-cron-tail-junk';
    insertSession(sid);
    const t = 1_700_000_000_000;
    insertMessage('wakeup-good', sid, 'user', '这一轮',
      JSON.stringify({ openclawCronRunSessionKey: 'cron:job-1:run:run-good' }), 1, t);
    // 更晚的行要么不是 user/assistant（查询本身只认这两类），要么 key 不合法。
    insertMessage('system-row', sid, 'system', '系统消息',
      JSON.stringify({ openclawCronRunSessionKey: 'cron:job-1:run:run-system' }), 2, t + 1_000);
    insertMessage('blank-key', sid, 'user', '空白',
      JSON.stringify({ openclawCronRunSessionKey: '   ' }), 3, t + 2_000);
    insertMessage('num-key', sid, 'user', '数字',
      JSON.stringify({ openclawCronRunSessionKey: 42 }), 4, t + 3_000);
    insertMessage('corrupt', sid, 'user', '损坏', '{not json', 5, t + 4_000);

    expect(store.getLatestCronRunFromSessionTail(sid)).toEqual({
      runKey: 'cron:job-1:run:run-good',
      timestamp: t,
    });
  });
});
