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
