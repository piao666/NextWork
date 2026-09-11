/** Mirrors child ACP turns into detached-task status for requester-facing progress. */
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { isRetainedExecutionOwnerBinding } from "../../audit/execution-owner-binding.js";
import { logVerbose } from "../../globals.js";
import { createRunningTaskRun, completeTaskRunByRunId, failTaskRunByRunId, startTaskRunByRunId, } from "../../tasks/detached-task-runtime.js";
import { createNextAcpTaskBackingDetail } from "../../tasks/task-backing-authority.js";
import { resolveRequiredCompletionTerminalResult } from "../../tasks/task-completion-contract.js";
import { bindTaskFlowExecution } from "../../tasks/task-flow-registry.store.sqlite.js";
import { bindTaskRunExecution } from "../../tasks/task-registry.store.sqlite.js";
import { deliveryContextFromSession, } from "../../utils/delivery-context.shared.js";
import { ACP_TURN_TIMEOUT_DETAIL_CODE } from "./manager.turn-timeout.js";
import { normalizeText } from "./runtime-options.js";
const ACP_BACKGROUND_TASK_TEXT_MAX_LENGTH = 160;
const ACP_BACKGROUND_TASK_PROGRESS_MAX_LENGTH = 240;
/** Produces the bounded task label shown for a child ACP background run. */
function summarizeBackgroundTaskText(text) {
    const normalized = normalizeText(text) ?? "ACP background task";
    if (normalized.length <= ACP_BACKGROUND_TASK_TEXT_MAX_LENGTH) {
        return normalized;
    }
    return `${truncateUtf16Safe(normalized, ACP_BACKGROUND_TASK_TEXT_MAX_LENGTH - 1)}…`;
}
/** Appends bounded progress text while preserving a single-line task summary. */
export function appendBackgroundTaskProgressSummary(current, chunk) {
    const normalizedChunk = chunk.replace(/\s+/g, " ");
    if (!normalizedChunk) {
        return current;
    }
    const chunkToAppend = current ? normalizedChunk : normalizedChunk.trimStart();
    if (!chunkToAppend) {
        return current;
    }
    const combined = `${current}${chunkToAppend}`.replace(/\s+/g, " ");
    if (combined.length <= ACP_BACKGROUND_TASK_PROGRESS_MAX_LENGTH) {
        return combined;
    }
    return `${truncateUtf16Safe(combined, ACP_BACKGROUND_TASK_PROGRESS_MAX_LENGTH - 1)}…`;
}
/** Maps ACP runtime failures to detached-task terminal states. */
export function resolveBackgroundTaskFailureStatus(error) {
    return error.detailCode === ACP_TURN_TIMEOUT_DETAIL_CODE ? "timed_out" : "failed";
}
/** Infers blocked terminal outcomes from final completion text when the child turn reports one. */
export function resolveBackgroundTaskTerminalResult(completionText) {
    const requiredCompletionResult = resolveRequiredCompletionTerminalResult(completionText);
    if (requiredCompletionResult.terminalOutcome) {
        return requiredCompletionResult;
    }
    const normalized = normalizeText(completionText)?.replace(/\s+/g, " ").trim();
    if (!normalized) {
        return {};
    }
    const permissionDeniedMatch = normalized.match(/\b(?:write failed:\s*)?permission denied(?: for (?<path>\S+))?\.?/i);
    if (permissionDeniedMatch) {
        const path = normalizeText(permissionDeniedMatch.groups?.path)?.replace(/[.,;:!?]+$/, "");
        return {
            terminalOutcome: "blocked",
            terminalSummary: path ? `Permission denied for ${path}.` : "Permission denied.",
        };
    }
    if (/\bneed a writable session\b/i.test(normalized) ||
        /\bfilesystem authorization\b/i.test(normalized) ||
        /`?apply_patch`?/i.test(normalized)) {
        return {
            terminalOutcome: "blocked",
            terminalSummary: "Writable session or apply_patch authorization required.",
        };
    }
    return {};
}
/** Resolves the requester task context for a spawned child ACP session. */
export function resolveBackgroundTaskContext(params) {
    const childEntry = params.deps.loadSessionEntry({
        cfg: params.cfg,
        sessionKey: params.sessionKey,
    })?.entry;
    const requesterSessionKey = normalizeText(childEntry?.spawnedBy) ?? normalizeText(childEntry?.parentSessionKey);
    if (!requesterSessionKey) {
        return null;
    }
    const parentEntry = params.deps.loadSessionEntry({
        cfg: params.cfg,
        sessionKey: requesterSessionKey,
    })?.entry;
    return {
        requesterSessionKey,
        requesterOrigin: deliveryContextFromSession(parentEntry) ?? deliveryContextFromSession(childEntry),
        childSessionKey: params.sessionKey,
        runId: params.requestId,
        label: normalizeText(childEntry?.label),
        task: summarizeBackgroundTaskText(params.text),
    };
}
export function createBackgroundTaskRecord(context, startedAt, instanceId) {
    try {
        const task = createRunningTaskRun({
            runtime: "acp",
            sourceId: context.runId,
            ownerKey: context.requesterSessionKey,
            scopeKind: "session",
            requesterOrigin: context.requesterOrigin,
            childSessionKey: context.childSessionKey,
            runId: context.runId,
            label: context.label,
            task: context.task,
            startedAt,
            detail: createNextAcpTaskBackingDetail({
                childSessionKey: context.childSessionKey,
                instanceId,
            }),
        });
        if (!task) {
            logVerbose(`acp-manager: failed creating background task for ${context.runId}: persist_failed`);
            return undefined;
        }
        return {
            taskId: task.taskId,
            ...(task.parentFlowId ? { parentFlowId: task.parentFlowId } : {}),
        };
    }
    catch (error) {
        logVerbose(`acp-manager: failed creating background task for ${context.runId}: ${String(error)}`);
        return undefined;
    }
}
/** Links ACP owner rows only when the runtime reaches its prompt-submitted boundary. */
export function bindBackgroundTaskExecution(record, admitted) {
    try {
        const taskResult = bindTaskRunExecution({ admitted, taskId: record.taskId });
        const flowResult = record.parentFlowId
            ? isRetainedExecutionOwnerBinding(taskResult)
                ? bindTaskFlowExecution({ admitted, flowId: record.parentFlowId })
                : taskResult
            : undefined;
        if ([taskResult, flowResult].some((result) => result === "mismatch" || result === "missing")) {
            logVerbose("acp-manager: exact task execution binding was not retained");
        }
    }
    catch (error) {
        logVerbose(`acp-manager: failed binding background task execution: ${String(error)}`);
    }
}
export function markBackgroundTaskRunning(runId, params) {
    try {
        startTaskRunByRunId({
            runId,
            runtime: "acp",
            sessionKey: params.sessionKey,
            lastEventAt: params.lastEventAt,
            progressSummary: params.progressSummary,
        });
    }
    catch (error) {
        logVerbose(`acp-manager: failed updating background task for ${runId}: ${String(error)}`);
    }
}
export function markBackgroundTaskTerminal(runId, params) {
    try {
        if (params.status === "succeeded") {
            completeTaskRunByRunId({
                runId,
                runtime: "acp",
                sessionKey: params.sessionKey,
                endedAt: params.endedAt,
                lastEventAt: params.lastEventAt,
                progressSummary: params.progressSummary,
                terminalSummary: params.terminalSummary,
                terminalOutcome: params.terminalOutcome,
            });
            return;
        }
        failTaskRunByRunId({
            runId,
            runtime: "acp",
            sessionKey: params.sessionKey,
            status: params.status,
            endedAt: params.endedAt,
            lastEventAt: params.lastEventAt,
            error: params.error,
            progressSummary: params.progressSummary,
            terminalSummary: params.terminalSummary,
        });
    }
    catch (error) {
        logVerbose(`acp-manager: failed updating background task for ${runId}: ${String(error)}`);
    }
}
