// Reconciles stale task-flow records with their child task state.
import { listTasksForFlowId } from "./runtime-internal.js";
import { isTaskFlowCancellationPending } from "./task-cancellation-state.js";
import { listTaskFlowAuditFindings, summarizeTaskFlowAuditFindings, } from "./task-flow-registry.audit.js";
import { deleteTaskFlowRecordById, getTaskFlowById, getTaskFlowRegistryRestoreFailure, listTaskFlowRecords, updateFlowRecordByIdExpectedRevision, } from "./task-flow-registry.js";
import { isTerminalTaskFlow } from "./task-flow-registry.types.js";
const TASK_FLOW_RETENTION_MS = 7 * 24 * 60 * 60000;
export function assertTaskFlowRegistryMaintenanceReady() {
    const restoreFailure = getTaskFlowRegistryRestoreFailure();
    if (restoreFailure) {
        throw new Error(`Task-flow registry restore failed: ${restoreFailure}. Refusing task maintenance.`);
    }
}
function hasActiveLinkedTasks(flowId) {
    return listTasksForFlowId(flowId).some(isTaskFlowCancellationPending);
}
function resolveTerminalAt(flow) {
    return flow.endedAt ?? flow.updatedAt ?? flow.createdAt;
}
function shouldPruneFlow(flow, now) {
    if (!isTerminalTaskFlow(flow)) {
        return false;
    }
    if (hasActiveLinkedTasks(flow.flowId)) {
        return false;
    }
    return now - resolveTerminalAt(flow) >= TASK_FLOW_RETENTION_MS;
}
function shouldFinalizeCancelledFlow(flow) {
    if (flow.syncMode !== "managed") {
        return false;
    }
    if (flow.cancelRequestedAt == null || isTerminalTaskFlow(flow)) {
        return false;
    }
    return !hasActiveLinkedTasks(flow.flowId);
}
function finalizeCancelledFlow(flow, now) {
    let current = flow;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const endedAt = Math.max(now, current.updatedAt, current.cancelRequestedAt ?? now);
        const result = updateFlowRecordByIdExpectedRevision({
            flowId: current.flowId,
            expectedRevision: current.revision,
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
            return true;
        }
        if (result.reason === "not_found" || !result.current) {
            return false;
        }
        current = result.current;
        if (!shouldFinalizeCancelledFlow(current)) {
            return false;
        }
    }
    return false;
}
function shouldRepairTerminalMirroredFlowTimestamp(flow) {
    if (flow.syncMode !== "task_mirrored" || !isTerminalTaskFlow(flow)) {
        return false;
    }
    if (flow.endedAt == null || flow.endedAt < flow.createdAt) {
        return false;
    }
    return flow.updatedAt > flow.endedAt;
}
function repairTerminalMirroredFlowTimestamp(flow) {
    let current = flow;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        if (!shouldRepairTerminalMirroredFlowTimestamp(current)) {
            return false;
        }
        const result = updateFlowRecordByIdExpectedRevision({
            flowId: current.flowId,
            expectedRevision: current.revision,
            patch: {
                updatedAt: current.endedAt,
            },
        });
        if (result.applied) {
            return true;
        }
        if (result.reason === "not_found" || !result.current) {
            return false;
        }
        current = result.current;
    }
    return false;
}
export function getInspectableTaskFlowAuditSummary() {
    return summarizeTaskFlowAuditFindings(listTaskFlowAuditFindings());
}
export function previewTaskFlowRegistryMaintenance() {
    const now = Date.now();
    let reconciled = 0;
    let pruned = 0;
    for (const flow of listTaskFlowRecords()) {
        if (shouldRepairTerminalMirroredFlowTimestamp(flow)) {
            reconciled += 1;
            continue;
        }
        if (shouldFinalizeCancelledFlow(flow)) {
            reconciled += 1;
            continue;
        }
        if (shouldPruneFlow(flow, now)) {
            pruned += 1;
        }
    }
    return { reconciled, pruned };
}
export async function runTaskFlowRegistryMaintenance() {
    const now = Date.now();
    let reconciled = 0;
    let pruned = 0;
    for (const flow of listTaskFlowRecords()) {
        const current = getTaskFlowById(flow.flowId);
        if (!current) {
            continue;
        }
        if (shouldRepairTerminalMirroredFlowTimestamp(current)) {
            if (repairTerminalMirroredFlowTimestamp(current)) {
                reconciled += 1;
            }
            continue;
        }
        if (shouldFinalizeCancelledFlow(current)) {
            if (finalizeCancelledFlow(current, now)) {
                reconciled += 1;
            }
            continue;
        }
        if (shouldPruneFlow(current, now) && deleteTaskFlowRecordById(current.flowId)) {
            pruned += 1;
        }
    }
    return { reconciled, pruned };
}
