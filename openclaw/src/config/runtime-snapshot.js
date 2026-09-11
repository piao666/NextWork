// Produces redacted runtime config snapshots for diagnostics and UI surfaces.
import { sha256Base64Url } from "../infra/crypto-digest.js";
import { clearExecutablePathCache } from "../infra/executable-path.js";
import { resetPublishedConfigRuntimeEnv, } from "./config-env-vars.js";
import { copyConfigResolutionFacts, getConfigResolutionFacts } from "./resolution-facts.js";
export function resolveConfigWriteAfterWrite(afterWrite) {
    return afterWrite ?? { mode: "auto" };
}
export function resolveConfigWriteFollowUp(afterWrite) {
    const resolved = resolveConfigWriteAfterWrite(afterWrite);
    if (resolved.mode === "restart") {
        return {
            mode: "restart",
            reason: resolved.reason,
            requiresRestart: true,
        };
    }
    if (resolved.mode === "none") {
        return {
            mode: "none",
            reason: resolved.reason,
            requiresRestart: false,
        };
    }
    return {
        mode: "auto",
        requiresRestart: false,
    };
}
let runtimeConfigSnapshot = null;
let runtimeConfigSourceSnapshot = null;
let runtimeConfigSnapshotMetadata = null;
let runtimeConfigAppliedHash = null;
let runtimeConfigSnapshotRevision = 0;
let runtimeConfigSnapshotRefreshHandler = null;
const managedRuntimeConfigWriteOwners = new Map();
const runtimeConfigWriteListeners = new Set();
const runtimeConfigSnapshotPreparers = new Set();
function stableConfigStringify(value) {
    if (value === null || typeof value !== "object") {
        return JSON.stringify(value) ?? "null";
    }
    if (Array.isArray(value)) {
        return `[${value.map((entry) => stableConfigStringify(entry)).join(",")}]`;
    }
    const record = value;
    const keys = Object.keys(record).toSorted();
    return `{${keys
        .map((key) => `${JSON.stringify(key)}:${stableConfigStringify(record[key])}`)
        .join(",")}}`;
}
function configSnapshotsMatch(left, right) {
    if (left === right) {
        return true;
    }
    // Authored SecretRefs live outside the JSON bytes. Projection must not replace their provenance.
    if (getConfigResolutionFacts(left) !== getConfigResolutionFacts(right)) {
        return false;
    }
    try {
        return stableConfigStringify(left) === stableConfigStringify(right);
    }
    catch {
        return false;
    }
}
export function hashRuntimeConfigValue(value) {
    return sha256Base64Url(stableConfigStringify(value));
}
function createRuntimeConfigSnapshotMetadata(config, sourceConfig) {
    runtimeConfigSnapshotRevision += 1;
    return {
        revision: runtimeConfigSnapshotRevision,
        fingerprint: hashRuntimeConfigValue(config),
        sourceFingerprint: sourceConfig ? hashRuntimeConfigValue(sourceConfig) : null,
        updatedAtMs: Date.now(),
    };
}
export function setRuntimeConfigSnapshot(config, sourceConfig) {
    const factSource = getConfigResolutionFacts(config) !== null ? config : (sourceConfig ?? config);
    copyConfigResolutionFacts(factSource, config);
    for (const prepare of runtimeConfigSnapshotPreparers) {
        prepare(config);
    }
    clearExecutablePathCache();
    runtimeConfigSnapshot = config;
    runtimeConfigSourceSnapshot = sourceConfig ?? null;
    runtimeConfigSnapshotMetadata = createRuntimeConfigSnapshotMetadata(config, sourceConfig);
}
export function registerRuntimeConfigSnapshotPreparer(prepare) {
    runtimeConfigSnapshotPreparers.add(prepare);
    if (runtimeConfigSnapshot) {
        prepare(runtimeConfigSnapshot);
    }
    return () => runtimeConfigSnapshotPreparers.delete(prepare);
}
export function setAppliedRuntimeConfigSnapshot(config, sourceConfig) {
    setRuntimeConfigSnapshot(config, sourceConfig);
    runtimeConfigAppliedHash = hashRuntimeConfigValue(sourceConfig);
}
/** Publish a newer canonical source without changing the active runtime object. */
export function setRuntimeConfigSourceSnapshotIfCurrent(params) {
    if (!runtimeConfigSnapshot ||
        !runtimeConfigSnapshotMetadata ||
        runtimeConfigSnapshotMetadata.revision !== params.expectedRevision) {
        return false;
    }
    copyConfigResolutionFacts(params.sourceConfig, runtimeConfigSnapshot);
    setRuntimeConfigSnapshot(runtimeConfigSnapshot, params.sourceConfig);
    return true;
}
export function resetConfigRuntimeState() {
    clearExecutablePathCache();
    runtimeConfigSnapshot = null;
    runtimeConfigSourceSnapshot = null;
    runtimeConfigSnapshotMetadata = null;
    runtimeConfigAppliedHash = null;
    runtimeConfigSnapshotRevision = 0;
    resetPublishedConfigRuntimeEnv();
}
export function clearRuntimeConfigSnapshot() {
    resetConfigRuntimeState();
}
export function getRuntimeConfigSnapshot() {
    return runtimeConfigSnapshot;
}
export function getRuntimeConfigSourceSnapshot() {
    return runtimeConfigSourceSnapshot;
}
export function getRuntimeConfigSnapshotMetadata() {
    return runtimeConfigSnapshotMetadata;
}
/** Resolved source-config revision accepted by the active Gateway runtime. */
export function getRuntimeConfigAppliedHash() {
    return runtimeConfigAppliedHash;
}
export function setRuntimeConfigAppliedHash(hash) {
    runtimeConfigAppliedHash = hash;
}
export function resolveRuntimeConfigCacheKey(config) {
    const metadata = runtimeConfigSnapshotMetadata;
    if (metadata && config === runtimeConfigSnapshot) {
        return `runtime:${metadata.revision}:${metadata.fingerprint}`;
    }
    return `config:${hashRuntimeConfigValue(config)}`;
}
export function createRuntimeConfigWriteNotification(params) {
    const metadata = params.runtimeConfig === runtimeConfigSnapshot && runtimeConfigSnapshotMetadata
        ? runtimeConfigSnapshotMetadata
        : {
            revision: runtimeConfigSnapshotRevision,
            fingerprint: hashRuntimeConfigValue(params.runtimeConfig),
            sourceFingerprint: hashRuntimeConfigValue(params.sourceConfig),
            updatedAtMs: Date.now(),
        };
    return {
        configPath: params.configPath,
        sourceConfig: params.sourceConfig,
        runtimeConfig: params.runtimeConfig,
        persistedHash: params.persistedHash,
        revision: metadata.revision,
        fingerprint: metadata.fingerprint,
        sourceFingerprint: metadata.sourceFingerprint,
        writtenAtMs: params.writtenAtMs ?? Date.now(),
        afterWrite: params.afterWrite,
        ...(params.runtimeRefresh ? { runtimeRefresh: params.runtimeRefresh } : {}),
        ...(params.preparedCandidate ? { preparedCandidate: params.preparedCandidate } : {}),
        ...(params.preparedCandidatesByOwner
            ? { preparedCandidatesByOwner: params.preparedCandidatesByOwner }
            : {}),
    };
}
export function selectApplicableRuntimeConfig(params) {
    const runtimeConfig = params.runtimeConfig ?? null;
    if (!runtimeConfig) {
        return params.inputConfig;
    }
    const inputConfig = params.inputConfig;
    if (!inputConfig) {
        return runtimeConfig;
    }
    if (inputConfig === runtimeConfig) {
        return inputConfig;
    }
    const runtimeSourceConfig = params.runtimeSourceConfig ?? null;
    if (!runtimeSourceConfig) {
        return runtimeConfig;
    }
    if (configSnapshotsMatch(inputConfig, runtimeSourceConfig)) {
        return runtimeConfig;
    }
    return inputConfig;
}
export function setRuntimeConfigSnapshotRefreshHandler(refreshHandler) {
    runtimeConfigSnapshotRefreshHandler = refreshHandler;
}
export function getRuntimeConfigSnapshotRefreshHandler() {
    return runtimeConfigSnapshotRefreshHandler;
}
export function registerRuntimeConfigWriteListener(listener) {
    runtimeConfigWriteListeners.add(listener);
    return () => {
        runtimeConfigWriteListeners.delete(listener);
    };
}
export function registerManagedRuntimeConfigWriteOwner(configPath, preflight) {
    const owner = preflight
        ? { id: Symbol("managed-runtime-config-write-owner"), preflight }
        : { id: Symbol("managed-runtime-config-write-owner") };
    const owners = managedRuntimeConfigWriteOwners.get(configPath) ?? new Set();
    owners.add(owner);
    managedRuntimeConfigWriteOwners.set(configPath, owners);
    let released = false;
    const unregister = () => {
        if (released) {
            return;
        }
        released = true;
        const currentOwners = managedRuntimeConfigWriteOwners.get(configPath);
        currentOwners?.delete(owner);
        if (!currentOwners || currentOwners.size === 0) {
            managedRuntimeConfigWriteOwners.delete(configPath);
        }
    };
    return Object.assign(unregister, { ownerId: owner.id });
}
export async function preflightManagedRuntimeConfigWrite(configPath, sourceConfig, refreshOptions) {
    const owners = managedRuntimeConfigWriteOwners.get(configPath);
    if (!owners) {
        return new Map();
    }
    const preparedCandidates = new Map();
    for (const owner of owners) {
        if (owner.preflight) {
            preparedCandidates.set(owner.id, await owner.preflight(sourceConfig, refreshOptions));
        }
    }
    return preparedCandidates;
}
export function hasManagedRuntimeConfigWriteOwner(configPath) {
    return managedRuntimeConfigWriteOwners.has(configPath);
}
export function notifyRuntimeConfigWriteListeners(event) {
    for (const listener of runtimeConfigWriteListeners) {
        try {
            listener(event);
        }
        catch {
            // Best-effort observer path only; successful writes must still complete.
        }
    }
}
export function loadPinnedRuntimeConfig(loadFresh) {
    if (runtimeConfigSnapshot) {
        return runtimeConfigSnapshot;
    }
    const config = loadFresh();
    setRuntimeConfigSnapshot(config);
    return getRuntimeConfigSnapshot() ?? config;
}
export async function preflightRuntimeSnapshotWrite(params) {
    const refreshHandler = getRuntimeConfigSnapshotRefreshHandler();
    if (!refreshHandler?.preflight) {
        return undefined;
    }
    try {
        return await refreshHandler.preflight({
            sourceConfig: params.nextSourceConfig,
            ...params.refreshOptions,
        });
    }
    catch (error) {
        throw params.createRefreshError(params.formatRefreshError(error), error);
    }
}
export async function finalizeRuntimeSnapshotWrite(params) {
    if (params.deferRuntimeActivation) {
        params.notifyCommittedWrite();
        return;
    }
    const refreshHandler = getRuntimeConfigSnapshotRefreshHandler();
    if (refreshHandler) {
        try {
            const refreshed = await refreshHandler.refresh({
                sourceConfig: params.nextSourceConfig,
                ...params.refreshOptions,
                preflightResult: params.preflightResult,
            });
            if (refreshed) {
                params.notifyCommittedWrite();
                return;
            }
        }
        catch (error) {
            try {
                refreshHandler.clearOnRefreshFailure?.();
            }
            catch {
                // Keep the original refresh failure as the surfaced error.
            }
            throw params.createRefreshError(params.formatRefreshError(error), error);
        }
    }
    if (params.hadBothSnapshots) {
        const fresh = params.loadFreshConfig();
        setRuntimeConfigSnapshot(fresh, params.nextSourceConfig);
        params.notifyCommittedWrite();
        return;
    }
    if (params.hadRuntimeSnapshot) {
        const fresh = params.loadFreshConfig();
        setRuntimeConfigSnapshot(fresh);
        params.notifyCommittedWrite();
        return;
    }
    setRuntimeConfigSnapshot(params.loadFreshConfig());
    params.notifyCommittedWrite();
}
