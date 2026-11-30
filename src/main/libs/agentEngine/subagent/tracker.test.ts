import BetterSqlite3 from 'better-sqlite3';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SubagentMessageStore } from '../../../subagentMessageStore';
import { SubagentRunStore } from '../../../subagentRunStore';
import { type GatewayClientLike, SubagentTracker } from './tracker';

let db: BetterSqlite3.Database;
let runStore: SubagentRunStore;
let messageStore: SubagentMessageStore;

const setupDb = (): void => {
  db = new BetterSqlite3(':memory:');
  db.exec(`
    CREATE TABLE subagent_runs (
      id TEXT PRIMARY KEY,
      parent_session_id TEXT NOT NULL,
      session_key TEXT,
      child_cowork_session_id TEXT,
      agent_id TEXT,
      task TEXT,
      label TEXT,
      status TEXT NOT NULL DEFAULT 'running',
      created_at INTEGER NOT NULL,
      ended_at INTEGER,
      messages_persisted INTEGER NOT NULL DEFAULT 0
    );
  `);
  db.exec(`
    CREATE TABLE subagent_messages (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      metadata TEXT,
      created_at INTEGER NOT NULL,
      sequence INTEGER NOT NULL DEFAULT 0
    );
  `);
  runStore = new SubagentRunStore(db);
  messageStore = new SubagentMessageStore(db);
};

beforeEach(() => {
  setupDb();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('deleteSubagentRun removes a single run, messages, and gateway transcript', async () => {
  const gatewayClient: GatewayClientLike = {
    request: vi.fn().mockResolvedValue({}),
  };
  const tracker = new SubagentTracker(runStore, messageStore, () => gatewayClient);

  runStore.insertSubagentRun({
    id: 'run-1',
    parentSessionId: 'parent-1',
    sessionKey: 'agent:main:subagent:run-1',
    agentId: 'worker',
    task: 'inspect files',
    label: 'worker',
    status: 'done',
    createdAt: 1000,
  });
  messageStore.insertMessages('run-1', [{
    id: 'message-1',
    type: 'assistant',
    content: 'done',
    timestamp: 1001,
    sequence: 1,
  }]);

  const deleted = await tracker.deleteSubagentRun('parent-1', 'run-1');

  expect(deleted).toBe(true);
  expect(runStore.getSubagentRun('run-1')).toBeNull();
  expect(messageStore.hasMessages('run-1')).toBe(false);
  expect(gatewayClient.request).toHaveBeenCalledWith(
    'sessions.delete',
    { key: 'agent:main:subagent:run-1', deleteTranscript: true },
    { timeoutMs: 5_000 },
  );
});

test('deleteSubagentRun returns after local deletion without waiting for gateway cleanup', async () => {
  let resolveGatewayDelete: (() => void) | null = null;
  const gatewayDeletePromise = new Promise<void>((resolve) => {
    resolveGatewayDelete = resolve;
  });
  const gatewayClient: GatewayClientLike = {
    request: vi.fn().mockReturnValue(gatewayDeletePromise),
  };
  const tracker = new SubagentTracker(runStore, messageStore, () => gatewayClient);

  runStore.insertSubagentRun({
    id: 'run-1',
    parentSessionId: 'parent-1',
    sessionKey: 'agent:main:subagent:run-1',
    agentId: 'worker',
    task: 'inspect files',
    label: 'worker',
    status: 'done',
    createdAt: 1000,
  });

  const deleted = await tracker.deleteSubagentRun('parent-1', 'run-1');

  expect(deleted).toBe(true);
  expect(runStore.getSubagentRun('run-1')).toBeNull();
  expect(gatewayClient.request).toHaveBeenCalledTimes(1);

  resolveGatewayDelete?.();
});

test('gateway cleanup retries are capped when delete keeps failing', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const gatewayClient: GatewayClientLike = {
    request: vi.fn().mockRejectedValue(new Error('gateway busy')),
  };
  const tracker = new SubagentTracker(runStore, messageStore, () => gatewayClient);

  runStore.insertSubagentRun({
    id: 'run-1',
    parentSessionId: 'parent-1',
    sessionKey: 'agent:main:subagent:run-1',
    agentId: 'worker',
    task: 'inspect files',
    label: 'worker',
    status: 'done',
    createdAt: 1000,
  });

  const deleted = await tracker.deleteSubagentRun('parent-1', 'run-1');

  expect(deleted).toBe(true);
  expect(gatewayClient.request).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(gatewayClient.request).toHaveBeenCalledTimes(2);

  await vi.advanceTimersByTimeAsync(10_000);
  expect(gatewayClient.request).toHaveBeenCalledTimes(3);

  await vi.advanceTimersByTimeAsync(20_000);
  expect(gatewayClient.request).toHaveBeenCalledTimes(3);
});

test('deleteSubagentRun refuses to delete a run from another parent session', async () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  runStore.insertSubagentRun({
    id: 'run-1',
    parentSessionId: 'parent-1',
    sessionKey: null,
    agentId: 'worker',
    task: 'inspect files',
    label: 'worker',
    status: 'done',
    createdAt: 1000,
  });

  const deleted = await tracker.deleteSubagentRun('parent-2', 'run-1');

  expect(deleted).toBe(false);
  expect(runStore.getSubagentRun('run-1')).not.toBeNull();
});

