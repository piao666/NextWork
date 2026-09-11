import { registerPluginMetadataProcessMemoLifecycleClear } from "../plugins/plugin-metadata-lifecycle.js";
import { detectPluginAutoEnableCandidates } from "./plugin-auto-enable.detect.js";
import { materializePluginAutoEnableCandidatesInternal, resolvePluginAutoEnableManifestRegistry, } from "./plugin-auto-enable.shared.js";
import { hashRuntimeConfigValue } from "./runtime-snapshot.js";
let sameTurnApplyCache;
let sameTurnApplyCacheClearScheduled = false;
let stableFingerprintMemo = new WeakMap();
let configFingerprintMemo = new WeakMap();
// Gateway metadata/config use replacement snapshots, and process.env selection is generation-fixed.
// The plugin metadata lifecycle clear is the freshness boundary for these identity memos.
registerPluginMetadataProcessMemoLifecycleClear(() => {
    stableFingerprintMemo = new WeakMap();
    configFingerprintMemo = new WeakMap();
    sameTurnApplyCache = undefined;
});
function scheduleSameTurnApplyCacheClear() {
    if (sameTurnApplyCacheClearScheduled) {
        return;
    }
    sameTurnApplyCacheClearScheduled = true;
    // process.env and discovery inputs can mutate; only dedupe one RPC fanout turn.
    const handle = setImmediate(() => {
        sameTurnApplyCache = undefined;
        sameTurnApplyCacheClearScheduled = false;
    });
    handle.unref?.();
}
function getOrCreateWeakMap(parent, key, create) {
    const existing = parent.get(key);
    if (existing) {
        return existing;
    }
    const next = create();
    parent.set(key, next);
    return next;
}
function stableFingerprintValue(value) {
    if (value === null || typeof value !== "object") {
        return JSON.stringify(value) ?? "null";
    }
    const cached = stableFingerprintMemo.get(value);
    if (cached !== undefined) {
        return cached;
    }
    const fingerprint = Array.isArray(value)
        ? `[${value.map((entry) => stableFingerprintValue(entry)).join(",")}]`
        : (() => {
            const record = value;
            return `{${Object.keys(record)
                .toSorted((left, right) => left.localeCompare(right))
                .map((key) => `${JSON.stringify(key)}:${stableFingerprintValue(record[key])}`)
                .join(",")}}`;
        })();
    stableFingerprintMemo.set(value, fingerprint);
    return fingerprint;
}
/** Fingerprints config snapshots used by plugin auto-enable detection. */
function fingerprintPluginAutoEnableConfig(config) {
    const cached = configFingerprintMemo.get(config);
    if (cached !== undefined) {
        return cached;
    }
    const fingerprint = hashRuntimeConfigValue(config);
    configFingerprintMemo.set(config, fingerprint);
    return fingerprint;
}
/** Fingerprints environment snapshots used by plugin auto-enable detection. */
function fingerprintPluginAutoEnableEnv(env) {
    return stableFingerprintValue(env);
}
function createPluginAutoEnableCacheEntry(params) {
    return {
        configFingerprint: fingerprintPluginAutoEnableConfig(params.config),
        discoveryFingerprint: stableFingerprintValue(params.discovery.candidates),
        envFingerprint: fingerprintPluginAutoEnableEnv(params.env),
        registryFingerprint: stableFingerprintValue(params.manifestRegistry.plugins),
        ambientEnvTriggers: params.ambientEnvTriggers,
        result: params.result,
    };
}
function isPluginAutoEnableCacheEntryFresh(params) {
    return (params.entry.configFingerprint === fingerprintPluginAutoEnableConfig(params.config) &&
        params.entry.discoveryFingerprint === stableFingerprintValue(params.discovery.candidates) &&
        params.entry.envFingerprint === fingerprintPluginAutoEnableEnv(params.env) &&
        params.entry.registryFingerprint === stableFingerprintValue(params.manifestRegistry.plugins) &&
        params.entry.ambientEnvTriggers === params.ambientEnvTriggers);
}
/** Applies already detected plugin auto-enable candidates to config. */
export function materializePluginAutoEnableCandidates(params) {
    const env = params.env ?? process.env;
    const config = params.config ?? {};
    const entries = config.plugins?.entries;
    const hasRestrictiveAllowlistWithEntries = Array.isArray(config.plugins?.allow) &&
        config.plugins.allow.length > 0 &&
        entries !== undefined &&
        typeof entries === "object";
    if (params.candidates.length === 0 && !hasRestrictiveAllowlistWithEntries) {
        return { config, changes: [], autoEnabledReasons: {} };
    }
    const manifestRegistry = resolvePluginAutoEnableManifestRegistry({
        config,
        env,
        manifestRegistry: params.manifestRegistry,
    });
    return materializePluginAutoEnableCandidatesInternal({
        config,
        candidates: params.candidates,
        env,
        manifestRegistry,
    });
}
export function applyPluginAutoEnable(params) {
    const config = params.config;
    if (config && typeof config === "object" && params.manifestRegistry && params.discovery) {
        const env = params.env ?? process.env;
        const ambientEnvTriggers = params.ambientEnvTriggers ?? "allow";
        const envCache = getOrCreateWeakMap((sameTurnApplyCache ??= new WeakMap()), config, () => new WeakMap());
        const registryCache = getOrCreateWeakMap(envCache, env, () => new WeakMap());
        const discoveryCache = getOrCreateWeakMap(registryCache, params.manifestRegistry, () => new WeakMap());
        const cached = discoveryCache.get(params.discovery);
        if (cached &&
            isPluginAutoEnableCacheEntryFresh({
                entry: cached,
                config,
                discovery: params.discovery,
                env,
                manifestRegistry: params.manifestRegistry,
                ambientEnvTriggers,
            })) {
            return cached.result;
        }
        const candidates = detectPluginAutoEnableCandidates(params);
        const result = materializePluginAutoEnableCandidates({
            config,
            candidates,
            env: params.env,
            manifestRegistry: params.manifestRegistry,
        });
        discoveryCache.set(params.discovery, createPluginAutoEnableCacheEntry({
            config,
            discovery: params.discovery,
            env,
            manifestRegistry: params.manifestRegistry,
            result,
            ambientEnvTriggers,
        }));
        scheduleSameTurnApplyCacheClear();
        return result;
    }
    const candidates = detectPluginAutoEnableCandidates(params);
    return materializePluginAutoEnableCandidates({
        config: params.config,
        candidates,
        env: params.env,
        manifestRegistry: params.manifestRegistry,
    });
}
