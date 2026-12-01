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
 * 2026-11-30 补充（诊断包 f298f26e / af4572b2）：网关自身卡死时的静默豁免。
 * 现场网关启动期事件循环满载、自身心跳迟到 112s，两条在飞轮 142s / 104s
 * 无产出被当成 hang 杀掉——网关一恢复它们立刻续上。「轮没产出」+「网关心跳
 * 也迟到」⇒ 静默归因于网关，不判轮 hang。
 */
describe('shouldDeferHardCapForHealthyTurns: gateway-stall silence waiver', () => {
  it('defers when turns are silent but the gateway itself is stalled (the 2026-11-30 incident shape)', () => {
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 2,
      youngActiveTurns: 0,
      progressingActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
      gatewayTickAgeMs: 112_000,
    })).toBe(true);
  });

  it('does not waive when the gateway is healthy and a turn is genuinely silent', () => {
    // 网关心跳正常 → 轮 90s 没产出就是轮自己的问题，hang 兜底照旧。
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
      gatewayTickAgeMs: 1_500,
    })).toBe(false);
  });

  it('does not waive when tick age is unknown (no heartbeat ever received)', () => {
    // null = 未收到过心跳。缺证据不构成豁免，保持原语义。
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
      gatewayTickAgeMs: null,
    })).toBe(false);
  });

  it('does not waive when nothing is in flight (nothing to protect)', () => {
    // 没有轮在飞时，网关卡死也不该拦住重启——重启恰恰是解卡的手段。
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 0,
      youngActiveTurns: 0,
      progressingActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
      gatewayTickAgeMs: 112_000,
    })).toBe(false);
  });

  it('still keeps IM / cron conservative even when the gateway is stalled', () => {
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 1,
      cronBusy: false,
      gatewayTickAgeMs: 112_000,
    })).toBe(false);
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: true,
      gatewayTickAgeMs: 112_000,
    })).toBe(false);
  });

  it('uses the stall threshold exactly: at the boundary the gateway is not yet stalled', () => {
    const base = {
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    };
    expect(shouldDeferHardCapForHealthyTurns({ ...base, gatewayTickAgeMs: 90_000 })).toBe(false);
    expect(shouldDeferHardCapForHealthyTurns({ ...base, gatewayTickAgeMs: 90_001 })).toBe(true);
  });

  it('leaves snapshots without tick age on the pre-existing healthy-turn semantics', () => {
    // 字段缺省（旧调用方 / 旧测试）→ 行为与 2026-11-24 版完全一致。
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 1,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(true);
    expect(shouldDeferHardCapForHealthyTurns({
      activeTurns: 1,
      youngActiveTurns: 0,
      progressingActiveTurns: 0,
      pendingTurnStartups: 0,
      imActiveSessions: 0,
      cronBusy: false,
    })).toBe(false);
  });

  /**
   * 事故回放（时间线取自 2026-11-30 主进程日志）。注意：静默豁免救不了这次
   * 现场——网关卡死中仍有零星输出，tickAge 只有 7.5s，豁免不触发。真正救回
   * 它的是执行前重判（17:49:12 两轮刚续上）。这组用例钉住这个事实，防止
   * 以后误以为「网关卡死豁免」覆盖了这类场景。
   */
  describe('2026-11-30 incident replay', () => {
    it('17:48:27 到点判定：两轮静默 142s/104s、网关 7.5s 前有输出 → 判杀（与现场一致）', () => {
      expect(shouldDeferHardCapForHealthyTurns({
        activeTurns: 2,
        youngActiveTurns: 0,
        progressingActiveTurns: 0,
        pendingTurnStartups: 0,
        imActiveSessions: 0,
        cronBusy: false,
        gatewayTickAgeMs: 7_500,
      })).toBe(false);
    });

    it('17:49:12 执行前重判：两轮刚续上（0.1s / 18s 前有产出）→ 顺延（修复生效点）', () => {
      expect(shouldDeferHardCapForHealthyTurns({
        activeTurns: 2,
        youngActiveTurns: 0,
        progressingActiveTurns: 2,
        pendingTurnStartups: 0,
        imActiveSessions: 0,
        cronBusy: false,
        gatewayTickAgeMs: 100,
      })).toBe(true);
    });

    it('顺延一轮内轮停摆（>90s 无产出、网关正常）→ 下一窗口边界照杀', () => {
      expect(shouldDeferHardCapForHealthyTurns({
        activeTurns: 2,
        youngActiveTurns: 0,
        progressingActiveTurns: 0,
        pendingTurnStartups: 0,
        imActiveSessions: 0,
        cronBusy: false,
        gatewayTickAgeMs: 2_000,
      })).toBe(false);
    });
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
