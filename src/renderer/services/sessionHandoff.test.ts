import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { store } from '../store';
import { setContextUsage, setSessionHandoffHandled } from '../store/slices/coworkSlice';
import type { CoworkContextUsage } from '../types/cowork';
import { coworkService } from './cowork';
import { readSessionHandoffHandledMap, writeSessionHandoffHandled } from './sessionHandoffPreference';

/**
 * 「压缩后占用仍偏高 → 建议开新任务」的判定。
 *
 * 判定刻意跨两次 usage 上报：压缩完成那一次的读数是**压缩前**的（引擎侧指标要等
 * 1500ms 二次刷新回写），所以 service 只在第一次记 pending，第二次才拿 percent 判定。
 * 这组用例就是钉住这个时序。
 */

/**
 * 每个用例用自己的 sessionId：redux store 是模块级单例，
 * 卡片状态没有跨用例重置的 action，靠独立 key 避免互相串味。
 */
const usageFor = (
  sessionId: string,
  overrides: Partial<CoworkContextUsage> = {},
): CoworkContextUsage => ({
  sessionId,
  usedTokens: 100_000,
  contextTokens: 200_000,
  percent: 50,
  compactionCount: 0,
  status: 'normal',
  updatedAt: 1,
  ...overrides,
});

/** 按顺序逐个返回读数，模拟引擎的多次上报。 */
const stubUsageSequence = (usages: CoworkContextUsage[]): void => {
  let index = 0;
  const getContextUsage = vi.fn(async () => {
    const usage = usages[Math.min(index, usages.length - 1)];
    index += 1;
    return { success: true, usage };
  });
  vi.stubGlobal('window', { electron: { cowork: { getContextUsage } } });
};

/** 走两次刷新：第一次「压缩刚完成」，第二次「引擎二次刷新后的准确读数」。 */
const refreshTwice = async (sessionId: string): Promise<void> => {
  await coworkService.refreshContextUsage(sessionId, { notifyCompaction: true });
  await coworkService.refreshContextUsage(sessionId, { notifyCompaction: true });
};

beforeEach(() => {
  coworkService.clearSession();
});

afterEach(() => {
  coworkService.clearSession();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('coworkService session handoff suggestion', () => {
  test('suggests a handoff when usage is still high after compaction', async () => {
    const sessionId = 'session-handoff-high';
    store.dispatch(setContextUsage(usageFor(sessionId, { compactionCount: 0 })));
    stubUsageSequence([
      // 压缩刚完成：读数还没回写，此刻看着更高，不能据此判定。
      usageFor(sessionId, { compactionCount: 1, percent: 88 }),
      // 引擎侧二次刷新的准确读数。
      usageFor(sessionId, { compactionCount: 1, percent: 72 }),
    ]);

    await coworkService.refreshContextUsage(sessionId, { notifyCompaction: true });
    expect(store.getState().cowork.sessionHandoffBySessionId[sessionId]).toBeUndefined();

    await coworkService.refreshContextUsage(sessionId, { notifyCompaction: true });
    expect(store.getState().cowork.sessionHandoffBySessionId[sessionId]).toEqual({
      compactionCount: 1,
    });
  });

  test('does not suggest a handoff when compaction brought usage back down', async () => {
    const sessionId = 'session-handoff-low';
    store.dispatch(setContextUsage(usageFor(sessionId, { compactionCount: 0 })));
    stubUsageSequence([
      usageFor(sessionId, { compactionCount: 1, percent: 88 }),
      usageFor(sessionId, { compactionCount: 1, percent: 24 }),
    ]);

    await refreshTwice(sessionId);

    expect(store.getState().cowork.sessionHandoffBySessionId[sessionId]).toBeUndefined();
  });

  test('does not re-suggest the same compaction after the user handled it', async () => {
    const sessionId = 'session-handoff-handled';
    store.dispatch(setContextUsage(usageFor(sessionId, { compactionCount: 0 })));
    // 用户已经点过「开启新任务」或「不用了」。
    store.dispatch(setSessionHandoffHandled({ [sessionId]: 1 }));
    stubUsageSequence([
      usageFor(sessionId, { compactionCount: 1, percent: 88 }),
      usageFor(sessionId, { compactionCount: 1, percent: 72 }),
    ]);

    await refreshTwice(sessionId);

    expect(store.getState().cowork.sessionHandoffBySessionId[sessionId]).toBeUndefined();
  });

  test('suggests again once a later compaction pushes the count higher', async () => {
    const sessionId = 'session-handoff-again';
    store.dispatch(setContextUsage(usageFor(sessionId, { compactionCount: 1 })));
    // 上一次压缩（count=1）已被处理，不该挡住 count=2。
    store.dispatch(setSessionHandoffHandled({ [sessionId]: 1 }));
    stubUsageSequence([
      usageFor(sessionId, { compactionCount: 2, percent: 90 }),
      usageFor(sessionId, { compactionCount: 2, percent: 66 }),
    ]);

    await refreshTwice(sessionId);

    expect(store.getState().cowork.sessionHandoffBySessionId[sessionId]).toEqual({
      compactionCount: 2,
    });
  });

  test('ignores a usage update that has no pending compaction', async () => {
    const sessionId = 'session-handoff-no-pending';
    store.dispatch(setContextUsage(usageFor(sessionId, { compactionCount: 0 })));
    stubUsageSequence([
      // count 没涨（同一次压缩的重复上报）→ 不该记 pending。
      usageFor(sessionId, { compactionCount: 0, percent: 85 }),
      usageFor(sessionId, { compactionCount: 0, percent: 85 }),
    ]);

    await refreshTwice(sessionId);

    expect(store.getState().cowork.sessionHandoffBySessionId[sessionId]).toBeUndefined();
  });
});

describe('sessionHandoffPreference', () => {
  const stubLocalStorage = (): Map<string, string> => {
    const storage = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, value); },
      },
    });
    return storage;
  };

  test('round-trips handled counts and never moves backwards', () => {
    stubLocalStorage();

    writeSessionHandoffHandled('session-a', 2);
    expect(readSessionHandoffHandledMap()).toEqual({ 'session-a': 2 });

    // 更小的 count 不覆盖已有的更大值：否则「已处理」会被倒退成「未处理」。
    writeSessionHandoffHandled('session-a', 1);
    expect(readSessionHandoffHandledMap()).toEqual({ 'session-a': 2 });

    writeSessionHandoffHandled('session-b', 5);
    expect(readSessionHandoffHandledMap()).toEqual({ 'session-a': 2, 'session-b': 5 });
  });

  test('returns an empty map for corrupt storage instead of throwing', () => {
    const storage = stubLocalStorage();
    storage.set('cowork.sessionHandoff.handledBySession', '{not json');
    expect(readSessionHandoffHandledMap()).toEqual({});
  });
});