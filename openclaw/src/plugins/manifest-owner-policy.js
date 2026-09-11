import { resolveEffectivePluginActivationState } from "./config-state.js";
import { isPluginEnabledByDefaultForPlatform } from "./default-enablement.js";
import { normalizePluginPolicyId } from "./plugin-policy-id.js";
/** True when a manifest owner comes from a bundled plugin. */
export function isBundledManifestOwner(plugin) {
    return plugin.origin === "bundled";
}
/** True when config explicitly trusts a plugin as a manifest owner. */
export function hasExplicitManifestOwnerTrust(params) {
    const policyId = normalizePluginPolicyId(params.plugin.id);
    return (params.normalizedConfig.allow.includes(policyId) ||
        params.normalizedConfig.entries[policyId]?.enabled === true);
}
/** True when a plugin passes global enablement, allowlist, denylist, and disabled checks. */
export function passesManifestOwnerBasePolicy(params) {
    return resolveManifestOwnerBasePolicyBlock(params) === null;
}
/** Resolves the base policy block reason for a manifest owner plugin. */
export function resolveManifestOwnerBasePolicyBlock(params) {
    if (!params.normalizedConfig.enabled) {
        return "plugins-disabled";
    }
    const policyId = normalizePluginPolicyId(params.plugin.id);
    if (params.normalizedConfig.deny.includes(policyId)) {
        return "blocked-by-denylist";
    }
    if (params.normalizedConfig.entries[policyId]?.enabled === false &&
        params.allowExplicitlyDisabled !== true) {
        return "plugin-disabled";
    }
    if (params.allowRestrictiveAllowlistBypass !== true &&
        params.normalizedConfig.allow.length > 0 &&
        !params.normalizedConfig.allow.includes(policyId)) {
        return "not-in-allowlist";
    }
    return null;
}
/** Resolves whether a manifest owner plugin is effectively activated. */
export function isActivatedManifestOwner(params) {
    return resolveEffectivePluginActivationState({
        id: params.plugin.id,
        origin: params.plugin.origin,
        config: params.normalizedConfig,
        rootConfig: params.rootConfig,
        enabledByDefault: isPluginEnabledByDefaultForPlatform(params.plugin),
    }).activated;
}
