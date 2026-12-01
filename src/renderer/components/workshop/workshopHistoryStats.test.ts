import { describe, expect, test, vi } from 'vitest';

import type { SkillHistoryScanResult } from '../../../shared/skills/workshop';
import {
  commitHistoryStats,
  createHistoryStatsFetcher,
  createHistoryStatsStore,
  historyStatsEqual,
  isEmptyHistoryShard,
  parseCachedHistoryStats,
  WORKSHOP_HISTORY_CACHE_KEY,
} from './workshopHistoryStats';

const stats = (overrides: Partial<SkillHistoryScanResult> = {}): SkillHistoryScanResult => ({
  schema: 'openclaw.skill-workshop.history-scan.v1',
  hasScanned: true,
  reviewedSessions: 12,
  ideasFound: 3,
  hasMore: false,
  lastScanReviewed: 5,
  lastScanIdeas: 1,
  lastScanAt: '2026-12-01T00:10:00.000Z',
  ...overrides,
});

/** 可控的假 localStorage：能预置、能读回、能模拟写失败。 */
const fakeStorage = (initial?: Record<string, string>) => {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  let writable = true;
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (!writable) throw new Error('QuotaExceededError');
      map.set(key, value);
    },
    dump: () => Object.fromEntries(map),
    setWritable: (value: boolean) => { writable = value; },
  };
};

describe('parseCachedHistoryStats', () => {
  test('合法快照原样读回', () => {
    expect(parseCachedHistoryStats(JSON.stringify(stats()))).toEqual(stats());
  });

  test('空 / 非对象 / 坏 JSON / reviewedSessions 不是数 ⇒ null', () => {
    expect(parseCachedHistoryStats(null)).toBeNull();
    expect(parseCachedHistoryStats('')).toBeNull();
    expect(parseCachedHistoryStats('not json')).toBeNull();
    expect(parseCachedHistoryStats('[1,2]')).toBeNull();
    expect(parseCachedHistoryStats('{"hasScanned":true}')).toBeNull();
    expect(parseCachedHistoryStats(JSON.stringify(stats({ reviewedSessions: -1 })))).toBeNull();
    expect(parseCachedHistoryStats(JSON.stringify(stats({ reviewedSessions: Number.NaN })))).toBeNull();
  });

  test('reviewedSessions 为 0 的合法空态要能读回（不是坏值）', () => {
    const empty = stats({ hasScanned: false, reviewedSessions: 0, ideasFound: 0, lastScanReviewed: 0, lastScanIdeas: 0 });
    delete (empty as Partial<SkillHistoryScanResult>).lastScanAt;
    expect(parseCachedHistoryStats(JSON.stringify(empty))).toEqual(empty);
  });
});

describe('isEmptyHistoryShard', () => {
  test('只有「没扫过 且 审阅 0 个」才算空分片', () => {
    expect(isEmptyHistoryShard(stats({ hasScanned: false, reviewedSessions: 0 }))).toBe(true);
    expect(isEmptyHistoryShard(stats({ hasScanned: true, reviewedSessions: 0 }))).toBe(false);
    expect(isEmptyHistoryShard(stats({ hasScanned: false, reviewedSessions: 1 }))).toBe(false);
  });
});

describe('historyStatsEqual', () => {
  test('内容相同 ⇒ 相等；任一字段不同 ⇒ 不等', () => {
    expect(historyStatsEqual(stats(), stats())).toBe(true);
    expect(historyStatsEqual(stats(), stats({ reviewedSessions: 13 }))).toBe(false);
    expect(historyStatsEqual(stats(), stats({ hasMore: true }))).toBe(false);
    expect(historyStatsEqual(stats(), stats({ lastScanAt: '2026-12-02T00:00:00.000Z' }))).toBe(false);
  });

  test('一边多一个键也算不等', () => {
    const extra = { ...stats(), oldestReviewedAt: '2026-11-01T00:00:00.000Z' } as SkillHistoryScanResult;
    expect(historyStatsEqual(stats(), extra)).toBe(false);
  });
});

