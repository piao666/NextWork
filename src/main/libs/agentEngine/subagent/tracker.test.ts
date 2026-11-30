import BetterSqlite3 from 'better-sqlite3';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SubagentMessageStore } from '../../../subagentMessageStore';
import { SubagentRunStore } from '../../../subagentRunStore';
import { collectBackfillableHistoryToolEntries } from './historyBackfill';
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

// 2026-11-27 诊断包「权证信息采集-子智能体失败」（会话 e3c8ac06）同族第三洞：
// 模型连发 7 个 spawn，第 6、7 个撞并发闸（status=forbidden，5/5）。子会话从未
// 创建（session_key 为空），模型在 yield 唤醒轮里重派即成功。0s 假失败行不得进面板。
test('max-active-children spawn drops the placeholder row instead of recording an error', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  const rejected = JSON.stringify({
    status: 'forbidden',
    error: 'sessions_spawn has reached max active children for this session (5/5; agents.defaults.subagents.maxChildrenPerAgent).',
    role: 'main',
  });

  tracker.onToolStart('call-spawn-cap-6', {
    agentId: 'main',
    task: '提取 job-006',
    label: 'certify-job-006',
  }, 'parent-1');
  expect(runStore.getSubagentRun('call-spawn-cap-6')?.status).toBe('running');

  tracker.onSpawnResult('call-spawn-cap-6', rejected, { agentId: 'main', label: 'certify-job-006' });

  // 子代理从未启动：占位行撤掉，不留 error 终态行。
  expect(runStore.getSubagentRun('call-spawn-cap-6')).toBeNull();
  expect(tracker.listSubagentRuns('parent-1')).toEqual([]);
});

test('history replay of a max-active-children spawn clears the persisted error row', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  const toolCallId = 'chatcmpl-tool-991e2e050bd2c45b';
  // 存量脏行：改动前落库的 0s 假失败（error、无 session_key）。
  runStore.insertSubagentRun({
    id: toolCallId,
    parentSessionId: 'parent-1',
    sessionKey: null,
    agentId: 'main',
    task: '提取 job-006',
    label: 'certify-job-006',
    status: 'error',
    createdAt: 1_795_682_663_961,
    endedAt: 1_795_682_663_972,
  });

  tracker.onHistorySpawnResult({
    toolCallId,
    args: { agentId: 'main', task: '提取 job-006', label: 'certify-job-006' },
    resultText: JSON.stringify({
      status: 'forbidden',
      error: 'sessions_spawn has reached max active children for this session (5/5; agents.defaults.subagents.maxChildrenPerAgent).',
      role: 'main',
    }),
    parentSessionId: 'parent-1',
  });

  expect(runStore.getSubagentRun(toolCallId)).toBeNull();
});

test('duplicate-row gate: realtime spawn is never deduped against itself when its result is delivered twice', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  const accepted = JSON.stringify({ status: 'accepted', childSessionKey: 'agent:main:subagent:dup-1' });

  tracker.onToolStart('inner-1', { agentId: 'main', task: 't' }, 'parent-1');
  tracker.onSpawnResult('inner-1', accepted, { agentId: 'main', task: 't' });
  // 同一进程内终态回填再喂一遍同一结果（另一条通道 / 另一个 id 都试）。
  tracker.onBackfillResult('inner-1', accepted);
  expect(tracker.listSubagentRuns('parent-1')).toEqual([
    expect.objectContaining({ id: 'inner-1', status: 'running', sessionKey: 'agent:main:subagent:dup-1' }),
  ]);
});

test('duplicate-row gate: a wrapped replay of a spawn already tracked in this process does not add a second row', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  const childSessionKey = 'agent:main:subagent:dup-2';
  // 实时路径先入账（内层 id）。
  tracker.onToolStart('tool_search_code:outer-2:sessions_spawn:1', { agentId: 'main', task: 't', label: 'job' }, 'parent-1');
  tracker.onSpawnResult(
    'tool_search_code:outer-2:sessions_spawn:1',
    JSON.stringify({ status: 'accepted', childSessionKey }),
    { agentId: 'main', label: 'job' },
  );
  // 同一进程的终态回填带外层 id 再来一次。
  tracker.onHistorySpawnResult({
    toolCallId: 'outer-2',
    args: { agentId: 'main', task: 't', label: 'job' },
    resultText: JSON.stringify({ status: 'accepted', childSessionKey }),
    parentSessionId: 'parent-1',
  });

  expect(tracker.listSubagentRuns('parent-1')).toEqual([
    expect.objectContaining({ id: 'tool_search_code:outer-2:sessions_spawn:1', status: 'running', sessionKey: childSessionKey }),
  ]);
  expect(runStore.getSubagentRun('outer-2')).toBeNull();
});

