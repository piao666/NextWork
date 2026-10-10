import { isProviderRateLimitText } from '../common/coworkErrorClassify';

/**
 * 是否为「上游限流」类的定时任务失败 —— 判定层用，决定要不要安排自动重试。
 *
 * 背景（2026-10-10 用户要求）：对话侧 2026-10-09 已经能给限流轮换模型 / 延迟重驱
 * （见 coworkTurnRecovery 的 resolveTurnRecoveryDelayMs、coworkAutoFailover 的
 * 限流文本兜底），定时任务那半边一直没人管 —— `CronJobService` 只有一条
 * `isScheduledTaskModelUnavailableError` 的重试钩子，限流不命中它，于是任务撞上
 * TPM 上限就整轮躺平成 `error`，等下一个调度周期（可能是一天后）才再试一次。
 * 用户的口径：**限流了就在 5 分钟后重跑，最多三次，成功一次就不再来**。
 *
 * 两条判据，结构化优先：
 *   1. `lastErrorReason === 'rate_limit'` —— 引擎 cron job state 上的结构化字段
 *      （openclaw/src/cron/service/timer-outcomes.ts 用 resolveCronRunErrorReason
 *      从该轮 error 推出来，类型是 FailoverReason）。这是最干净的一条：引擎自己
 *      已经判过一轮。
 *   2. 文本兜底，复用对话侧同一条规则表（isProviderRateLimitText → classifyErrorKey）。
 *      现场证据（2026-10-09 反馈包）：引擎把上游限流以 user-copy 文本透传
 *      （`⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: …`），
 *      结构化字段可能一个都不带。
 *
 * **刻意复用 classifyErrorKey 的规则表顺序**：欠费证据的窄判定
 * （QUOTA_INSUFFICIENT_EVIDENCE_PATTERN → InsufficientBalance）排在 rate-limit
 * 规则之前，所以「余额不足 / insufficient balance」不会被抢答成限流 —— 那是
 * 换多少模型、等多久都没用的一种失败（见 insufficient-balance-vs-model-unavailable-0927）。
 */
export function isScheduledTaskRateLimitError(
  lastError: string | null | undefined,
  lastErrorReason?: string | null,
): boolean {
  if (lastErrorReason?.trim() === 'rate_limit') return true;
  return isProviderRateLimitText(lastError);
}