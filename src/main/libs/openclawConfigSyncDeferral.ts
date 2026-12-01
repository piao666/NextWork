import { OpenClawEnginePhase } from '../../shared/openclawEngine/constants';

/**
 * 引擎启动窗口内的配置同步「让路」（2026-12-01）。
 *
 * 【现场】dev-prod 本机冷启动，引擎连续两次启动到一半自杀退出：
 *   10:50:59.754  fork 引擎 #1
 *   10:51:10.661  引擎自己把 openclaw.json 从 13KB 恢复成 35KB（size-drop 判为损坏）
 *   10:51:15.070  主进程 `reason=startup` 的 sync() 又把它写回 13KB   ← 写在引擎脚下
 *   10:51:19.755  引擎：Refusing to run automatic gateway startup migrations
 *                  because the selected config changed during startup → exit 1
 *   #2 同理：10:51:23 fork，10:51:25.857 登录后的 sync() 写盘，10:51:26.7 退出。
 *
 * 引擎在 `starting` 阶段对配置做「启动前快照 → 跑启动迁移 → 落盘」，中途文件变了它就
 * 拒绝继续（宁可退出也不拿一份没校验过的配置跑迁移）。所以这个窗口里**任何**对
 * openclaw.json 的写入都会把这次启动作废。
 *
 * 【为什么不是「别写最小配置」】未登录时写最小配置本身没错（主动登出后必须把带
 * `${LOBSTER_APIKEY_*}` 的 models 段拿掉，否则引擎起不来）。出问题的不是内容，
 * 是**时机**：同样的写入挪到引擎不在启动中时做，毫无副作用（10:50:58.798 那次
 * 就在 fork 之前，安然无恙）。
 *
 * 【为什么不是「启动中直接跳过」】登录那一次同步（auth-tokens-login）也落在这个
 * 窗口里。跳过 = 登录后的完整配置永远写不下去，引擎带着登录前的旧配置一直跑。
 * 所以是**延后**：等引擎离开 starting，把欠下的同步按原参数重做一遍。
 *
 * 【判据是「离开 starting」而不是「进入 running」】引擎启动失败会退回 ready/error，
 * 那时同样该把欠下的同步补上（下一次启动要用新配置），不能干等一个不会来的 running。
 */

/** 该不该延后：仅当引擎此刻正在启动。其余阶段一律照旧，行为一字不变。 */
export const shouldDeferConfigSyncForGatewayStartup = (
  phase: OpenClawEnginePhase | undefined,
): boolean => phase === OpenClawEnginePhase.Starting;

export type DeferredConfigSync<TOptions = unknown> = {
  reason: string;
  /** 入队时刻，日志用。 */
  queuedAt: number;
  /** 重做时原样传回的调用参数。 */
  options: TOptions;
};

/**
 * 入队：同 reason 只留最新一条。
 *
 * 引擎一次启动窗口里可能进来好几次同 reason 的同步（例如 IM 轮询反复触发
 * `channel-sync`）。重做时只需要最后那一次的参数——前面的早已被后面的覆盖，
 * 逐条重放只是把同一个 sync 白跑 N 遍。reason 不同的互不覆盖，各自都要重做
 * （例如 `startup` 与 `auth-tokens-login` 语义不同，后者带的是登录后的完整配置）。
 *
 * ⚠️ 替换**原地发生**、保持入队次序：重放顺序必须与原始调用顺序一致，
 * 否则「先 A 后 B」的覆盖关系会反过来。不修改入参。
 */
export const enqueueDeferredConfigSync = <TOptions>(
  queue: readonly DeferredConfigSync<TOptions>[],
  entry: { reason: string; options: TOptions; queuedAt: number },
): { queue: DeferredConfigSync<TOptions>[]; replaced: boolean } => {
  const next: DeferredConfigSync<TOptions> = {
    reason: entry.reason,
    queuedAt: entry.queuedAt,
    options: entry.options,
  };
  const existingIndex = queue.findIndex((item) => item.reason === entry.reason);
  if (existingIndex < 0) {
    return { queue: [...queue, next], replaced: false };
  }
  const merged = [...queue];
  merged[existingIndex] = next;
  return { queue: merged, replaced: true };
};