test('duplicate-row gate: an identical childSessionKey under another parent session is not merged', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  const childSessionKey = 'agent:main:subagent:shared';
  runStore.insertSubagentRun({
    id: 'legacy-other-parent',
    parentSessionId: 'parent-OTHER',
    sessionKey: childSessionKey,
    agentId: 'main',
    task: 't',
    label: 'other',
    status: 'done',
    createdAt: 1,
    endedAt: 2,
  });

  tracker.onHistorySpawnResult({
    toolCallId: 'outer-3',
    args: { agentId: 'main', task: 't', label: 'mine' },
    resultText: JSON.stringify({ status: 'accepted', childSessionKey }),
    parentSessionId: 'parent-1',
  });

  expect(tracker.listSubagentRuns('parent-1')).toEqual([
    expect.objectContaining({ id: 'outer-3', status: 'running', sessionKey: childSessionKey, label: 'mine' }),
  ]);
  expect(runStore.getSubagentRun('legacy-other-parent')?.status).toBe('done');
});

// 存量清理：改动前库里的假失败行用的是**内层** id（实时事件流登记的
// `tool_search_code:<外层id>:sessions_spawn:<n>`），历史重放带的是外层 id。
// 撤行时要顺带把同一父会话下、子会话从未创建（error + 无 session_key）的内层行清掉。
test('history replay of a rejected wrapped spawn also drops the legacy inner-id error row', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  const outer = 'chatcmpl-tool-991e2e050bd2c45b';
  const inner = 'tool_search_code:chatcmpl-tool-991e2e050bd2c45b:sessions_spawn:7';
  runStore.insertSubagentRun({
    id: inner,
    parentSessionId: 'parent-1',
    sessionKey: null,
    agentId: 'main',
    task: '提取 job-006',
    label: 'certify-job-006',
    status: 'error',
    createdAt: 1_795_682_663_962,
    endedAt: 1_795_682_663_972,
  });

  tracker.onHistorySpawnResult({
    toolCallId: outer,
    args: { agentId: 'main', task: '提取 job-006', label: 'certify-job-006' },
    resultText: JSON.stringify({
      status: 'forbidden',
      error: 'sessions_spawn has reached max active children for this session (5/5; agents.defaults.subagents.maxChildrenPerAgent).',
      role: 'main',
    }),
    parentSessionId: 'parent-1',
  });

  expect(runStore.getSubagentRun(outer)).toBeNull();
  expect(runStore.getSubagentRun(inner)).toBeNull();
  expect(tracker.listSubagentRuns('parent-1')).toEqual([]);
});

