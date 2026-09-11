// Process-local node state shared by node and full-device pairing removal.
import { randomUUID } from "node:crypto";
import { resolveGlobalMap } from "../shared/global-singleton.js";
import { removeRemoteNodeInfo } from "../skills/runtime/remote.js";
import { clearNodePendingWork } from "./node-pending-work.js";
import { invalidateNodeWakeState } from "./node-wake-state.js";
const pendingNodeActionsById = resolveGlobalMap(Symbol.for("openclaw.pendingNodeActions"), "close-and-restart");
function prunePendingNodeActions(params) {
    const queue = pendingNodeActionsById.get(params.nodeId) ?? [];
    const minTimestampMs = params.nowMs - params.ttlMs;
    const live = queue.filter((entry) => entry.enqueuedAtMs >= minTimestampMs);
    if (live.length === 0) {
        pendingNodeActionsById.delete(params.nodeId);
        return [];
    }
    pendingNodeActionsById.set(params.nodeId, live);
    return params.pairingGeneration
        ? live.filter((entry) => entry.pairingGeneration === params.pairingGeneration)
        : live;
}
export function replacePendingNodeActionsForGeneration(params) {
    const live = prunePendingNodeActions({
        nodeId: params.nodeId,
        nowMs: params.nowMs ?? Date.now(),
        ttlMs: params.ttlMs,
    });
    const next = [
        ...live.filter((entry) => entry.pairingGeneration !== params.pairingGeneration),
        ...params.replacement,
    ];
    if (next.length === 0) {
        pendingNodeActionsById.delete(params.nodeId);
        return;
    }
    pendingNodeActionsById.set(params.nodeId, next);
}
export function enqueuePendingNodeAction(params) {
    const nowMs = params.nowMs ?? Date.now();
    const queue = prunePendingNodeActions({
        nodeId: params.nodeId,
        nowMs,
        ttlMs: params.ttlMs,
        pairingGeneration: params.pairingGeneration,
    });
    const existing = queue.find((entry) => entry.idempotencyKey === params.idempotencyKey);
    if (existing) {
        return { action: existing, created: false };
    }
    const action = {
        id: randomUUID(),
        nodeId: params.nodeId,
        pairingGeneration: params.pairingGeneration,
        command: params.command,
        paramsJSON: params.paramsJSON,
        idempotencyKey: params.idempotencyKey,
        enqueuedAtMs: nowMs,
    };
    queue.push(action);
    if (queue.length > params.maxPerNode) {
        queue.splice(0, queue.length - params.maxPerNode);
    }
    replacePendingNodeActionsForGeneration({
        nodeId: params.nodeId,
        pairingGeneration: params.pairingGeneration,
        replacement: queue,
        ttlMs: params.ttlMs,
        nowMs,
    });
    return { action, created: true };
}
export function listPendingNodeActions(params) {
    return prunePendingNodeActions({
        nodeId: params.nodeId,
        nowMs: params.nowMs ?? Date.now(),
        ttlMs: params.ttlMs,
        pairingGeneration: params.pairingGeneration,
    });
}
export function acknowledgePendingNodeActions(params) {
    const pending = prunePendingNodeActions({
        nodeId: params.nodeId,
        pairingGeneration: params.pairingGeneration,
        nowMs: Date.now(),
        ttlMs: params.ttlMs,
    });
    if (params.ids.length === 0) {
        return pending;
    }
    const ids = new Set(params.ids);
    const remaining = pending.filter((entry) => !ids.has(entry.id));
    replacePendingNodeActionsForGeneration({
        ...params,
        replacement: remaining,
    });
    return remaining;
}
export function removePendingNodeAction(params) {
    const pending = prunePendingNodeActions({
        nodeId: params.nodeId,
        pairingGeneration: params.pairingGeneration,
        nowMs: Date.now(),
        ttlMs: params.ttlMs,
    });
    const remaining = pending.filter((entry) => entry.id !== params.actionId);
    if (remaining.length === pending.length) {
        return;
    }
    replacePendingNodeActionsForGeneration({
        ...params,
        replacement: remaining,
    });
}
function clearPendingNodeActions(nodeId) {
    pendingNodeActionsById.delete(nodeId);
}
export function clearRemovedNodeRuntimeState(params) {
    clearPendingNodeActions(params.nodeId);
    clearNodePendingWork(params.nodeId);
    invalidateNodeWakeState(params.nodeId);
    params.context.nodeRegistry.updateSurface(params.nodeId, {
        caps: [],
        commands: [],
        permissions: undefined,
    });
    removeRemoteNodeInfo(params.nodeId);
}