test('onSessionDeleted removes subagent runs and messages for the parent session', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  runStore.insertSubagentRun({
    id: 'run-1',
    parentSessionId: 'parent-1',
    sessionKey: null,
    agentId: 'worker',
    task: 'inspect files',
    label: 'worker',
    status: 'done',
    createdAt: 1000,
  });
  runStore.insertSubagentRun({
    id: 'run-2',
    parentSessionId: 'parent-2',
    sessionKey: null,
    agentId: 'worker',
    task: 'inspect files',
    label: 'worker',
    status: 'done',
    createdAt: 1000,
  });
  messageStore.insertMessages('run-1', [{
    id: 'message-1',
    type: 'assistant',
    content: 'done',
    timestamp: 1001,
    sequence: 1,
  }]);

  tracker.onSessionDeleted('parent-1');

  expect(runStore.getSubagentRun('run-1')).toBeNull();
  expect(messageStore.hasMessages('run-1')).toBe(false);
  expect(runStore.getSubagentRun('run-2')).not.toBeNull();
});

test('getSubTaskHistory preserves persisted message timestamps', async () => {
  const gatewayClient: GatewayClientLike = {
    request: vi.fn().mockResolvedValue({ messages: [] }),
  };
  const tracker = new SubagentTracker(runStore, messageStore, () => gatewayClient);
  runStore.insertSubagentRun({
    id: 'run-1',
    parentSessionId: 'parent-1',
    sessionKey: 'agent:main:subagent:run-1',
    agentId: 'worker',
    task: 'inspect files',
    label: 'worker',
    status: 'done',
    createdAt: 1000,
  });
  messageStore.insertMessages('run-1', [{
    id: 'message-1',
    type: 'assistant',
    content: 'done',
    timestamp: 1001,
    sequence: 1,
  }]);
  runStore.markMessagesPersisted('run-1');

  const messages = await tracker.getSubTaskHistory('parent-1', 'run-1');

  expect(messages).toEqual([{
    id: 'message-1',
    type: 'assistant',
    content: 'done',
    timestamp: 1001,
    metadata: undefined,
  }]);
  expect(gatewayClient.request).not.toHaveBeenCalled();
});

test('getSubTaskHistory ignores persisted messages when failed run has no session key', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const gatewayClient: GatewayClientLike = {
    request: vi.fn().mockResolvedValue({
      sessions: [{ key: 'agent:worker:subagent:wrong-run' }],
    }),
  };
  const tracker = new SubagentTracker(runStore, messageStore, () => gatewayClient);
  runStore.insertSubagentRun({
    id: 'run-error',
    parentSessionId: 'parent-1',
    sessionKey: null,
    agentId: 'worker',
    task: 'inspect files',
    label: 'worker',
    status: 'error',
    createdAt: 1000,
    endedAt: 1001,
  });
  messageStore.insertMessages('run-error', [{
    id: 'message-1',
    type: 'assistant',
    content: 'wrong history',
    timestamp: 1002,
    sequence: 1,
  }]);
  runStore.markMessagesPersisted('run-error');

  const messages = await tracker.getSubTaskHistory('parent-1', 'run-error');

  expect(messages).toEqual([]);
  expect(gatewayClient.request).not.toHaveBeenCalled();
});