test('legacy inner-id cleanup is narrow: other spawns, other parents, and real child sessions survive', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  const outer = 'chatcmpl-tool-991e2e050bd2c45b';
  const capError = JSON.stringify({
    status: 'forbidden',
    error: 'sessions_spawn has reached max active children for this session (5/5; agents.defaults.subagents.maxChildrenPerAgent).',
  });
  const keep = [
    // 另一次 spawn 的内层行（外层 id 不同）
    { id: 'tool_search_code:chatcmpl-tool-OTHER1:sessions_spawn:9', parentSessionId: 'parent-1', sessionKey: null, status: 'error' as const },
    // 同外层 id 但属于别的父会话
    { id: `${'tool_search_code:' + outer + ':sessions_spawn:7'}`, parentSessionId: 'parent-OTHER', sessionKey: null, status: 'error' as const },
    // 同外层 id 前缀、子会话真建过（带 session_key）——哪怕是 error 也不碰
    { id: `${'tool_search_code:' + outer + ':sessions_spawn:7'}`, parentSessionId: 'parent-1', sessionKey: 'agent:main:subagent:real', status: 'error' as const },
    // 同外层 id 前缀、正在跑
    { id: `${'tool_search_code:' + outer + ':sessions_spawn:8'}`, parentSessionId: 'parent-1', sessionKey: null, status: 'running' as const },
  ];
  for (const [index, row] of keep.entries()) {
    runStore.insertSubagentRun({
      id: row.id,
      parentSessionId: row.parentSessionId,
      sessionKey: row.sessionKey,
      agentId: 'main',
      task: `t${index}`,
      label: `l${index}`,
      status: row.status,
      createdAt: 1000 + index,
    });
  }

  tracker.onHistorySpawnResult({
    toolCallId: outer,
    args: { agentId: 'main', task: 't' },
    resultText: capError,
    parentSessionId: 'parent-1',
  });

  // 四条全部保留。
  for (const row of keep) {
    expect(runStore.getSubagentRun(row.id)?.status).toBe(row.status);
  }
  expect(runStore.getSubagentRun(outer)).toBeNull();
  // 带 session_key 的那条 sessionKey 没被改坏。
  expect(
    runStore.getSubagentRun('tool_search_code:chatcmpl-tool-991e2e050bd2c45b:sessions_spawn:7')?.sessionKey,
  ).toBe('agent:main:subagent:real');
});

test('the realtime (inner-id) reject path does not scan for legacy rows and does not blacklist the inner id', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  const inner = 'tool_search_code:chatcmpl-tool-991e2e050bd2c45b:sessions_spawn:7';
  tracker.onToolStart(inner, { agentId: 'main', task: 't', label: 'certify-job-006' }, 'parent-1');
  tracker.onSpawnResult(inner, JSON.stringify({
    status: 'forbidden',
    error: 'sessions_spawn has reached max active children for this session (5/5; agents.defaults.subagents.maxChildrenPerAgent).',
  }), { agentId: 'main', label: 'certify-job-006' });

  expect(runStore.getSubagentRun(inner)).toBeNull();
  // 内层 id 不进拉黑名单：同 id 的后续事件仍按常规处理，不会被静默吞掉。
  expect(tracker.listSubagentRuns('parent-1')).toEqual([]);
});

