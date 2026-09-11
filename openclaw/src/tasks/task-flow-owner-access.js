// Checks whether a requester can read or mutate task-flow records.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { findLatestTaskFlowForOwnerKey, findTaskFlowForOwnerLookup, getTaskFlowById, listTaskFlowsForOwnerKey, } from "./task-flow-registry.js";
/** Reads a flow only when it belongs to the caller owner key. */
export function getTaskFlowByIdForOwner(params) {
    const flow = getTaskFlowById(params.flowId);
    return flow &&
        normalizeOptionalString(flow.ownerKey) === normalizeOptionalString(params.callerOwnerKey)
        ? flow
        : undefined;
}
export function listTaskFlowsForOwner(params) {
    const ownerKey = normalizeOptionalString(params.callerOwnerKey);
    return ownerKey ? listTaskFlowsForOwnerKey(ownerKey) : [];
}
export function findLatestTaskFlowForOwner(params) {
    const ownerKey = normalizeOptionalString(params.callerOwnerKey);
    return ownerKey ? findLatestTaskFlowForOwnerKey(ownerKey) : undefined;
}
export function resolveTaskFlowForLookupTokenForOwner(params) {
    const direct = getTaskFlowByIdForOwner({
        flowId: params.token,
        callerOwnerKey: params.callerOwnerKey,
    });
    if (direct) {
        return direct;
    }
    const normalizedToken = normalizeOptionalString(params.token);
    const normalizedCallerOwnerKey = normalizeOptionalString(params.callerOwnerKey);
    if (!normalizedToken || normalizedToken !== normalizedCallerOwnerKey) {
        return undefined;
    }
    return findTaskFlowForOwnerLookup(normalizedCallerOwnerKey);
}
