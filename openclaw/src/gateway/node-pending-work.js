// Gateway pending node-work queue.
// Stores short-lived per-node prompts until connected nodes drain them.
import { randomUUID } from "node:crypto";
import { asDateTimestampMs, isFutureDateTimestampMs, resolveDateTimestampMs, resolveExpiresAtMsFromDurationMs, } from "@openclaw/normalization-core/number-coercion";
// Pending node work is an in-memory per-node queue for gateway prompts such as
// status/location requests. Nodes drain it opportunistically after reconnecting.
const NODE_PENDING_WORK_TYPES = ["status.request", "location.request"];
const NODE_PENDING_WORK_PRIORITIES = ["default", "normal", "high"];
const DEFAULT_STATUS_ITEM_ID = "baseline-status";
const DEFAULT_STATUS_PRIORITY = "default";
const DEFAULT_PRIORITY = "normal";
const DEFAULT_PENDING_WORK_TTL_MS = 24 * 60 * 60000;
const DEFAULT_MAX_ITEMS = 4;
const MAX_ITEMS = 10;
const PRIORITY_RANK = {
    high: 3,
    normal: 2,
    default: 1,
};
const stateByNodeId = new Map();
function getOrCreateState(nodeId, pairingGeneration) {
    let states = stateByNodeId.get(nodeId);
    if (!states) {
        states = new Map();
        stateByNodeId.set(nodeId, states);
    }
    let state = states.get(pairingGeneration);
    if (!state) {
        state = {
            revision: 0,
            itemsById: new Map(),
            ...(pairingGeneration ? { pairingGeneration } : {}),
        };
        states.set(pairingGeneration, state);
    }
    return state;
}
function pruneExpired(state, nowMs) {
    // Expiry pruning bumps revision so polling nodes can observe that work changed.
    const validNowMs = asDateTimestampMs(nowMs);
    if (validNowMs === undefined) {
        return false;
    }
    let changed = false;
    for (const [id, item] of state.itemsById) {
        if (item.expiresAtMs !== null &&
            !isFutureDateTimestampMs(item.expiresAtMs, { nowMs: validNowMs })) {
            state.itemsById.delete(id);
            changed = true;
        }
    }
    if (changed) {
        state.revision += 1;
    }
    return changed;
}
function pruneExpiredRetiredGenerations(nodeId, currentPairingGeneration, nowMs) {
    const states = stateByNodeId.get(nodeId);
    if (!states) {
        return;
    }
    for (const [pairingGeneration, state] of states) {
        if (pairingGeneration === currentPairingGeneration) {
            continue;
        }
        pruneExpired(state, nowMs);
        if (state.itemsById.size === 0) {
            states.delete(pairingGeneration);
        }
    }
    if (states.size === 0) {
        stateByNodeId.delete(nodeId);
    }
}
function pruneStateIfEmpty(nodeId, pairingGeneration, state) {
    if (state.itemsById.size === 0) {
        const states = stateByNodeId.get(nodeId);
        states?.delete(pairingGeneration);
        if (states?.size === 0) {
            stateByNodeId.delete(nodeId);
        }
    }
}
function sortedItems(state) {
    // Higher priority wins, then older work, then id for deterministic paging.
    return [...state.itemsById.values()].toSorted((a, b) => {
        const priorityDelta = PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority];
        if (priorityDelta !== 0) {
            return priorityDelta;
        }
        if (a.createdAtMs !== b.createdAtMs) {
            return a.createdAtMs - b.createdAtMs;
        }
        return a.id.localeCompare(b.id);
    });
}
function makeBaselineStatusItem(nowMs) {
    return {
        id: DEFAULT_STATUS_ITEM_ID,
        type: "status.request",
        priority: DEFAULT_STATUS_PRIORITY,
        createdAtMs: resolveDateTimestampMs(nowMs),
        expiresAtMs: null,
    };
}
function resolvePendingWorkExpiresAtMs(expiresInMs, nowMs) {
    const ttlMs = typeof expiresInMs === "number" && Number.isFinite(expiresInMs)
        ? Math.max(1000, Math.trunc(expiresInMs))
        : DEFAULT_PENDING_WORK_TTL_MS;
    return resolveExpiresAtMsFromDurationMs(ttlMs, { nowMs }) ?? 0;
}
export function enqueueNodePendingWork(params) {
    const nodeId = params.nodeId.trim();
    if (!nodeId) {
        throw new Error("nodeId required");
    }
    const rawNowMs = Date.now();
    const nowMs = resolveDateTimestampMs(rawNowMs);
    // Generation changes stop touching old buckets, so sweep their TTLs from
    // every active-generation access instead of retaining retired work forever.
    pruneExpiredRetiredGenerations(nodeId, params.pairingGeneration, nowMs);
    const state = getOrCreateState(nodeId, params.pairingGeneration);
    pruneExpired(state, nowMs);
    // Keep one outstanding item per type so repeated status/location requests
    // collapse until the node has a chance to drain them.
    const existing = [...state.itemsById.values()].find((item) => item.type === params.type);
    if (existing) {
        return { revision: state.revision, item: existing, deduped: true };
    }
    const item = {
        id: randomUUID(),
        type: params.type,
        priority: params.priority ?? DEFAULT_PRIORITY,
        createdAtMs: nowMs,
        expiresAtMs: resolvePendingWorkExpiresAtMs(params.expiresInMs, rawNowMs),
        ...(params.payload ? { payload: params.payload } : {}),
    };
    state.itemsById.set(item.id, item);
    state.revision += 1;
    return { revision: state.revision, item, deduped: false };
}
/** Clears explicit pending work owned by a removed node pairing. */
export function clearNodePendingWork(nodeId, pairingGeneration) {
    const normalizedNodeId = nodeId.trim();
    if (!normalizedNodeId) {
        return false;
    }
    if (pairingGeneration === undefined) {
        return stateByNodeId.delete(normalizedNodeId);
    }
    const states = stateByNodeId.get(normalizedNodeId);
    const deleted = states?.delete(pairingGeneration) ?? false;
    if (states?.size === 0) {
        stateByNodeId.delete(normalizedNodeId);
    }
    return deleted;
}
/** Removes one exact item without disturbing concurrent work in the same generation. */
export function removeNodePendingWorkItem(params) {
    const normalizedNodeId = params.nodeId.trim();
    if (!normalizedNodeId || !params.itemId) {
        return false;
    }
    const state = stateByNodeId.get(normalizedNodeId)?.get(params.pairingGeneration);
    if (!state || !state.itemsById.delete(params.itemId)) {
        return false;
    }
    state.revision += 1;
    pruneStateIfEmpty(normalizedNodeId, params.pairingGeneration, state);
    return true;
}
/** Drains pending work for a node, including a baseline status request unless disabled. */
export function drainNodePendingWork(nodeId, opts = {}) {
    const normalizedNodeId = nodeId.trim();
    if (!normalizedNodeId) {
        return { revision: 0, items: [], hasMore: false };
    }
    const nowMs = resolveDateTimestampMs(opts.nowMs ?? Date.now());
    pruneExpiredRetiredGenerations(normalizedNodeId, opts.pairingGeneration, nowMs);
    const state = stateByNodeId.get(normalizedNodeId)?.get(opts.pairingGeneration);
    if (state) {
        pruneExpired(state, nowMs);
        pruneStateIfEmpty(normalizedNodeId, opts.pairingGeneration, state);
    }
    const revision = state?.revision ?? 0;
    const maxItems = Math.min(MAX_ITEMS, Math.max(1, Math.trunc(opts.maxItems ?? DEFAULT_MAX_ITEMS)));
    const explicitItems = state ? sortedItems(state) : [];
    const items = explicitItems.slice(0, maxItems);
    const hasExplicitStatus = explicitItems.some((item) => item.type === "status.request");
    const includeBaseline = opts.includeDefaultStatus !== false && !hasExplicitStatus;
    if (includeBaseline && items.length < maxItems) {
        items.push(makeBaselineStatusItem(nowMs));
    }
    const explicitReturnedCount = items.filter((item) => item.id !== DEFAULT_STATUS_ITEM_ID).length;
    const baselineIncluded = items.some((item) => item.id === DEFAULT_STATUS_ITEM_ID);
    if (state && explicitReturnedCount > 0) {
        for (const item of items) {
            if (item.id !== DEFAULT_STATUS_ITEM_ID) {
                state.itemsById.delete(item.id);
            }
        }
        state.revision += 1;
        pruneStateIfEmpty(normalizedNodeId, opts.pairingGeneration, state);
    }
    return {
        revision: state?.revision ?? revision,
        items,
        hasMore: explicitItems.length > explicitReturnedCount || (includeBaseline && !baselineIncluded),
    };
}
