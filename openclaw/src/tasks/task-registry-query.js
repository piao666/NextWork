import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveSessionAgentId } from "../agents/agent-scope.js";
import { parseAgentSessionKey } from "../routing/session-key.js";
import { clearTaskActivity } from "./task-registry-activity.js";
import { isActiveTaskStatus, ensureLinkedTaskFlowRegistryReady } from "./task-registry-common.js";
import { cloneTaskRecord, normalizeTaskTimestamps } from "./task-registry-records.js";
import { TASK_REGISTRY_CONTROL_RUNTIME_OVERRIDE_KEY, TASK_REGISTRY_DELIVERY_RUNTIME_OVERRIDE_KEY, clearTaskRegistryMemory, compareTasksNewestFirst, controlRuntimeLoader, deleteOwnerKeyIndex, deleteParentFlowIdIndex, deleteRelatedSessionKeyIndex, deliveryRuntimeLoader, emitTaskRegistryObserverEvent, ensureTaskRegistryReady, getTasksByRunId, taskRegistryLog, persistTaskRegistry, pickPreferredRunIdTask, rebuildRunIdIndex, resetTaskRegistryListenerState, resetTaskRegistryRestoreState, snapshotTaskRecords, taskDeliveryStates, taskIdsByOwnerKey, taskIdsByParentFlowId, taskIdsByRelatedSessionKey, tasks, tryPersistTaskDelete, } from "./task-registry-state.js";
import { getTaskRegistryStore, resetTaskRegistryRuntimeForTests } from "./task-registry.store.js";
export function listTaskRecordsUnsorted() {
    ensureTaskRegistryReady();
    return snapshotTaskRecords(tasks);
}
function taskMatchesRelatedSession(task, sessionKey, sessionAgentId, cfg) {
    if (!sessionKey) {
        return true;
    }
    return [
        { key: task.requesterSessionKey, agentId: task.requesterAgentId },
        { key: task.childSessionKey, agentId: task.agentId },
        // ownerKey belongs to the requester. task.agentId is the executor/child
        // candidate and must never adopt a colliding bare requester session.
        { key: task.ownerKey, agentId: task.requesterAgentId },
    ].some((candidate) => {
        if (normalizeOptionalString(candidate.key) !== sessionKey) {
            return false;
        }
        if (!sessionAgentId) {
            return true;
        }
        let candidateAgentId = normalizeOptionalString(candidate.agentId) ?? parseAgentSessionKey(candidate.key)?.agentId;
        if (!candidateAgentId && cfg && candidate.key) {
            try {
                candidateAgentId = resolveSessionAgentId({ config: cfg, sessionKey: candidate.key });
            }
            catch {
                return false;
            }
        }
        return candidateAgentId === sessionAgentId;
    });
}
function taskMatchesAgent(task, agentId, cfg) {
    if (!agentId) {
        return true;
    }
    const explicitAgentId = normalizeOptionalString(task.agentId);
    if (explicitAgentId) {
        return explicitAgentId === agentId;
    }
    const requesterAgentId = normalizeOptionalString(task.requesterAgentId);
    if (requesterAgentId) {
        return requesterAgentId === agentId;
    }
    return [task.requesterSessionKey, task.childSessionKey, task.ownerKey].some((candidate) => {
        const parsedAgentId = parseAgentSessionKey(candidate)?.agentId;
        if (parsedAgentId) {
            return parsedAgentId === agentId;
        }
        if (!candidate || !cfg) {
            return false;
        }
        try {
            return resolveSessionAgentId({ config: cfg, sessionKey: candidate }) === agentId;
        }
        catch {
            return false;
        }
    });
}
function taskUpdatedAt(task) {
    return task.lastEventAt ?? task.endedAt ?? task.startedAt ?? task.createdAt;
}
export function listTaskRecordPage(params) {
    ensureTaskRegistryReady();
    const statuses = params.statuses ? new Set(params.statuses) : null;
    const agentId = normalizeOptionalString(params.agentId);
    const sessionKey = normalizeOptionalString(params.sessionKey);
    // Filtering and ordering stay registry-owned so authoritative records never
    // cross the boundary; only the bounded selected page is defensively cloned.
    const matching = [...tasks.values()]
        .filter((task) => (!statuses || statuses.has(task.status)) &&
        taskMatchesAgent(task, agentId, params.cfg) &&
        taskMatchesRelatedSession(task, sessionKey, params.sessionAgentId, params.cfg) &&
        (!params.filter || params.filter(task)))
        .toSorted((left, right) => {
        const updatedDiff = taskUpdatedAt(right) - taskUpdatedAt(left);
        if (updatedDiff !== 0) {
            return updatedDiff;
        }
        return left.taskId < right.taskId ? -1 : left.taskId > right.taskId ? 1 : 0;
    });
    const selected = matching.slice(params.offset, params.offset + params.limit);
    return {
        tasks: selected.map((task) => cloneTaskRecord(task)),
        hasMore: params.offset + selected.length < matching.length,
    };
}
export function listTaskRecords(filter) {
    ensureTaskRegistryReady();
    const records = [...tasks.values()];
    return (filter ? records.filter(filter) : records)
        .map((task, insertionIndex) => Object.assign({}, cloneTaskRecord(task), { insertionIndex }))
        .toSorted(compareTasksNewestFirst)
        .map(({ insertionIndex: _insertionIndex, ...task }) => task);
}
export function hasActiveTaskForChildSessionKey(params) {
    ensureTaskRegistryReady();
    const sessionKey = normalizeOptionalString(params.sessionKey);
    if (!sessionKey) {
        return false;
    }
    const ids = taskIdsByRelatedSessionKey.get(sessionKey);
    if (!ids) {
        return false;
    }
    for (const taskId of ids) {
        if (taskId === params.excludeTaskId) {
            continue;
        }
        const task = tasks.get(taskId);
        if (task &&
            isActiveTaskStatus(task.status) &&
            normalizeOptionalString(task.childSessionKey) === sessionKey) {
            return true;
        }
    }
    return false;
}
export function getTaskById(taskId) {
    ensureTaskRegistryReady();
    const task = tasks.get(taskId.trim());
    return task ? cloneTaskRecord(task) : undefined;
}
export function findTaskByRunId(runId) {
    ensureTaskRegistryReady();
    const task = pickPreferredRunIdTask(getTasksByRunId(runId));
    return task ? cloneTaskRecord(task) : undefined;
}
function listTasksFromIndex(index, key) {
    const ids = index.get(key);
    if (!ids || ids.size === 0) {
        return [];
    }
    return [...ids]
        .map((taskId, insertionIndex) => {
        const task = tasks.get(taskId);
        return task ? Object.assign({}, cloneTaskRecord(task), { insertionIndex }) : null;
    })
        .filter((task) => Boolean(task))
        .toSorted(compareTasksNewestFirst)
        .map(({ insertionIndex: _insertionIndex, ...task }) => task);
}
export function listTasksForSessionKey(sessionKey) {
    ensureTaskRegistryReady();
    const key = normalizeOptionalString(sessionKey);
    if (!key) {
        return [];
    }
    return listTasksFromIndex(taskIdsByRelatedSessionKey, key);
}
export function listTasksForAgentId(agentId) {
    ensureTaskRegistryReady();
    const lookup = agentId.trim();
    if (!lookup) {
        return [];
    }
    return snapshotTaskRecords(tasks)
        .filter((task) => task.agentId?.trim() === lookup)
        .toSorted(compareTasksNewestFirst);
}
export function findLatestTaskForFlowId(flowId) {
    const task = listTasksForFlowId(flowId)[0];
    return task ? cloneTaskRecord(task) : undefined;
}
export function listTasksForOwnerKey(ownerKey) {
    ensureTaskRegistryReady();
    const key = normalizeOptionalString(ownerKey);
    if (!key) {
        return [];
    }
    return listTasksFromIndex(taskIdsByOwnerKey, key);
}
export function listFreshTasksForOwnerKey(ownerKey) {
    ensureTaskRegistryReady();
    const key = normalizeOptionalString(ownerKey);
    if (!key) {
        return [];
    }
    const store = getTaskRegistryStore();
    if (store.listTasksForOwnerKey) {
        try {
            const merged = new Map();
            for (const task of store.listTasksForOwnerKey(key)) {
                merged.set(task.taskId, cloneTaskRecord(normalizeTaskTimestamps(task)));
            }
            return [...merged.values()]
                .map((task, insertionIndex) => Object.assign({}, task, { insertionIndex }))
                .toSorted(compareTasksNewestFirst)
                .map(({ insertionIndex: _insertionIndex, ...task }) => task);
        }
        catch (error) {
            taskRegistryLog.warn("Failed to read fresh owner task registry records", {
                ownerKey: key,
                error,
            });
        }
    }
    return listTasksFromIndex(taskIdsByOwnerKey, key);
}
export function listTasksForFlowId(flowId) {
    ensureTaskRegistryReady();
    const key = flowId.trim();
    if (!key) {
        return [];
    }
    return listTasksFromIndex(taskIdsByParentFlowId, key);
}
function findLatestTaskForRelatedSessionKey(sessionKey) {
    const task = listTasksForRelatedSessionKey(sessionKey)[0];
    return task ? cloneTaskRecord(task) : undefined;
}
export function listTasksForRelatedSessionKey(sessionKey) {
    ensureTaskRegistryReady();
    const key = normalizeOptionalString(sessionKey);
    if (!key) {
        return [];
    }
    return listTasksFromIndex(taskIdsByRelatedSessionKey, key);
}
export function resolveTaskForLookupToken(token) {
    const lookup = token.trim();
    if (!lookup) {
        return undefined;
    }
    return (getTaskById(lookup) ?? findTaskByRunId(lookup) ?? findLatestTaskForRelatedSessionKey(lookup));
}
export function deleteTaskRecordById(taskId) {
    ensureTaskRegistryReady();
    const current = tasks.get(taskId);
    if (!current) {
        return false;
    }
    ensureLinkedTaskFlowRegistryReady(current);
    // Persist the delete before mutating memory, as a single atomic store
    // operation. If persistence fails, leave the in-memory record intact and
    // report that no delete was applied.
    if (!tryPersistTaskDelete(taskId)) {
        return false;
    }
    deleteOwnerKeyIndex(taskId, current);
    deleteParentFlowIdIndex(taskId, current);
    deleteRelatedSessionKeyIndex(taskId, current);
    clearTaskActivity(taskId);
    tasks.delete(taskId);
    taskDeliveryStates.delete(taskId);
    rebuildRunIdIndex();
    emitTaskRegistryObserverEvent(() => ({
        kind: "deleted",
        taskId: current.taskId,
        previous: cloneTaskRecord(current),
    }));
    return true;
}
export function resetTaskRegistryForTests(opts) {
    clearTaskRegistryMemory();
    resetTaskRegistryRestoreState();
    resetTaskRegistryRuntimeForTests();
    resetTaskRegistryListenerState();
    deliveryRuntimeLoader.clear();
    controlRuntimeLoader.clear();
    if (opts?.persist !== false) {
        persistTaskRegistry();
    }
    // Always close the sqlite handle so Windows temp-dir cleanup can remove the
    // state directory even when a test intentionally skips persisting the reset.
    getTaskRegistryStore().close?.();
}
export function resetTaskRegistryDeliveryRuntimeForTests() {
    globalThis[TASK_REGISTRY_DELIVERY_RUNTIME_OVERRIDE_KEY] = null;
    deliveryRuntimeLoader.clear();
}
export function setTaskRegistryDeliveryRuntimeForTests(runtime) {
    globalThis[TASK_REGISTRY_DELIVERY_RUNTIME_OVERRIDE_KEY] = runtime;
    deliveryRuntimeLoader.clear();
}
export function resetTaskRegistryControlRuntimeForTests() {
    globalThis[TASK_REGISTRY_CONTROL_RUNTIME_OVERRIDE_KEY] = null;
    controlRuntimeLoader.clear();
}
export function setTaskRegistryControlRuntimeForTests(runtime) {
    globalThis[TASK_REGISTRY_CONTROL_RUNTIME_OVERRIDE_KEY] = runtime;
    controlRuntimeLoader.clear();
}