/**
 * 启动窗口欠账的队列 + 重放编排。
 *
 * 形状照 `ServerModelSyncRecovery`（同一个「启动中挡住、状态变了再试」的模式），
 * 区别是那边只有一条 pending，这边要保住**不同 reason 各自的欠账与先后次序**。
 *
 * 三道闸各自防的坑：
 *   · `scheduled`（微任务去抖）—— 一次状态事件里可能连进来好几次 defer，
 *     每次都排一个 flush 只是空转。
 *   · `running`（重入闸）—— 重做的 sync 会触发引擎重启 ⇒ 再来一次 status 事件 ⇒
 *     又调 flush。没有这道闸就是「重放 → 状态事件 → 重放」的自激循环。
 *   · 重放前把队列**先清空**再逐条执行 —— 执行中途新进来的 defer 是新的欠账，
 *     不属于这一批；留到下一轮，避免同一批被跑两遍。
 */
export class OpenClawConfigSyncDeferral<TOptions = unknown> {
  private queue: DeferredConfigSync<TOptions>[] = [];
  private running = false;
  private scheduled = false;

  constructor(private readonly options: {
    /** 引擎此刻是否处在「不能写配置」的启动窗口。 */
    isBlocked: () => boolean;
    /** 重做一次同步。不得抛出以外的方式报告失败（抛了会被记日志后吞掉）。 */
    sync: (options: TOptions, reason: string) => Promise<void>;
    onError: (error: unknown, reason: string) => void;
    /** 注入以便单测；默认用微任务，保证同一事件循环内的多次 defer 合并成一次。 */
    schedule?: (callback: () => void) => void;
    now?: () => number;
  }) {}

  /** 当前欠着哪些 reason（只读快照，日志/断言用）。 */
  pendingReasons(): string[] {
    return this.queue.map((item) => item.reason);
  }

  /**
   * 记一笔欠账并尝试重放。调用方已确认「此刻该延后」才调它
   * （判据见 `shouldDeferConfigSyncForGatewayStartup`）。
   */
  defer(reason: string, options: TOptions): void {
    const { queue, replaced } = enqueueDeferredConfigSync(this.queue, {
      reason,
      options,
      queuedAt: (this.options.now ?? Date.now)(),
    });
    this.queue = queue;
    if (replaced) {
      console.log(`[OpenClawConfigDeferral] replaced pending config sync (reason=${reason})`);
    }
    this.scheduleFlush();
  }

  /** 引擎状态变了：不再处于启动窗口就把欠账补上。可随时调，无害。 */
  notifyEngineStateChanged(): void {
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.running || this.scheduled || this.queue.length === 0) return;
    this.scheduled = true;
    const run = (): void => {
      this.scheduled = false;
      void this.flush();
    };
    (this.options.schedule ?? ((callback) => { queueMicrotask(callback); }))(run);
  }

  private async flush(): Promise<void> {
    if (this.running || this.queue.length === 0) return;
    if (this.options.isBlocked()) {
      console.log(
        `[OpenClawConfigDeferral] gateway still starting; holding config syncs: ${this.pendingReasons().join(', ')}`,
      );
      return;
    }
    // 先清空再执行：执行途中新入队的是下一批（见类注释第三道闸）。
    const batch = this.queue;
    this.queue = [];
    this.running = true;
    try {
      for (const item of batch) {
        try {
          console.log(
            `[OpenClawConfigDeferral] replaying config sync after gateway startup (reason=${item.reason}, heldMs=${(this.options.now ?? Date.now)() - item.queuedAt})`,
          );
          await this.options.sync(item.options, item.reason);
        } catch (error) {
          // 一条失败不影响其余：每条都是幂等的全量 sync，失败的下次调用方还会再来。
          this.options.onError(error, item.reason);
        }
      }
    } finally {
      this.running = false;
      // 执行途中可能有新的欠账进来，补一轮。
      this.scheduleFlush();
    }
  }
};
