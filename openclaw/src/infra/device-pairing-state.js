// Shared snapshot, lock, and normalization owner for device pairing domain modules.
import { expectDefined } from "@openclaw/normalization-core";
import { normalizeUniqueSingleOrTrimmedStringList } from "@openclaw/normalization-core/string-normalization";
import { loadDevicePairingStoreStateReadOnly } from "./device-pairing-store-readonly.js";
import { loadDevicePairingStoreState, } from "./device-pairing-store.js";
import { createAsyncLock, pruneExpiredPending } from "./pairing-files.js";
const PAIRING_PENDING_TTL_MS = 5 * 60 * 1000;
const withLock = createAsyncLock();
function pruneExpiredPairingState(state) {
    const now = Date.now();
    pruneExpiredPending(state.pendingById, now, PAIRING_PENDING_TTL_MS);
    // Pending node-surface requests share the pairing TTL; requests refresh
    // their ts on reconnect so an actively retrying node keeps one alive.
    for (const device of Object.values(state.pairedByDeviceId)) {
        if (device.pendingNodeSurface && now - device.pendingNodeSurface.ts > PAIRING_PENDING_TTL_MS) {
            delete device.pendingNodeSurface;
        }
    }
}
/** Run one pairing mutation under the process-wide device pairing lock. */
export async function withDevicePairingLock(operate) {
    return await withLock(operate);
}
/** Load one mutable pairing snapshot with expired pending state removed. */
export async function loadDevicePairingState(baseDir) {
    const state = loadDevicePairingStoreState(baseDir);
    pruneExpiredPairingState(state);
    return state;
}
/** Load one read-only pairing snapshot with expired pending state removed. */
export async function loadDevicePairingStateReadOnly(baseDir) {
    const state = loadDevicePairingStoreStateReadOnly(baseDir);
    pruneExpiredPairingState(state);
    return state;
}
/** Return whether one pending pairing timestamp is beyond the shared TTL. */
export function isPairingRequestExpired(timestampMs, nowMs = Date.now()) {
    return nowMs - timestampMs > PAIRING_PENDING_TTL_MS;
}
/** Resolve the expiry timestamp for one pending pairing request. */
export function resolvePairingRequestExpiry(timestampMs) {
    return timestampMs + PAIRING_PENDING_TTL_MS;
}
/** Normalize a device id at pairing state boundaries. */
export function normalizeDevicePairingId(deviceId) {
    return deviceId.trim();
}
/** Normalize one requested or approved pairing role. */
export function normalizeDevicePairingRole(role) {
    const trimmed = role?.trim();
    return trimmed ? trimmed : null;
}
/** Merge pairing roles while preserving first-seen order. */
export function mergeDevicePairingRoles(...items) {
    const roles = new Set();
    for (const item of items) {
        for (const role of normalizeUniqueSingleOrTrimmedStringList(item)) {
            roles.add(role);
        }
    }
    if (roles.size === 0) {
        return undefined;
    }
    return [...roles];
}
/** Merge pairing scopes while preserving first-seen order and explicit emptiness. */
export function mergeDevicePairingScopes(...items) {
    const scopes = new Set();
    let sawExplicitScopeList = false;
    for (const item of items) {
        if (!Array.isArray(item)) {
            continue;
        }
        sawExplicitScopeList = true;
        for (const scope of normalizeUniqueSingleOrTrimmedStringList(item)) {
            scopes.add(scope);
        }
    }
    if (scopes.size === 0) {
        return sawExplicitScopeList ? [] : undefined;
    }
    return [...scopes];
}
/** Preserve only approval scopes owned by one pairing role. */
export function preserveDeviceRoleScopes(role, scopes) {
    return normalizeUniqueSingleOrTrimmedStringList(scopes).filter((scope) => role === "operator" ? scope.startsWith("operator.") : !scope.startsWith("operator."));
}
/** Compare pairing role or scope lists as unordered sets. */
export function sameDevicePairingStringSet(left, right) {
    if (left.length !== right.length) {
        return false;
    }
    const rightSet = new Set(right);
    for (const value of left) {
        if (!rightSet.has(value)) {
            return false;
        }
    }
    return true;
}
/** Resolve the normalized role set requested by a pairing record. */
export function resolveRequestedDeviceRoles(input) {
    return mergeDevicePairingRoles(input.roles, input.role) ?? [];
}
/** Clone a paired device's role-token map before mutation. */
export function cloneDevicePairingTokens(device) {
    return device.tokens ? { ...device.tokens } : {};
}
/** Refresh one compatible pending request or replace a superseded request set atomically. */
export function reconcilePendingPairingRequests(params) {
    if (params.existing.length === 1 &&
        params.canRefreshSingle(expectDefined(params.existing[0], "existing entry at 0"), params.incoming)) {
        const refreshed = params.refreshSingle(expectDefined(params.existing[0], "existing entry at 0"), params.incoming);
        params.pendingById[refreshed.requestId] = refreshed;
        params.persist();
        return { status: "pending", request: refreshed, created: false };
    }
    for (const existing of params.existing) {
        delete params.pendingById[existing.requestId];
    }
    const request = params.buildReplacement({
        existing: params.existing,
        incoming: params.incoming,
    });
    params.pendingById[request.requestId] = request;
    params.persist();
    return { status: "pending", request, created: true };
}
