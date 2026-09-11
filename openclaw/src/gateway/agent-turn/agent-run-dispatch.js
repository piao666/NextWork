import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
import { withAgentCommandExecutionIdentitySpawnFacts } from "../../agents/agent-command-execution-identity-spawn.js";
import { buildAgentRunTerminalOutcome, classifyAgentRunTerminalOutcome, } from "../../agents/agent-run-terminal-outcome.js";
import { createCronCreatorAuthorityCapability, runWithCronCreatorAuthorityCapability, } from "../../agents/cron-creator-authority-context.js";
import { isTimeoutError } from "../../agents/failover-error.js";
import { isAgentRunRestartAbortReason } from "../../agents/run-termination.js";
import { normalizeAgentRunTimeoutPhase } from "../../agents/run-timeout-attribution.js";
import { runWithCanonicalSkillWorkspace } from "../../agents/skill-workshop-workspace-context.js";
import { createExecutionStartedOwnerBinding, isRetainedExecutionOwnerBinding, } from "../../audit/execution-owner-binding.js";
import { readAgentRunTerminalOutcome } from "../../channels/turn/agent-run-terminal-outcome.js";
import { agentCommandFromGatewayIngress } from "../../commands/agent.js";
import { isAbortError } from "../../infra/abort-signal.js";
import { clearAgentRunContext } from "../../infra/agent-run-registry.js";
import { formatErrorMessageWithCode, readErrorName } from "../../infra/errors.js";
import { defaultRuntime } from "../../runtime.js";
import { createRunningTaskRun } from "../../tasks/detached-task-runtime.js";
import { bindTaskFlowExecution } from "../../tasks/task-flow-registry.store.sqlite.js";
import { mapAgentRunTerminalOutcomeToTaskStatus } from "../../tasks/task-registry-common.js";
import { bindTaskRunExecution } from "../../tasks/task-registry.store.sqlite.js";
import { normalizeDeliveryContext } from "../../utils/delivery-context.shared.js";
import { tryFinalizeTrackedAgentTask, } from "../server-methods/agent-task-tracking.js";
import { formatForLog } from "../ws-log.js";
import { setGatewayDedupeEntries } from "./agent-dedupe.js";
import { readAgentRunDispatchExecutionIdentity } from "./agent-run-dispatch-execution-identity.js";
function resolveResolvedAgentTimeoutStopReason(meta, signal) {
    if (!signal.aborted) {
        return undefined;
    }
    const record = meta && typeof meta === "object" && !Array.isArray(meta)
        ? meta
        : undefined;
    if (record?.aborted !== true && record?.stopReason !== "toolUse") {
        return undefined;
    }
    return resolveGatewayAgentAbortStopReason(signal) === "timeout" ? "timeout" : undefined;
}
function isGatewayAbortSignalReason(reason) {
    return reason === undefined || isAbortError(reason) || readErrorName(reason) === "TimeoutError";
}
function isGatewayAgentAbortRejection(error, signal) {
    if (!signal.aborted) {
        return false;
    }
    if (isAgentRunRestartAbortReason(signal.reason)) {
        return true;
    }
    if (readErrorName(signal.reason) === "TimeoutError") {
        return true;
    }
    if (!isGatewayAbortSignalReason(signal.reason)) {
        return false;
    }
    return isAbortError(error) || readErrorName(error) === "TimeoutError";
}
function resolveGatewayAgentAbortStopReason(signal) {
    if (isAgentRunRestartAbortReason(signal.reason)) {
        return "restart";
    }
    return readErrorName(signal.reason) === "TimeoutError" ? "timeout" : "rpc";
}
// `agent` clients already consume cancellation as timeout; keep that wire
// contract while task/session projections use the canonical cancellation class.
const RESOLVED_GATEWAY_STATUS_BY_TERMINAL_CLASSIFICATION = {
    success: "ok",
    timeout: "timeout",
    cancellation: "timeout",
    failure: "error",
};
function projectRejectedGatewayStatus(outcome) {
    // The shipped wire keeps raw provider/AbortError rejections as errors. Only
    // signal-owned cancellation/timeout metadata promotes a rejection to timeout.
    return outcome.reason === "cancelled" ||
        outcome.reason === "superseded" ||
        outcome.stopReason === "timeout"
        ? "timeout"
        : "error";
}
export function resolveAbortedAgentStopReason(entry) {
    return entry?.abortStopReason?.trim() || "rpc";
}
export function deleteGatewayDedupeEntries(params) {
    for (const key of params.keys) {
        params.dedupe.delete(key);
    }
}
export function dispatchAgentRunFromGateway(params) {
    const shouldTrackTask = params.taskTrackingMode === "cli";
    let taskTracked = false;
    let trackedTask;
    if (shouldTrackTask) {
        try {
            trackedTask =
                createRunningTaskRun({
                    runtime: "cli",
                    sourceId: params.runId,
                    ownerKey: params.ingressOpts.sessionKey,
                    scopeKind: "session",
                    requesterOrigin: normalizeDeliveryContext({
                        channel: params.ingressOpts.channel,
                        to: params.ingressOpts.to,
                        accountId: params.ingressOpts.accountId,
                        threadId: params.ingressOpts.threadId,
                    }),
                    childSessionKey: params.ingressOpts.sessionKey,
                    runId: params.runId,
                    task: params.ingressOpts.message,
                    deliveryStatus: "not_applicable",
                    startedAt: Date.now(),
                }) ?? undefined;
            taskTracked = Boolean(trackedTask);
        }
        catch (err) {
            // Best-effort only: background task tracking must not block agent runs.
            // Still surface the swallowed error so non-transient tracking failures stay observable.
            params.context.logGateway.warn(`failed to start tracked agent task ${params.runId}: ${formatForLog(err)}`);
        }
    }
    const settle = async (outcome) => {
        try {
            return (await params.onSettled?.(outcome)) ?? true;
        }
        catch (error) {
            params.context.logGateway.warn(`failed to settle agent continuation ${params.runId}: ${formatForLog(error)}`);
            return false;
        }
    };
    const cronCreatorAuthorityCapability = params.cronCreatorAuthority
        ? createCronCreatorAuthorityCapability(params.cronCreatorAuthority.runId, params.cronCreatorAuthority.callerOrigin)
        : undefined;
    const ingressOptsWithSpawnFacts = withAgentCommandExecutionIdentitySpawnFacts(params.ingressOpts, readAgentRunDispatchExecutionIdentity(params));
    const trackedTaskBinding = trackedTask
        ? createExecutionStartedOwnerBinding((admitted) => {
            try {
                const taskResult = bindTaskRunExecution({ admitted, taskId: trackedTask.taskId });
                const flowResult = trackedTask.parentFlowId
                    ? isRetainedExecutionOwnerBinding(taskResult)
                        ? bindTaskFlowExecution({ admitted, flowId: trackedTask.parentFlowId })
                        : taskResult
                    : undefined;
                if ([taskResult, flowResult].some((result) => result === "mismatch" || result === "missing")) {
                    params.context.logGateway.warn(`exact tracked-task execution binding was not retained for ${params.runId}`);
                }
            }
            catch (error) {
                params.context.logGateway.warn(`failed to retain tracked-task execution binding ${params.runId}: ${formatForLog(error)}`);
            }
        })
        : undefined;
    const ingressOptsWithTaskBinding = trackedTask
        ? {
            ...ingressOptsWithSpawnFacts,
            onPostAdmittedRunContext: trackedTaskBinding?.onPostAdmission,
            onExecutionStarted: () => {
                ingressOptsWithSpawnFacts.onExecutionStarted?.();
                trackedTaskBinding?.onExecutionStarted();
            },
        }
        : ingressOptsWithSpawnFacts;
    const runAgent = () => runWithCanonicalSkillWorkspace(params.canonicalSkillWorkspaceDir, () => agentCommandFromGatewayIngress(cronCreatorAuthorityCapability
        ? { ...ingressOptsWithTaskBinding, cronCreatorAuthorityCapability }
        : ingressOptsWithTaskBinding, defaultRuntime, params.context.deps, {
        restoreAdmittedRecovery: params.restoreAdmittedRecovery,
    }, params.commandRuntimeContext));
    const agentRun = cronCreatorAuthorityCapability
        ? runWithCronCreatorAuthorityCapability(cronCreatorAuthorityCapability, runAgent, params.abortController.signal)
        : runAgent();
    void agentRun
        .then(async (result) => {
        const recordedOutcome = readAgentRunTerminalOutcome(result);
        const signalStopReason = resolveResolvedAgentTimeoutStopReason(result?.meta, params.abortController.signal);
        const aborted = result?.meta?.aborted === true || signalStopReason !== undefined;
        const stopReason = signalStopReason
            ? signalStopReason
            : aborted
                ? (result?.meta?.stopReason ?? "rpc")
                : undefined;
        const timeoutPhase = normalizeAgentRunTimeoutPhase(result?.meta?.timeoutPhase);
        const terminalOutcome = buildAgentRunTerminalOutcome({
            status: aborted || result?.meta?.stopReason === "timeout" || timeoutPhase
                ? "timeout"
                : recordedOutcome === "failed" ||
                    result?.meta?.error ||
                    result?.meta?.stopReason === "error"
                    ? "error"
                    : "ok",
            error: result?.meta?.error,
            stopReason: stopReason ?? result?.meta?.stopReason,
            livenessState: result?.meta?.livenessState,
            timeoutPhase,
            providerStarted: result?.meta?.providerStarted,
        });
        const responseStatus = RESOLVED_GATEWAY_STATUS_BY_TERMINAL_CLASSIFICATION[classifyAgentRunTerminalOutcome(terminalOutcome)];
        if (taskTracked) {
            tryFinalizeTrackedAgentTask({
                runId: params.runId,
                status: mapAgentRunTerminalOutcomeToTaskStatus(terminalOutcome),
                terminalSummary: responseStatus === "timeout"
                    ? "aborted"
                    : responseStatus === "error"
                        ? "failed"
                        : "completed",
                log: params.context.logGateway,
            });
        }
        const payload = {
            runId: params.runId,
            status: responseStatus,
            summary: responseStatus === "timeout"
                ? "aborted"
                : responseStatus === "error"
                    ? "failed"
                    : "completed",
            ...(responseStatus !== "ok" && terminalOutcome.stopReason
                ? { stopReason: terminalOutcome.stopReason }
                : {}),
            ...(responseStatus === "timeout" && terminalOutcome.timeoutPhase
                ? { timeoutPhase: terminalOutcome.timeoutPhase }
                : {}),
            ...(responseStatus === "timeout" && terminalOutcome.providerStarted !== undefined
                ? { providerStarted: terminalOutcome.providerStarted }
                : {}),
            result,
        };
        const persistTerminalDedupe = () => {
            setGatewayDedupeEntries({
                dedupe: params.context.dedupe,
                keys: params.dedupeKeys,
                entry: {
                    ts: Date.now(),
                    ok: true,
                    payload,
                },
            });
        };
        const settled = await settle({ terminalOutcome, onRecovered: persistTerminalDedupe });
        if (!settled) {
            const summary = "failed to persist cron continuation settlement";
            const error = errorShape(ErrorCodes.UNAVAILABLE, summary);
            const failedPayload = { runId: params.runId, status: "error", summary };
            setGatewayDedupeEntries({
                dedupe: params.context.dedupe,
                keys: params.dedupeKeys,
                entry: { ts: Date.now(), ok: false, payload: failedPayload, error },
            });
            params.io.emitFinal([false, failedPayload, error], {
                runId: params.runId,
                error: summary,
            });
            return;
        }
        persistTerminalDedupe();
        // Send a second res frame (same id) so TS clients with expectFinal can wait.
        // Swift clients will typically treat the first res as the result and ignore this.
        params.io.emitFinal([true, payload, undefined], { runId: params.runId });
    })
        .catch(async (err) => {
        const aborted = isGatewayAgentAbortRejection(err, params.abortController.signal);
        const renderedErr = formatErrorMessageWithCode(err);
        const stopReason = aborted
            ? resolveGatewayAgentAbortStopReason(params.abortController.signal)
            : isAbortError(err)
                ? "aborted"
                : undefined;
        const terminalOutcome = buildAgentRunTerminalOutcome({
            status: aborted || isTimeoutError(err) ? "timeout" : "error",
            error: renderedErr,
            stopReason,
            timeoutPhase: stopReason === "restart" ? "gateway_draining" : undefined,
        });
        const responseStatus = projectRejectedGatewayStatus(terminalOutcome);
        if (taskTracked) {
            tryFinalizeTrackedAgentTask({
                runId: params.runId,
                status: mapAgentRunTerminalOutcomeToTaskStatus(terminalOutcome),
                error: renderedErr,
                terminalSummary: renderedErr,
                log: params.context.logGateway,
            });
        }
        const error = errorShape(ErrorCodes.UNAVAILABLE, renderedErr);
        Object.defineProperty(error, "cause", { value: err });
        const payload = {
            runId: params.runId,
            status: responseStatus,
            summary: aborted ? "aborted" : renderedErr,
            ...(aborted
                ? {
                    stopReason,
                    ...(terminalOutcome.timeoutPhase
                        ? { timeoutPhase: terminalOutcome.timeoutPhase }
                        : {}),
                }
                : {}),
        };
        const persistTerminalDedupe = (settlementPersisted) => {
            setGatewayDedupeEntries({
                dedupe: params.context.dedupe,
                keys: params.dedupeKeys,
                entry: {
                    ts: Date.now(),
                    ok: aborted && settlementPersisted,
                    payload,
                    ...(aborted ? {} : { error }),
                },
            });
        };
        const settled = await settle({
            terminalOutcome,
            onRecovered: () => persistTerminalDedupe(true),
        });
        persistTerminalDedupe(settled);
        params.io.emitFinal([aborted && settled, payload, aborted && settled ? undefined : error], {
            runId: params.runId,
            ...(aborted ? {} : { error: renderedErr }),
        });
    })
        .finally(() => {
        clearAgentRunContext(params.runId, params.ingressOpts.lifecycleGeneration);
        params.cleanupAbortController();
    });
}
