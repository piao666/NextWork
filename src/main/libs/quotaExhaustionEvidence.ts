/**
 * 「账号额度耗尽」的**持续性**证据（2026-10-08）。
 *
 * 与 `openclawTokenProxy` 里那份 `recentQuotaError` 的分工：
 *   - 那份记的是**瞬时事件** —— 某一次上游请求被 403 拒了（TTL 5 分钟）；
 *   - 这份记的是**状态** —— 服务端刚刚下发的套餐模型清单是空的。它不自己过期，
 *     只在「下一次同步拿到了非空清单」时被清掉。
 *
 * 为什么必须单立一份：引擎报 `Unknown model: lobsterai-server/<id>` 时**一个上游
 * 请求都没发出去**（`openclaw/src/agents/embedded-agent-runner/model.ts` 查注册表那步
 * 就失败了，判据点见同文件 496-499），于是 token proxy 那条「5 分钟内恰好有请求被
 * 上游拒」的证据经常赶不上 —— 用户隔几分钟再点一次就落空。而「套餐模型清单为空」与
 * 「该模型不在引擎注册表里」本来就是同一件事的两面：服务端按账号额度下发模型目录，
 * 额度耗尽就不下发（甚至整个目录为空）。
 *
 * 2026-10-08 用户拍板：这种场景要说「余额不足，请充值」，不能说「模型不存在或不可用」。
 * 同一条口径在定时任务侧已先落地（`src/scheduledTask/modelUnavailable.ts:28-35`，
 * 「欠费优先于模型不可用」，2026-09-27 账号 17800000012 实测）。
 */

export type QuotaExhaustionEvidenceReason = 'server-model-catalog-empty';

export type QuotaExhaustionEvidence = {
  /** 证据来源，目前只有一处写入，留着是为了日志里能一眼看出是哪种。 */
  reason: QuotaExhaustionEvidenceReason;
  /** 记下证据的时刻。 */
  capturedAt: number;
};

/**
 * 兜底过期时间。
 *
 * 正常路径靠 `clearQuotaExhaustionEvidence()` 清（同步拿到非空清单时），这个 TTL 只
 * 防一种情况：清单恢复非空之后同步又失败了，`clear` 没跑到，证据被无限期留着 ——
 * 那会让之后每一次「模型名写错 / 模型下架」都被误报成欠费。
 * 30 分钟取的是一顿饭的功夫：比任何一次正常同步间隔都长，又不至于跨过一个充值周期。
 */
const EVIDENCE_TTL_MS = 30 * 60_000;

let evidence: QuotaExhaustionEvidence | null = null;

export function recordQuotaExhaustionEvidence(
  reason: QuotaExhaustionEvidenceReason,
  now = Date.now(),
): void {
  evidence = { reason, capturedAt: now };
}

/**
 * 清单恢复非空时清场。
 *
 * 刻意不做成「清所有额度证据」的总开关：这里只管本模块这份**状态型**证据，
 * token proxy 那份瞬时证据有它自己的 TTL 与消费语义（谁跑谁接管，2026-09-28 踩过）。
 */
export function clearQuotaExhaustionEvidence(): void {
  evidence = null;
}

/**
 * 读证据 —— **只读不消费**。
 *
 * 同一份失败会被好几个出口各归类一次（lifecycle 兜底 / chat error / chat.final 兜底 /
 * cron 终态），「取一次就清」会变成谁先跑到谁说了算，同一次欠费在会话错误条和定时任务
 * 详情页说成两句互相矛盾的话（2026-09-28 测试反馈已经踩过一次，见
 * `openclawRuntimeAdapter.isLobsterAILoginExpiredMetadata` 附近的注释）。过期交给 TTL，
 * 不靠消费清场。调用方不要自己再清它。
 */
export function peekQuotaExhaustionEvidence(
  now = Date.now(),
): QuotaExhaustionEvidence | null {
  if (!evidence) return null;
  if (now - evidence.capturedAt > EVIDENCE_TTL_MS) return null;
  return evidence;
}

/** 仅测试用：把单例复位。 */
export function resetQuotaExhaustionEvidenceForTest(): void {
  evidence = null;
}