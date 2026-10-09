/**
 * Turn-level error recovery (2026-09-18 外层兜底方案改动 B).
 *
 * 0917 月饼 PDF 案例证明的死亡链：reasoning 吃满输出窗口 → 工具调用 JSON 截断
 * → stopReason=error → 引擎 agent-loop 零恢复直接 agent_end（openclaw
 * agent-loop.ts:406-413），用户看到 "LLM request failed" 任务全丢。算法侧的
 * 引擎级恢复策略（error 分叉重试 / 白名单扩容）未落地——本模块是 app 外层的
 * 自愈兜底：会话 error 终态时自动重新驱动一轮，带最大重试步数防死循环。
 *
 * 与 autoFailover（coworkAutoFailover.ts）的分工：failover 管「换模型」
 * （服务不可用类错误，eligible 白名单很窄）；turnRecovery 管「同模型重试」
 * （通用 LLM 失败形态，含输出截断收敛失败）。两者层叠时 failover 先走
 * （换模型优先于同模型重试），链耗尽或形态不 eligible 再轮到本模块。
 *
 * Pure module: no fs, no electron imports — unit-testable, mirroring
 * coworkAutoFailover.ts.
 */

import { isProviderRateLimitText } from '../../../common/coworkErrorClassify';

/** Turn recovery is on by default (兜底要的就是默认生效). Opt out for an
 * incident with COWORK_TURN_RECOVERY=0 — same shape as COWORK_AUTO_FAILOVER. */
export function isTurnRecoveryEnabled(): boolean {
  return process.env.COWORK_TURN_RECOVERY !== '0';
}

/**
 * Max auto-retry steps per session (runtime counter, not persisted — a fresh
 * start must not blindly resume a failing turn). Numeric env precedent:
 * COWORK_MAX_TOOL_CALLS_PER_TURN. Default 2 = one original attempt plus two
 * recoveries; the counter is the hard loop guard (retry rounds that error
 * again re-enter the gate and increment until the cap falls through to the
 * original terminal state).
 */
export function resolveTurnRecoveryMaxSteps(): number {
  const raw = Number(process.env.COWORK_TURN_RECOVERY_MAX_STEPS);
  return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : 2;
}

/**
 * 限流轮的等待时长 —— 默认 60s（TPM 是**每分钟**窗口），随重试步数递增，封顶 5 分钟。
 *
 * 为什么非要等（2026-10-09 反馈包 01a9b4bb）：模型跑完 9 次工具调用、只差收尾时撞上
 * `⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: <id>`，而本模块原先
 * **零延迟**地立刻同模型重驱 —— 分钟窗口还没过去，必然撞回同一堵墙，两次用尽后整轮落
 * `status='error'`，用户一个字的结果都没拿到。
 *
 * 分工：auto 会话优先走 coworkAutoFailover 换模型（`isAutoFailoverEligibleError` 的
 * 限流文本兜底会把这条路打开），**换不了**（候选链耗尽 / 候选不在服务端 catalog）才轮到
 * 这里的等待重驱。两条都不落 error、都不让用户看见「任务执行失败」。
 *
 * 非限流一律返回 0，保持既有的「立刻重驱」语义不变；用户主动停止也返回 0（调用方本来
 * 就被 `userAborted` 挡住，这里再挡一次是防御）。
 *
 * 数值 env：`COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS`（语义同 MAX_STEPS）。
 */
const DEFAULT_RATE_LIMIT_RECOVERY_DELAY_MS = 60_000;
const MAX_RATE_LIMIT_RECOVERY_DELAY_MS = 300_000;

function resolveRateLimitRecoveryBaseDelayMs(): number {
  const raw = Number(process.env.COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS);
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : DEFAULT_RATE_LIMIT_RECOVERY_DELAY_MS;
}

/** 本次重驱前该等多久。`step` 从 1 起（第几次重驱）。 */
export function resolveTurnRecoveryDelayMs(
  input: TurnRecoveryEligibilityInput,
  step = 1,
): number {
  if (input.userAborted) return 0;
  if (!isProviderRateLimitText(input.errorMessage)) return 0;
  const safeStep = Number.isFinite(step) && step > 0 ? Math.trunc(step) : 1;
  return Math.min(resolveRateLimitRecoveryBaseDelayMs() * safeStep, MAX_RATE_LIMIT_RECOVERY_DELAY_MS);
}

/** The generic engine failure surface ("LLM request failed.") that the
 * 0917 mooncake case actually hit. Kept in sync with the adapter's
 * isOpenClawGenericLlmRequestFailed constant. */
const GENERIC_LLM_REQUEST_FAILED = 'LLM request failed.';

/** Error shapes where a same-model retry is pointless — they have their own
 * surfaces (failover / billing copy / user intent). Lowercase substring match
 * because the adapter translates provider errors into mixed-case variants. */
const NON_RETRYABLE_MARKERS = [
  'quota',
  'billing',
  'auth',
  'unauthorized',
  '登录',
  '配额',
  '余额',
  // 「这个账号拿不到这个模型」的引擎判定（上游下架模型时出现）。重试必然同样
  // 失败，重驱只会让用户以为任务还在跑 —— 直接停下来报错，让用户换模型
  // （2026-09-22 用户要求：非 auto 模式第一时间停止）。
  'model not allowed',
];

export type TurnRecoveryEligibilityInput = {
  errorMessage?: string | null;
  stopReason?: string | null;
  /** True when the turn ended because the user pressed stop. */
  userAborted?: boolean;
};

/**
 * True when a terminal error should re-drive the turn: the generic
 * "LLM request failed." shape (mooncake case: output truncation → tool-call
 * convergence failure) or any stopReason=error that is not a user abort /
 * account problem. Absent error info is NOT eligible — an unknown shape gets
 * the honest terminal state, not a blind retry (same conservatism as
 * isAutoFailoverEligibleError).
 */
export function isTurnRecoveryEligibleError(input: TurnRecoveryEligibilityInput): boolean {
  if (input.userAborted) return false;

  const stopReason = input.stopReason?.trim();
  const message = input.errorMessage?.trim() ?? '';

  if (NON_RETRYABLE_MARKERS.some((marker) => message.toLowerCase().includes(marker))) {
    return false;
  }

  if (message === GENERIC_LLM_REQUEST_FAILED) {
    return true;
  }
  if (message.includes(GENERIC_LLM_REQUEST_FAILED)) {
    return true;
  }

  return stopReason === 'error';
}

/**
 * Recovery prompt appended to the re-driven turn: tells the model the last
 * attempt failed mid-flight and it must continue (not restart) the task.
 * The re-drive reuses the turn's original prompt/options (autoFailover
 * payload shape) — this text is only used when that payload is unavailable.
 */
export function buildTurnRecoveryPrompt(originalPrompt: string): string {
  const trimmed = originalPrompt?.trim();
  return [
    '系统提示：刚才这轮回复因模型输出中断失败了（会话已自动恢复）。',
    '请继续完成之前的任务；已完成的部分不要重复，从中断处继续。',
    ...(trimmed ? ['原始任务要求如下：', trimmed] : []),
  ].join('\n');
}
