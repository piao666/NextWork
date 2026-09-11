// Holds current plugin metadata snapshots for process-scoped consumers.
import { setCurrentManifestModelIdNormalizationRecords, } from "@openclaw/model-catalog-core/provider-model-id-normalization";
import { getPluginCache, getProcessPluginCache } from "./plugin-cache.js";
/** Owns config identity reuse for the current immutable metadata snapshot. */
export const currentPluginMetadataConfigIdentityCache = {
    add(config) {
        getProcessPluginCache().metadata.current.configIdentities.add(config);
    },
    capture() {
        return getProcessPluginCache().metadata.current.configIdentities;
    },
    clear() {
        getProcessPluginCache().metadata.current.configIdentities = new WeakSet();
    },
    has(config) {
        return getProcessPluginCache().metadata.current.configIdentities.has(config);
    },
    restore(identities) {
        getProcessPluginCache().metadata.current.configIdentities = identities;
    },
};
/** Stores the process-current plugin metadata snapshot and compatible config fingerprints. */
export function setCurrentPluginMetadataSnapshotState(snapshot, configFingerprint, compatiblePolicyHashes, compatibleConfigFingerprints, manifestModelIdNormalizationRecords, owner = "operation") {
    const state = getProcessPluginCache().metadata.current;
    state.snapshot = snapshot;
    state.owner = owner;
    state.configFingerprint = snapshot ? configFingerprint : undefined;
    state.compatiblePolicyHashes = snapshot ? compatiblePolicyHashes : undefined;
    state.compatibleConfigFingerprints = snapshot ? compatibleConfigFingerprints : undefined;
    state.manifestModelIdNormalizationRecords = snapshot
        ? manifestModelIdNormalizationRecords
        : undefined;
    setCurrentManifestModelIdNormalizationRecords(state.manifestModelIdNormalizationRecords);
    state.revision = Symbol("plugin-metadata-snapshot");
    return state.revision;
}
/** Clears the process-current plugin metadata snapshot. */
function clearCurrentPluginMetadataSnapshotState() {
    const state = getProcessPluginCache().metadata.current;
    state.snapshot = undefined;
    state.owner = "operation";
    state.configFingerprint = undefined;
    state.compatiblePolicyHashes = undefined;
    state.compatibleConfigFingerprints = undefined;
    state.manifestModelIdNormalizationRecords = undefined;
    setCurrentManifestModelIdNormalizationRecords(undefined);
    state.revision = Symbol("plugin-metadata-snapshot");
    return state.revision;
}
/** Clears the snapshot, its identity cache, and process-wide model normalization. */
export function clearCurrentPluginMetadataSnapshot() {
    currentPluginMetadataConfigIdentityCache.clear();
    clearCurrentPluginMetadataSnapshotState();
}
/** Install-ledger writes cannot retire metadata owned by a running Gateway. */
export function isGatewayPluginMetadataSnapshotActive() {
    const state = getProcessPluginCache().metadata.current;
    return state.owner === "gateway" && state.snapshot !== undefined;
}
/** Reads the boot inventory without importing discovery into lightweight consumers. */
export function getGatewayPluginMetadataSnapshot() {
    const cache = getPluginCache();
    if (cache.kind === "process" && cache.metadata.current.owner === "gateway") {
        // SAFETY: Gateway publication stores the complete typed snapshot in its owning generation.
        return cache.metadata.current.snapshot;
    }
    return undefined;
}
/** Management compares a fresh candidate with boot state without making boot its read context. */
export function getProcessGatewayPluginMetadataSnapshot() {
    if (isGatewayPluginMetadataSnapshotActive()) {
        // SAFETY: Production Gateway publication accepts only a complete typed snapshot.
        return getProcessPluginCache().metadata.current.snapshot;
    }
    return undefined;
}
/** Returns the process-current plugin metadata snapshot state. */
export function getCurrentPluginMetadataSnapshotState() {
    const state = getProcessPluginCache().metadata.current;
    return {
        snapshot: state.snapshot,
        owner: state.owner,
        configFingerprint: state.configFingerprint,
        compatiblePolicyHashes: state.compatiblePolicyHashes,
        compatibleConfigFingerprints: state.compatibleConfigFingerprints,
        manifestModelIdNormalizationRecords: state.manifestModelIdNormalizationRecords,
        revision: state.revision,
    };
}