// 2026-11-24 会话 28dac134（「用子代理做表格」子代理卡片永远看不到终稿）：
// 面板在 run 进行中拉过一次历史（终稿还没产出），终态确认时旧实现把这批
// 半截消息当场持久化并 markMessagesPersisted —— 此后 getSubTaskHistory 的
// 内存缓存与 DB 两条腿都只回这批旧数据，子代理终稿永远进不了卡片。
// 现口径：终态只清缓存不落库；下次 getSubTaskHistory 现拉全量并持久化。
test('terminal state does not pin a mid-run history snapshot; the next read refetches the final answer', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const historyByCall = [
    // 第一次（run 进行中）：只有任务与过程消息，终稿还没产出
    { messages: [
      { id: 'engine-msg-1', role: 'user', content: '制作表格' },
      { id: 'engine-msg-2', role: 'assistant', content: '我先读取底稿。' },
    ] },
    // 第二次（终态后）：终稿已进引擎历史
    { messages: [
      { id: 'engine-msg-1', role: 'user', content: '制作表格' },
      { id: 'engine-msg-2', role: 'assistant', content: '我先读取底稿。' },
      { id: 'engine-msg-3', role: 'assistant', content: '最终表格：| 游戏 | 热度 |' },
    ] },
  ];
  const request = vi.fn().mockImplementation(async () => historyByCall.shift());
  const gatewayClient: GatewayClientLike = { request };
  const tracker = new SubagentTracker(runStore, messageStore, () => gatewayClient);
  runStore.insertSubagentRun({
    id: 'run-1',
    parentSessionId: 'parent-1',
    sessionKey: 'agent:main:subagent:run-1',
    agentId: 'worker',
    task: '制表',
    label: 'worker',
    status: 'running',
    createdAt: 1000,
  });
  tracker.onToolStart('run-1', {
    agentId: 'worker',
    task: '制表',
    label: 'worker',
  }, 'parent-1');
  tracker.onSpawnResult('run-1', JSON.stringify({
    status: 'accepted',
    childSessionKey: 'agent:main:subagent:run-1',
  }), {});

  // 面板在 run 进行中拉了一次历史（半截，无终稿）
  const midRun = await tracker.getSubTaskHistory('parent-1', 'run-1');
  expect(midRun.some(m => m.content.includes('最终表格'))).toBe(false);

  // 终态到达（session-key 桥；引擎任务账本桥同一收口路径）
  expect(tracker.tryMarkTerminalFromSessionKey('agent:main:subagent:run-1', 'done')).toBe(true);
  // 终态不得把半截缓存钉进库
  expect(messageStore.hasMessages('run-1')).toBe(false);

  // 卡片重开：现拉全量，终稿可见且落库
  const complete = await tracker.getSubTaskHistory('parent-1', 'run-1');
  expect(complete.some(m => m.type === 'assistant' && m.content.includes('最终表格'))).toBe(true);
  expect(messageStore.getMessages('run-1').some(m => m.content.includes('最终表格'))).toBe(true);
});

test('deleted subagent run is not reinserted by late spawn results', async () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  tracker.onToolStart('run-1', {
    agentId: 'worker',
    task: 'inspect files',
    label: 'worker',
  }, 'parent-1');
  tracker.onSpawnResult('run-1', JSON.stringify({
    childSessionKey: 'agent:main:subagent:run-1',
    status: 'accepted',
  }), {});

  const deleted = await tracker.deleteSubagentRun('parent-1', 'run-1');
  tracker.onSpawnResult('run-1', JSON.stringify({
    childSessionKey: 'agent:main:subagent:run-1',
    status: 'accepted',
  }), {});

  expect(deleted).toBe(true);
  expect(runStore.getSubagentRun('run-1')).toBeNull();
});

