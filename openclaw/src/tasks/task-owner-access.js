// Normalizes task owner keys and checks requester access to task records.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveSessionAgentId } from "../agents/agent-scope.js";
import { getRuntimeConfig } from "../config/config.js";
import { parseAgentSessionKey } from "../routing/session-key.js";
import { findTaskByRunId, getTaskById, listTasksForRelatedSessionKey, markTaskTerminalById as markTaskTerminalRecordById, resolveTaskForLookupToken, updateTaskNotifyPolicyById, } from "./task-registry.js";
import { buildTaskStatusSnapshot } from "./task-status.js";
function canOwnerAccessTask(task, identity) {
    if (task.scopeKind !== "session" ||
        normalizeOptionalString(task.ownerKey) !== normalizeOptionalString(identity.callerOwnerKey)) {
        return false;
    }
    const callerAgentId = normalizeOptionalString(identity.callerAgentId) ??
        parseAgentSessionKey(identity.callerOwnerKey)?.agentId;
    // Bare owner keys can collide across per-agent stores, so an unscoped caller
    // without a trusted agent identity must fail closed.
    if (!callerAgentId) {
        return false;
    }
    let taskAgentId = task.requesterAgentId ?? parseAgentSessionKey(task.ownerKey)?.agentId;
    if (!taskAgentId) {
        try {
            taskAgentId = resolveSessionAgentId({
                sessionKey: task.ownerKey,
                config: identity.config ?? getRuntimeConfig(),
            });
        }
        catch {
            return false;
        }
    }
    return (Boolean(taskAgentId) &&
        normalizeOptionalString(taskAgentId) === normalizeOptionalString(callerAgentId));
}
export function getTaskByIdForOwner(params) {
    const task = getTaskById(params.taskId);
    return task && canOwnerAccessTask(task, params) ? task : undefined;
}
export function findTaskByRunIdForOwner(params) {
    const task = findTaskByRunId(params.runId);
    return task && canOwnerAccessTask(task, params) ? task : undefined;
}
/** Update an owner-visible task's notification policy. */
export function updateTaskNotifyPolicyForOwner(params) {
    const task = getTaskByIdForOwner({
        taskId: params.taskId,
        callerOwnerKey: params.callerOwnerKey,
        callerAgentId: params.callerAgentId,
        config: params.config,
    });
    if (!task) {
        return null;
    }
    return updateTaskNotifyPolicyById({
        taskId: task.taskId,
        notifyPolicy: params.notifyPolicy,
    });
}
/** Mark an owner-visible task as cancelled with a caller-provided summary. */
export function cancelTaskByIdForOwner(params) {
    const task = getTaskByIdForOwner({
        taskId: params.taskId,
        callerOwnerKey: params.callerOwnerKey,
        callerAgentId: params.callerAgentId,
        config: params.config,
    });
    if (!task) {
        return null;
    }
    return markTaskTerminalRecordById({
        taskId: task.taskId,
        status: "cancelled",
        endedAt: params.endedAt,
        terminalSummary: params.terminalSummary,
    });
}
export function listTasksForRelatedSessionKeyForOwner(params) {
    return listTasksForRelatedSessionKey(params.relatedSessionKey).filter((task) => canOwnerAccessTask(task, params));
}
export function buildTaskStatusSnapshotForRelatedSessionKeyForOwner(params) {
    return buildTaskStatusSnapshot(listTasksForRelatedSessionKeyForOwner({
        relatedSessionKey: params.relatedSessionKey,
        callerOwnerKey: params.callerOwnerKey,
        callerAgentId: params.callerAgentId,
        config: params.config,
    }));
}
export function findLatestTaskForRelatedSessionKeyForOwner(params) {
    return listTasksForRelatedSessionKeyForOwner(params)[0];
}
export function resolveTaskForLookupTokenForOwner(params) {
    const direct = getTaskByIdForOwner({
        taskId: params.token,
        callerOwnerKey: params.callerOwnerKey,
        callerAgentId: params.callerAgentId,
        config: params.config,
    });
    if (direct) {
        return direct;
    }
    const byRun = findTaskByRunIdForOwner({
        runId: params.token,
        callerOwnerKey: params.callerOwnerKey,
        callerAgentId: params.callerAgentId,
        config: params.config,
    });
    if (byRun) {
        return byRun;
    }
    const related = findLatestTaskForRelatedSessionKeyForOwner({
        relatedSessionKey: params.token,
        callerOwnerKey: params.callerOwnerKey,
        callerAgentId: params.callerAgentId,
        config: params.config,
    });
    if (related) {
        return related;
    }
    const raw = resolveTaskForLookupToken(params.token);
    return raw && canOwnerAccessTask(raw, params) ? raw : undefined;
}
