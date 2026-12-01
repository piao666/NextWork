/**
 * 自进化开关「提交」环节的决策（纯函数，无 React / 无 IPC）。
 *
 * 【2026-12-01】从 `WorkshopView.commitAutonomous` 里抽出来。
 *
 * ── 为什么抽 ──
 * 原来那里只有一句 `if (next === autonomousSyncedRef.current) return;`，意思是
 * 「拨回原值 = 引擎已经是这个状态了，不用发请求」。在**上一次同步已经返回**的前提下
 * 这句话是对的。但它没考虑「上一次同步还在飞」：
 *
 *   1.0s  提交(关) → setSettings 发出（引擎忙时同步能到 31 秒）
 *   6.0s  点击 → 开   界面立刻显示「开」，提示「已开启自主进化」
 *   7.0s  提交(开) → 已同步值还是「开」（那次「关」没回来）→ 判定「拨回原值」→ 跳过
 *   11s   setSettings(关) 返回 → 已同步值 = 关
 *
 * 终态：**界面「开」、引擎「关」、扫描没发**。用户看到的是「拨了开关没反应」。
 * （Windows 测试机 2026-12-01 09:00：`config.set acked elapsedMs=31146`，
 *  整个早上零条 `historyScan`。）
 *
 * 旧判断把「正在飞的同步」也当成「已同步」，拿旧值做了决定。这里把三种情形分开。
 */

/** `autonomousSyncedRef.current` 的取值：`null` = 进页面后还没读到过引擎的开关值。 */
export type AutonomousSyncedValue = boolean | null;

export type AutonomousToggleCommitDecision =
  /** 发 setSettings；成功后把已同步值写成 `next`。 */
  | { type: 'commit' }
  /**
   * 不发请求：上一次同步**已成功返回**且值就是 `next`，引擎确实已经是这个状态。
   * 这是原有的「拨回原值零请求」优化，保留。
   */
  | { type: 'skip-already-synced' }
  /**
   * 不发请求，且把已同步值**纠正**成正在飞的那次同步的目标值。
   *
   * 触发条件：有同步在飞，且它飞的目标就是 `next` —— 两次点击拨到了同一个值
   * （开 → 关 → 开：第一次「开」还在飞，中间的「关」被防抖清掉了，第二次「开」和它同值）。
   * 那次同步返回后引擎就是这个状态，没必要再发一遍（每发一次都是一轮配置热重载）。
   */
  | { type: 'skip-in-flight-same-target' }
  /**
   * 不发请求，但**挂起**：等在飞的那次返回后，重新做一次决定。
   *
   * 触发条件：有同步在飞，且它的目标 ≠ `next`。此刻不能拿旧值比（旧值还没被那次
   * 同步更新），也不能直接发（会和在飞的那次抢同一份配置文件，后返回的覆盖先返回的）。
   */
  | { type: 'defer-until-in-flight-settles' };

export type AutonomousToggleCommitInput = {
  /** 这次点击要设成的值。 */
  next: boolean;
  /** 上一次**已返回**的同步值。 */
  synced: AutonomousSyncedValue;
  /**
   * 正在飞的同步的目标值；没有在飞的为 `null`。
   */
  inFlightTarget: boolean | null;
};

/**
 * 决定这次「提交」做什么。
 *
 * 判定顺序：
 * 1. 没有同步在飞 → 沿用原规则：和已同步值相同就跳过，否则提交。
 * 2. 有同步在飞 → **绝不**拿 `synced` 去比（它是过期的）。只看在飞的目标：
 *    同值 → 跳过（那次返回后就是这个状态）；异值 → 挂起，等它返回再说。
 */
export function decideAutonomousToggleCommit(
  input: AutonomousToggleCommitInput,
): AutonomousToggleCommitDecision {
  const { next, synced, inFlightTarget } = input;
  if (inFlightTarget !== null) {
    return inFlightTarget === next
      ? { type: 'skip-in-flight-same-target' }
      : { type: 'defer-until-in-flight-settles' };
  }
  return next === synced ? { type: 'skip-already-synced' } : { type: 'commit' };
}
