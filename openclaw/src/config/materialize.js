import { applyCompactionDefaults, applyContextPruningDefaults, applyAgentDefaults, applyCronDefaults, applyLoggingDefaults, applyMessageDefaults, applyModelDefaults, applySessionDefaults, applyTalkConfigNormalization, } from "./defaults.js";
import { inheritLegacyDefaultAgentId } from "./legacy.default-agent-owner.js";
import { normalizeExecSafeBinProfilesInConfig } from "./normalize-exec-safe-bin.js";
import { normalizeConfigPaths } from "./normalize-paths.js";
// Snapshot and load must materialize identically: prepared-runtime exact-config
// resolution compares the startup-published (snapshot) config against the reply-path
// (load) config, and any divergence permanently fails that resolve for affected configs.
export function asResolvedSourceConfig(config) {
    return config;
}
export function asRuntimeConfig(config) {
    return config;
}
export function materializeRuntimeConfig(config, options = {}) {
    let next = applyMessageDefaults(config);
    next = applyLoggingDefaults(next);
    next = applySessionDefaults(next);
    next = applyAgentDefaults(next);
    next = applyCronDefaults(next);
    next = applyContextPruningDefaults(next, options);
    next = applyCompactionDefaults(next);
    next = applyModelDefaults(next, {
        manifestRegistry: options.manifestRegistry,
        loadManifestRegistry: options.loadManifestRegistry,
    });
    next = applyTalkConfigNormalization(next);
    normalizeConfigPaths(next);
    normalizeExecSafeBinProfilesInConfig(next);
    return asRuntimeConfig(inheritLegacyDefaultAgentId(config, next));
}
