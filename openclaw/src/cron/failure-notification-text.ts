import type { FailoverReason } from "../agents/failover/signal.js";
import type { CronFailureNotificationDetail, CronTriggerFailureCode } from "./types.js";

const GENERIC_FAILURE_DETAIL = "请到定时任务运行历史查看详情。";

// LobsterAI patch: user-facing Chinese labels for the failover reasons that can
// surface in cron notices. Unknown values pass through verbatim.
//
// `billing` is deliberately NOT in this table — it resolves to the app's own
// balance copy, see formatFailoverReasonText.
const FAILOVER_REASON_LABELS_ZH: Record<string, string> = {
  auth: "登录/鉴权失败",
  auth_permanent: "登录已失效",
  format: "请求格式错误",
  rate_limit: "请求频率超限",
  overloaded: "服务过载",
  server_error: "服务端错误",
  timeout: "请求超时",
  model_not_found: "模型不存在",
  session_expired: "会话已过期",
  empty_response: "模型返回为空",
  no_error_details: "错误详情缺失",
  unclassified: "未分类错误",
  unknown: "未知错误",
};

/**
 * LobsterAI patch: the two balance refusals, spelled **exactly** as the app's own
 * copy does.
 *
 * Why this copy lives here at all: a cron failure notice goes straight from the
 * engine to the chat channel (DingTalk) and never passes through the client's
 * `classifyErrorKey` / i18n chain — so without these the user reads an English
 * engine string in DingTalk while the very same run reads a Chinese sentence in
 * the conversation and the run history. 2026-10-13 user report: "im报错信息跟定时
 * 任务报错信息统一一下".
 *
 * ⚠️ These two strings are duplicates of the client's. Keep them in sync with
 *   src/common/coworkErrorClassify.ts        (the two keys + the amount comparison)
 *   src/renderer/services/i18n.ts            (coworkErrorInsufficientBalanceForModelCost,
 *                                             coworkErrorInsufficientBalance)
 *   src/main/i18n.ts                         (same two entries for the main process)
 * A wording change over there must be mirrored here, or the two surfaces drift
 * apart again — which is the exact bug this pair was added to fix.
 */
const BALANCE_TOO_LOW_FOR_THIS_RUN =
  "本轮预计消耗超出当前余额，可改用消耗更低的模型继续，或请企业管理员充值。";
const BALANCE_TOO_LOW = "当前余额不足，请企业管理员充值后继续使用";

/**
 * LobsterAI patch: the upstream "no available channel" 503.
 *
 * Why this needs its own branch: the engine's failover classifier reads only the
 * leading status code (`503` sits in TRANSIENT_HTTP_ERROR_CODES), so this failure
 * becomes `timeout` and the channel notice reads "原因：请求超时". The app reads
 * the message body instead — classifyErrorKey's `\b50[023]\b` rule lands on
 * ServerError — so the very same run reads "服务端出现错误，请稍后重试。" in the
 * scheduled-task detail page and the run history. Two different sentences for one
 * failure (2026-11-05 user report, diagnostic bundle be6f1afd:
 * `HTTP 503: 分组 nextclaw 下模型 kimi-k3.1-pro 无可用渠道（distributor）`).
 *
 * ⚠️ Wording only — the failover *classification* stays `timeout` on purpose.
 * A 503 "no available channel" is upstream channel flapping that recovers on
 * retry (the 1009 incident self-healed exactly this way); reclassifying it was
 * tried in 97a9e7fd1 and reverted by 07f8a9308. Do not touch the classifier.
 *
 * ⚠️ SERVER_ERROR_APP_COPY duplicates the client's copy verbatim. Keep in sync
 *   with src/renderer/services/i18n.ts / src/main/i18n.ts  (coworkErrorServerError)
 * — same contract as the balance sentences above.
 */
const UPSTREAM_NO_AVAILABLE_CHANNEL_RE = /无可用渠道/;
const SERVER_ERROR_APP_COPY = "服务端出现错误，请稍后重试。";

/** See BALANCE_TOO_LOW_FOR_THIS_RUN. Mirrors the client's PREDUCTION_AMOUNTS_RE. */
const PREDUCTION_AMOUNTS_RE =
  /预扣费额度失败[\s\S]{0,200}?剩余额度[:：]?\s*[¥￥]?\s*([\d.]+)[\s\S]{0,200}?需要预扣费额度[:：]?\s*[¥￥]?\s*([\d.]+)/;