test('e2e e3c8ac06: full-session replay replaces both legacy error rows with the real respawned runs', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  const parent = 'e3c8ac06-8c2d-426d-91a8-1b03b2ee3d48';
  // 改动前库里的 7 行（全部内层 id，形状取自用户机 subagent-runs.jsonl）。
  const legacy = [
    ['tool_search_code:chatcmpl-tool-afd4f811bd4444b9:sessions_spawn:2', 'certify-job-001', 'agent:twin:subagent:14606ddb', 1_795_682_646_090],
    ['tool_search_code:chatcmpl-tool-bd6f2a402dfa7758:sessions_spawn:3', 'certify-job-002', 'agent:twin:subagent:8fb2e0fe', 1_795_682_646_094],
    ['tool_search_code:chatcmpl-tool-ac5b0b8712556075:sessions_spawn:4', 'certify-job-003', 'agent:twin:subagent:4dbc90a3', 1_795_682_646_096],
    ['tool_search_code:chatcmpl-tool-973016d533428338:sessions_spawn:5', 'certify-job-004', 'agent:twin:subagent:f22c2295', 1_795_682_646_098],
    ['tool_search_code:chatcmpl-tool-a27b6458c68bda17:sessions_spawn:6', 'certify-job-005', 'agent:twin:subagent:dd9e7594', 1_795_682_646_100],
    ['tool_search_code:chatcmpl-tool-991e2e050bd2c45b:sessions_spawn:7', 'certify-job-006', null, 1_795_682_663_962],
    ['tool_search_code:chatcmpl-tool-8a4a155e065a01c1:sessions_spawn:8', 'certify-job-007', null, 1_795_682_663_965],
  ] as const;
  for (const [id, label, sessionKey, createdAt] of legacy) {
    runStore.insertSubagentRun({
      id, parentSessionId: parent, sessionKey, agentId: 'twin', task: label, label,
      status: sessionKey ? 'done' : 'error', createdAt, endedAt: createdAt + 1,
    });
  }

  // 升级后重放该会话历史（真实形状）：5 个首轮成功 + 2 个并发满被拒 + 2 个唤醒轮重派。
  const wrappedCall = (id: string, label: string) => ({
    type: 'toolCall', id, name: 'tool_call',
    arguments: { id: 'openclaw:core:sessions_spawn', args: { task: label, agentId: 'twin', label } },
  });
  const wrappedResult = (id: string, inner: Record<string, unknown>, ts: number, isError = false) => ({
    role: 'toolResult', toolCallId: id, toolName: 'tool_call', timestamp: ts, isError,
    content: [{ type: 'text', text: JSON.stringify({
      tool: { id: 'openclaw:core:sessions_spawn', name: 'sessions_spawn' },
      result: { content: [{ type: 'text', text: JSON.stringify(inner) }] },
    }) }],
  });
  const capReject = {
    status: 'forbidden',
    error: 'sessions_spawn has reached max active children for this session (5/5; agents.defaults.subagents.maxChildrenPerAgent).',
  };
  const history = [
    { role: 'user', content: '权证信息采集' },
    { role: 'assistant', content: [wrappedCall('chatcmpl-tool-afd4f811bd4444b9', 'certify-job-001')] },
    wrappedResult('chatcmpl-tool-afd4f811bd4444b9', { status: 'accepted', childSessionKey: 'agent:twin:subagent:14606ddb' }, 1),
    { role: 'assistant', content: [wrappedCall('chatcmpl-tool-991e2e050bd2c45b', 'certify-job-006')] },
    wrappedResult('chatcmpl-tool-991e2e050bd2c45b', capReject, 2, true),
    { role: 'assistant', content: [wrappedCall('chatcmpl-tool-8a4a155e065a01c1', 'certify-job-007')] },
    wrappedResult('chatcmpl-tool-8a4a155e065a01c1', capReject, 3, true),
    { role: 'assistant', content: [wrappedCall('chatcmpl-tool-8dcd5058121fa4a7', 'certify-job-006')] },
    wrappedResult('chatcmpl-tool-8dcd5058121fa4a7', { status: 'accepted', childSessionKey: 'agent:twin:subagent:ac80e342' }, 1_795_682_932_225),
    { role: 'assistant', content: [wrappedCall('chatcmpl-tool-bd4e50a1cefff858', 'certify-job-007')] },
    wrappedResult('chatcmpl-tool-bd4e50a1cefff858', { status: 'accepted', childSessionKey: 'agent:twin:subagent:d5eede0e' }, 1_795_682_932_232),
  ];
  for (const entry of collectBackfillableHistoryToolEntries(history)) {
    if (entry.toolName !== 'sessions_spawn') continue;
    tracker.onHistorySpawnResult({
      toolCallId: entry.toolCallId,
      args: entry.args,
      resultText: entry.resultText,
      parentSessionId: parent,
      createdAt: entry.resultTimestamp,
    });
  }

  const runs = tracker.listSubagentRuns(parent);
  // 两条存量假失败消失；两条真实重派入账（带 sessionKey）；首轮 5 条成功行原样保留。
  expect(runs.filter(run => run.label === 'certify-job-006').map(run => [run.status, run.sessionKey])).toEqual([
    ['running', 'agent:twin:subagent:ac80e342'],
  ]);
  expect(runs.filter(run => run.label === 'certify-job-007').map(run => [run.status, run.sessionKey])).toEqual([
    ['running', 'agent:twin:subagent:d5eede0e'],
  ]);
  expect(runs.filter(run => /^certify-job-00[1-5]$/.test(run.label ?? ''))).toHaveLength(5);
  expect(runs.filter(run => /^certify-job-00[1-5]$/.test(run.label ?? '')).every(run => run.status === 'done')).toBe(true);
  expect(runs).toHaveLength(7);
  expect(runs.some(run => run.status === 'error')).toBe(false);
});

