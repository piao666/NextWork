import { classifyErrorKey, CoworkErrorI18nKey } from '../common/coworkErrorClassify';

/**
 * 是否为「上下文装不下」类的定时任务失败 —— 判定层用，决定要不要走自动兜底。
 *
 * 2026-10-15 新增。现场：会话 `97eccf36` / 任务 `7a8de524`（科技早报）手动运行一轮，
 * 33 秒后整轮落 error，原始错误
 *
 *   Context overflow: prompt too large for the model. Try /reset (or /new) to start
 *   a fresh session, or use a larger-context model.
 *
 * 之后**没有任何自动重试**，任务就那么躺着失败，只能人工点错误条上那个重跑任务的
 * 按钮（文案是「重试」）。
 *
 * 为什么它一条钩子都不命中（这就是本轮要补的缺口）：
 *   - `isScheduledTaskModelUnavailableError`：判的是「模型被拿走 / 目录 stale」——
 *     这条失败里模型好端端躺在目录里，不命中；
 *   - `isScheduledTaskRateLimitError`：判的是限流 —— 更不命中。
 * 两条既有钩子各自静默早退，于是这一轮在日志里连一行「谁看过它」都没有
 *（汇总日志见 CronJobService.logAutoRetryDecision）。
 *
 * **为什么当初的兜底动作是「换模型」而不是「同模型重跑」**：撑爆窗口的是会话自己的
 * 历史（同一个定时任务会话每轮只增不减），同模型重跑必然撞回同一堵墙 —— 这也是
 * 引擎那侧自己的结论（`context-overflow-recovery ... suggestedAction=reset_or_new`，
 * 三次 auto-compaction 之后仍然 exhausted）。只有换个 contextWindow 更大的候选
 * 才有救（2026-11-12 起换模型兜底已按用户拍板删除；本判据仍在，供展示归类与
 * 汇总日志使用）。
 *
 * 判据只读 `classifyErrorKey`，不另立正则：引擎换过文案，而这张表是两侧共用的
 * 唯一出口（与 rateLimitFailure 同一种取法）。
 */
export function isScheduledTaskContextOverflowError(
  lastError: string | null | undefined,
): boolean {
  if (!lastError) return false;
  return classifyErrorKey(lastError) === CoworkErrorI18nKey.ContextOverflow;
}