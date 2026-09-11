import { createSubsystemLogger } from "../logging/subsystem.js";
import { createTaskRecord, findTaskByRunId as findTaskByRunIdInRegistry, getTaskById, isParentFlowLinkError, linkTaskToFlowById, listTasksForFlowId, markTaskTerminalById as markTaskTerminalByIdInRegistry, markTaskRunningByRunId, finalizeTaskRecordByRunId, recordTaskProgressByRunId, setTaskRunDeliveryStatusByRunId, } from "./runtime-internal.js";
import { hasAuthoritativeTaskBacking, resolveManagedTaskBackingDetail, } from "./task-backing-authority.js";
import { isProvisionalSubagentKillTask, isTaskFlowCancellationPending, } from "./task-cancellation-state.js";
import { getTaskFlowByIdForOwner } from "./task-flow-owner-access.js";
import { isTerminalTaskFlow } from "./task-flow-registry.types.js";
import { createTaskFlowForTask, deleteTaskFlowRecordById, getTaskFlowById, requestFlowCancel, updateFlowRecordByIdExpectedRevision, } from "./task-flow-runtime-internal.js";
import { summarizeTaskRecords } from "./task-registry.summary.js";
const log = createSubsystemLogger("tasks/executor");
// One-task flows give detached ACP/subagent runs a flow handle for status and retry surfaces.
function isOneTaskFlowEligible(task) {
    if (task.parentFlowId?.trim() || task.scopeKind !== "session") {
        return false;
    }
    if (task.deliveryStatus === "not_applicable") {
        return false;
    }
    return task.runtime === "acp" || task.runtime === "subagent";
}
function ensureSingleTaskFlow(params) {
    if (!isOneTaskFlowEligible(params.task)) {
        return params.task;
    }
    try {
        const flow = createTaskFlowForTask({
            task: params.task,
            requesterOrigin: params.requesterOrigin,
        });
        if (!flow) {
            return params.task;
        }
        const linked = linkTaskToFlowById({
            taskId: params.task.taskId,
            flowId: flow.flowId,
        });
        if (!linked) {
            deleteTaskFlowRecordById(flow.flowId);
            return params.task;
        }
        if (linked.parentFlowId !== flow.flowId) {
            deleteTaskFlowRecordById(flow.flowId);
            return linked;
        }
        return linked;
    }
    catch (error) {
        log.warn("Failed to create one-task flow for detached run", {
            taskId: params.task.taskId,
            runId: params.task.runId,
            error,
        });
        return params.task;
    }
}
export function createQueuedTaskRunCore(params) {
    const task = createTaskRecord({
        ...params,
        status: "queued",
    });
    if (!task) {
        return null;
    }
    return ensureSingleTaskFlow({
        task,
        requesterOrigin: params.requesterOrigin,
    });
}
export function getFlowTaskSummary(flowId) {
    return summarizeTaskRecords(listTasksForFlowId(flowId));
}
export function createRunningTaskRunCore(params) {
    const task = createTaskRecord({
        ...params,
        status: "running",
    });
    if (!task) {
        return null;
    }
    return ensureSingleTaskFlow({
        task,
        requesterOrigin: params.requesterOrigin,
    });
}
export function findTaskByRunId(runId) {
    return findTaskByRunIdInRegistry(runId);
}
export function startTaskRunByRunIdCore(params) {
    return markTaskRunningByRunId(params);
}
export function recordTaskRunProgressByRunIdCore(params) {
    return recordTaskProgressByRunId(params);
}
export function completeTaskRunByRunIdCore(params) {
    return finalizeTaskRunByRunIdCore({
        ...params,
        status: "succeeded",
    });
}
export function finalizeTaskRunByRunIdCore(params) {
    return finalizeTaskRecordByRunId(params);
}
export function finalizeTaskRunById(params) {
    return markTaskTerminalByIdInRegistry(params);
}
export function failTaskRunByRunIdCore(params) {
    return finalizeTaskRunByRunIdCore({
        ...params,
        status: params.status ?? "failed",
    });
}
export function setDetachedTaskDeliveryStatusByRunIdCore(params) {
    return setTaskRunDeliveryStatusByRunId(params);
}
function markFlowCancelRequested(flow) {
    if (flow.cancelRequestedAt != null) {
        return flow;
    }
    const result = requestFlowCancel({
        flowId: flow.flowId,
        expectedRevision: flow.revision,
    });
    if (result.applied) {
        return result.flow;
    }
    return {
        reason: describeFlowUpdateFailure(result.reason),
        flow: result.current ?? getTaskFlowById(flow.flowId),
    };
}
function describeFlowUpdateFailure(reason) {
    switch (reason) {
        case "revision_conflict":
            return "Flow changed while cancellation was in progress.";
        case "persist_failed":
            return "Flow persistence failed.";
        case "not_found":
            return "Flow not found.";
        default:
            return "Flow mutation failed.";
    }
}
function cancelManagedFlowAfterChildrenSettle(flow, endedAt) {
    const result = updateFlowRecordByIdExpectedRevision({
        flowId: flow.flowId,
        expectedRevision: flow.revision,
        patch: {
            status: "cancelled",
            blockedTaskId: null,
            blockedSummary: null,
            waitJson: null,
            endedAt,
            updatedAt: endedAt,
        },
    });
    if (result.applied) {
        return result.flow;
    }
    return {
        reason: describeFlowUpdateFailure(result.reason),
        flow: result.current ?? getTaskFlowById(flow.flowId),
    };
}
function mapRunTaskInFlowCreateError(params) {
    const flow = getTaskFlowById(params.flowId);
    if (isParentFlowLinkError(params.error)) {
        if (params.error.code === "cancel_requested") {
            return {
                found: true,
                created: false,
                reason: "Flow cancellation has already been requested.",
                ...(flow ? { flow } : {}),
            };
        }
        if (params.error.code === "terminal") {
            const terminalStatus = flow?.status ?? params.error.details?.status ?? "terminal";
            return {
                found: true,
                created: false,
                reason: `Flow is already ${terminalStatus}.`,
                ...(flow ? { flow } : {}),
            };
        }
        if (params.error.code === "parent_flow_not_found") {
            return {
                found: false,
                created: false,
                reason: "Flow not found.",
            };
        }
    }
    throw params.error;
}
function runTaskInFlow(params) {
    const flow = getTaskFlowById(params.flowId);
    if (!flow) {
        return {
            found: false,
            created: false,
            reason: "Flow not found.",
        };
    }
    if (flow.syncMode !== "managed") {
        return {
            found: true,
            created: false,
            reason: "Flow does not accept managed child tasks.",
            flow,
        };
    }
    if (flow.cancelRequestedAt != null) {
        return {
            found: true,
            created: false,
            reason: "Flow cancellation has already been requested.",
            flow,
        };
    }
    if (isTerminalTaskFlow(flow)) {
        return {
            found: true,
            created: false,
            reason: `Flow is already ${flow.status}.`,
            flow,
        };
    }
    const childSessionKey = params.childSessionKey?.trim();
    const runId = params.runId?.trim();
    const managedBackingDetail = childSessionKey && runId && (params.runtime === "acp" || params.runtime === "subagent")
        ? resolveManagedTaskBackingDetail({
            runtime: params.runtime,
            scopeKind: "session",
            ownerKey: flow.ownerKey,
            childSessionKey,
            runId,
        })
        : undefined;
    if (childSessionKey &&
        (params.runtime === "acp" || params.runtime === "subagent") &&
        !managedBackingDetail) {
        return {
            found: true,
            created: false,
            reason: "Task backing ownership could not be verified.",
            flow,
        };
    }
    const common = {
        runtime: params.runtime,
        sourceId: params.sourceId,
        ownerKey: flow.ownerKey,
        scopeKind: "session",
        requesterOrigin: flow.requesterOrigin,
        parentFlowId: flow.flowId,
        childSessionKey: params.childSessionKey,
        parentTaskId: params.parentTaskId,
        agentId: params.agentId,
        runId: params.runId,
        label: params.label,
        task: params.task,
        preferMetadata: params.preferMetadata,
        notifyPolicy: params.notifyPolicy,
        deliveryStatus: params.deliveryStatus ?? "pending",
        ...(managedBackingDetail !== undefined ? { detail: managedBackingDetail } : {}),
    };
    let task;
    try {
        task =
            params.status === "running"
                ? createRunningTaskRunCore({
                    ...common,
                    startedAt: params.startedAt,
                    lastEventAt: params.lastEventAt,
                    progressSummary: params.progressSummary,
                })
                : createQueuedTaskRunCore(common);
    }
    catch (error) {
        return mapRunTaskInFlowCreateError({
            error,
            flowId: flow.flowId,
        });
    }
    if (!task) {
        return {
            found: true,
            created: false,
            reason: "Task persistence failed.",
            flow: getTaskFlowById(flow.flowId) ?? flow,
        };
    }
    const registeredTask = getTaskById(task.taskId);
    if (!registeredTask) {
        return {
            found: true,
            created: false,
            reason: "Task persistence failed.",
            flow: getTaskFlowById(flow.flowId) ?? flow,
        };
    }
    return {
        found: true,
        created: true,
        flow: getTaskFlowById(flow.flowId) ?? flow,
        task: registeredTask,
    };
}
export function runTaskInFlowForOwner(params) {
    const flow = getTaskFlowByIdForOwner({
        flowId: params.flowId,
        callerOwnerKey: params.callerOwnerKey,
    });
    if (!flow) {
        return {
            found: false,
            created: false,
            reason: "Flow not found.",
        };
    }
    return runTaskInFlow({
        flowId: flow.flowId,
        runtime: params.runtime,
        sourceId: params.sourceId,
        childSessionKey: params.childSessionKey,
        parentTaskId: params.parentTaskId,
        agentId: params.agentId,
        runId: params.runId,
        label: params.label,
        task: params.task,
        preferMetadata: params.preferMetadata,
        notifyPolicy: params.notifyPolicy,
        deliveryStatus: params.deliveryStatus,
        status: params.status,
        startedAt: params.startedAt,
        lastEventAt: params.lastEventAt,
        progressSummary: params.progressSummary,
    });
}
export async function cancelFlowById(params) {
    const flow = getTaskFlowById(params.flowId);
    if (!flow) {
        return {
            found: false,
            cancelled: false,
            reason: "Flow not found.",
        };
    }
    if (isTerminalTaskFlow(flow)) {
        const provisionalTasks = listTasksForFlowId(flow.flowId).filter(isProvisionalSubagentKillTask);
        if (flow.status === "cancelled" && provisionalTasks.length > 0) {
            for (const task of provisionalTasks) {
                await cancelDetachedTaskRunById({ cfg: params.cfg, taskId: task.taskId });
            }
            const tasks = listTasksForFlowId(flow.flowId);
            if (tasks.some(isProvisionalSubagentKillTask)) {
                return {
                    found: true,
                    cancelled: false,
                    reason: "One or more child tasks remain provisionally cancelled.",
                    flow: getTaskFlowById(flow.flowId) ?? flow,
                    tasks,
                };
            }
            const refreshedFlow = getTaskFlowById(flow.flowId) ?? flow;
            return {
                found: true,
                cancelled: refreshedFlow.status === "cancelled",
                reason: refreshedFlow.status === "cancelled"
                    ? undefined
                    : `Flow is already ${refreshedFlow.status}.`,
                flow: refreshedFlow,
                tasks,
            };
        }
        return {
            found: true,
            cancelled: false,
            reason: `Flow is already ${flow.status}.`,
            flow,
            tasks: listTasksForFlowId(flow.flowId),
        };
    }
    const linkedTasks = listTasksForFlowId(flow.flowId);
    const activeTasks = linkedTasks.filter(isTaskFlowCancellationPending);
    if (activeTasks.some((task) => !hasAuthoritativeTaskBacking(task))) {
        return {
            found: true,
            cancelled: false,
            reason: "Child task ownership could not be verified; no cancellation was performed.",
            flow,
            tasks: linkedTasks,
        };
    }
    const cancelRequestedFlow = markFlowCancelRequested(flow);
    if ("reason" in cancelRequestedFlow) {
        return {
            found: true,
            cancelled: false,
            reason: cancelRequestedFlow.reason,
            flow: cancelRequestedFlow.flow,
            tasks: listTasksForFlowId(flow.flowId),
        };
    }
    for (const task of activeTasks) {
        await cancelDetachedTaskRunById({
            cfg: params.cfg,
            taskId: task.taskId,
        });
    }
    const refreshedTasks = listTasksForFlowId(flow.flowId);
    const remainingActive = refreshedTasks.filter(isTaskFlowCancellationPending);
    if (remainingActive.length > 0) {
        return {
            found: true,
            cancelled: false,
            reason: "One or more child tasks are still active.",
            flow: getTaskFlowById(flow.flowId) ?? cancelRequestedFlow,
            tasks: refreshedTasks,
        };
    }
    const now = Date.now();
    const refreshedFlow = getTaskFlowById(flow.flowId) ?? cancelRequestedFlow;
    if (isTerminalTaskFlow(refreshedFlow)) {
        return {
            found: true,
            cancelled: refreshedFlow.status === "cancelled",
            reason: refreshedFlow.status === "cancelled"
                ? undefined
                : `Flow is already ${refreshedFlow.status}.`,
            flow: refreshedFlow,
            tasks: refreshedTasks,
        };
    }
    const updatedFlow = cancelManagedFlowAfterChildrenSettle(refreshedFlow, now);
    if ("reason" in updatedFlow) {
        return {
            found: true,
            cancelled: false,
            reason: updatedFlow.reason,
            flow: updatedFlow.flow,
            tasks: refreshedTasks,
        };
    }
    return {
        found: true,
        cancelled: true,
        flow: updatedFlow,
        tasks: refreshedTasks,
    };
}
export async function cancelFlowByIdForOwner(params) {
    const flow = getTaskFlowByIdForOwner({
        flowId: params.flowId,
        callerOwnerKey: params.callerOwnerKey,
    });
    if (!flow) {
        return {
            found: false,
            cancelled: false,
            reason: "Flow not found.",
        };
    }
    return cancelFlowById({
        cfg: params.cfg,
        flowId: flow.flowId,
    });
}
export async function cancelDetachedTaskRunById(params) {
    const runtime = await import("./task-executor-cancel.runtime.js");
    return runtime.cancelDetachedTaskRunByIdCore(params);
}
