import { resolveSessionAuthProfileOverrideSource } from "./auth-profile-override-provenance.js";
import { hasSessionActiveAutoModelFallback } from "./model-override-provenance.js";
export class SessionLabelOwnerIndex {
    store;
    #owners = new Map();
    constructor(store) {
        this.store = store;
        for (const [sessionKey, entry] of Object.entries(this.store)) {
            this.#update(sessionKey, entry.label, true);
        }
    }
    isLabelInUse(label, excludedKeys) {
        for (const sessionKey of this.#owners.get(label) ?? []) {
            if (!excludedKeys.includes(sessionKey)) {
                return true;
            }
        }
        return false;
    }
    replaceEntry(candidateKeys, primaryKey, entry) {
        for (const sessionKey of new Set([...candidateKeys, primaryKey])) {
            this.#update(sessionKey, this.store[sessionKey]?.label, false);
            delete this.store[sessionKey];
        }
        const cloned = structuredClone(entry);
        this.store[primaryKey] = cloned;
        this.#update(primaryKey, cloned.label, true);
        return cloned;
    }
    #update(sessionKey, label, add) {
        if (label === undefined) {
            return;
        }
        const owners = this.#owners.get(label) ?? new Set();
        if (add) {
            owners.add(sessionKey);
            this.#owners.set(label, owners);
            return;
        }
        owners.delete(sessionKey);
    }
}
/** Carries only user/runtime selection into a new dashboard fork. */
export function inheritSessionSelection(parentEntry) {
    if (!parentEntry) {
        return {};
    }
    const authProfileOverrideSource = resolveSessionAuthProfileOverrideSource(parentEntry);
    const inheritModelSelection = !hasSessionActiveAutoModelFallback(parentEntry);
    const inheritAuthProfile = inheritModelSelection || authProfileOverrideSource === "user";
    return {
        ...(inheritModelSelection && parentEntry.providerOverride
            ? { providerOverride: parentEntry.providerOverride }
            : {}),
        ...(inheritModelSelection && parentEntry.modelOverride
            ? { modelOverride: parentEntry.modelOverride }
            : {}),
        ...(inheritModelSelection && parentEntry.modelOverrideSource
            ? { modelOverrideSource: parentEntry.modelOverrideSource }
            : {}),
        ...(inheritModelSelection && parentEntry.modelOverrideRouteResolution
            ? { modelOverrideRouteResolution: parentEntry.modelOverrideRouteResolution }
            : {}),
        ...(inheritModelSelection && parentEntry.agentRuntimeOverride
            ? { agentRuntimeOverride: parentEntry.agentRuntimeOverride }
            : {}),
        ...(parentEntry.contextWindow ? { contextWindow: parentEntry.contextWindow } : {}),
        ...(parentEntry.thinkingLevel ? { thinkingLevel: parentEntry.thinkingLevel } : {}),
        ...(parentEntry.fastMode !== undefined ? { fastMode: parentEntry.fastMode } : {}),
        ...(parentEntry.toolOverrides ? { toolOverrides: parentEntry.toolOverrides } : {}),
        ...(parentEntry.verboseLevel ? { verboseLevel: parentEntry.verboseLevel } : {}),
        ...(parentEntry.traceLevel ? { traceLevel: parentEntry.traceLevel } : {}),
        ...(parentEntry.reasoningLevel ? { reasoningLevel: parentEntry.reasoningLevel } : {}),
        ...(parentEntry.elevatedLevel ? { elevatedLevel: parentEntry.elevatedLevel } : {}),
        ...(inheritAuthProfile && authProfileOverrideSource && parentEntry.authProfileOverride
            ? { authProfileOverride: parentEntry.authProfileOverride }
            : {}),
        ...(inheritAuthProfile && authProfileOverrideSource ? { authProfileOverrideSource } : {}),
    };
}
function cloneOptionalSessionEntry(entry) {
    return entry ? structuredClone(entry) : undefined;
}
export function resolveProjectionExistingEntry(snapshot, target) {
    const candidateKeys = target.candidateKeys ?? [target.primaryKey];
    let freshest;
    for (const candidateKey of candidateKeys) {
        const entry = snapshot.store[candidateKey];
        if (entry && (!freshest || (entry.updatedAt ?? 0) > (freshest.updatedAt ?? 0))) {
            freshest = entry;
        }
    }
    return cloneOptionalSessionEntry(freshest);
}