describe('createHistoryStatsStore', () => {
  test('首次读：从 localStorage 恢复上次暂存的值', () => {
    const storage = fakeStorage({ [WORKSHOP_HISTORY_CACHE_KEY]: JSON.stringify(stats({ reviewedSessions: 40 })) });
    expect(createHistoryStatsStore(storage).get()?.reviewedSessions).toBe(40);
  });

  test('没有暂存 ⇒ null（界面显示 --，不显示 0）', () => {
    expect(createHistoryStatsStore(fakeStorage()).get()).toBeNull();
    expect(createHistoryStatsStore(undefined).get()).toBeNull();
  });

  test('localStorage 里是坏值 ⇒ 当作没有，不抛', () => {
    expect(createHistoryStatsStore(fakeStorage({ [WORKSHOP_HISTORY_CACHE_KEY]: '{oops' })).get()).toBeNull();
  });

  test('set 之后：内存里有、localStorage 也落盘（重启后还能读到）', () => {
    const storage = fakeStorage();
    const store = createHistoryStatsStore(storage);
    store.set(stats({ reviewedSessions: 7 }));
    expect(store.get()?.reviewedSessions).toBe(7);
    // 用同一个 storage 再建一个 store = 模拟「应用重启后重新读」。
    expect(createHistoryStatsStore(storage).get()?.reviewedSessions).toBe(7);
  });

  test('localStorage 写不进（配额满）⇒ 内存里仍然有效，不抛', () => {
    const storage = fakeStorage();
    storage.setWritable(false);
    const store = createHistoryStatsStore(storage);
    expect(() => store.set(stats({ reviewedSessions: 9 }))).not.toThrow();
    expect(store.get()?.reviewedSessions).toBe(9);
  });

  test('订阅者只在值被 set 时收到通知；取消订阅后不再收到', () => {
    const store = createHistoryStatsStore(fakeStorage());
    const seen: number[] = [];
    const unsubscribe = store.subscribe((next) => seen.push(next.reviewedSessions));
    store.set(stats({ reviewedSessions: 1 }));
    store.set(stats({ reviewedSessions: 2 }));
    unsubscribe();
    store.set(stats({ reviewedSessions: 3 }));
    expect(seen).toEqual([1, 2]);
  });

  test('订阅者里抛错不影响其它订阅者，也不影响 set 完成', () => {
    const store = createHistoryStatsStore(fakeStorage());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const second: number[] = [];
    store.subscribe(() => { throw new Error('listener boom'); });
    store.subscribe((next) => second.push(next.reviewedSessions));
    store.set(stats({ reviewedSessions: 5 }));
    expect(store.get()?.reviewedSessions).toBe(5);
    // 第二个订阅者排在抛错的那个后面，仍然要收到通知。
    expect(second).toEqual([5]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('commitHistoryStats（写暂存的唯一入口）', () => {
  test('正常值直接写入并通知订阅者', () => {
    const store = createHistoryStatsStore(fakeStorage());
    expect(commitHistoryStats(store, stats({ reviewedSessions: 12 }))).toBe(true);
    expect(store.get()?.reviewedSessions).toBe(12);
  });

  test('【回归】已有非空统计时，空分片不许覆盖（「已审阅数据没了」老 bug）', () => {
    const storage = fakeStorage();
    const store = createHistoryStatsStore(storage);
    commitHistoryStats(store, stats({ reviewedSessions: 34 }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    // 引擎解析到另一套 workspace/store 时回的就是这种全零空态。
    const emptyShard = stats({ hasScanned: false, reviewedSessions: 0, ideasFound: 0, lastScanReviewed: 0, lastScanIdeas: 0 });
    expect(commitHistoryStats(store, emptyShard)).toBe(false);

    expect(store.get()?.reviewedSessions).toBe(34);
    expect(createHistoryStatsStore(storage).get()?.reviewedSessions).toBe(34);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test('本来就没有统计（或也是空的）时，空态可以写入 —— 首次「确实扫过 0 个」要能落地', () => {
    const store = createHistoryStatsStore(fakeStorage());
    const empty = stats({ hasScanned: false, reviewedSessions: 0 });
    expect(commitHistoryStats(store, empty)).toBe(true);
    expect(store.get()).toEqual(empty);
    expect(commitHistoryStats(store, empty)).toBe(true);
  });

  test('非空的新值照常覆盖（扫描后数字增长）', () => {
    const store = createHistoryStatsStore(fakeStorage());
    commitHistoryStats(store, stats({ reviewedSessions: 34 }));
    expect(commitHistoryStats(store, stats({ reviewedSessions: 50 }))).toBe(true);
    expect(store.get()?.reviewedSessions).toBe(50);
  });
});

describe('createHistoryStatsFetcher（取数口）', () => {
  const ok = (data: SkillHistoryScanResult) => ({ success: true, data });

  test('成功 ⇒ 写入暂存并返回该值', async () => {
    const store = createHistoryStatsStore(fakeStorage());
    const fetchRemote = vi.fn(async () => ok(stats({ reviewedSessions: 8 })));
    const fetchStats = createHistoryStatsFetcher({ store, fetchRemote });
    expect(await fetchStats()).toEqual(stats({ reviewedSessions: 8 }));
    expect(store.get()?.reviewedSessions).toBe(8);
    expect(fetchRemote).toHaveBeenCalledTimes(1);
  });

  test('失败（引擎没就绪等）⇒ 返回 null，暂存保持原值', async () => {
    const store = createHistoryStatsStore(fakeStorage());
    commitHistoryStats(store, stats({ reviewedSessions: 21 }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchStats = createHistoryStatsFetcher({
      store,
      fetchRemote: async () => ({ success: false, error: 'engine not ready' }),
    });
    expect(await fetchStats()).toBeNull();
    expect(store.get()?.reviewedSessions).toBe(21);
    warn.mockRestore();
  });

  test('取数抛异常 ⇒ 吞掉返回 null，暂存保持原值（fire-and-forget 不能炸）', async () => {
    const store = createHistoryStatsStore(fakeStorage());
    commitHistoryStats(store, stats({ reviewedSessions: 21 }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchStats = createHistoryStatsFetcher({
      store,
      fetchRemote: async () => { throw new Error('ipc timeout'); },
    });
    expect(await fetchStats()).toBeNull();
    expect(store.get()?.reviewedSessions).toBe(21);
    warn.mockRestore();
  });

  test('回的是空分片 ⇒ 不写入，返回 null', async () => {
    const store = createHistoryStatsStore(fakeStorage());
    commitHistoryStats(store, stats({ reviewedSessions: 21 }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchStats = createHistoryStatsFetcher({
      store,
      fetchRemote: async () => ok(stats({ hasScanned: false, reviewedSessions: 0 })),
    });
    expect(await fetchStats()).toBeNull();
    expect(store.get()?.reviewedSessions).toBe(21);
    warn.mockRestore();
  });

  test('【去重】在飞期间并发调用只打一次引擎，拿到同一个结果', async () => {
    const store = createHistoryStatsStore(fakeStorage());
    let release!: (value: { success: boolean; data: SkillHistoryScanResult }) => void;
    const fetchRemote = vi.fn(
      () => new Promise<{ success: boolean; data: SkillHistoryScanResult }>((resolve) => { release = resolve; }),
    );
    const fetchStats = createHistoryStatsFetcher({ store, fetchRemote });

    const first = fetchStats();
    const second = fetchStats();
    const third = fetchStats();
    expect(fetchRemote).toHaveBeenCalledTimes(1);

    release(ok(stats({ reviewedSessions: 66 })));
    expect(await Promise.all([first, second, third])).toEqual([
      stats({ reviewedSessions: 66 }),
      stats({ reviewedSessions: 66 }),
      stats({ reviewedSessions: 66 }),
    ]);
  });

  test('【去重】上一轮结束后可以再发（不是永久缓存）', async () => {
    const store = createHistoryStatsStore(fakeStorage());
    const fetchRemote = vi.fn(async () => ok(stats({ reviewedSessions: 1 })));
    const fetchStats = createHistoryStatsFetcher({ store, fetchRemote });
    await fetchStats();
    await fetchStats();
    expect(fetchRemote).toHaveBeenCalledTimes(2);
  });
});
