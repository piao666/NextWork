/**
 * 进化工坊读取提案详情的重试节奏（2026-12-08 测试机 1.2.3）。
 *
 * 【现场】进化工坊后提案已经显示出来，「采纳」却置灰，切走再切回才恢复。
 * 日志：引擎 09:15:47 刚就绪，读详情在引擎侧成功返回、耗时 19.8 秒；客户端 8 秒后补读
 * 一次又超时。此前的规则是「失败后只补读一次」，第二次也失败就永远停在灰按钮上，
 * 用户只能自己切标签 —— 而「切标签」做的事不过是重新读一次。
 *
 * 【口径】按钮亮不亮只取决于「有没有读到提案详情」。读不到就自己接着读，直到读到为止，
 * 不需要用户介入。所以把「补读几次、隔多久」从「固定一次、固定 8 秒」改成按次数递增间隔、
 * 有上限的自动重试。
 *
 * 【为什么单独成模块】纯计算，留在 WorkshopView.tsx（3000 行）里没法单测；
 * 与 `adjustPrefetch.ts`、`workshopHistoryStats.ts` 同一手法。
 */

/**
 * 每次重试的等待时长（毫秒），下标 = 已失败次数 - 1。
 *
 * 取值依据：
 * - 首次 8 秒沿用原值：读慢的主要原因是引擎刚就绪后的启动收尾（实测约 30~40 秒），
 *   紧接着重试大概率还是慢，等一等比立刻重发有效；
 * - 之后逐次加倍到 30 秒封顶：间隔太密会在引擎忙的时候叠加请求（现场同一条提案
 *   曾同时发出 4 个读取请求），太疏则按钮恢复得慢。
 */
export const INSPECT_RETRY_DELAYS_MS = [8_000, 15_000, 30_000, 30_000, 30_000] as const;

/**
 * 最多自动重试几次。超过之后停止，把「读不到」当作这条提案确实有问题（例如已被别处删除），
 * 界面保持置灰并说明原因 —— 不能无限重试。
 * 5 次 × 最长 30 秒 ≈ 引擎启动后约 1.5 分钟内持续尝试，足以覆盖启动收尾。
 */
export const INSPECT_MAX_RETRIES = INSPECT_RETRY_DELAYS_MS.length;

/**
 * 已失败 `failures` 次后，下一次重试要等多久。
 * 返回 null = 不再重试（已达上限）。
 *
 * @param failures 这条提案已经连续读取失败的次数（≥1）
 */
export const nextInspectRetryDelayMs = (failures: number): number | null => {
  if (!Number.isInteger(failures) || failures < 1) return null;
  const index = failures - 1;
  if (index >= INSPECT_MAX_RETRIES) return null;
  return INSPECT_RETRY_DELAYS_MS[index];
};

/**
 * 创建「同一条提案同时只发一个读取请求」的合并器。
 *
 * 【现场】工坊页挂载读、「修改」弹窗预读、看板页读、8 秒补读会在同一时间窗内各发一次，
 * 同一条提案 4 个内容完全相同的请求同时打到引擎（引擎日志里 4 条 19.8 秒的 inspect）。
 * 引擎侧读取要排队，多出来的请求只会互相拖慢，也让「读得慢」更严重。
 *
 * 行为：
 * - 某条提案的请求在途时，再请求同一条 ⇒ 直接返回在途的那个 Promise，不新发；
 * - 请求结束（成功或失败）即清除，之后的请求照常发出（失败不会被「粘住」）；
 * - 不同提案互不影响。
 *
 * 用法：`const load = createInspectLoader((id) => window.electron.skillWorkshop.inspect({ proposalId: id }))`。
 */
export const createInspectLoader = <T>(
  inspect: (proposalId: string) => Promise<T>,
): ((proposalId: string) => Promise<T>) => {
  const inFlight = new Map<string, Promise<T>>();
  return (proposalId: string): Promise<T> => {
    const existing = inFlight.get(proposalId);
    if (existing) return existing;
    const request = inspect(proposalId).finally(() => {
      if (inFlight.get(proposalId) === request) inFlight.delete(proposalId);
    });
    inFlight.set(proposalId, request);
    return request;
  };
};

/**
 * 「读失败后按间隔自动重试」的调度器。
 *
 * 用法：读取失败时调 `recordFailure(proposalId)`；读取成功（或想从头再来）时调
 * `reset(proposalId)`。到了重试的时间点，调度器调 `retry(proposalId)`。
 *
 * 设计要点：
 * - 失败次数按**每条提案**记，读成功即清零；
 * - 只保留每条提案**最近一次**登记的定时器：同一条提案短时间内失败多次（例如挂载读与
 *   补读各失败一次）不会叠出多个定时器，重试节奏始终是「上一次失败之后隔多久」；
 * - 重试也走 `recordFailure` 计数，所以达到上限后不再排下一次；
 * - `dispose()` 清掉全部定时器，组件卸载时调用，不给已经不看的提案发请求。
 *
 * 请求是否真的发出由调用方的 `retry` 决定（例如界面只在「这条提案仍是当前选中的」时
 * 才真的读）—— 调度器只管时间，不管界面状态。
 */
export const createInspectRetryScheduler = (
  retry: (proposalId: string) => void,
  setTimer: (callback: () => void, delayMs: number) => unknown = (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimer: (handle: unknown) => void = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
) => {
  const failures = new Map<string, number>();
  const timers = new Map<string, unknown>();

  const cancel = (proposalId: string): void => {
    const handle = timers.get(proposalId);
    if (handle !== undefined) {
      clearTimer(handle);
      timers.delete(proposalId);
    }
  };

  return {
    /** 这条提案读取失败：计一次，并（未达上限时）排下一次重试。返回排定的间隔；不再重试时返回 null。 */
    recordFailure(proposalId: string): number | null {
      const count = (failures.get(proposalId) ?? 0) + 1;
      failures.set(proposalId, count);
      cancel(proposalId);
      const delayMs = nextInspectRetryDelayMs(count);
      if (delayMs === null) return null;
      const handle = setTimer(() => {
        timers.delete(proposalId);
        retry(proposalId);
      }, delayMs);
      timers.set(proposalId, handle);
      return delayMs;
    },
    /** 这条提案读到了（或要重新开始）：清零并取消尚未触发的重试。 */
    reset(proposalId: string): void {
      failures.delete(proposalId);
      cancel(proposalId);
    },
    /** 这条提案已连续失败几次（从上次成功算起）。 */
    getFailures(proposalId: string): number {
      return failures.get(proposalId) ?? 0;
    },
    /** 组件卸载：清掉全部待触发的重试。 */
    dispose(): void {
      for (const proposalId of [...timers.keys()]) cancel(proposalId);
      failures.clear();
    },
  };
};
