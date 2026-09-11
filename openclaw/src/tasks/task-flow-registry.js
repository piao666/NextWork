// Coordinates managed task-flow creation, updates, ownership, and snapshots.
import crypto from "node:crypto";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { formatErrorMessage } from "../infra/errors.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { getTaskFlowRegistryObservers, getTaskFlowRegistryStore, resetTaskFlowRegistryRuntimeForTests, } from "./task-flow-registry.store.js";
import { isTerminalTaskFlow, } from "./task-flow-registry.types.js";
const log = createSubsystemLogger("tasks/task-flow-registry");
let flows = new Map();
let taskFlowRegistryRestoreState = { status: "uninitialized" };
function cloneStructuredValue(value) {
    if (value === undefined) {
        return undefined;
    }
    return structuredClone(value);
}
function cloneFlowRecord(record) {
    return {
        ...record,
        ...(record.requesterOrigin
            ? { requesterOrigin: cloneStructuredValue(record.requesterOrigin) }
            : {}),
        ...(record.stateJson !== undefined
            ? { stateJson: cloneStructuredValue(record.stateJson) }
            : {}),
        ...(record.waitJson !== undefined ? { waitJson: cloneStructuredValue(record.waitJson) } : {}),
    };
}
function normalizeRestoredFlowRecord(record) {
    const syncMode = record.syncMode === "task_mirrored" ? "task_mirrored" : "managed";
    const controllerId = syncMode === "managed"
        ? (normalizeOptionalString(record.controllerId) ?? "core/legacy-restored")
        : undefined;
    return {
        ...record,
        syncMode,
        ownerKey: assertFlowOwnerKey(record.ownerKey),
        ...(record.requesterOrigin
            ? { requesterOrigin: cloneStructuredValue(record.requesterOrigin) }
            : {}),
        ...(controllerId ? { controllerId } : {}),
        currentStep: normalizeOptionalString(record.currentStep),
        blockedTaskId: normalizeOptionalString(record.blockedTaskId),
        blockedSummary: normalizeOptionalString(record.blockedSummary),
        ...(record.stateJson !== undefined
            ? { stateJson: cloneStructuredValue(record.stateJson) }
            : {}),
        ...(record.waitJson !== undefined ? { waitJson: cloneStructuredValue(record.waitJson) } : {}),
        revision: Math.max(0, record.revision),
        cancelRequestedAt: record.cancelRequestedAt ?? undefined,
        endedAt: record.endedAt ?? undefined,
    };
}
function snapshotFlowRecords(source) {
    return [...source.values()].map((record) => cloneFlowRecord(record));
}
function emitFlowRegistryObserverEvent(createEvent) {
    const observers = getTaskFlowRegistryObservers();
    if (!observers?.onEvent) {
        return;
    }
    try {
        observers.onEvent(createEvent());
    }
    catch {
        // Flow observers are best-effort only. They must not break registry writes.
    }
}
function ensureNotifyPolicy(notifyPolicy) {
    return notifyPolicy ?? "done_only";
}
function normalizeJsonBlob(value) {
    return value === undefined ? undefined : cloneStructuredValue(value);
}
function assertFlowOwnerKey(ownerKey) {
    const normalized = normalizeOptionalString(ownerKey);
    if (!normalized) {
        throw new Error("Flow ownerKey is required.");
    }
    return normalized;
}
function assertControllerId(controllerId) {
    const normalized = normalizeOptionalString(controllerId);
    if (!normalized) {
        throw new Error("Managed flow controllerId is required.");
    }
    return normalized;
}
function resolveFlowBlockedSummary(task) {
    if (task.status !== "succeeded" || task.terminalOutcome !== "blocked") {
        return undefined;
    }
    return (normalizeOptionalString(task.terminalSummary) ?? normalizeOptionalString(task.progressSummary));
}
function deriveTaskFlowStatusFromTask(task) {
    if (task.status === "queued") {
        return "queued";
    }
    if (task.status === "running") {
        return "running";
    }
    if (task.status === "succeeded") {
        return task.terminalOutcome === "blocked" ? "blocked" : "succeeded";
    }
    if (task.status === "cancelled") {
        return "cancelled";
    }
    if (task.status === "lost") {
        return "lost";
    }
    return "failed";
}
function isTerminalTaskFlowStatus(status) {
    return (status === "succeeded" ||
        status === "blocked" ||
        status === "failed" ||
        status === "cancelled" ||
        status === "lost");
}
function resolveTaskMirroredFlowTiming(task, isTerminal) {
    if (!isTerminal) {
        return { updatedAt: task.lastEventAt ?? task.createdAt };
    }
    const endedAt = task.endedAt ?? task.lastEventAt ?? task.createdAt;
    return { updatedAt: endedAt, endedAt };
}
function restoreTaskFlowRegistryOnce() {
    switch (taskFlowRegistryRestoreState.status) {
        case "ready":
            return;
        case "failed":
            throw taskFlowRegistryRestoreState.error;
        case "restoring":
            throw new Error("Task-flow registry restore is already in progress.");
        case "uninitialized":
            break;
    }
    taskFlowRegistryRestoreState = { status: "restoring" };
    try {
        const restored = getTaskFlowRegistryStore().loadSnapshot();
        const restoredFlows = new Map();
        for (const [flowId, flow] of restored.flows) {
            restoredFlows.set(flowId, normalizeRestoredFlowRecord(flow));
        }
        flows = restoredFlows;
        taskFlowRegistryRestoreState = { status: "ready" };
    }
    catch (error) {
        flows = new Map();
        const message = formatErrorMessage(error);
        const restoreError = new Error(`Task-flow registry restore failed: ${message}`, {
            cause: error,
        });
        taskFlowRegistryRestoreState = {
            status: "failed",
            error: restoreError,
            message,
        };
        log.warn("Failed to restore task-flow registry", {
            error: message,
            consoleMessage: `Failed to restore task-flow registry: ${message}`,
        });
        throw restoreError;
    }
    emitFlowRegistryObserverEvent(() => ({
        kind: "restored",
        flows: snapshotFlowRecords(flows),
    }));
}
export function ensureTaskFlowRegistryReady() {
    restoreTaskFlowRegistryOnce();
}
export function getTaskFlowRegistryRestoreFailure() {
    try {
        ensureTaskFlowRegistryReady();
        return null;
    }
    catch {
        return taskFlowRegistryRestoreState.status === "failed"
            ? taskFlowRegistryRestoreState.message
            : "Task-flow registry restore did not complete.";
    }
}
export function reloadTaskFlowRegistryFromStore() {
    flows = new Map();
    taskFlowRegistryRestoreState = { status: "uninitialized" };
    ensureTaskFlowRegistryReady();
}
function createFlowSnapshotWith(next, deletedFlowId) {
    const snapshot = new Map(snapshotFlowRecords(flows).map((flow) => [flow.flowId, flow]));
    if (deletedFlowId) {
        snapshot.delete(deletedFlowId);
    }
    if (next) {
        snapshot.set(next.flowId, cloneFlowRecord(next));
    }
    return snapshot;
}
function persistFlowRegistry() {
    try {
        getTaskFlowRegistryStore().saveSnapshot({
            flows: createFlowSnapshotWith(),
        });
        return true;
    }
    catch (error) {
        log.warn("Failed to persist task-flow registry snapshot", { error });
        return false;
    }
}
function persistFlowUpsert(flow) {
    const store = getTaskFlowRegistryStore();
    if (store.upsertFlow) {
        store.upsertFlow(cloneFlowRecord(flow));
        return;
    }
    store.saveSnapshot({
        flows: createFlowSnapshotWith(flow),
    });
}
function tryPersistFlowUpsert(flow, operation) {
    try {
        persistFlowUpsert(flow);
        return true;
    }
    catch (error) {
        log.warn("Failed to persist task-flow registry upsert", {
            operation,
            flowId: flow.flowId,
            error,
        });
        return false;
    }
}
function persistFlowDelete(flowId) {
    const store = getTaskFlowRegistryStore();
    if (store.deleteFlow) {
        store.deleteFlow(flowId);
        return;
    }
    store.saveSnapshot({
        flows: createFlowSnapshotWith(undefined, flowId),
    });
}
function tryPersistFlowDelete(flowId) {
    try {
        persistFlowDelete(flowId);
        return true;
    }
    catch (error) {
        log.warn("Failed to persist task-flow registry delete", {
            flowId,
            error,
        });
        return false;
    }
}
function buildFlowRecord(params) {
    const now = params.createdAt ?? Date.now();
    const syncMode = params.syncMode ?? "managed";
    const controllerId = syncMode === "managed" ? assertControllerId(params.controllerId) : undefined;
    return {
        flowId: crypto.randomUUID(),
        syncMode,
        ownerKey: assertFlowOwnerKey(params.ownerKey),
        ...(params.requesterOrigin
            ? { requesterOrigin: cloneStructuredValue(params.requesterOrigin) }
            : {}),
        ...(controllerId ? { controllerId } : {}),
        revision: Math.max(0, params.revision ?? 0),
        status: params.status ?? "queued",
        notifyPolicy: ensureNotifyPolicy(params.notifyPolicy),
        goal: params.goal,
        currentStep: normalizeOptionalString(params.currentStep),
        blockedTaskId: normalizeOptionalString(params.blockedTaskId),
        blockedSummary: normalizeOptionalString(params.blockedSummary),
        ...(normalizeJsonBlob(params.stateJson) !== undefined
            ? { stateJson: normalizeJsonBlob(params.stateJson) }
            : {}),
        ...(normalizeJsonBlob(params.waitJson) !== undefined
            ? { waitJson: normalizeJsonBlob(params.waitJson) }
            : {}),
        ...(params.cancelRequestedAt != null ? { cancelRequestedAt: params.cancelRequestedAt } : {}),
        createdAt: now,
        updatedAt: params.updatedAt ?? now,
        ...(params.endedAt != null ? { endedAt: params.endedAt } : {}),
    };
}
function applyFlowPatch(current, patch) {
    const controllerId = patch.controllerId === undefined
        ? current.controllerId
        : normalizeOptionalString(patch.controllerId);
    if (current.syncMode === "managed") {
        assertControllerId(controllerId);
    }
    return {
        ...current,
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.notifyPolicy ? { notifyPolicy: patch.notifyPolicy } : {}),
        ...(patch.goal ? { goal: patch.goal } : {}),
        controllerId,
        currentStep: patch.currentStep === undefined
            ? current.currentStep
            : normalizeOptionalString(patch.currentStep),
        blockedTaskId: patch.blockedTaskId === undefined
            ? current.blockedTaskId
            : normalizeOptionalString(patch.blockedTaskId),
        blockedSummary: patch.blockedSummary === undefined
            ? current.blockedSummary
            : normalizeOptionalString(patch.blockedSummary),
        stateJson: patch.stateJson === undefined ? current.stateJson : normalizeJsonBlob(patch.stateJson),
        waitJson: patch.waitJson === undefined ? current.waitJson : normalizeJsonBlob(patch.waitJson),
        cancelRequestedAt: patch.cancelRequestedAt === undefined
            ? current.cancelRequestedAt
            : (patch.cancelRequestedAt ?? undefined),
        revision: current.revision + 1,
        updatedAt: patch.updatedAt ?? Date.now(),
        endedAt: patch.endedAt === undefined ? current.endedAt : (patch.endedAt ?? undefined),
    };
}
function writeFlowRecord(next, previous) {
    if (!tryPersistFlowUpsert(next, previous ? "update" : "create")) {
        return null;
    }
    flows.set(next.flowId, next);
    emitFlowRegistryObserverEvent(() => ({
        kind: "upserted",
        flow: cloneFlowRecord(next),
        ...(previous ? { previous: cloneFlowRecord(previous) } : {}),
    }));
    return cloneFlowRecord(next);
}
function createFlowRecord(params) {
    ensureTaskFlowRegistryReady();
    const record = buildFlowRecord(params);
    return writeFlowRecord(record);
}
export function createManagedTaskFlow(params) {
    return createFlowRecord({
        ...params,
        syncMode: "managed",
        controllerId: assertControllerId(params.controllerId),
    });
}
export function createTaskFlowForTask(params) {
    const terminalFlowStatus = deriveTaskFlowStatusFromTask(params.task);
    const timing = resolveTaskMirroredFlowTiming(params.task, isTerminalTaskFlowStatus(terminalFlowStatus));
    return createFlowRecord({
        syncMode: "task_mirrored",
        ownerKey: params.task.ownerKey,
        requesterOrigin: params.requesterOrigin,
        status: terminalFlowStatus,
        notifyPolicy: params.task.notifyPolicy,
        goal: normalizeOptionalString(params.task.label) ?? (params.task.task.trim() || "Background task"),
        blockedTaskId: terminalFlowStatus === "blocked" ? normalizeOptionalString(params.task.taskId) : undefined,
        blockedSummary: resolveFlowBlockedSummary(params.task),
        createdAt: params.task.createdAt,
        updatedAt: timing.updatedAt,
        ...(timing.endedAt !== undefined ? { endedAt: timing.endedAt } : {}),
    });
}
function updateFlowRecordByIdUnchecked(flowId, patch) {
    ensureTaskFlowRegistryReady();
    const current = flows.get(flowId);
    if (!current) {
        return null;
    }
    return writeFlowRecord(applyFlowPatch(current, patch), current);
}
export function updateFlowRecordByIdExpectedRevision(params) {
    ensureTaskFlowRegistryReady();
    const current = flows.get(params.flowId);
    if (!current) {
        return {
            applied: false,
            reason: "not_found",
        };
    }
    if (current.revision !== params.expectedRevision) {
        return {
            applied: false,
            reason: "revision_conflict",
            current: cloneFlowRecord(current),
        };
    }
    const flow = writeFlowRecord(applyFlowPatch(current, params.patch), current);
    if (!flow) {
        return {
            applied: false,
            reason: "persist_failed",
            current: cloneFlowRecord(current),
        };
    }
    return {
        applied: true,
        flow,
    };
}
export function setFlowWaiting(params) {
    return updateFlowRecordByIdExpectedRevision({
        flowId: params.flowId,
        expectedRevision: params.expectedRevision,
        patch: {
            status: normalizeOptionalString(params.blockedTaskId) ||
                normalizeOptionalString(params.blockedSummary)
                ? "blocked"
                : "waiting",
            currentStep: params.currentStep,
            stateJson: params.stateJson,
            waitJson: params.waitJson,
            blockedTaskId: params.blockedTaskId,
            blockedSummary: params.blockedSummary,
            endedAt: null,
            updatedAt: params.updatedAt,
        },
    });
}
export function resumeFlow(params) {
    return updateFlowRecordByIdExpectedRevision({
        flowId: params.flowId,
        expectedRevision: params.expectedRevision,
        patch: {
            status: params.status ?? "queued",
            currentStep: params.currentStep,
            stateJson: params.stateJson,
            waitJson: null,
            blockedTaskId: null,
            blockedSummary: null,
            endedAt: null,
            updatedAt: params.updatedAt,
        },
    });
}
export function finishFlow(params) {
    const endedAt = params.endedAt ?? params.updatedAt ?? Date.now();
    return updateFlowRecordByIdExpectedRevision({
        flowId: params.flowId,
        expectedRevision: params.expectedRevision,
        patch: {
            status: "succeeded",
            currentStep: params.currentStep,
            stateJson: params.stateJson,
            waitJson: null,
            blockedTaskId: null,
            blockedSummary: null,
            endedAt,
            updatedAt: params.updatedAt ?? endedAt,
        },
    });
}
export function failFlow(params) {
    const endedAt = params.endedAt ?? params.updatedAt ?? Date.now();
    return updateFlowRecordByIdExpectedRevision({
        flowId: params.flowId,
        expectedRevision: params.expectedRevision,
        patch: {
            status: "failed",
            currentStep: params.currentStep,
            stateJson: params.stateJson,
            waitJson: null,
            blockedTaskId: params.blockedTaskId,
            blockedSummary: params.blockedSummary,
            endedAt,
            updatedAt: params.updatedAt ?? endedAt,
        },
    });
}
export function requestFlowCancel(params) {
    return updateFlowRecordByIdExpectedRevision({
        flowId: params.flowId,
        expectedRevision: params.expectedRevision,
        patch: {
            cancelRequestedAt: params.cancelRequestedAt ?? params.updatedAt ?? Date.now(),
            updatedAt: params.updatedAt,
        },
    });
}
export function syncFlowFromTaskResult(task) {
    const flowId = task.parentFlowId?.trim();
    if (!flowId) {
        return { ok: true, flow: null };
    }
    const flow = getTaskFlowById(flowId);
    if (!flow) {
        return { ok: true, flow: null };
    }
    if (flow.syncMode !== "task_mirrored") {
        return { ok: true, flow };
    }
    const terminalFlowStatus = deriveTaskFlowStatusFromTask(task);
    const isTerminal = isTerminalTaskFlowStatus(terminalFlowStatus);
    const timing = resolveTaskMirroredFlowTiming({
        createdAt: flow.createdAt,
        lastEventAt: task.lastEventAt,
        endedAt: task.endedAt,
    }, isTerminal);
    const updated = updateFlowRecordByIdUnchecked(flowId, {
        status: terminalFlowStatus,
        notifyPolicy: task.notifyPolicy,
        goal: normalizeOptionalString(task.label) ?? (task.task.trim() || "Background task"),
        blockedTaskId: terminalFlowStatus === "blocked" ? task.taskId.trim() || null : null,
        blockedSummary: terminalFlowStatus === "blocked" ? (resolveFlowBlockedSummary(task) ?? null) : null,
        waitJson: null,
        updatedAt: timing.updatedAt,
        ...(isTerminal
            ? {
                endedAt: timing.endedAt ?? timing.updatedAt,
            }
            : { endedAt: null }),
    });
    if (!updated) {
        return {
            ok: false,
            reason: "persist_failed",
            current: flow,
        };
    }
    return { ok: true, flow: updated };
}
export function getTaskFlowById(flowId) {
    ensureTaskFlowRegistryReady();
    const flow = flows.get(flowId);
    return flow ? cloneFlowRecord(flow) : undefined;
}
export function listTaskFlowsForOwnerKey(ownerKey) {
    ensureTaskFlowRegistryReady();
    const normalizedOwnerKey = ownerKey.trim();
    if (!normalizedOwnerKey) {
        return [];
    }
    return [...flows.values()]
        .filter((flow) => flow.ownerKey.trim() === normalizedOwnerKey)
        .map((flow) => cloneFlowRecord(flow))
        .toSorted((left, right) => right.createdAt - left.createdAt);
}
export function findLatestTaskFlowForOwnerKey(ownerKey) {
    return listTaskFlowsForOwnerKey(ownerKey)[0];
}
// Owner-key actions must target live work before retained terminal history;
// otherwise `show` and `cancel` silently act on a completed flow.
export function findTaskFlowForOwnerLookup(ownerKey) {
    const ownerFlows = listTaskFlowsForOwnerKey(ownerKey);
    return ownerFlows.find((flow) => !isTerminalTaskFlow(flow)) ?? ownerFlows[0];
}
export function resolveTaskFlowForLookupToken(token) {
    const lookup = token.trim();
    if (!lookup) {
        return undefined;
    }
    return getTaskFlowById(lookup) ?? findTaskFlowForOwnerLookup(lookup);
}
export function listTaskFlowRecords() {
    ensureTaskFlowRegistryReady();
    return [...flows.values()]
        .map((flow) => cloneFlowRecord(flow))
        .toSorted((left, right) => right.createdAt - left.createdAt);
}
export function deleteTaskFlowRecordById(flowId) {
    ensureTaskFlowRegistryReady();
    const current = flows.get(flowId);
    if (!current) {
        return false;
    }
    if (!tryPersistFlowDelete(flowId)) {
        return false;
    }
    flows.delete(flowId);
    emitFlowRegistryObserverEvent(() => ({
        kind: "deleted",
        flowId,
        previous: cloneFlowRecord(current),
    }));
    return true;
}
function resetTaskFlowRegistryForTests(opts) {
    flows = new Map();
    taskFlowRegistryRestoreState = { status: "uninitialized" };
    resetTaskFlowRegistryRuntimeForTests();
    if (opts?.persist !== false) {
        persistFlowRegistry();
    }
    getTaskFlowRegistryStore().close?.();
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.taskFlowRegistryTestApi")] = {
        createFlowRecord,
        resetTaskFlowRegistryForTests,
    };
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
