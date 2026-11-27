import { describe, expect, it } from 'vitest';
import {
  shouldDeferHardCapForHealthyTurns,
  shouldDeferHardCapForYoungTurns,
} from './openclawConfigObservation';

/**
 * 2026-11-19 修复（诊断包 8b2fcae9 交叉，会话 c30b8502）：deferred hard-cap
 * 到点时全部活跃证据都是「起步窗口内、零输出」的年轻轮 → 顺延一次。
 * 判定必须保守：任何一条「老」证据（老轮 / IM / cron）都回落原 hard-cap 语义。
 */
describe('shouldDeferHardCapForYoungTurns', () => {
  it('defers when the only in-flight turn is young', () => {
    expect(shouldDeferHardCapForYoungTurns({
      activeTurns: 1,
      youngActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(true);
  });

  it('defers when only startup-window turns exist (not yet registered)', () => {
    // turn-start → activeTurns.set 的启动窗口（3.3s 实测，慢机 27.5s），
    // 杀掉同样冤 —— 顺延窗口盖过 60s 保鲜期。
    expect(shouldDeferHardCapForYoungTurns({
      activeTurns: 0,
      youngActiveTurns: 0,
      pendingTurnStartups: 2,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(true);
  });

  it('does not defer when an old turn is in flight (hang stays guarded)', () => {
    // hard-cap 的存在意义：hang 死的轮不能永远拦住重启。老轮在场立刻杀。
    expect(shouldDeferHardCapForYoungTurns({
      activeTurns: 2,
      youngActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(false);
  });

  it('does not defer when a turn has produced output (young age alone is not enough)', () => {
    // 已见流式输出的轮不 young（committedAssistantText / hasSeenAgentAssistantStream），
    // adapter 侧计数已排除；这里验证「不全是年轻轮」的形态。
    expect(shouldDeferHardCapForYoungTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(false);
  });

  it('does not defer when an IM session is active (no age signal available)', () => {
    expect(shouldDeferHardCapForYoungTurns({
      activeTurns: 1,
      youngActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 1,
      cronBusy: false,
    })).toBe(false);
  });

  it('does not defer when cron has running jobs (engine backoff covers them)', () => {
    expect(shouldDeferHardCapForYoungTurns({
      activeTurns: 1,
      youngActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: true,
    })).toBe(false);
  });

  it('defers when cron busy state is unknown but all turns are young', () => {
    // cronBusy=null = CronJobService 未初始化/未知，不构成「老」证据。
    expect(shouldDeferHardCapForYoungTurns({
      activeTurns: 1,
      youngActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: null,
    })).toBe(true);
  });

  it('does not defer when nothing is active (nothing to protect)', () => {
    expect(shouldDeferHardCapForYoungTurns({
      activeTurns: 0,
      youngActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(false);
  });
});

/**
 * 2026-11-24 治本第二层（诊断包 b8eab9f1 / accb3f5c）：硬超时杀轮前的「健康轮」
 * 判定。现场被杀的流浪动物 PPT 轮 5m04s 龄、每几秒一次工具产出——年龄不是
 * hang 的证据，「最近有没有动静」才是。健康判定 = young ∪ progressing。
 */
describe('shouldDeferHardCapForHealthyTurns', () => {
  it('defers when the only in-flight turn is old but actively progressing (the 2026-11-24 incident shape)', () => {
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(true);
  });

  it('defers when young and progressing turns coexist', () => {
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 2,
      youngActiveTurns: 1,
      progressingActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(true);
  });

  it('tolerates young+progressing double counting on the same turn (tools before first text)', () => {
    // 年轻轮（零正文）同时有工具活动 → 两个计数都含它；宁可多顺延也不误杀。
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 1,
      progressingActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(true);
  });

  it('does not defer when any turn is stale (hang stays guarded regardless of age)', () => {
    // 跑了很久且 90s 内无产出 = 真 hang 候选 → 原语义立刻杀。
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 2,
      youngActiveTurns: 0,
      progressingActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(false);
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(false);
  });

  it('keeps young-turn semantics when progressing counts are absent (legacy snapshot)', () => {
    // progressingActiveTurns 缺省 → 退回纯年轻轮判定，不改变既有行为。
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(true);
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(false);
  });

  it('keeps IM / cron conservative (no progress signal available)', () => {
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 1,
      cronBusy: false,
    })).toBe(false);
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: true,
    })).toBe(false);
    // cronBusy=null（未知）不构成反证据。
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: null,
    })).toBe(true);
  });

  it('defers for pure startup-window turns and nothing else', () => {
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 0,
      youngActiveTurns: 0,
      progressingActiveTurns: 0,
      pendingTurnStartups: 1,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(true);
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 0,
      youngActiveTurns: 0,
      progressingActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(false);
  });
});
