import { resolveConfiguredPluginAutoEnableCandidates, resolvePluginAutoEnableReadiness, resolvePluginAutoEnableManifestRegistry, } from "./plugin-auto-enable.shared.js";
/** Detects installed plugins that should become enabled from existing config usage. */
export function detectPluginAutoEnableCandidates(params) {
    const env = params.env ?? process.env;
    const config = params.config ?? {};
    const readiness = resolvePluginAutoEnableReadiness(config, env, params.discovery, params.ambientEnvTriggers);
    if (!readiness.mayNeedAutoEnable) {
        return [];
    }
    const registry = resolvePluginAutoEnableManifestRegistry({
        config,
        env,
        manifestRegistry: params.manifestRegistry,
    });
    return resolveConfiguredPluginAutoEnableCandidates({
        config,
        env,
        registry,
        configuredChannelIds: readiness.configuredChannelIds,
    });
}
