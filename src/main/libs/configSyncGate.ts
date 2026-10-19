/**
 * 配置同步闸门（2026-09-26）：turn 起跑前等配置热投递收敛。
 *
 * 病根（0926 22:59 实测全链路）：app 侧 `syncOpenClawConfig` 写配置 + 走
 * `config.set` 热投递，与引擎正在跑的 turn 并发。引擎处理 config reload 时会发布
 * 新一代 prepared model runtime owner；turn 手里还攥着起跑时的旧 generation，内层
 * 再申请租约时对不上，fail-closed 抛
 * `prepared model runtime plugin generation was superseded`（引擎侧
 * agents/prepared-model-runtime-lease.ts），整轮失败，用户在界面上看到
 * 「模型请求失败，请重试」——而 auto 模式的模型切换白名单只认模型层故障
 * （见 coworkAutoFailover），不认这种引擎内部状态冲突，所以不会自己换模型。
 *
 * 那次时序（config.set 比 turn 早发起 6 秒、却晚落地 1.2 秒，是本次事故的全部）：
 *   22:59:43.6  app 发起 config.set（reason=skills-changed，耗时 7037ms——平时
 *               0.5~2s，这次撞上了同一时段技能路由/词表翻译的负载）
 *   22:59:47.7  发消息链路 sessions.patch（model sync before chat.send）
 *   22:59:49.4  chat.send，turn 开跑（qwen3.6-flash）
 *   22:59:50.2  投递才在引擎落地 hot reload（改了 agents.defaults.sessionStore /
 *               modelPolicy）→ 换代
 *   22:59:51.3  turn 被 supersede，整轮失败
 *
 * 治法：turn 起跑前等所有进行中的配置同步收敛。配置同步先于 turn 发起时本来就该
 * 排队，不拦；投递发起后 turn 才起跑时，把起跑往后推——这正是本次事故的形状。
 *
 * 为什么**不**在其反方向（配置投递前等 turn 空闲）也加一道：
 * `syncOpenClawConfig` 有 28 个调用点，其中若干就在会话/模型同步链路上——让它们
 * 等 turn 空闲，而 turn 又在等投递，就是循环等待，会话会永久卡死。投递侧等 turn
 * 又必须带超时兜底，兜底一到等于没拦。故只做起跑侧，且不做投递侧的对称拦截。
 *
 * 本模块不持锁、只观察。调用方（runTurn）把等待排在 activeTurns 注册之前，所以
 * 等待中的 turn 对 `hasActiveSessions()` 不可见，不会反过来拖住任何投递。
 */

/**
 * 与 openclawConfigDelivery 的 CONFIG_SET_TIMEOUT_MS（15s）对齐：超过它，投递
 * 自己会走 fallback（排一次延迟重启）并 resolve，再等也没有意义。
 */
const DEFAULT_SETTLE_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_MS = 50;

const inFlightConfigSyncs = new Set<Promise<unknown>>();

const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

/**
 * 登记一次进行中的配置同步（写文件 + 热投递），返回同一个 promise 供调用方 await。
 * 调用方的 await 语义不变，只是让 turn 起跑侧能看见它还没落地。
 */
export function trackConfigSync<T>(work: Promise<T>): Promise<T> {
  const tracked: Promise<unknown> = work;
  inFlightConfigSyncs.add(tracked);
  const release = (): void => {
    inFlightConfigSyncs.delete(tracked);
  };
  void tracked.then(release, release);
  return work;
}

/** 当前是否有进行中的配置同步。 */
export function hasInFlightConfigSync(): boolean {
  return inFlightConfigSyncs.size > 0;
}

/**
 * 等到所有进行中的配置同步收敛。
 *
 * 返回 true = 已收敛（或本来就没有），false = 超时放弃。超时时调用方照常起跑——
 * 宁可冒一次 supersede 的风险（用户重试即可），也不能把发送卡到 15s 以上。
 */
export async function waitForConfigSyncSettled(options: {
  timeoutMs?: number;
  pollMs?: number;
} = {}): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  if (inFlightConfigSyncs.size === 0) {
    return true;
  }
  const deadline = Date.now() + timeoutMs;
  while (inFlightConfigSyncs.size > 0) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return false;
    }
    // 快照当前这批一起等；循环会重新快照，等落地期间新登记的一起算进来。
    const pending = Promise.allSettled([...inFlightConfigSyncs]);
    await Promise.race([pending, sleep(Math.min(pollMs, remainingMs))]);
  }
  return true;
}