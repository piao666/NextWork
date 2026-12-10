import { enqueueCommandInLane } from "../../process/command-queue.js";
import { runWithGatewayIndependentRootWorkContinuation } from "../../process/gateway-work-admission.js";
import { CommandLane } from "../../process/lanes.js";
import {
  isCronActiveJobMarkerCurrent,
  isCronJobActive,
  waitForCronJobInactive,
} from "../active-jobs.js";
import {
  CronRunReceiptRevisionError,
  finishCronRunReceipt,
  releaseLocalCronRunReceiptOwnership,
} from "../store/run-receipt-store.js";
import type { CronJob } from "../types.js";
import { normalizeCronRunErrorText } from "./execution-errors.js";
import { failureNotificationDeliveryFromJobState } from "./failure-alerts.js";
import { locked } from "./locked.js";
import {
  activatePreparedManualRun,
  type ActivatedManualRun,
  emitCronRunFinished,
  inspectManualRunDisposition,
  type ManualRunOptions,
  type ManualRunTerminalTracker,
  prepareManualRun,
  releasePreparedManualReservationAfterReloadWithRetry,
  releasePreparedManualReservationWithRetry,
} from "./ops-run-preparation.js";
import { clearManualCronJobActive, maybeNotifyManualIsolatedSetupTimeout } from "./ops-shared.js";
import {
  releaseQueuedCronRun,
  resolveCronDeliveryTargetKey,
  runWithCronAdmission,
  supersedeActivatedCronRun,
} from "./run-admission.js";
import {
  cronRunReceiptPersistHooks,
  resolveCronRunReceiptTerminalStatus,
  type CronRunReceiptSettlementDisposition,
} from "./run-receipts.js";
import { recomputeUnownedCronSchedules } from "./run-recovery.js";
import { applyCronRuntimeRowsToState, commitCronRuntimeRows } from "./runtime-store.js";
import type {
  CronRunMode,
  CronServiceState,
  CronWakeMode,
  DeferredCronNotifications,
} from "./state.js";
import { emit, isImmediateCronRunMode } from "./state.js";
import { ensureLoaded, publishCronRuntimeRows, runPostPersistCronNotifications } from "./store.js";
import {
  createCronOwnerExecutionIdentityAdmission,
  tryFinishCronTaskRun,
  tryFinishCronTaskRunWithoutHistory,
} from "./task-runs.js";
import { recordCronOutcomeForJob } from "./timer-outcome-events.js";
import {
  resolveCronRunScheduleOwnership,
  resolveCronRunTriggerOwnership,
} from "./timer-outcomes.js";
import {
  applyJobResult,
  applyScriptRunResult,
  applyTriggerNoFireResult,
  applyTriggerRunResult,
  armTimer,
  authorCronRunCompletion,
  executeJobCoreWithTimeout,
} from "./timer.js";
import { wake } from "./wake.js";

let nextManualRunId = 1;

/**
 * 同一 job 的在飞轮盖住了已到期的自动 slot 时，运行历史里补一条说明记录的
 * 判词（英文，与既有 run.error 判词风格一致）。客户端按这句原文归类成本地
 * 文案（src/scheduledTask/scheduledTaskOnlyErrorKeys.ts 的
 * CRON_SLOT_OVERLAPPED_MANUAL_RUN_RE —— 两侧必须同步收录，判词改一个字符
 * 客户端就归不了类）。
 */
const CRON_SLOT_OVERLAPPED_MANUAL_RUN_ERROR =
  "cron scheduled slot skipped: overlapped by an active manual run";

/**
 * 排队等待「同一 job 在飞轮结束」的预算上限。在飞轮自身有墙钟超时
 * （executeJobCoreWithTimeout 的 per-run 上限，缺省 60 分钟），正常路径必然
 * 先于这个预算唤醒；超时只是兜底（在飞轮卡死/事件丢失时把排队方收口成
 * skipped 终态，而不是永远挂着）。
 */
const MANUAL_RUN_QUEUE_WAIT_MAX_MS = 65 * 60_000;