test('terminal subagent persists cached error messages for later reload', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  tracker.onToolStart('run-1', {
    agentId: 'worker',
    task: 'inspect files',
    label: 'worker',
  }, 'parent-1');
  tracker.onSpawnResult('run-1', JSON.stringify({
    childSessionKey: 'agent:main:subagent:run-1',
    status: 'accepted',
  }), {});

  const privateTracker = tracker as unknown as {
    subagentMessages: Map<string, Array<{ id: string; type: 'system'; content: string; timestamp: number }>>;
  };
  privateTracker.subagentMessages.set('run-1', [{
    id: 'message-1',
    type: 'system',
    content: 'LobsterAI request failed.',
    timestamp: 1001,
  }]);

  tracker.tryMarkTerminalFromSessionKey('agent:main:subagent:run-1', 'error');

  const persisted = messageStore.getMessages('run-1');
  expect(persisted).toHaveLength(1);
  expect(persisted[0].content).toBe('LobsterAI request failed.');
  expect(runStore.getSubagentRun('run-1')?.status).toBe('error');
});

test('onToolStart inserts a running placeholder row immediately (before spawn result)', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);

  tracker.onToolStart('call-placeholder-1', {
    agentId: 'worker',
    task: 'inspect files',
    label: 'Worker',
  }, 'parent-1');

  // 占位行：running、无 sessionKey、无子会话——spawn result 到达前任务面板
  // 就要能看到它（产品要求：子 agent 一执行即可见）。
  expect(runStore.getSubagentRun('call-placeholder-1')).toEqual({
    id: 'call-placeholder-1',
    parentSessionId: 'parent-1',
    sessionKey: null,
    childCoworkSessionId: null,
    agentId: 'worker',
    task: 'inspect files',
    label: 'Worker',
    status: 'running',
    createdAt: expect.any(Number),
    endedAt: null,
  });
});

test('placeholder row is completed by the late spawn result (sessionKey + materialization)', () => {
  const onChildSessionMaterialized = vi.fn();
  const tracker = new SubagentTracker(
    runStore,
    messageStore,
    () => null,
    onChildSessionMaterialized,
  );

  tracker.onToolStart('call-late-result', {
    agentId: 'worker',
    task: 'inspect files',
  }, 'parent-1');

  // result 晚于 yield 才回来（adapter 15686 竞态）——existingRun 分支补
  // sessionKey、生成 childCoworkSessionId 并触发物化回调。
  tracker.onSpawnResult('call-late-result', JSON.stringify({
    status: 'accepted',
    childSessionKey: 'agent:worker:subagent:late',
  }), {});

  const run = runStore.getSubagentRun('call-late-result');
  expect(run?.status).toBe('running');
  expect(run?.sessionKey).toBe('agent:worker:subagent:late');
  expect(run?.childCoworkSessionId).toEqual(expect.any(String));
  expect(onChildSessionMaterialized).toHaveBeenCalledWith(expect.objectContaining({
    runId: 'call-late-result',
    childSessionKey: 'agent:worker:subagent:late',
  }));
  // 登记清理：残留 pendingSpawnInfo 会压制 stale-running 兜底整个生命周期。
  expect((tracker as unknown as { pendingSpawnInfo: Map<string, unknown> }).pendingSpawnInfo.has('call-late-result'))
    .toBe(false);
});

test('placeholder row is not clobbered by a re-registered spawn with the same id', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);

  tracker.onToolStart('call-replay', {
    agentId: 'worker',
    task: 'inspect files',
  }, 'parent-1');
  tracker.onSpawnResult('call-replay', JSON.stringify({
    status: 'accepted',
    childSessionKey: 'agent:worker:subagent:replay',
  }), {});
  const firstRow = runStore.getSubagentRun('call-replay');

  // 历史重放等场景再次走 onToolStart——不得把已补齐的 sessionKey 打回占位。
  tracker.onToolStart('call-replay', {
    agentId: 'worker',
    task: 'inspect files',
  }, 'parent-1');

  const secondRow = runStore.getSubagentRun('call-replay');
  expect(secondRow?.sessionKey).toBe('agent:worker:subagent:replay');
  expect(secondRow?.childCoworkSessionId).toBe(firstRow?.childCoworkSessionId);
  expect(secondRow?.status).toBe('running');
});