test('a spawn rejected for another reason still records an error (narrow gate)', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);

  tracker.onToolStart('call-spawn-other', { agentId: 'main', task: 'x' }, 'parent-1');
  tracker.onSpawnResult('call-spawn-other', JSON.stringify({
    status: 'forbidden',
    error: 'agentId "ghost" is not a configured agent',
  }), { agentId: 'main', task: 'x' });

  // 不在窄判据内的 forbidden：保持原 error 语义。
  expect(runStore.getSubagentRun('call-spawn-other')?.status).toBe('error');
});

test('an accepted spawn still records running even though its error text is absent (gate needs !accepted)', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);

  tracker.onToolStart('call-spawn-ok', { agentId: 'main', task: 'x' }, 'parent-1');
  tracker.onSpawnResult('call-spawn-ok', JSON.stringify({
    status: 'accepted',
    childSessionKey: 'agent:main:subagent:ok',
    note: 'has reached max active children is a phrase that could appear in a note',
  }), { agentId: 'main', task: 'x' });

  expect(runStore.getSubagentRun('call-spawn-ok')?.status).toBe('running');
});

// 2026-11-27 诊断包「权证信息采集-子智能体失败」端到端复刻（会话 e3c8ac06）：
// 主智能体连发 7 个 spawn，第 6、7 个撞并发闸；sessions_yield 后在唤醒轮
// （事件不广播，只剩 chat.history 回填）重派 job-006/007 并成功。
// 形状取自用户机 transcript-events：tool-search 把真实调用包成 tool_call，
// 真实结果在 result.content[0].text 里。
test('e2e e3c8ac06: wake-turn respawn is tracked and the concurrency-reject rows are gone', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  const parent = 'e3c8ac06-8c2d-426d-91a8-1b03b2ee3d48';
  const wrappedSpawnCall = (toolCallId: string, job: string) => ({
    type: 'toolCall',
    id: toolCallId,
    name: 'tool_call',
    arguments: {
      id: 'openclaw:core:sessions_spawn',
      args: { task: `你是权证采集的证种子智能体…${job}`, agentId: 'twin-1', label: job, cleanup: 'keep' },
    },
  });
  const wrappedSpawnResult = (toolCallId: string, inner: Record<string, unknown>, timestamp: number) => ({
    role: 'toolResult',
    toolCallId,
    toolName: 'tool_call',
    timestamp,
    content: [{
      type: 'text',
      text: JSON.stringify({
        tool: { id: 'openclaw:core:sessions_spawn', source: 'openclaw', name: 'sessions_spawn' },
        result: { content: [{ type: 'text', text: JSON.stringify(inner) }], details: {} },
      }),
    }],
  });
  const capReject = {
    status: 'forbidden',
    error: 'sessions_spawn has reached max active children for this session (5/5; agents.defaults.subagents.maxChildrenPerAgent).',
    role: 'twin-1',
  };

  // ── 第一轮：第 6、7 个 spawn 撞并发闸（实时事件流，内层 toolCallId）──
  for (const [innerId, job] of [
    ['tool_search_code:chatcmpl-tool-991e2e050bd2c45b:sessions_spawn:7', 'certify-job-006'],
    ['tool_search_code:chatcmpl-tool-8a4a155e065a01c1:sessions_spawn:8', 'certify-job-007'],
  ] as const) {
    tracker.onToolStart(innerId, { agentId: 'twin-1', task: job, label: job }, parent);
    tracker.onSpawnResult(innerId, JSON.stringify(capReject), { agentId: 'twin-1', label: job });
  }
  expect(tracker.listSubagentRuns(parent)).toEqual([]);

  // ── 唤醒轮：重派成功。事件不广播，只剩终态 chat.history 回填 ──
  const wakeHistory = [
    { role: 'user', content: '权证信息采集' },
    { role: 'assistant', content: [wrappedSpawnCall('chatcmpl-tool-8dcd5058121fa4a7', 'certify-job-006')] },
    { role: 'assistant', content: [wrappedSpawnCall('chatcmpl-tool-bd4e50a1cefff858', 'certify-job-007')] },
    wrappedSpawnResult('chatcmpl-tool-8dcd5058121fa4a7', {
      status: 'accepted',
      childSessionKey: 'agent:twin-1:subagent:ac80e342-aa7f-4f83-b630-64e0f5171df1',
      runId: 'c9a6510c-22b5-48e9-ba06-03017a8fefe4',
      mode: 'run',
    }, 1_795_682_932_225),
    wrappedSpawnResult('chatcmpl-tool-bd4e50a1cefff858', {
      status: 'accepted',
      childSessionKey: 'agent:twin-1:subagent:d5eede0e-6082-45b8-8d29-b36b6745e5d1',
      runId: '38a8fb93-31ba-470c-a2ad-6eb0a16bbe11',
      mode: 'run',
    }, 1_795_682_932_232),
  ];
  for (const entry of collectBackfillableHistoryToolEntries(wakeHistory)) {
    if (entry.toolName !== 'sessions_spawn') continue;
    tracker.onHistorySpawnResult({
      toolCallId: entry.toolCallId,
      args: entry.args,
      resultText: entry.resultText,
      parentSessionId: parent,
      createdAt: entry.resultTimestamp,
    });
  }

  const runs = tracker.listSubagentRuns(parent);
  expect(runs.map(run => [run.label, run.status])).toEqual([
    ['certify-job-006', 'running'],
    ['certify-job-007', 'running'],
  ]);
  expect(runs.map(run => run.sessionKey)).toEqual([
    'agent:twin-1:subagent:ac80e342-aa7f-4f83-b630-64e0f5171df1',
    'agent:twin-1:subagent:d5eede0e-6082-45b8-8d29-b36b6745e5d1',
  ]);
  // createdAt 用引擎结果时刻，行序落在第一轮那批之后。
  expect(runs[0].createdAt).toBe(1_795_682_932_225);

  // ── 子会话终态事件晚于回填到达：按 sessionKey 命中，收口 done ──
  expect(tracker.tryMarkTerminalFromSessionKey(
    'agent:twin-1:subagent:ac80e342-aa7f-4f83-b630-64e0f5171df1',
    'done',
  )).toBe(true);
  expect(tracker.listSubagentRuns(parent).map(run => run.status)).toEqual(['done', 'running']);

  // ── 另一条的终态事件早已丢掉（回填前就到了）：引擎任务账本对账兜底 ──
  tracker.onTaskEvent({
    action: 'upserted',
    task: {
      childSessionKey: 'agent:twin-1:subagent:d5eede0e-6082-45b8-8d29-b36b6745e5d1',
      status: 'completed',
      endedAt: 1_795_683_057_856,
    },
  });
  const settled = tracker.listSubagentRuns(parent);
  expect(settled.map(run => run.status)).toEqual(['done', 'done']);
  expect(settled[1].endedAt).toBe(1_795_683_057_856);
});

