// Maintenance preserve providers protect runtime-owned sessions from pruning/capping.
import { collectActiveSessionWorkAdmissions } from "../../sessions/session-lifecycle-admission.js";
import { normalizeStoreSessionKey } from "./store-entry.js";
const preserveKeysProviders = new Set();
/** Registers a provider for session maintenance preserve keys. */
export function registerSessionMaintenancePreserveKeysProvider(provider) {
    preserveKeysProviders.add(provider);
    return () => {
        preserveKeysProviders.delete(provider);
    };
}
function addSessionMaintenancePreserveKey(keys, value) {
    // Match how store keys are normalized in `normalizeStoreSessionKey`
    // (trim + lowercase) so providers can register session keys in any
    // case without missing matches during maintenance lookups.
    const normalized = normalizeStoreSessionKey(value ?? "");
    if (normalized) {
        keys.add(normalized);
    }
}
function addSessionMaintenancePreserveKeys(keys, values) {
    for (const value of values ?? []) {
        addSessionMaintenancePreserveKey(keys, value);
    }
}
/** Collects normalized session keys that maintenance/pruning must preserve. */
export function collectSessionMaintenancePreserveKeys(baseKeys) {
    const keys = new Set();
    addSessionMaintenancePreserveKeys(keys, baseKeys);
    for (const provider of preserveKeysProviders) {
        try {
            addSessionMaintenancePreserveKeys(keys, provider());
        }
        catch {
            // Maintenance must remain best-effort if a runtime provider is temporarily unavailable.
        }
    }
    return keys.size > 0 ? keys : undefined;
}
/** Resolves store keys owned by active work, including aliases sharing a backing session id. */
export function collectActiveSessionWorkAdmissionKeys(params) {
    const activeIdentities = collectActiveSessionWorkAdmissions().get(params.storePath) ?? new Set();
    if (activeIdentities.size === 0) {
        return undefined;
    }
    const normalizedIdentities = new Set(Array.from(activeIdentities, (identity) => normalizeStoreSessionKey(identity)));
    const keys = new Set();
    for (const [key, entry] of Object.entries(params.store)) {
        if (normalizedIdentities.has(normalizeStoreSessionKey(key)) ||
            activeIdentities.has(entry.sessionId)) {
            // Maintenance iterates the persisted keys verbatim, while admissions
            // normally use canonical identities. Preserve both representations.
            keys.add(key);
            keys.add(normalizeStoreSessionKey(key));
        }
    }
    return keys.size > 0 ? keys : undefined;
}
/** Collects every runtime and active-work key protected from automatic maintenance. */
export function collectSessionMaintenancePreserveKeysForStore(params) {
    const keys = collectSessionMaintenancePreserveKeys(params.baseKeys) ?? new Set();
    for (const key of collectActiveSessionWorkAdmissionKeys({
        storePath: params.storePath,
        store: params.store,
    }) ?? []) {
        keys.add(key);
    }
    return keys.size > 0 ? keys : undefined;
}