test('onHistorySpawnResult inserts a run without realtime tool state', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);

  tracker.onHistorySpawnResult({
    toolCallId: 'call-spawn-worker',
    parentSessionId: 'parent-1',
    args: {
      agentId: 'worker',
      task: 'inspect files',
      label: 'Worker',
    },
    resultText: JSON.stringify({
      status: 'accepted',
      childSessionKey: 'agent:worker:subagent:abc',
    }),
    createdAt: 1234,
  });

  expect(runStore.getSubagentRun('call-spawn-worker')).toEqual({
    id: 'call-spawn-worker',
    parentSessionId: 'parent-1',
    sessionKey: 'agent:worker:subagent:abc',
    childCoworkSessionId: expect.any(String),
    agentId: 'worker',
    task: 'inspect files',
    label: 'Worker',
    status: 'running',
    createdAt: 1234,
    endedAt: null,
  });
});

test('forbidden spawn result is recorded as error', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);

  tracker.onToolStart('call-forbidden', {
    taskName: 'essay-writer-1',
    task: 'write an essay',
  }, 'parent-1');

  tracker.onSpawnResult('call-forbidden', JSON.stringify({
    status: 'forbidden',
    error: 'sessions_spawn requires explicit agentId when requireAgentId is configured.',
  }), {
    taskName: 'essay-writer-1',
    task: 'write an essay',
  });

  expect(runStore.getSubagentRun('call-forbidden')).toEqual({
    id: 'call-forbidden',
    parentSessionId: 'parent-1',
    sessionKey: null,
    childCoworkSessionId: null,
    agentId: 'essay-writer-1',
    task: 'write an essay',
    label: 'essay-writer-1',
    status: 'error',
    createdAt: expect.any(Number),
    endedAt: expect.any(Number),
  });
});

// 2026-11-26 三个测试方诊断包（c18c59af/a061a295/f56b5b95）：模型首次
// sessions_spawn 带会话 cwd → 引擎白名单 forbidden → 省略 cwd 重试成功。
// 首次那条 0s 假失败行（子代理从未启动）不得进面板：占位行撤掉，重试的
// 新 toolCallId 照常落 running 占位并 accepted。
test('forbidden-cwd spawn drops the placeholder row instead of recording an error', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);

  // 首次 spawn：带 cwd，被引擎白名单拒。
  tracker.onToolStart('call-spawn-cwd', {
    agentId: 'main',
    task: 'develop the game',
    cwd: '/Users/limengke/NextWork/project/fruit-merge',
  }, 'parent-1');
  expect(runStore.getSubagentRun('call-spawn-cwd')?.status).toBe('running');

  tracker.onSpawnResult('call-spawn-cwd', JSON.stringify({
    status: 'forbidden',
    error: 'Visible session cwd "/Users/limengke/NextWork/project/fruit-merge" is outside configured agent workspaces and requires operator.admin. Omit cwd to use the target agent workspace, or ask the operator to start the session from a registered project. Do not substitute the synchronous `openclaw agent` CLI for a persistent visible session.',
  }), {
    agentId: 'main',
    task: 'develop the game',
    cwd: '/Users/limengke/NextWork/project/fruit-merge',
  });

  // 子代理从未启动：占位行撤掉，不留 error 终态行。
  expect(runStore.getSubagentRun('call-spawn-cwd')).toBeNull();

  // 模型随即省略 cwd 重试（新 toolCallId）：照常占位 + accepted。
  tracker.onToolStart('call-spawn-retry', {
    agentId: 'main',
    task: 'develop the game',
  }, 'parent-1');
  tracker.onSpawnResult('call-spawn-retry', JSON.stringify({
    status: 'accepted',
    childSessionKey: 'agent:main:dashboard:2c64e796',
  }), {
    agentId: 'main',
    task: 'develop the game',
  });

  const retryRun = runStore.getSubagentRun('call-spawn-retry');
  expect(retryRun?.status).toBe('running');
  expect(retryRun?.sessionKey).toBe('agent:main:dashboard:2c64e796');
});

