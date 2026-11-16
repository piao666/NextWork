/** Shared state and owner-notification policy for cron auto-disable transitions. */
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { cronFailureDetailLines } from "../failure-notification-text.js";
import { isSystemOwnedCronPayloadKind, type CronJob, type CronJobState } from "../types.js";
import type { CronServiceState, DeferredCronNotifications } from "./state.js";
import { enqueueCronNotification } from "./wake.js";

type CronAutoDisableReason = NonNullable<CronJobState["autoDisabled"]>["reason"];

/**
 * Run failures get more room than schedule errors (10 vs. 3) because provider
 * and network errors are often transient, and restart-interrupted runs count too.
 *
 * [2026-11-16 NextWork] 与 App 侧 Auto 兜底（CronJobService.maybeEngageAutoFallback）
 * 的关系：那是 3 败切自动换模型、6 败关开关的客户端机制，计数也读
 * job.state.consecutiveErrors —— **6 先于本阈值 10 到达**，App 在场时本机制
 * 实际轮不到（降级为 App 钩子缺席/失效时的兜底）。两套并存是刻意的：引擎
 * 必须独立于客户端存活（gateway 独跑、客户端离线时由这里兜住失控任务）。
 * 高频任务的完整推演与「单模型故障循环 vs 系统性故障关闭」的分界见
 * maybeEngageAutoFallback 的注释（NextWork 侧 src/scheduledTask/）。
 */
const MAX_CONSECUTIVE_RUN_FAILURES = 10;

function autoDisableReasonLabel(reason: CronAutoDisableReason): string {
  return reason === "consecutive-failures" ? "运行失败" : "调度错误";
}

/** Records one canonical auto-disable fact and queues its owning-agent notification. */
export function autoDisableCronJob(params: {
  state: CronServiceState;
  job: CronJob;
  reason: CronAutoDisableReason;
  atMs: number;
  consecutiveErrors: number;
  deferredNotifications?: DeferredCronNotifications;
}): boolean {
  const { state, job } = params;
  // Gateway convergence owns these jobs; clients cannot re-enable them, so failures stay visible while they retry on schedule.
  if (isSystemOwnedCronPayloadKind(job.payload.kind)) {
    return false;
  }
  if (!job.enabled || job.state.autoDisabled) {
    return false;
  }

  job.enabled = false;
  job.state.nextRunAtMs = undefined;
  job.state.autoDisabled = {
    reason: params.reason,
    atMs: params.atMs,
    consecutiveErrors: params.consecutiveErrors,
  };

  const name = truncateUtf16Safe((job.name || job.id).replace(/\s+/g, " ").trim(), 120);
  const errorReason =
    params.reason === "consecutive-failures" ? job.state.lastErrorReason : undefined;
  const text = [
    `⚠️ 定时任务「${name}」已连续 ${params.consecutiveErrors} 次${autoDisableReasonLabel(params.reason)}，已自动停用。`,
    // LobsterAI patch: pass the producer's own error text so reason labels that
    // have a second face (a 503 "no available channel" classified as `timeout`,
    // the two `billing` faces) read the same sentence here as in the failure
    // alert. See formatFailoverReasonText.
    ...cronFailureDetailLines(errorReason, undefined, job.state.lastError),
    `修复后运行 \`openclaw automations enable ${job.id}\` 可重新启用。`,
  ].join("\n");
  const notify = () => enqueueCronNotification(state, job, text, "auto-disabled");

  if (params.deferredNotifications) {
    params.deferredNotifications.push(notify);
  } else {
    // Production mutations always supply a post-persist queue; this fallback
    // remains only for direct unit callers that have no durable owner.
    notify();
  }
  return true;
}

/** Auto-disables only time-based recurring jobs once their run-error streak reaches the limit. */
export function maybeAutoDisableCronJobAfterRunFailure(params: {
  state: CronServiceState;
  job: CronJob;
  atMs: number;
  deferredNotifications?: DeferredCronNotifications;
}): boolean {
  const consecutiveErrors = params.job.state.consecutiveErrors ?? 0;
  if (
    (params.job.schedule.kind !== "cron" && params.job.schedule.kind !== "every") ||
    consecutiveErrors < MAX_CONSECUTIVE_RUN_FAILURES
  ) {
    return false;
  }
  return autoDisableCronJob({
    ...params,
    reason: "consecutive-failures",
    consecutiveErrors,
  });
}