test('e2e e3c8ac06: replaying the same wake history twice is idempotent (no duplicate rows)', () => {
  const tracker = new SubagentTracker(runStore, messageStore, () => null);
  const parent = 'parent-replay';
  const history = [
    { role: 'user', content: 'go' },
    {
      role: 'assistant',
      content: [{
        type: 'toolCall',
        id: 'chatcmpl-tool-8dcd5058121fa4a7',
        name: 'tool_call',
        arguments: { id: 'openclaw:core:sessions_spawn', args: { task: 't', agentId: 'main', label: 'certify-job-006' } },
      }],
    },
    {
      role: 'toolResult',
      toolCallId: 'chatcmpl-tool-8dcd5058121fa4a7',
      toolName: 'tool_call',
      timestamp: 1_795_682_932_225,
      content: [{
        type: 'text',
        text: JSON.stringify({
          tool: { id: 'openclaw:core:sessions_spawn' },
          result: { content: [{ type: 'text', text: JSON.stringify({ status: 'accepted', childSessionKey: 'agent:main:subagent:ac80' }) }] },
        }),
      }],
    },
  ];

  // 终态回填、deferred completion、重连全量同步会各喂一次同样的历史。
  for (let round = 0; round < 3; round++) {
    for (const entry of collectBackfillableHistoryToolEntries(history)) {
      if (entry.toolName !== 'sessions_spawn') continue;
      tracker.onHistorySpawnResult({
        toolCallId: entry.toolCallId,
        args: entry.args,
        resultText: entry.resultText,
        parentSessionId: parent,
        createdAt: entry.resultTimestamp,
      });
    }
  }

  const runs = tracker.listSubagentRuns(parent);
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ status: 'running', sessionKey: 'agent:main:subagent:ac80', label: 'certify-job-006' });
});

