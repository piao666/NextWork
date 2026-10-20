import { recordGatewayConnectionEvent } from './agentEngine/gatewayConnectionDiagnostics';

/**
 * 硬重启在途闩锁（config-sync restart storm 修复）。
 *
 * 背景（2026-09-10 NextWorkDev 日志实录）：硬重启从 SIGTERM 到 F4 last-good 验证
 * 完成需要 ~15s。这期间 snapshot（lastSyncedServerModelSnapshot）尚未重锚，
 * 后续 getModels 仍会判"模型变了"再排一趟 sync → 第二次整进程 kill
 * （13:44:06 → 13:44:22 十六秒双杀）。F2-F6 闸门只管单轮决策，管不了
 * "上一趟还没落地"的窗口。
 *
 * 规则：硬重启执行段（含 F4 验证循环）持锁；getModels 在锁被持时跳过本轮
 * 调度（在途那趟完成后快照已重锚，下一轮 getModels 比对相等自然 no-op）。
 * 只做去重，不改变任何一闸门的语义；进程内单例。
 */

let hardRestartInFlight = false;
let hardRestartReason: string | null = null;
let hardRestartStartedAt = 0;
const restartSettledListeners = new Set<() => void>();

export function onHardRestartSettled(listener: () => void): () => void {
  restartSettledListeners.add(listener);
  return () => { restartSettledListeners.delete(listener); };
}

export const isHardRestartInFlight = (): boolean => hardRestartInFlight;

export const getHardRestartInFlightReason = (): string | null =>
  hardRestartInFlight ? hardRestartReason : null;

/**
 * Wrap the config-sync hard-restart section with the gate latch. The latch is
 * held from entry until the wrapped function settles (success OR failure —
 * a crashed restart must never leave the latch stuck, or model sync would be
 * starved forever).
 */
export async function withHardRestartGate<T>(
  reason: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (hardRestartInFlight) {
    // The sync queue serializes syncOpenClawConfig calls, so concurrent entry
    // should not happen; if it ever does, run anyway (a second restart is
    // still more correct than silently dropping a config demand) but record it.
    recordGatewayConnectionEvent('hard-restart-gate-reentered', {
      heldReason: hardRestartReason,
      newReason: reason,
    });
    console.warn(
      `[ConfigSyncGate] hard-restart re-entered while already held — heldReason=${hardRestartReason}, newReason=${reason} (running anyway)`,
    );
  }
  hardRestartInFlight = true;
  hardRestartReason = reason;
  hardRestartStartedAt = Date.now();
  console.log(`[ConfigSyncGate] hard-restart latch acquired — reason=${reason}`);
  const latchAcquiredAt = hardRestartStartedAt;
  try {
    return await fn();
  } finally {
    const heldMs = Date.now() - latchAcquiredAt;
    hardRestartInFlight = false;
    hardRestartReason = null;
    hardRestartStartedAt = 0;
    console.log(
      `[ConfigSyncGate] hard-restart latch released — reason=${reason}, heldMs=${heldMs}`,
    );
    recordGatewayConnectionEvent('hard-restart-gate-released', {
      reason,
      heldMs,
    });
    for (const listener of restartSettledListeners) {
      try {
        listener();
      } catch (error) {
        console.error('[ConfigSyncGate] restart completion listener failed:', error);
      }
    }
  }
}

/**
 * Diagnostic shorthand for callers that skip work because a hard restart is
 * in flight (e.g. getModels model-sync scheduling).
 */
export function recordStormSkipDecision(
  where: string,
  payload: Record<string, unknown> = {},
): void {
  recordGatewayConnectionEvent('model-sync-storm-skip', {
    where,
    heldReason: hardRestartReason,
    heldForMs: hardRestartInFlight && hardRestartStartedAt
      ? Date.now() - hardRestartStartedAt
      : null,
    ...payload,
  });
}