// 2026-11-26 17:07 本地复现（会话 df1ef63b）：模型把中文请求原样填进
// sessions_spawn.taskName → 引擎格式校验拒（Invalid taskName …[a-z][a-z0-9_-]*）
// → 自纠成英文标识符重试成功。与 cwd 越界同族：参数被拒、子会话从未创建、
// 0s 假失败行不得进面板。
test('Invalid taskName spawn drops the placeholder row instead of recording an error', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);

  // 首次 spawn：taskName 用了中文，被引擎格式校验拒（status=error）。
  tracker.onToolStart('call-spawn-taskname', {
    agentId: 'main',
    task: '生成建筑设计MD文件',
    taskName: '生成建筑设计MD文件',
    label: '建筑设计MD生成',
  }, 'parent-1');
  expect(runStore.getSubagentRun('call-spawn-taskname')?.status).toBe('running');

  tracker.onSpawnResult('call-spawn-taskname', JSON.stringify({
    status: 'error',
    error: 'Invalid taskName "生成建筑设计MD文件". Use 1-64 chars matching [a-z][a-z0-9_-]*.',
  }), {
    agentId: 'main',
    taskName: '生成建筑设计MD文件',
  });

  // 子代理从未启动：占位行撤掉，不留 error 终态行。
  expect(runStore.getSubagentRun('call-spawn-taskname')).toBeNull();

  // 模型自纠成英文标识符重试（新 toolCallId）：照常占位 + accepted。
  tracker.onToolStart('call-spawn-taskname-retry', {
    agentId: 'main',
    task: '生成建筑设计MD文件',
    taskName: 'arch-design-md',
    label: '建筑设计MD生成',
  }, 'parent-1');
  tracker.onSpawnResult('call-spawn-taskname-retry', JSON.stringify({
    status: 'accepted',
    childSessionKey: 'agent:main:subagent:0b6b356e',
  }), {
    agentId: 'main',
    taskName: 'arch-design-md',
  });

  const retryRun = runStore.getSubagentRun('call-spawn-taskname-retry');
  expect(retryRun?.status).toBe('running');
  expect(retryRun?.sessionKey).toBe('agent:main:subagent:0b6b356e');
});

// ── 引擎任务账本桥接（2026-11-18 会话 e5ad5292 翻案） ──────────────────────
// 病根复现口径：引擎把 subagent 任务判成 timed_out 只广播 task 事件 / 写引擎
// 账本，客户端不消费 → subagent_runs 永远 running，app 重启后被 stale 兜底
// 误标 error 且 endedAt=Date.now()。下面锁的是三条治法：
// ① onTaskEvent 按 childSessionKey 收口（含内存清空的 app 重启后 DB 反查）；
// ② reconcileRunningRunsWithEngine 拉引擎账本对账（含 error→done 翻案）；
// ③ stale 兜底 endedAt 用最后消息时间而不是触发时刻。

const insertEngineBridgeRun = (
  id: string,
  sessionKey: string,
  status: 'running' | 'error' | 'done' = 'running',
): void => {
  runStore.insertSubagentRun({
    id,
    parentSessionId: 'parent-1',
    sessionKey,
    agentId: 'worker',
    task: 'research',
    label: 'Worker',
    status,
    createdAt: 1000,
    ...(status !== 'running' ? { endedAt: 2000 } : {}),
  });
};

test('onTaskEvent settles a running run to error with the engine endedAt (e5ad5292 timed_out)', () => {
  // 内存清空的 app 重启后形态：tracker 无任何 spawn 记忆，只有 DB 行。
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  insertEngineBridgeRun('run-timedout', 'agent:main:dashboard:168b4881');

  tracker.onTaskEvent({
    action: 'upserted',
    task: {
      status: 'timed_out',
      childSessionKey: 'agent:main:dashboard:168b4881',
      endedAt: 1794898809000,
    },
  });

  const run = runStore.getSubagentRun('run-timedout');
  expect(run?.status).toBe('error');
  expect(run?.endedAt).toBe(1794898809000);
});

