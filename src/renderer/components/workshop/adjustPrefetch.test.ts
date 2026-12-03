/**
 * 「修改」弹窗预取的判据测试（2026-12-01）。
 *
 * 每个用例对应一种真实场景。最要紧的是「读失败后不能变成失败风暴」那一组：
 * effect 的依赖里有 `details`，任何 state 触发重渲染都会重跑，没有去重就会连发。
 */
import { describe, expect, test } from 'vitest';

import { decideAdjustPrefetch } from './adjustPrefetch';

describe('decideAdjustPrefetch', () => {
  test('弹窗关着：不发，并清掉记录（下次打开重新来）', () => {
    expect(decideAdjustPrefetch({ targetId: null, prefetchedFor: 'p1', hasRevisionHash: false }))
      .toEqual({ nextPrefetchedFor: null, inspectId: null });
  });

  test('刚打开、这条从没读过详情：立刻补读，并记下已为这条补读过', () => {
    // 看板路径：详情 effect 读失败 ⇒ 没有缓存 ⇒ 用户仍能点「修改」。
    expect(decideAdjustPrefetch({ targetId: 'p1', prefetchedFor: null, hasRevisionHash: false }))
      .toEqual({ nextPrefetchedFor: 'p1', inspectId: 'p1' });
  });

  test('已有可用哈希：不发（列表路径恒走这里，看板详情已加载完也是）', () => {
    expect(decideAdjustPrefetch({ targetId: 'p1', prefetchedFor: null, hasRevisionHash: true }))
      .toEqual({ nextPrefetchedFor: 'p1', inspectId: null });
  });

  test('已为这条补读过：无论之后发生什么都不再发（防失败风暴）', () => {
    // effect 的依赖里有 `details`，下面三种情况都会让它重跑，入参完全一样，必须同一结果：
    //   · 读失败 —— details 没变，别的 state 触发重渲染就重跑。不挡 ⇒ 每次重渲染发一次；
    //   · 读回来却没有 revisionHash —— hasRevisionHash 仍是 false，只有这道闸能挡；
    //   · 读成功 —— 同一份入参（见下一个用例，哈希变 true 时结果相同）。
    expect(decideAdjustPrefetch({ targetId: 'p1', prefetchedFor: 'p1', hasRevisionHash: false }))
      .toEqual({ nextPrefetchedFor: 'p1', inspectId: null });
  });

  test('关掉弹窗再打开同一条：重新补读一次', () => {
    // 第一次打开：发。关闭：清记录。第二次打开：再发（这次引擎可能已经恢复）。
    const first = decideAdjustPrefetch({ targetId: 'p1', prefetchedFor: null, hasRevisionHash: false });
    expect(first.inspectId).toBe('p1');
    const closed = decideAdjustPrefetch({ targetId: null, prefetchedFor: first.nextPrefetchedFor, hasRevisionHash: false });
    expect(closed.nextPrefetchedFor).toBeNull();
    const reopened = decideAdjustPrefetch({ targetId: 'p1', prefetchedFor: closed.nextPrefetchedFor, hasRevisionHash: false });
    expect(reopened).toEqual({ nextPrefetchedFor: 'p1', inspectId: 'p1' });
  });

  test('弹窗从 A 换到 B（不关闭）：B 是另一条，按它自己的状态判', () => {
    // 为 A 补读过（还没回来），此时切到 B：不能被 A 的记录挡住。
    expect(decideAdjustPrefetch({ targetId: 'p2', prefetchedFor: 'p1', hasRevisionHash: false }))
      .toEqual({ nextPrefetchedFor: 'p2', inspectId: 'p2' });
    // B 已有哈希 ⇒ 不发，但记录要更新到 B（否则下次重渲染会被当成「没补读过」）。
    expect(decideAdjustPrefetch({ targetId: 'p2', prefetchedFor: 'p1', hasRevisionHash: true }))
      .toEqual({ nextPrefetchedFor: 'p2', inspectId: null });
  });

  test('详情读回来之后（有哈希了）：不再发', () => {
    // 预取成功 ⇒ details 写入 ⇒ effect 重跑 ⇒ 哈希有了。
    expect(decideAdjustPrefetch({ targetId: 'p1', prefetchedFor: 'p1', hasRevisionHash: true }))
      .toEqual({ nextPrefetchedFor: 'p1', inspectId: null });
  });
});
