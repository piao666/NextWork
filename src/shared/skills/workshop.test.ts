import { describe, expect, it } from 'vitest';
import { shouldRefreshAfterHistoryScan } from './workshop';

// 2026-12-04 方案 A：扫描完成事件带上本次增量，空转扫描不再触发列表刷新。
// 现场：测试机 13 个工作区各一个扫描任务、1 分钟周期，平均每 4~5 秒「完成」一次；
// 事件不带结果 ⇒ 客户端每次都拉一遍提案列表，一天 466 次（90 分位 15 秒）。
describe('shouldRefreshAfterHistoryScan', () => {
  it('does not refresh an idle scan (no sessions reviewed, no proposals, nothing scanned)', () => {
    expect(shouldRefreshAfterHistoryScan({
      reviewedSessions: 0,
      ideasFound: 0,
      scannedWorkspaces: 0,
    })).toBe(false);
  });

  it('refreshes when the scan produced proposals', () => {
    expect(shouldRefreshAfterHistoryScan({
      reviewedSessions: 6,
      ideasFound: 2,
      scannedWorkspaces: 1,
    })).toBe(true);
  });

  it('refreshes when sessions were reviewed even if no proposal came out', () => {
    // 审了会话但没出提案：「已审阅 N 个会话」的统计变了，仍然要刷新。
    expect(shouldRefreshAfterHistoryScan({
      reviewedSessions: 20,
      ideasFound: 0,
      scannedWorkspaces: 2,
    })).toBe(true);
  });

  it('refreshes when a workspace was scanned even with zero counts elsewhere', () => {
    // 只要有工作区真的执行了扫描就刷新：单看计数为 0 无法排除引擎漏报。
    expect(shouldRefreshAfterHistoryScan({
      reviewedSessions: 0,
      ideasFound: 0,
      scannedWorkspaces: 1,
    })).toBe(true);
  });

  it('refreshes when the engine did not report counts (unknown)', () => {
    // 引擎版本较旧 / 执行失败 / 事件不带结果：字段缺失 = 未知，必须照旧刷新，
    // 否则与旧引擎搭配时会漏掉真实的提案变化。
    expect(shouldRefreshAfterHistoryScan({})).toBe(true);
    expect(shouldRefreshAfterHistoryScan({ agentId: 'main' })).toBe(true);
    expect(shouldRefreshAfterHistoryScan(undefined)).toBe(true);
    expect(shouldRefreshAfterHistoryScan(null)).toBe(true);
  });

  it('refreshes when only some counts are present (partial payload counts as unknown)', () => {
    // 主进程要么三个数齐全、要么都不带；这里守住「残缺载荷不会被误判成空转」。
    expect(shouldRefreshAfterHistoryScan({ reviewedSessions: 0, ideasFound: 0 })).toBe(true);
    expect(shouldRefreshAfterHistoryScan({ ideasFound: 0, scannedWorkspaces: 0 })).toBe(true);
  });

  it('refreshes on non-finite counts', () => {
    expect(shouldRefreshAfterHistoryScan({
      reviewedSessions: Number.NaN,
      ideasFound: 0,
      scannedWorkspaces: 0,
    })).toBe(true);
  });
});
