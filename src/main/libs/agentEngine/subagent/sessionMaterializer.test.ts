import { describe, expect, test, vi } from 'vitest';

import { SubagentSessionMaterializer } from './sessionMaterializer';

const createMaterializer = (overrides: Partial<ConstructorParameters<typeof SubagentSessionMaterializer>[0]> = {}) => {
  const store = {
    getAgent: vi.fn((agentId: string) => (agentId === 'product-analyst' ? { name: 'Product Analyst' } : null)),
    getSession: vi.fn((sessionId: string) => (
      sessionId === 'parent-main' ? { id: sessionId, agentId: 'main', status: 'running' } : null
    )),
    updateSession: vi.fn(),
    upsertSubagentChildSession: vi.fn((options: Record<string, unknown>) => ({
      id: options.id,
      agentId: options.agentId,
    })),
  };
  const deps = {
    store,
    rememberSessionKey: vi.fn(),
    markSessionHistoryUnsynced: vi.fn(),
    notifySessionsChanged: vi.fn(),
    emitSessionStatus: vi.fn(),
    emitComplete: vi.fn(),
    emitError: vi.fn(),
    resolveSessionIdBySessionKey: vi.fn(() => null),
    syncSessionHistory: vi.fn(async () => undefined),
    ...overrides,
  };
  return {
    deps,
    store,
    materializer: new SubagentSessionMaterializer(deps),
  };
};

describe('SubagentSessionMaterializer', () => {
  test('does not materialize self-target subagent sessions', () => {
    const { materializer } = createMaterializer();

    expect(materializer.shouldMaterialize({
      runId: 'call-self',
      parentSessionId: 'parent-main',
      childSessionKey: 'agent:main:subagent:self-1',
      agentId: 'main',
      task: 'write essay',
      label: 'essay-writer-1',
      status: 'running',
      createdAt: 1,
    })).toBe(false);
  });

  // 客户端 1.0.3 时期引擎给 sessions_spawn 的 childSessionKey 用的是 dashboard namespace。
  // 旧正则只认 `:subagent:` → 解析不出 agentId → fail-open 物化 → 子会话与主会话并列出现在
  // 左侧列表（客户报障）。详见 sessionKeys.ts 的注释。
  test('does not materialize dashboard-namespace child sessions of the same agent', () => {
    const { materializer } = createMaterializer();

    expect(materializer.shouldMaterialize({
      runId: 'functions.sessions_spawn:1',
      parentSessionId: 'parent-main',
      childSessionKey: 'agent:main:dashboard:fcdfa9a8-d800-443b-9535-1bf2f2b8660a',
      agentId: 'main',
      task: '扩充文档',
      label: 'expand-doc-1',
      status: 'running',
      createdAt: 1,
    })).toBe(false);
  });

  test('still materializes dashboard-namespace child sessions delegated to another agent', () => {
    const { materializer } = createMaterializer();

    expect(materializer.shouldMaterialize({
      runId: 'functions.sessions_spawn:2',
      parentSessionId: 'parent-main',
      childSessionKey: 'agent:product-analyst:dashboard:3f507418-0f0f-4375-a314-5b7445821d39',
      agentId: 'product-analyst',
      task: 'analyze product',
      label: 'analysis',
      status: 'running',
      createdAt: 1,
    })).toBe(true);
  });

  test('materializes delegated subagent sessions and starts history sync', async () => {
    const { deps, store, materializer } = createMaterializer();

    materializer.materialize({
      runId: 'call-product',
      childCoworkSessionId: 'child-1',
      parentSessionId: 'parent-main',
      childSessionKey: 'agent:product-analyst:subagent:child-1',
      agentId: 'product-analyst',
      task: 'analyze product',
      label: 'analysis',
      status: 'running',
      createdAt: 1,
    });

    expect(store.upsertSubagentChildSession).toHaveBeenCalledWith(expect.objectContaining({
      id: 'child-1',
      parentSessionId: 'parent-main',
      childSessionKey: 'agent:product-analyst:subagent:child-1',
      agentId: 'product-analyst',
      title: 'analysis',
      task: 'analyze product',
      status: 'running',
      createdAt: 1,
    }));
    expect(deps.rememberSessionKey).toHaveBeenCalledWith('child-1', 'agent:product-analyst:subagent:child-1');
    expect(deps.markSessionHistoryUnsynced).toHaveBeenCalledWith('child-1');
    expect(deps.notifySessionsChanged).toHaveBeenCalledWith('child-1');
    await Promise.resolve();
    expect(deps.syncSessionHistory).toHaveBeenCalledWith('child-1', 'agent:product-analyst:subagent:child-1');
  });

  test('finalizes passive subagent sessions by local session mapping', () => {
    const { deps, store, materializer } = createMaterializer({
      resolveSessionIdBySessionKey: vi.fn(() => 'child-1'),
    });

    materializer.finalizePassive('agent:product-analyst:subagent:child-1', 'done');

    expect(store.updateSession).toHaveBeenCalledWith('child-1', { status: 'completed' });
    expect(deps.emitSessionStatus).toHaveBeenCalledWith('child-1', 'completed');
    expect(deps.emitComplete).toHaveBeenCalledWith('child-1', 'agent:product-analyst:subagent:child-1');
    expect(deps.notifySessionsChanged).toHaveBeenCalledWith('child-1');
  });
});