test('onTaskEvent completed upgrades a stale-marked error run to done; done is never downgraded', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);

  // stale 兜底误标 error（引擎其实跑完了）→ 引擎 completed 翻案成 done。
  insertEngineBridgeRun('run-upgrade', 'agent:main:dashboard:aaa', 'error');
  tracker.onTaskEvent({
    action: 'upserted',
    task: { status: 'completed', childSessionKey: 'agent:main:dashboard:aaa', endedAt: 5000 },
  });
  expect(runStore.getSubagentRun('run-upgrade')?.status).toBe('done');

  // done 不回退：引擎事后说 timed_out（kill-then-retry 旧终态）→ 保持 done。
  insertEngineBridgeRun('run-done', 'agent:main:dashboard:bbb', 'done');
  tracker.onTaskEvent({
    action: 'upserted',
    task: { status: 'timed_out', childSessionKey: 'agent:main:dashboard:bbb', endedAt: 6000 },
  });
  expect(runStore.getSubagentRun('run-done')?.status).toBe('done');
});

test('onTaskEvent ignores queued/running tasks, non-subagent tasks, and duplicate settles', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  insertEngineBridgeRun('run-live', 'agent:main:dashboard:ccc');

  tracker.onTaskEvent({ action: 'upserted', task: { status: 'running', childSessionKey: 'agent:main:dashboard:ccc' } });
  tracker.onTaskEvent({ action: 'upserted', task: { status: 'queued', childSessionKey: 'agent:main:dashboard:ccc' } });
  // 无 childSessionKey 的普通任务（cron 等）不碰 run 行。
  tracker.onTaskEvent({ action: 'upserted', task: { status: 'completed' } });
  tracker.onTaskEvent({ action: 'deleted', taskId: 'whatever' });

  expect(runStore.getSubagentRun('run-live')?.status).toBe('running');

  // 同终态重复 upsert 不刷新已有 endedAt（引擎侧 summary 去重丢帧时的第二道闸）。
  tracker.onTaskEvent({
    action: 'upserted',
    task: { status: 'failed', childSessionKey: 'agent:main:dashboard:ccc', endedAt: 7000 },
  });
  tracker.onTaskEvent({
    action: 'upserted',
    task: { status: 'failed', childSessionKey: 'agent:main:dashboard:ccc', endedAt: 8000 },
  });
  expect(runStore.getSubagentRun('run-live')?.status).toBe('error');
  expect(runStore.getSubagentRun('run-live')?.endedAt).toBe(7000);
});

test('onTaskEvent accepts string timestamps from the wire and fires the finalize callback', () => {
  const finalized: Array<{ sessionKey: string; status: string }> = [];
  const tracker = new SubagentTracker(
    runStore,
    messageStore,
    () => null,
    undefined,
    undefined,
    (sessionKey, status) => finalized.push({ sessionKey, status }),
  );
  insertEngineBridgeRun('run-str', 'agent:main:dashboard:ddd');

  tracker.onTaskEvent({
    action: 'upserted',
    task: { status: 'completed', childSessionKey: 'agent:main:dashboard:ddd', endedAt: '1794898809000' },
  });

  expect(runStore.getSubagentRun('run-str')?.status).toBe('done');
  expect(runStore.getSubagentRun('run-str')?.endedAt).toBe(1794898809000);
  expect(finalized).toEqual([{ sessionKey: 'agent:main:dashboard:ddd', status: 'done' }]);
});

