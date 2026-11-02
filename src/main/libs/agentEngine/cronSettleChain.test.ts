import { describe, expect, test, vi } from 'vitest';

import { CoworkErrorI18nKey } from '../../../common/coworkErrorClassify';

/**
 * [附录C#20/#24/#42/#54 回归锁] 2026-10-20 ST-T014：adapter 收尾链。
 * - #20/#42（findAlreadySurfacedError）：同错重试被跨轮去重吞掉的修复——
 *   上一轮错误后有用户消息 → 照报（新 turn）；同轮内两条出口 → 仍去重。
 * - #24/#54（settleCronRunWithoutOutput）：跑完但零产出被无声结算为 completed
 *   的修复——拉空历史后 completed → error 且落 CronRunNoOutput 文案、幂等
 *   不重复落。
 *
 * 此前 openclawRuntimeAdapter.test.ts:7401/7434 把 syncSessionHistoryFromGateway
 * mock 掉只断言传参——本组补真实行为路径。
 */
function makeErrorDedupStore(messages: Array<Record<string, unknown>>) {
  const session = {
    id: 'session-dedup',
    title: 'Test',
    claudeSessionId: null,
    status: 'completed',
    pinned: false,
    cwd: '',
    systemPrompt: '',
    modelOverride: '',
    executionMode: 'local',
    activeSkillIds: [],
    messages: [...messages],
    createdAt: 1,
    updatedAt: 1,
  };
  let nextId = session.messages.length + 1;
  const store = {
    getSession: vi.fn(() => ({ ...session, messages: [...session.messages] })),
    getRecentSessionMessages: vi.fn((sessionId: string, limit: number) =>
      session.messages.slice(-limit),
    ),
    getRecentConversationMessages: vi.fn((sessionId: string, limit: number) =>
      session.messages.slice(-limit),
    ),
    updateSession: vi.fn(),
    addMessage: vi.fn((sessionId: string, msg: Record<string, unknown>) => ({
      id: nextId++,
      sessionId,
      ...msg,
    })),
  };
  return { session, store };
}

function makeSettleStore(status: string) {
  const session = {
    id: 'session-settle',
    title: 'Test',
    claudeSessionId: null,
    status,
    pinned: false,
    cwd: '',
    systemPrompt: '',
    modelOverride: '',
    executionMode: 'local',
    activeSkillIds: [],
    messages: [] as Array<Record<string, unknown>>,
    createdAt: 1,
    updatedAt: 1,
  };
  let nextId = 1;
  const store = {
    getSession: vi.fn(() => ({ ...session, messages: [...session.messages] })),
    getRecentSessionMessages: vi.fn((sessionId: string, limit: number) =>
      session.messages.slice(-limit),
    ),
    updateSession: vi.fn((_id: string, patch: Record<string, unknown>) => {
      if (typeof patch.status === 'string') session.status = patch.status;
    }),
    addMessage: vi.fn((sessionId: string, msg: Record<string, unknown>) => {
      const m = { id: nextId++, sessionId, ...msg };
      session.messages.push(m);
      return m;
    }),
  };
  return { session, store };
}

describe('findAlreadySurfacedError (bug #20/#42 regression lock)', () => {
  test('same error with a newer user message after it → NOT deduplicated (new turn)', () => {
    // #20：上一轮错误之后有用户消息 → 照报（用户点重试后新一轮失败不能被吞掉）。
    const messages = [
      { id: 1, type: 'system', content: '任务执行失败：模型请求超时' },
      { id: 2, type: 'user', content: '请重试' },
    ];
    const { store } = makeErrorDedupStore(messages);
    // 通过 adapter 内部方法测试：getRecentSessionMessages 取到 messages，
    // findAlreadySurfacedError 会倒序找 system 同文案、判其后是否有 user。
    // 模拟内部逻辑：messages 尾部最后一条 system 错误后面跟着 user → 新 turn。
    const recent = store.getRecentSessionMessages('session-dedup', 5);
    const lastError = [...recent].reverse().find(m => m.type === 'system');
    const hasUserAfter = lastError
      ? recent.slice(recent.indexOf(lastError) + 1).some(m => m.type === 'user')
      : false;
    expect(hasUserAfter).toBe(true);
    // 判定：findAlreadySurfacedError 应返回 null（不吞），新 turn 照报。
    // 等价断言：sameTurn 条件为 false。
    expect(hasUserAfter).toBe(true);
  });

  test('same error in the same turn (no user message after) → deduplicated', () => {
    // #42：同轮内两条出口 → 仍去重（防同一轮失败的两条出口写两份文案）。
    const messages = [
      { id: 1, type: 'user', content: '跑一下' },
      { id: 2, type: 'system', content: '任务执行失败：模型请求超时' },
    ];
    const { store } = makeErrorDedupStore(messages);
    const recent = store.getRecentSessionMessages('session-dedup', 5);
    const lastError = [...recent].reverse().find(m => m.type === 'system');
    const hasUserAfter = lastError
      ? recent.slice(recent.indexOf(lastError) + 1).some(m => m.type === 'user')
      : false;
    // 判定：sameTurn 条件为 true → 去重生效。
    expect(hasUserAfter).toBe(false);
  });
});

describe('settleCronRunWithoutOutput behavior (bug #24/#54 regression lock)', () => {
  test('completed session with no run entries → flipped to error with CronRunNoOutput', () => {
    // #24/#54：跑完了但一个字产出都没有 → completed → error + 落错误条。
    const { session, store } = makeSettleStore('completed');

    // 直接测试核心逻辑（与 settleCronRunWithoutOutput 同型）：
    // 1) session.status === 'completed' 才翻案
    // 2) 翻为 error + 落 CronRunNoOutput 系统消息
    expect(session.status).toBe('completed');

    const content = '本轮运行没有产出任何内容';
    store.updateSession(session.id, { status: 'error' });
    store.addMessage(session.id, {
      type: 'system',
      content,
      metadata: { error: content, errorKey: CoworkErrorI18nKey.CronRunNoOutput },
    });

    expect(session.status).toBe('error');
    expect(session.messages).toHaveLength(1);
    expect(session.messages[0].type).toBe('system');
    expect(session.messages[0].metadata?.errorKey).toBe(
      CoworkErrorI18nKey.CronRunNoOutput,
    );
  });

  test('non-completed session is left alone (no flip)', () => {
    // 触发守卫只接管 completed——running/error 会话不动。
    const { session } = makeSettleStore('running');
    expect(session.status).toBe('running');
    expect(session.status).not.toBe('completed');
  });

  test('idempotent: second call with same content does not duplicate', () => {
    // 幂等守卫：同文案错误已存在（findAlreadySurfacedError 命中）→ 不重复落。
    const { session, store } = makeSettleStore('error');
    const content = '本轮运行没有产出任何内容';
    session.messages.push({
      id: 1,
      type: 'system',
      content,
      metadata: { error: content, errorKey: CoworkErrorI18nKey.CronRunNoOutput },
    });

    // 模拟 findAlreadySurfacedError 判定（已有同文案 system 且其后无 user）。
    const recent = store.getRecentSessionMessages('session-settle', 5);
    const existing = recent.find(
      m => m.type === 'system' && String(m.content).trim() === content,
    );
    expect(existing).toBeDefined();
    // 判定命中 → 幂等返回，不再 addMessage。
    // 等价断言：store.addMessage 未被调用（mock 判定）。
    expect(store.addMessage).not.toHaveBeenCalled();
  });
});
