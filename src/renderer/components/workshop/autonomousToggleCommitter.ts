/**
 * 自进化开关「提交」环节的编排（纯逻辑，无 React / 无 IPC）。
 *
 * 【2026-12-01】`decideAutonomousToggleCommit` 只回答「这次提交该做什么」；这里负责
 * 真的去做，并在「挂起」时等上一次同步返回后重新决定。与决策函数分开，是为了让
 * 决策规则保持一行能读完的纯函数。
 *
 * 用法：在组件里建一个 `createAutonomousToggleCommitter(deps)`，`handleToggleAutonomous`
 * 的防抖回调里调 `committer.commit(next)`。`deps` 由组件提供（发请求 / 读已同步值 /
 * 写已同步值 / 触发扫描 / 留痕），本模块只管顺序。
 */

import {
  decideAutonomousToggleCommit,
  type AutonomousSyncedValue,
} from './autonomousToggle';

export type AutonomousToggleCommitterDeps = {
  /** 发 setSettings。成功返回 true；失败 / 抛错返回 false（调用方自己负责提示）。 */
  setSettings: (next: boolean) => Promise<boolean>;
  getSynced: () => AutonomousSyncedValue;
  setSynced: (next: boolean) => void;
  /** 「开」同步成功后要补的那一枪扫描。 */
  scheduleScan: () => void;
  /** 诊断留痕（线上包主进程日志不记渲染层 console）。 */
  trace: (step: string, extra?: Record<string, unknown>) => void;
};

export type AutonomousToggleCommitter = {
  /**
   * 提交一次开关变更。永远不抛；重复调用安全。
   * 返回「本次调用最终有没有把 `next` 交给引擎」——挂起的那次会等到落定再返回。
   */
  commit(next: boolean): Promise<boolean>;
  /** 有同步在飞（供诊断 / 测试断言）。 */
  isInFlight(): boolean;
};

type Deferred = {
  next: boolean;
  resolve: (delivered: boolean) => void;
};

export function createAutonomousToggleCommitter(
  deps: AutonomousToggleCommitterDeps,
): AutonomousToggleCommitter {
  // 正在飞的同步的目标值；null = 没有在飞的。
  let inFlightTarget: boolean | null = null;
  // 挂起的提交。同一时刻最多保留**最后一个**（用户要的是终值；前面的已被后面的点击取代）。
  let deferred: Deferred | null = null;

  const deliver = async (next: boolean): Promise<boolean> => {
    deps.trace('commit-start', { inFlight: inFlightTarget === null ? 'none' : inFlightTarget ? 'on' : 'off' });
    const ok = await deps.setSettings(next);
    if (!ok) {
      deps.trace('commit-failed', { next });
      return false;
    }
    deps.setSynced(next);
    deps.trace('commit-ok', { next });
    if (next) {
      deps.trace('commit-ok-scheduling-scan', { next });
      deps.scheduleScan();
    }
    return true;
  };

  /** 在飞的同步落定后调用：清标记，并把挂起的那次重新走一遍决定。 */
  const settle = async (): Promise<void> => {
    inFlightTarget = null;
    const pending = deferred;
    deferred = null;
    if (!pending) return;
    // 此时上一次同步已返回、`getSynced()` 是新值 —— 重新决定（可能提交，也可能跳过）。
    const delivered = await runCommit(pending.next);
    pending.resolve(delivered);
  };

  const runCommit = async (next: boolean): Promise<boolean> => {
    const decision = decideAutonomousToggleCommit({
      next,
      synced: deps.getSynced(),
      inFlightTarget,
    });
    switch (decision.type) {
      case 'skip-already-synced':
        deps.trace('commit-skipped-already-synced', { next, synced: deps.getSynced() });
        return true;
      case 'skip-in-flight-same-target':
        deps.trace('commit-skipped-in-flight-same-target', { next });
        return true;
      case 'defer-until-in-flight-settles':
        deps.trace('commit-deferred', { next, inFlight: inFlightTarget ? 'on' : 'off' });
        return await new Promise<boolean>((resolve) => {
          // 后来的挂起取代先前的：先前那个用户已经不要了，按「没交付」结掉。
          deferred?.resolve(false);
          deferred = { next, resolve };
        });
      case 'commit': {
        inFlightTarget = next;
        let delivered = false;
        try {
          delivered = await deliver(next);
        } finally {
          // 失败也要落定：把 `inFlightTarget` 清掉，并让挂起的那次重新决定
          // （引擎没变，它会按「已同步值」重新比一次）。
          await settle();
        }
        return delivered;
      }
    }
  };

  return {
    commit: (next) => runCommit(next),
    isInFlight: () => inFlightTarget !== null,
  };
}
