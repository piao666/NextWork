// Gateway session child-discovery helpers.
// Finds direct parent/child relationships across canonical and legacy fields.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { loadCombinedSessionStoreForGatewayCore } from "../config/sessions/combined-store-gateway.js";
/** Returns true when a session store row is a direct child of the parent key. */
function isDirectChildSessionEntry(params) {
    const parentKey = normalizeOptionalString(params.parentKey);
    if (!parentKey || params.sessionKey === parentKey || !params.entry) {
        return false;
    }
    return (normalizeOptionalString(params.entry.spawnedBy) === parentKey ||
        normalizeOptionalString(params.entry.parentSessionKey) === parentKey);
}
/** Finds direct child sessions for a parent session across the combined gateway store. */
export function findDirectChildSessionsForParent(params) {
    const { store } = loadCombinedSessionStoreForGatewayCore(params.cfg);
    return Object.entries(store)
        .filter(([sessionKey, entry]) => isDirectChildSessionEntry({
        sessionKey,
        entry,
        parentKey: params.parentKey,
    }))
        .map(([sessionKey, entry]) => ({ sessionKey, entry }));
}