test('reconcileRunningRunsWithEngine settles runs from the engine ledger (incl. error→done upgrade)', async () => {
  const gatewayClient: GatewayClientLike = {
    request: vi.fn().mockResolvedValue({
      tasks: [
        { status: 'timed_out', childSessionKey: 'agent:main:dashboard:run-a', endedAt: 15_000 },
        { status: 'completed', childSessionKey: 'agent:main:dashboard:run-b', endedAt: 16_000 },
        { status: 'running', childSessionKey: 'agent:main:dashboard:run-c' },
        // 引擎账本里查无 run-d → 不动（绝不凭空判死）。
      ],
    }),
  };
  const tracker = new SubagentTracker(runStore, messageStore, () => gatewayClient);
  insertEngineBridgeRun('run-a', 'agent:main:dashboard:run-a');
  insertEngineBridgeRun('run-b', 'agent:main:dashboard:run-b', 'error');
  insertEngineBridgeRun('run-c', 'agent:main:dashboard:run-c');
  insertEngineBridgeRun('run-d', 'agent:main:dashboard:run-d');

  await tracker.reconcileRunningRunsWithEngine();

  expect(gatewayClient.request).toHaveBeenCalledWith(
    'tasks.list',
    { limit: 500 },
    { timeoutMs: 30_000 },
  );
  expect(runStore.getSubagentRun('run-a')?.status).toBe('error');
  expect(runStore.getSubagentRun('run-a')?.endedAt).toBe(15_000);
  expect(runStore.getSubagentRun('run-b')?.status).toBe('done');
  expect(runStore.getSubagentRun('run-c')?.status).toBe('running');
  expect(runStore.getSubagentRun('run-d')?.status).toBe('running');

  // 冷却：紧接着的第二次对账不应再打网关。
  await tracker.reconcileRunningRunsWithEngine();
  expect(gatewayClient.request).toHaveBeenCalledTimes(1);
});

test('reconcile follows tasks.list pagination via nextCursor', async () => {
  const gatewayClient: GatewayClientLike = {
    request: vi.fn()
      .mockResolvedValueOnce({
        tasks: [{ status: 'failed', childSessionKey: 'agent:main:dashboard:run-page1', endedAt: 21_000 }],
        nextCursor: '1',
      })
      .mockResolvedValueOnce({
        tasks: [{ status: 'completed', childSessionKey: 'agent:main:dashboard:run-page2', endedAt: 22_000 }],
      }),
  };
  const tracker = new SubagentTracker(runStore, messageStore, () => gatewayClient);
  insertEngineBridgeRun('run-page1', 'agent:main:dashboard:run-page1');
  insertEngineBridgeRun('run-page2', 'agent:main:dashboard:run-page2');

  await tracker.reconcileRunningRunsWithEngine();

  expect(gatewayClient.request).toHaveBeenNthCalledWith(2, 'tasks.list', { limit: 500, cursor: '1' }, { timeoutMs: 30_000 });
  expect(runStore.getSubagentRun('run-page1')?.status).toBe('error');
  expect(runStore.getSubagentRun('run-page2')?.status).toBe('done');
});

test('reconcile is a no-op when the gateway client is unavailable', async () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  insertEngineBridgeRun('run-noengine', 'agent:main:dashboard:run-noengine');

  await expect(tracker.reconcileRunningRunsWithEngine()).resolves.toBeUndefined();

  expect(runStore.getSubagentRun('run-noengine')?.status).toBe('running');
});

test('stale fallback ends a running run at the last persisted message time, not Date.now()', async () => {
  // e5ad5292 现场：app 17:24 重启清空内存，18:08 打开列表才兜底——旧代码
  // endedAt=Date.now() 虚高近 3 小时。锁「最后消息时间」口径。
  const gatewayClient: GatewayClientLike = { request: vi.fn().mockResolvedValue({ tasks: [] }) };
  const tracker = new SubagentTracker(runStore, messageStore, () => gatewayClient);
  insertEngineBridgeRun('run-stale', 'agent:main:dashboard:run-stale');
  messageStore.insertMessages('run-stale', [
    { id: 'm1', type: 'assistant', content: 'first', timestamp: 3000, sequence: 1 },
    { id: 'm2', type: 'tool_result', content: 'last', timestamp: 4000, sequence: 2 },
  ]);

  const runs = tracker.listSubagentRuns('parent-1');
  const settled = runs.find((run) => run.id === 'run-stale');

  expect(settled?.status).toBe('error');
  expect(settled?.endedAt).toBe(4000);
  expect(runStore.getSubagentRun('run-stale')?.endedAt).toBe(4000);
});
