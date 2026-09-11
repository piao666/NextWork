import { hashJson } from "./installed-plugin-index-hash.js";
import { resolveInstalledPluginIndexPolicyHash } from "./installed-plugin-index-policy.js";
import { resolveInstalledManifestRegistryIndexFingerprint } from "./manifest-registry-installed.js";
import { resolvePluginCacheInputs } from "./roots.js";
function resolveConfiguredPluginLoadPaths(config) {
    const paths = config?.plugins?.load?.paths;
    return Array.isArray(paths) ? paths : undefined;
}
/** Resolves plugin discovery roots and load paths for cache/fingerprint callers. */
export function resolvePluginDiscoveryContext(params = {}) {
    return resolvePluginCacheInputs({
        env: params.env ?? process.env,
        workspaceDir: params.workspaceDir,
        loadPaths: [...(params.loadPaths ?? resolveConfiguredPluginLoadPaths(params.config) ?? [])],
    });
}
/** Hashes an already resolved plugin discovery context. */
export function fingerprintPluginDiscoveryContext(context) {
    return hashJson(context);
}
/** Resolves all inputs that determine plugin control-plane activation state. */
function resolvePluginControlPlaneContext(params = {}) {
    const inventoryFingerprint = params.inventoryFingerprint ??
        (params.index ? resolveInstalledManifestRegistryIndexFingerprint(params.index) : undefined);
    return {
        discovery: resolvePluginDiscoveryContext(params),
        policyFingerprint: params.policyHash ?? resolveInstalledPluginIndexPolicyHash(params.config),
        ...(inventoryFingerprint ? { inventoryFingerprint } : {}),
        ...(params.activationFingerprint
            ? { activationFingerprint: params.activationFingerprint }
            : {}),
    };
}
/** Resolves a stable fingerprint for plugin control-plane activation state. */
export function resolvePluginControlPlaneFingerprint(params = {}) {
    return fingerprintPluginControlPlaneContext(resolvePluginControlPlaneContext(params));
}
function fingerprintPluginControlPlaneContext(context) {
    return hashJson(context);
}
