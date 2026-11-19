/**
 * Workload evidence vocabulary for automatic OpenClaw config restarts.
 *
 * Ported from upstream `netease/main` commit b9f03477a
 * (`src/main/libs/openclawConfigObservation.ts`). Upstream's module is mostly
 * diagnostics plumbing — `writeConfigDiagnostic`, `observeConfigRecovery`, the
 * HMAC digest helper and the recovery enums — which this fork deliberately does
 * not carry: it has no consumer here and the digest helper would even add a
 * module-load side effect (a random key) for a log path we do not have. Only
 * the shared workload-state vocabulary is ported, because both the IM workload
 * tracker (`openclawImWorkloadTracker.ts`) and the restart gate in `main.ts`
 * need it.
 */

/** How much positively observed work is in flight on the gateway. */
export const ConfigWorkloadState = {
  Busy: 'busy',
  Idle: 'idle',
  Unknown: 'unknown',
} as const;
export type ConfigWorkloadState = typeof ConfigWorkloadState[keyof typeof ConfigWorkloadState];

/**
 * 硬超时兜底（deferred restart 的 5 分钟 hard cap）杀轮前的「年轻轮」顺延判定。
 *
 * 2026-11-19 现场（诊断包 8b2fcae9 交叉，会话 c30b8502）：网关过载 → config.set
 * 反复 file_lock_timeout → ConfigDelivery 6 次重投放弃 → 降级硬重启 → 16:12:01
 * deferred hard-cap 到点，`forceRestart` 穿透活跃守卫把唯一在飞轮（刚起跑 20 秒、
 * 零输出、第一个模型请求还没发出）SIGTERM 杀掉。5 分钟硬超时的存在意义是防
 * 「hang 死的会话永远拦着重启」，但 hang 轮和刚起跑的轮年龄完全不同——这个差异
 * 可判。全部活跃证据都来自「起步窗口内、零可见输出」的年轻轮时，硬超时顺延一次
 * （额度一次，第二次到点无条件杀，不会退化成死循环；空闲触发的 3s 轮询路径
 * 不受影响，轮跑完照常立即重启）。
 *
 * 「年轻」的阈值与零输出判据在 adapter 侧（RESTART_GATE_YOUNG_TURN_MS +
 * countYoungActiveTurns）；本函数只比数字，保持纯函数可测。
 */
export type HardCapWorkloadSnapshot = {
  /** runtime 登记的在飞轮数（activeTurns.size）。 */
  activeTurns: number;
  /** 其中「起步窗口内且零可见输出」的轮数（见 adapter.countYoungActiveTurns）。 */
  youngActiveTurns: number;
  /** 还在 turn-start → activeTurns.set 启动窗口的轮数（天然年轻）。 */
  pendingTurnStartups: number;
  /** IM 在飞会话数（无年龄信息，保守不参与顺延）。 */
  imActiveSessions: number;
  /** 定时任务在跑（引擎侧有 backoff 重跑兜底，保守不参与顺延）。null = 未知。 */
  cronBusy: boolean | null;
};

/**
 * 全部活跃证据都是年轻轮 → true（硬超时可顺延）。任何一条「老」证据
 * （非年轻的登记轮、IM 在飞、cron 在跑）都返回 false，保持原 hard-cap 语义。
 */
export function shouldDeferHardCapForYoungTurns(snapshot: HardCapWorkloadSnapshot): boolean {
  if (snapshot.cronBusy === true) return false;
  if (snapshot.imActiveSessions > 0) return false;
  // 有登记轮且不全是年轻轮 → 存在老轮，按原语义杀。
  if (snapshot.activeTurns !== snapshot.youngActiveTurns) return false;
  // 全年轻 / 纯起步窗口：至少要有一个活跃证据才谈得上「顺延」。
  return snapshot.activeTurns > 0 || snapshot.pendingTurnStartups > 0;
}