// 子会话终态事件早于回填到达而被丢弃：历史重建入库后要主动对一次引擎任务账本，
// 已完成的当场收口 done，不能挂「运行中」等到下次重连。
test('history-rebuilt spawn triggers an engine reconcile that settles an already-finished child', async () => {
  const tasksList = vi.fn(async () => ({
    tasks: [{
      childSessionKey: 'agent:main:subagent:ac80e342',
      status: 'completed',
      endedAt: 1_795_683_011_999,
    }],
  }));
  const tracker = new SubagentTracker(
    runStore,
    messageStore,
    () => ({ request: tasksList }) as unknown as GatewayClientLike,
  );

  tracker.onHistorySpawnResult({
    toolCallId: 'chatcmpl-tool-8dcd5058121fa4a7',
    args: { agentId: 'main', task: 't', label: 'certify-job-006' },
    resultText: JSON.stringify({
      status: 'accepted',
      childSessionKey: 'agent:main:subagent:ac80e342',
    }),
    parentSessionId: 'parent-1',
    createdAt: 1_795_682_932_225,
  });

  // 入库为 running，然后发起对账。
  expect(runStore.getSubagentRun('chatcmpl-tool-8dcd5058121fa4a7')?.status).toBe('running');
  await vi.waitFor(() => {
    expect(runStore.getSubagentRun('chatcmpl-tool-8dcd5058121fa4a7')?.status).toBe('done');
  });
  expect(tasksList).toHaveBeenCalledWith('tasks.list', { limit: 500 }, { timeoutMs: 30_000 });
  expect(runStore.getSubagentRun('chatcmpl-tool-8dcd5058121fa4a7')?.endedAt).toBe(1_795_683_011_999);
});

// 仍在跑的子任务：对账不得误伤（引擎侧 running → 不动），也绝不凭空判死。
test('history-rebuilt spawn reconcile leaves a still-running child untouched', async () => {
  const tasksList = vi.fn(async () => ({
    tasks: [{ childSessionKey: 'agent:main:subagent:still-run', status: 'running' }],
  }));
  const tracker = new SubagentTracker(
    runStore,
    messageStore,
    () => ({ request: tasksList }) as unknown as GatewayClientLike,
  );

  tracker.onHistorySpawnResult({
    toolCallId: 'chatcmpl-tool-run',
    args: { agentId: 'main', task: 't' },
    resultText: JSON.stringify({ status: 'accepted', childSessionKey: 'agent:main:subagent:still-run' }),
    parentSessionId: 'parent-1',
  });
  await vi.waitFor(() => expect(tasksList).toHaveBeenCalled());
  // 给对账的 await 一轮事件循环落定。
  await new Promise(resolve => setTimeout(resolve, 0));

  expect(runStore.getSubagentRun('chatcmpl-tool-run')).toMatchObject({ status: 'running', endedAt: null });
});

// 被拒（无 childSessionKey）的 spawn 不发起对账——没有可对账的行，别白打网关。
test('a rejected history spawn does not trigger an engine reconcile', async () => {
  const tasksList = vi.fn(async () => ({ tasks: [] }));
  const tracker = new SubagentTracker(
    runStore,
    messageStore,
    () => ({ request: tasksList }) as unknown as GatewayClientLike,
  );

  tracker.onHistorySpawnResult({
    toolCallId: 'chatcmpl-tool-rej',
    args: { agentId: 'main', task: 't' },
    resultText: JSON.stringify({
      status: 'forbidden',
      error: 'sessions_spawn has reached max active children for this session (5/5; agents.defaults.subagents.maxChildrenPerAgent).',
    }),
    parentSessionId: 'parent-1',
  });
  await new Promise(resolve => setTimeout(resolve, 0));

  expect(tasksList).not.toHaveBeenCalled();
  expect(runStore.getSubagentRun('chatcmpl-tool-rej')).toBeNull();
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
