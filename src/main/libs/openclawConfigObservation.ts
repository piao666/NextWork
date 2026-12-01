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
  /**
   * 其中「近期有可见产出推进」的轮数（见 adapter.countProgressingActiveTurns，
   * 2026-11-24 新增）。可选字段：旧快照/测试可以不给，缺省按 0 处理（退回纯
   * 年轻轮语义，不改变既有行为）。
   */
  progressingActiveTurns?: number;
  /** 还在 turn-start → activeTurns.set 启动窗口的轮数（天然年轻）。 */
  pendingTurnStartups: number;
  /** IM 在飞会话数（无年龄信息，保守不参与顺延）。 */
  imActiveSessions: number;
  /** 定时任务在跑（引擎侧有 backoff 重跑兜底，保守不参与顺延）。null = 未知。 */
  cronBusy: boolean | null;
  /**
   * 网关心跳（tick）距今的毫秒数，null = 尚未收到过心跳 / 未知。
   *
   * 2026-11-30 现场的关键反证：网关自己卡死时，「轮 90s 没产出」不是轮 hang
   * 的证据——是网关没空转发。见 shouldDeferHardCapForHealthyTurns。
   */
  gatewayTickAgeMs?: number | null;
  /**
   * 网关上一次**自报卡顿**距今的毫秒数，null = 本次网关进程从未自报过 / 未知。
   * 可选字段：缺省时行为与 2026-11-30 版完全一致。
   *
   * 2026-12-01 现场的关键缺口（诊断包 056f25d7）：gatewayTickAgeMs 只在网关**整个**
   * 90s 没有任何事件时才豁免，而任何事件都会刷新它——被占满的网关仍在转发
   * 别的会话和定时任务的事件，tickAge 始终很小，豁免永远走不到。但网关自己
   * 每 30s 都在报 `heartbeat delayed: overdue=26112ms / 35723ms`：它活着，只是
   * 转不动。「轮静默」+「网关自报卡顿」同样是归因给网关，见
   * shouldDeferHardCapForHealthyTurns。
   */
  gatewayStruggleAgeMs?: number | null;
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

/**
 * 2026-11-24 治本第二层（诊断包 b8eab9f1 / accb3f5c）：硬超时杀轮前的「健康轮」
 * 顺延判定。5 分钟硬闸的存在意义是防「hang 死的会话永远拦着重启」——hang 轮
 * 和**健康推进中**的轮可判：本轮把 young（零输出、刚起跑）扩展成 young ∪
 * progressing（90s 内有可见产出：正文流 / 工具调用 / 思考流）。现场：流浪动物
 * PPT 轮 5m04s 龄、每几秒一次工具调用，被硬闸整轮杀掉落「执行失败」卡。
 *
 * 与年轻轮判定的差别：健康判定不看年龄——跑了 10 分钟但一直有产出的轮同样
 * 不该杀；判据是「最近还有没有动静」。计数有双计容差（年轻轮可同时因工具
 * 活动算进 progressing），所以用 young+progressing ≥ activeTurns 判「全部
 * 健康」，宁可多顺延也不误杀。IM / cron 仍保守不参与（无进度信号）。
 * 消费方是 main.ts 的可续期顺延（有轮数上限，不会退化成死循环）。
 *
 * 2026-11-30 补充（诊断包 f298f26e / af4572b2）：网关自身卡死时的静默豁免。
 * 现场网关启动期 `sidecars.control-ui-assets` 单步耗时 295s、事件循环满载，
 * 自身心跳迟到 112s；两条在飞轮分别 142s / 104s 无产出，被判成 hang 直接
 * SIGTERM。实际两条轮都健康——网关 17:48:48 一恢复，它们在 17:48:54/55 立刻
 * 续上，但判决已在 27 秒前做出。「轮没产出」可能只是网关没空转发，不是轮
 * hang 的证据：网关心跳也迟到超过静默阈值时，静默归因于网关，不判轮 hang。
 * 仍须有轮在飞才豁免——没有轮就没有可保护的对象，照旧执行。
 *
 * 2026-12-01 补充（诊断包 056f25d7）：上面的豁免有个缺口——tickAge 在网关
 * 转发**任何**事件时都会刷新。网关被占满时仍在转发别的会话 / cron 的事件，
 * tickAge 始终只有几秒，豁免永远走不到；而轮的事件恰恰是转发不出来的那些。
 * 现场：歌词技能轮 11:14:02 写完两个文件，11:14:13 后静默；网关 11:14:58 /
 * 11:16:03 两次自报心跳迟到 26s / 36s；11:16:43 判定 progressing=0 且
 * tickAge 很小 → 判杀。引擎自己 11:16:03 的诊断是这一轮
 * `activeWorkKind=model_call lastProgressAge=0s recovery=none`——完全健康。
 * 所以再加一条独立证据：网关近期**自己报告过卡顿**。它比 tickAge 豁免更宽
 * （不必整个静默窗口没事件），但门槛仍然是网关自己承认的，不是主进程猜的。
 */
export function shouldDeferHardCapForHealthyTurns(snapshot: HardCapWorkloadSnapshot): boolean {
  if (snapshot.cronBusy === true) return false;
  if (snapshot.imActiveSessions > 0) return false;
  const progressing = snapshot.progressingActiveTurns ?? 0;
  if (snapshot.activeTurns > 0) {
    // 网关自身停摆：此刻没有任何轮能产出，静默不能算到轮头上。
    if (
      snapshot.gatewayTickAgeMs != null
      && snapshot.gatewayTickAgeMs > GATEWAY_STALL_TICK_AGE_MS
    ) {
      return true;
    }
    // 网关近期自报卡顿（满载 / 心跳明显迟到）：它转发不出轮的事件是必然的，
    // 轮的静默同样不能算到轮头上。见 gatewayStruggleAgeMs 字段说明。
    if (
      snapshot.gatewayStruggleAgeMs != null
      && snapshot.gatewayStruggleAgeMs <= GATEWAY_STRUGGLE_FRESH_MS
    ) {
      return true;
    }
    // 全部登记轮要么年轻要么在推进 → 健康，可顺延。存在任何一条
    // 「既不年轻又无近期产出」的轮（真 hang）→ 立刻杀，保持原语义。
    return snapshot.youngActiveTurns + progressing >= snapshot.activeTurns;
  }
  // 无登记轮：纯起步窗口仍算有活跃证据（与年轻轮判定同口径）。
  return snapshot.pendingTurnStartups > 0;
}

/**
 * 网关「自身停摆」的判据：网关心跳距今超过该值。与 adapter 侧轮的进度保鲜期
 * RESTART_GATE_PROGRESS_STALE_MS（90s）同口径——网关整整一个静默窗口没心跳，
 * 说明整段静默网关都没在工作，轮没产出不能归因于轮。
 */
const GATEWAY_STALL_TICK_AGE_MS = 90_000;

/**
 * 「网关自报卡顿」证据的保鲜期：距网关上一次自报不超过这么久，轮的静默就
 * 归因给网关。
 *
 * 取值依据：引擎的 liveness 采样间隔是 30s，一条卡顿自报在下一条之前最多
 * 「迟到量 + 30s」仍然属实。2026-12-01 现场判杀时刻（11:16:43）距上一条自报
 * （11:16:03，overdue=35723ms）40s。取 90s 与轮进度保鲜期同口径——网关自报
 * 卡顿后整整一个轮进度窗口内，轮没产出都不该算轮 hang；超过则回到原语义，
 * 真卡死的轮照样被处理。顺延轮数上限（5 轮）不受影响，不会变成无限等。
 */
const GATEWAY_STRUGGLE_FRESH_MS = 90_000;