/**
 * "Pre-deduction failed, but the account does have money" — the account cannot
 * cover *this run's* estimated cost, so switching to a cheaper model is the
 * primary fix and topping up is only the fallback.
 *
 * ⚠️ The predicate is the **numeric comparison** (remaining < required), not the
 * presence of 预扣费 — upstream returns the same wording for a genuinely empty
 * account. Mirrors isPreDeductionShortOfBalanceError in
 * src/common/coworkErrorClassify.ts; keep the two in step.
 */
export function isPreDeductionShortOfBalanceError(error: string): boolean {
  const match = PREDUCTION_AMOUNTS_RE.exec(error);
  if (!match) return false;
  const remaining = Number.parseFloat(match[1]);
  const required = Number.parseFloat(match[2]);
  if (!Number.isFinite(remaining) || !Number.isFinite(required)) return false;
  // A zero balance cannot be fixed by switching models.
  return remaining > 0 && remaining < required;
}

/**
 * Renders one failover reason for user-facing cron copy; unknown values pass through.
 *
 * `billing` renders the app's balance sentence rather than a short label: the
 * channel notice is the only surface the user sees for a failed run, and it must
 * say what the conversation says. `rawError` disambiguates the two billing faces
 * (see isPreDeductionShortOfBalanceError); without it the conservative
 * "top up" sentence is used, matching the client's own fallback.
 *
 * `timeout` carries a second face for the same reason: the classifier collapses
 * every transient HTTP code into `timeout`, and the app reads the *body* of a
 * 503 ("no available channel") as a server error. See
 * UPSTREAM_NO_AVAILABLE_CHANNEL_RE.
 */
export function formatFailoverReasonText(reason: string, rawError?: string): string {
  if (reason === "billing") {
    return rawError && isPreDeductionShortOfBalanceError(rawError)
      ? BALANCE_TOO_LOW_FOR_THIS_RUN
      : BALANCE_TOO_LOW;
  }
  if (reason === "timeout" && rawError && UPSTREAM_NO_AVAILABLE_CHANNEL_RE.test(rawError)) {
    return SERVER_ERROR_APP_COPY;
  }
  return FAILOVER_REASON_LABELS_ZH[reason] ?? reason;
}

/**
 * Strips the internal error-class prefix ("FailoverError:", "TypeError:") from a
 * message before it reaches user-facing cron copy. Alerts route through chat
 * channels, where the class name is scaffolding rather than information; the raw
 * text stays untouched in logs.
 */
export function stripErrorClassPrefix(message: string): string {
  return message.replace(/^(?:[A-Za-z][A-Za-z0-9]*Error|Error)\s*:\s*/u, "").trim();
}

const SCRIPT_FAILURE_COPY = {
  aborted: "被中止",
  invalid_input: "收到无效输入",
  runtime_unavailable: "运行时不可用",
  timeout: "超时",
  output_limit_exceeded: "超出输出上限",
  snapshot_limit_exceeded: "超出状态上限",
  internal_error: "内部错误",
  tool_budget_exceeded: "超出工具调用预算",
} satisfies Record<CronTriggerFailureCode, string>;

/**
 * Renders only classified reasons or closed producer-authored failure facts.
 *
 * `rawError` is the producer's own error text; it is only consulted to tell the
 * two `billing` faces apart (see formatFailoverReasonText). Optional so callers
 * that only persisted the reason still render the conservative sentence.
 */
export function cronFailureDetailLines(
  errorReason: FailoverReason | undefined,
  failureNotificationDetail?: CronFailureNotificationDetail,
  rawError?: string,
): string[] {
  if (errorReason) {
    return [`原因：${formatFailoverReasonText(errorReason, rawError)}`];
  }
  if (!failureNotificationDetail) {
    return [GENERIC_FAILURE_DETAIL];
  }
  if (failureNotificationDetail.kind === "command-exit") {
    return [`原因：命令以退出码 ${failureNotificationDetail.exitCode} 结束`];
  }
  if (failureNotificationDetail.kind === "command-timeout") {
    return [
      failureNotificationDetail.mode === "wall-clock"
        ? "原因：命令执行超时"
        : "原因：命令未产生任何输出即停止",
    ];
  }
  const label =
    failureNotificationDetail.source === "payload" ? "自动化脚本" : "触发脚本";
  return [`原因：${label}${SCRIPT_FAILURE_COPY[failureNotificationDetail.code]}`];
}