/**
 * 「本进程无在飞 marker 但 run() 判 already-running」时的固定退避间隔。
 * 这个组合意味着 holder 只存在于 job.state/收据层（跨进程残留），没有任何
 * 进程内唤醒点可等；waitForCronJobInactive 对无 marker 立即 resolve、run()
 * 的 already-running 路径又全是立即 resolve 的微任务，两者咬合成零退避自旋
 * （微任务自我补充，事件循环永远进不了 timers/poll），曾把整个 gateway
 * 饿死 9 分钟（2026-11-25 诊断包 533ca878：10:37:53 lane dequeue 后 stdout/
 * 日志/HTTP/ws 全部静默直到 SIGKILL）。退避把它变成廉价轮询。
 */
const MANUAL_RUN_QUEUE_BACKOFF_MS = 5_000;

function sleepManualRunQueueBackoff(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

type ManualRunCoreResult = Awaited<ReturnType<typeof executeJobCoreWithTimeout>>;

/**
 * 手动 run 的执行窗口覆盖了同一 job 已到期的自动 slot（slotAtMs ∈
 * (runStart, runEnd]）：该次自动执行按 1113 的 slot 消费语义不再触发，但此前
 * 运行历史里这条 slot 是无声消失的。2026-11-19 产品要求补一条说明记录——
 * 「运行历史里，未执行的这个给一个文字说明；对话里不要出现任务发起」。
 *
 * 只写 task ledger（tryFinishCronTaskRun），不 emit 任何 cron 事件：事件是
 * 对话流/镜像的驱动源（started/finished 会被客户端翻译成会话条目），不发
 * 事件就没有任务发起痕迹。判词 CRON_SLOT_OVERLAPPED_MANUAL_RUN_ERROR 由
 * 客户端归类成本地文案（scheduledTaskOnlyErrorKeys）。
 *
 * slot 早于等于 runStart 的不算（那时 slot 已到、手动触发本身就是对该 slot
 * 的响应——手动轮就是它的执行）；slot 晚于 runEnd 的也不算（手动轮结束后
 * slot 到点会正常自动执行，产品第 1 条「各自独立执行」）。
 */
function recordSlotOverlappedByActiveManualRun(params: {
  state: CronServiceState;
  job: CronJob;
  slotAtMs: number | undefined;
  runStartedAt: number;
  runEndedAt: number;
}): void {
  const { state, job, slotAtMs, runStartedAt, runEndedAt } = params;
  if (
    typeof slotAtMs !== "number" ||
    !Number.isFinite(slotAtMs) ||
    slotAtMs <= runStartedAt ||
    slotAtMs > runEndedAt
  ) {
    return;
  }
  try {
    tryFinishCronTaskRun(state, {
      job,
      event: {
        jobId: job.id,
        action: "finished",
        job,
        status: "skipped",
        completionStatus: "failed",
        error: CRON_SLOT_OVERLAPPED_MANUAL_RUN_ERROR,
        runAtMs: slotAtMs,
        durationMs: 0,
        nextRunAtMs: job.state.nextRunAtMs,
      },
    });
    state.deps.log.info(
      { jobId: job.id, jobName: job.name, slotAtMs, runStartedAt, runEndedAt },
      "cron: recorded slot skipped as overlapped by active manual run",
    );
  } catch (error) {
    state.deps.log.warn(
      { jobId: job.id, error, slotAtMs },
      "cron: failed to record slot-overlap skip entry",
    );
  }
}

function applyManualRunOutcome(params: {
  state: CronServiceState;
  job: CronJob;
  prepared: ActivatedManualRun;
  coreResult: ManualRunCoreResult;
  startedAt: number;
  endedAt: number;
  triggerSkipped: boolean;
  mode?: CronRunMode;
  deferredNotifications: DeferredCronNotifications;
}): boolean {
  const scheduleOwnership = resolveCronRunScheduleOwnership({
    admittedJob: params.prepared.admittedJob,
    currentJob: params.job,
    activeJobMarker: params.prepared.activeJobMarker,
  });
  const triggerOwnership = resolveCronRunTriggerOwnership({
    admittedJob: params.prepared.admittedJob,
    currentJob: params.job,
    activeJobMarker: params.prepared.activeJobMarker,
  });
  const scheduleMode =
    scheduleOwnership === "stale"
      ? "stale-preserve"
      : isImmediateCronRunMode(params.mode)
        ? "immediate-preserve"
        : "advance";
  if (params.triggerSkipped) {
    applyTriggerNoFireResult(
      params.state,
      params.job,
      {
        startedAt: params.startedAt,
        endedAt: params.endedAt,
        triggerEval: params.coreResult.triggerEval!,
      },
      {
        scheduleMode,
        triggerOwnership,
        deferredNotifications: params.deferredNotifications,
      },
    );
    return false;
  }
  const removed = applyJobResult(
    params.state,
    params.job,
    { ...params.coreResult, startedAt: params.startedAt, endedAt: params.endedAt },
    {
      scheduleMode: scheduleMode === "immediate-preserve" ? "preserve" : "advance",
      scheduleOwnership,
      scheduleOwnershipAtMs: params.prepared.scheduleOwnershipAtMs,
      deferredNotifications: params.deferredNotifications,
    },
  );
  applyTriggerRunResult(
    params.job,
    {
      status: params.coreResult.status,
      endedAt: params.endedAt,
      triggerEval: params.coreResult.triggerEval,
    },
    { scheduleOwnership, triggerOwnership },
  );
  applyScriptRunResult(params.job, params.coreResult, { triggerOwnership });
  if (params.job.schedule.kind === "stream") {
    params.job.state.nextRunAtMs = undefined;
  }
  return removed;
}

async function finishPreparedManualRun(
  state: CronServiceState,
  prepared: ActivatedManualRun,
  mode?: CronRunMode,
): Promise<void> {
  const executionJob = prepared.executionJob;
  const startedAt = prepared.startedAt;
  const jobId = prepared.jobId;
  const taskRunId = prepared.taskRunId;
  const runId = prepared.runId;
  let finalized = false;
  let supersedeReason: string | undefined;
  let receiptSettlementDisposition: CronRunReceiptSettlementDisposition | undefined;

  try {
    let coreResult: Awaited<ReturnType<typeof executeJobCoreWithTimeout>>;
    try {
      coreResult = await executeJobCoreWithTimeout(state, executionJob, {
        runId: taskRunId,
        activeJobMarker: prepared.activeJobMarker,
        owningCronLaneTaskMarker: prepared.owningCronLaneTaskMarker,
        streamBatch: prepared.streamBatch,
        streamScheduleKey: prepared.streamScheduleKey,
        streamSourceIdentity: prepared.streamSourceIdentity,
        runReceipt: prepared.runReceipt,
        // 手动触发的测试运行：传到 prompt 拼装层解除「今天已有产出→NO_REPLY」闸。
        userInvoked: prepared.userInvoked === true,
        executionIdentity: createCronOwnerExecutionIdentityAdmission({
          state,
          runReceipt: prepared.runReceipt,
          taskId: prepared.taskId,
          flowId: prepared.flowId,
        }),
      });
    } catch (err) {
      if (err instanceof CronRunReceiptRevisionError && err.reason === "owner-unavailable") {
        receiptSettlementDisposition = "owner-unavailable";
      }
      coreResult = authorCronRunCompletion(state, executionJob, {
        status: "error",
        error:
          err instanceof CronRunReceiptRevisionError ? err.message : normalizeCronRunErrorText(err),
      });
    }
    if (prepared.onTriggerDisposition) {
      const disposition = coreResult.triggerEval?.busy
        ? "busy"
        : coreResult.status === "error"
          ? "error"
          : coreResult.status !== "ok"
            ? "dropped"
            : !executionJob.trigger
              ? "fired"
              : coreResult.triggerEval?.fired
                ? "fired"
                : "dropped";
      prepared.onTriggerDisposition(disposition);
    }
    const endedAt = state.deps.nowMs();
    const triggerSkipped = coreResult.status === "ok" && coreResult.triggerEval?.fired === false;
    const emitMissingTerminal = (required = false) => {
      const tracker = prepared.terminalTracker;
      if ((!tracker && !required) || tracker?.emitted) {
        return;
      }
      const job =
        prepared.activeJobMarker?.jobRemoved === true
          ? executionJob
          : state.store?.jobs.find((entry) => entry.id === jobId);
      // Queued calls carry a tracker for dedupe. A removed direct run has no
      // tracker, but still needs one durable terminal event/history/task outcome.
      emitCronRunFinished(
        state,
        {
          jobId,
          action: "finished",
          job,
          status: triggerSkipped ? "skipped" : coreResult.status,
          completionStatus: triggerSkipped ? "failed" : coreResult.completionStatus,
          error: triggerSkipped
            ? "queued manual run skipped: trigger condition not met"
            : coreResult.error,
          deliveryError: coreResult.deliveryState.error,
          deliverySuppressionReason: coreResult.deliveryState.deliverySuppressionReason,
          summary: triggerSkipped ? undefined : coreResult.summary,
          diagnostics: coreResult.diagnostics,
          delivered: coreResult.deliveryState.delivered,
          deliveryStatus: coreResult.deliveryState.status,
          delivery: coreResult.delivery,
          sessionId: coreResult.sessionId,
          sessionKey: coreResult.sessionKey,
          runId,
          runAtMs: startedAt,
          durationMs: Math.max(0, endedAt - startedAt),
          nextRunAtMs: job?.state.nextRunAtMs,
          model: coreResult.model,
          provider: coreResult.provider,
          usage: coreResult.usage,
          // 【2026-12-04】技能自进化扫描的本次增量（见 CronEvent.skillHistoryScan）。
          ...(coreResult.skillHistoryScan ? { skillHistoryScan: coreResult.skillHistoryScan } : {}),
        },
        tracker,
        taskRunId,
        {
          errorClassification: triggerSkipped ? undefined : coreResult.errorClassification,
          failureNotificationDetail: triggerSkipped
            ? undefined
            : coreResult.failureNotificationDetail,
        },
      );
    };
    const finishRemovedRun = () => {
      finishCronRunReceipt({
        handle: prepared.runReceipt,
        status: resolveCronRunReceiptTerminalStatus(
          triggerSkipped ? "skipped" : coreResult.status,
          coreResult.triggerEval?.fired,
        ),
        finishedAtMs: endedAt,
        error: coreResult.error,
      });
      finalized = true;
      emitMissingTerminal(true);
    };
    if (prepared.activeJobMarker?.jobRemoved === true) {
      finishRemovedRun();
      return;
    }
    let notifySetupTimeout = coreResult.isolatedAgentSetupTimeout !== undefined;
    await locked(state, async () => {
      await ensureLoaded(state, { forceReload: true, skipRecompute: true });
      const job = state.store?.jobs.find((entry) => entry.id === jobId);
      if (prepared.activeJobMarker?.jobRemoved === true || !job) {
        notifySetupTimeout = false;
        finishRemovedRun();
        return;
      }
      const postPersistNotifications: DeferredCronNotifications = [];
      if (!triggerSkipped) {
        const taskJob = structuredClone(job);
        applyManualRunOutcome({
          state,
          job: taskJob,
          prepared,
          coreResult,
          startedAt,
          endedAt,
          triggerSkipped,
          mode,
          deferredNotifications: [],
        });
        recordCronOutcomeForJob(state, taskJob, {
          ...coreResult,
          jobId,
          job: executionJob,
          taskRunId,
          activeJobMarker: prepared.activeJobMarker,
          runReceipt: prepared.runReceipt,
          startedAt,
          endedAt,
        });
      }
      let removedJob: CronJob | undefined;
      try {
        const committed = commitCronRuntimeRows({
          state,
          jobIds: [jobId],
          operationLabel: "cron.manual-run-finalization",
          transactionHooks: cronRunReceiptPersistHooks({
            state,
            handle: prepared.runReceipt,
            terminal: {
              status: triggerSkipped ? "skipped" : coreResult.status,
              finishedAtMs: endedAt,
              error: coreResult.error,
              ...(receiptSettlementDisposition
                ? { disposition: receiptSettlementDisposition }
                : {}),
            },
          }),
          mutate: ({ jobs }) => {
            const current = jobs.get(jobId);
            if (!current) {
              return { value: undefined };
            }
            const removed = applyManualRunOutcome({
              state,
              job: current,
              prepared,
              coreResult,
              startedAt,
              endedAt,
              triggerSkipped,
              mode,
              deferredNotifications: postPersistNotifications,
            });
            return {
              ...(removed ? { deleteJobIds: [jobId] } : { upsertJobIds: [jobId] }),
              value: { job: structuredClone(current), removed },
            };
          },
        });
        if (!committed) {
          return;
        }
        removedJob = committed.removed ? committed.job : undefined;
        runPostPersistCronNotifications(state, postPersistNotifications);
        applyCronRuntimeRowsToState(
          state,
          committed.removed ? [] : [committed.job],
          committed.removed ? [jobId] : [],
          { publish: false },
        );
        if (triggerSkipped) {
          tryFinishCronTaskRunWithoutHistory(state, {
            taskRunId,
            status: coreResult.status,
            error: coreResult.error,
            endedAt,
            summary: coreResult.summary,
            childSessionKey: coreResult.sessionKey,
            triggerEval: coreResult.triggerEval,
          });
        }
        // Retirement stops live publication, not the exact receipt's durable
        // completion. Manual force runs retain their reservation-time schedule owner.
        if (!isCronActiveJobMarkerCurrent(prepared.activeJobMarker)) {
          finalized = true;
          return;
        }
        if (!triggerSkipped) {
          emitCronRunFinished(
            state,
            {
              jobId,
              action: "finished",
              job: committed.job,
              status: coreResult.status,
              completionStatus: coreResult.completionStatus,
              error: coreResult.error,
              summary: coreResult.summary,
              diagnostics: coreResult.diagnostics,
              delivered: committed.job.state.lastDelivered,
              deliveryStatus: committed.job.state.lastDeliveryStatus,
              deliveryError: committed.job.state.lastDeliveryError,
              deliverySuppressionReason: committed.job.state.deliverySuppressionReason,
              failureNotificationDelivery: failureNotificationDeliveryFromJobState(committed.job),
              delivery: coreResult.delivery,
              sessionId: coreResult.sessionId,
              sessionKey: coreResult.sessionKey,
              runId,
              runAtMs: startedAt,
              durationMs: committed.job.state.lastDurationMs,
              nextRunAtMs: committed.job.state.nextRunAtMs,
              ...(coreResult.triggerEval?.fired ? { triggerFired: true } : {}),
              model: coreResult.model,
              provider: coreResult.provider,
              usage: coreResult.usage,
            },
            prepared.terminalTracker,
            taskRunId,
            {
              triggerEval: coreResult.triggerEval,
              scriptResult: {
                scriptStateChanged: coreResult.scriptStateChanged,
                scriptState: coreResult.scriptState,
              },
              errorClassification: coreResult.errorClassification,
              failureNotificationDetail: coreResult.failureNotificationDetail,
            },
          );
        }
        // 手动轮执行窗口覆盖了同一 job 的到期自动 slot（产品 2026-11-19 第 2
        // 条）：补一条「时间相近已暂停执行」的运行历史说明。commit 事务已结束
        //（tryFinishCronTaskRun 走独立台账事务，与 emitCronRunFinished 同模式）。
        // slot 取 executionJob 快照的 nextRunAtMs（run 开始时的值，applyJobResult
        // 推进前的那个 slot）。
        recordSlotOverlappedByActiveManualRun({
          state,
          job: committed.job,
          slotAtMs: executionJob.state.nextRunAtMs,
          runStartedAt: startedAt,
          runEndedAt: endedAt,
        });
        publishCronRuntimeRows(state);
        const maintenance = recomputeUnownedCronSchedules(state, {
          recomputeExpired: true,
          ...(isImmediateCronRunMode(mode) ? { preserveExpiredPacedNextRunJobId: jobId } : {}),
        });
        runPostPersistCronNotifications(state, maintenance.notifications);
        applyCronRuntimeRowsToState(state, maintenance.jobs);
      } catch (error) {
        if (error instanceof CronRunReceiptRevisionError) {
          // A retired reservation cannot clear a successor's same-millisecond marker.
          if (isCronActiveJobMarkerCurrent(prepared.activeJobMarker)) {
            supersedeReason = error.message;
          }
          notifySetupTimeout = false;
          return;
        }
        throw error;
      }
      if (removedJob) {
        emit(state, { jobId: removedJob.id, action: "removed", job: removedJob });
      }
      finalized = true;
    });
    if (supersedeReason) {
      await supersedeActivatedCronRun({
        state,
        jobId,
        reservationIdentity: prepared.reservationIdentity,
        runReceipt: prepared.runReceipt,
        reason: supersedeReason,
      });
    }
    if (notifySetupTimeout && isCronActiveJobMarkerCurrent(prepared.activeJobMarker)) {
      maybeNotifyManualIsolatedSetupTimeout(state, {
        jobId,
        job: executionJob,
        isolatedAgentSetupTimeout: coreResult.isolatedAgentSetupTimeout,
      });
    }
    if (finalized && isCronActiveJobMarkerCurrent(prepared.activeJobMarker)) {
      armTimer(state);
    }
    emitMissingTerminal();
  } finally {
    // A failed row write leaves the exact receipt for recovery of its terminal
    // task fact. Only local liveness and admission ownership retire here.
    releaseLocalCronRunReceiptOwnership(prepared.runReceipt);
    try {
      releaseQueuedCronRun(state, prepared.jobId, prepared.reservationIdentity);
    } finally {
      clearManualCronJobActive(state, jobId, prepared.activeJobMarker);
    }
  }
}

/** Runs a cron job manually, reserving it under lock before executing outside the lock. */
export async function run(
  state: CronServiceState,
  id: string,
  mode?: CronRunMode,
  opts?: ManualRunOptions,
) {
  const prepared = await prepareManualRun(state, id, mode, opts);
  if (!prepared.ok || !prepared.ran) {
    return prepared;
  }
  // Delivery-target serialization (2026-11-13): when another run announcing
  // into the same IM conversation is still active, this run waits in the
  // admission queue instead of executing concurrently — concurrent
  // reconciliations of one mirror session delete each other's rows (the
  // "earlier outputs vanish" incident). The wait keeps the reserved run alive;
  // the occupying run's release wakes it. No extra queue timeout: the engine's
  // per-run execution timeout already bounds a wedged occupier.
  // The key is resolved from the current store row (the prepared reservation
  // does not carry the job snapshot). A concurrent delivery edit races here
  // benignly: a stale key only re-introduces the pre-fix concurrent behavior.
  const deliveryTargetJob = state.store?.jobs.find((entry) => entry.id === id);
  const deliveryTargetKey = deliveryTargetJob
    ? resolveCronDeliveryTargetKey(deliveryTargetJob)
    : null;
  const admission = await runWithCronAdmission(
    state,
    async () => {
      let activeRun: Awaited<ReturnType<typeof activatePreparedManualRun>>;
      try {
        activeRun = await activatePreparedManualRun(state, prepared, mode);
      } catch (error) {
        // Activation failures still own the original durable reservation. Once
        // activation succeeds, finishPreparedManualRun releases it after execution.
        try {
          await locked(state, async () => {
            await releasePreparedManualReservationWithRetry(state, prepared);
          });
        } catch (cleanupError) {
          state.deps.log.warn(
            { jobId: prepared.jobId, err: String(cleanupError) },
            "cron: failed to release manual run reservation after activation error",
          );
        }
        throw error;
      }
      if (!activeRun.ran) {
        return activeRun;
      }
      await finishPreparedManualRun(state, activeRun, mode);
      return { ok: true, ran: true } as const;
    },
    undefined,
    deliveryTargetJob?.id ?? id,
    deliveryTargetKey,
  );
  if (admission.kind === "stopped") {
    await releasePreparedManualReservationAfterReloadWithRetry(state, prepared);
    return { ok: true, ran: false, reason: "stopped" } as const;
  }
  return admission.value;
}

/** Queues a manual cron run behind the cron command lane and returns an immediate run id. */
export async function enqueueRun(
  state: CronServiceState,
  id: string,
  mode?: CronRunMode,
  opts?: { commitGuard?: () => void; userInvoked?: boolean },
) {
  const disposition = await inspectManualRunDisposition(state, id, mode);
  if (!disposition.ok || !("runnable" in disposition && disposition.runnable)) {
    // 同一 job 的另一轮正在飞（2026-11-19 产品需求第 3 条）：用户触发的执行
    // 不再直接拒绝（旧口径返回 already-running，enqueueRun 侧落一条 skipped
    // 终态「排队前被拒」——对话里改完任务点执行，看到的却是「没执行」）。
    // 改为排队：等在飞轮结束后重走完整资格判定再执行。仅 userInvoked 路径
    //（cron.run RPC / 模型 cron run 工具都打这个标）；调度侧 fireOnExit 等
    // force 直调不走这里，维持拒绝语义不扩散。
    if (
      disposition.ok &&
      "reason" in disposition &&
      disposition.reason === "already-running" &&
      opts?.userInvoked === true
    ) {
      return enqueueManualRunBehindActiveRun(state, id, mode, opts);
    }
    return disposition;
  }

  const scheduleOwnershipAtMs = state.deps.nowMs();
  const runId = `manual:${id}:${scheduleOwnershipAtMs}:${nextManualRunId++}`;
  const terminalTracker: ManualRunTerminalTracker = { emitted: false };
  void runWithGatewayIndependentRootWorkContinuation(
    () =>
      enqueueCommandInLane(
        CommandLane.Cron,
        async (owningCronLaneTaskMarker) => {
          const result = await run(state, id, mode, {
            runId,
            scheduleOwnershipAtMs,
            terminalTracker,
            owningCronLaneTaskMarker,
            ...(opts?.commitGuard ? { commitGuard: opts.commitGuard } : {}),
            ...(opts?.userInvoked ? { userInvoked: true } : {}),
          });
          if (result.ok && "ran" in result && !result.ran) {
            if (result.reason !== "invalid-spec") {
              const finishedAt = state.deps.nowMs();
              const job = state.store?.jobs.find((entry) => entry.id === id);
              emitCronRunFinished(
                state,
                {
                  jobId: id,
                  action: "finished",
                  job,
                  status: "skipped",
                  error: `queued manual run skipped before execution: ${result.reason}`,
                  runId,
                  runAtMs: finishedAt,
                  durationMs: 0,
                  nextRunAtMs: job?.state.nextRunAtMs,
                },
                terminalTracker,
              );
            }
            state.deps.log.info(
              { jobId: id, runId, reason: result.reason },
              "cron: queued manual run skipped before execution",
            );
          }
          return result;
        },
        {
          warnAfterMs: 5_000,
          onWait: (waitMs, queuedAhead) => {
            state.deps.log.warn(
              { jobId: id, runId, waitMs, queuedAhead },
              "cron: queued manual run waiting for an execution slot",
            );
          },
        },
      ),
  ).catch((err: unknown) => {
    if (terminalTracker.emitted) {
      state.deps.log.error(
        { jobId: id, runId, err: String(err) },
        "cron: queued manual run failed after emitting its terminal event",
      );
      return;
    }
    const finishedAt = state.deps.nowMs();
    const job = state.store?.jobs.find((entry) => entry.id === id);
    emitCronRunFinished(
      state,
      {
        jobId: id,
        action: "finished",
        job,
        status: "error",
        error: normalizeCronRunErrorText(err),
        runId,
        runAtMs: finishedAt,
        durationMs: 0,
        nextRunAtMs: job?.state.nextRunAtMs,
      },
      terminalTracker,
    );
    state.deps.log.error(
      { jobId: id, runId, err: String(err) },
      "cron: queued manual run background execution failed",
    );
  });
  return { ok: true, enqueued: true, runId } as const;
}

/**
 * 用户触发的手动 run 遇到同一 job 的在飞轮：排队等它结束后执行（产品需求
 * 2026-11-19 第 3 条）。结构复用 enqueueRun 的 lane 化形态——等待在
 * CommandLane.Cron 的任务里进行（占一个 cron 并发槽，RPC 已先行返回）。
 *
 * 唤醒依赖 active-jobs 的精确 inactive 通知（进程内存），等待循环容忍
 * 「结束后立刻有第三者抢跑」：run() 仍回 already-running 且预算未尽则继续等。
 * 超时收口成 skipped 终态——排队方自己有一条运行历史，不会无声消失。
 *
 * 第 4 条（排队可见性）：入队期间 state.manualRunQueuedBehindActiveRunJobIds
 * 持有 jobId，cron.list read view 带出 queuedBehindActiveRun，页面显示排队态。
 */
async function enqueueManualRunBehindActiveRun(
  state: CronServiceState,
  id: string,
  mode: CronRunMode | undefined,
  opts: { commitGuard?: () => void; userInvoked?: boolean },
) {
  const scheduleOwnershipAtMs = state.deps.nowMs();
  const runId = `manual:${id}:${scheduleOwnershipAtMs}:${nextManualRunId++}`;
  const terminalTracker: ManualRunTerminalTracker = { emitted: false };
  state.manualRunQueuedBehindActiveRunJobIds.add(id);
  void runWithGatewayIndependentRootWorkContinuation(
    () =>
      enqueueCommandInLane(
        CommandLane.Cron,
        async (owningCronLaneTaskMarker) => {
          try {
            const deadline = state.deps.nowMs() + MANUAL_RUN_QUEUE_WAIT_MAX_MS;
            let result: Awaited<ReturnType<typeof run>> | undefined;
            let firstAttempt = true;
            while (result === undefined) {
              const remaining = deadline - state.deps.nowMs();
              if (remaining <= 0) {
                break;
              }
              if (isCronJobActive(id)) {
                // 本进程有在飞轮：等它的精确 inactive 通知（含第三者抢跑的新轮）。
                if (!(await waitForCronJobInactive(id, remaining))) {
                  break;
                }
              } else if (!firstAttempt) {
                // 无 marker 却 already-running：收据/状态层残留，无唤醒点——
                // 固定退避轮询（见 MANUAL_RUN_QUEUE_BACKOFF_MS 注释），不自旋。
                await sleepManualRunQueueBackoff(Math.min(MANUAL_RUN_QUEUE_BACKOFF_MS, remaining));
                if (state.stopped) {
                  break;
                }
              }
              firstAttempt = false;
              result = await run(state, id, mode, {
                runId,
                scheduleOwnershipAtMs,
                terminalTracker,
                owningCronLaneTaskMarker,
                ...(opts.commitGuard ? { commitGuard: opts.commitGuard } : {}),
                userInvoked: true,
              });
              if (
                result.ok &&
                "ran" in result &&
                !result.ran &&
                result.reason === "already-running" &&
                state.deps.nowMs() < deadline
              ) {
                // 在飞轮结束后有第三者抢先起了新一轮：继续排队等新一轮。
                result = undefined;
              }
            }
            if (result === undefined) {
              const finishedAt = state.deps.nowMs();
              const job = state.store?.jobs.find((entry) => entry.id === id);
              emitCronRunFinished(
                state,
                {
                  jobId: id,
                  action: "finished",
                  job,
                  status: "skipped",
                  error:
                    "queued manual run skipped: timed out waiting for the active run to finish",
                  runId,
                  runAtMs: scheduleOwnershipAtMs,
                  durationMs: finishedAt - scheduleOwnershipAtMs,
                  nextRunAtMs: job?.state.nextRunAtMs,
                },
                terminalTracker,
              );
              state.deps.log.warn(
                { jobId: id, runId, waitedMs: finishedAt - scheduleOwnershipAtMs },
                "cron: queued manual run timed out waiting for the active run",
              );
              return { ok: true, ran: false, reason: "queue-timeout" } as const;
            }
            if (result.ok && "ran" in result && !result.ran) {
              // 与 enqueueRun 同款：ran:false 的终态事件在这里发（run() 内部
              // 对 preflight 拒绝不发事件，只有 invalid-spec 已自行落过）。
              if (result.reason !== "invalid-spec") {
                const finishedAt = state.deps.nowMs();
                const job = state.store?.jobs.find((entry) => entry.id === id);
                emitCronRunFinished(
                  state,
                  {
                    jobId: id,
                    action: "finished",
                    job,
                    status: "skipped",
                    error: `queued manual run skipped before execution: ${result.reason}`,
                    runId,
                    runAtMs: finishedAt,
                    durationMs: 0,
                    nextRunAtMs: job?.state.nextRunAtMs,
                  },
                  terminalTracker,
                );
              }
              state.deps.log.info(
                { jobId: id, runId, reason: result.reason },
                "cron: queued manual run skipped before execution",
              );
            }
            return result;
          } finally {
            state.manualRunQueuedBehindActiveRunJobIds.delete(id);
          }

        },
        {
          warnAfterMs: 5_000,
          onWait: (waitMs, queuedAhead) => {
            state.deps.log.warn(
              { jobId: id, runId, waitMs, queuedAhead },
              "cron: queued manual run waiting for an execution slot",
            );
          },
        },
      ),
  ).catch((err: unknown) => {
    if (terminalTracker.emitted) {
      state.deps.log.error(
        { jobId: id, runId, err: String(err) },
        "cron: queued manual run failed after emitting its terminal event",
      );
      return;
    }
    const finishedAt = state.deps.nowMs();
    const job = state.store?.jobs.find((entry) => entry.id === id);
    emitCronRunFinished(
      state,
      {
        jobId: id,
        action: "finished",
        job,
        status: "error",
        error: normalizeCronRunErrorText(err),
        runId,
        runAtMs: finishedAt,
        durationMs: 0,
        nextRunAtMs: job?.state.nextRunAtMs,
      },
      terminalTracker,
    );
    state.deps.log.error(
      { jobId: id, runId, err: String(err) },
      "cron: queued manual run background execution failed",
    );
  });
  return { ok: true, enqueued: true, runId, queuedBehindActiveRun: true } as const;
}

/** Enqueues manual wake text through the cron wake API. */
export function wakeNow(
  state: CronServiceState,
  opts: { mode: CronWakeMode; text: string; sessionKey?: string; agentId?: string },
) {
  return wake(state, opts);
}
