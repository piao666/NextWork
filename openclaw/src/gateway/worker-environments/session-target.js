import { resolveSessionIdMatchSelection } from "../../sessions/session-id-resolution.js";
import { loadCombinedSessionStoreForGatewayCore, resolveCanonicalSessionEntryFromStoreKeys, resolveGatewaySessionStoreTargetWithStore, } from "../session-utils.js";
export function resolveWorkerSessionTarget(cfg, sessionId) {
    const { store } = loadCombinedSessionStoreForGatewayCore(cfg);
    const matches = Object.entries(store).filter(([, entry]) => entry.sessionId === sessionId);
    const selection = resolveSessionIdMatchSelection(matches, sessionId);
    if (selection.kind !== "selected") {
        return undefined;
    }
    const target = resolveGatewaySessionStoreTargetWithStore({
        cfg,
        key: selection.sessionKey,
        clone: false,
    });
    const entry = resolveCanonicalSessionEntryFromStoreKeys(target.store, target.storeKeys);
    if (!entry || entry.sessionId !== sessionId) {
        return undefined;
    }
    return {
        agentId: target.agentId,
        sessionEntry: entry,
        sessionId,
        sessionKey: target.canonicalKey,
        sessionStore: target.store,
        storePath: target.storePath,
    };
}
