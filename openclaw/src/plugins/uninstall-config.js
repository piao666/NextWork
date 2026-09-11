import { isUninstallPathInsideOrEqualInternal, removePluginInstallOwnerFromConfig, removePluginRuntimePolicyFromConfig, resolveComparableUninstallPathInternal, resolveUninstallChannelConfigKeysInternal, } from "./uninstall-package-config.js";
/** Resolve a path through existing ancestors while preserving missing targets. */
export function resolveComparableUninstallPath(value) {
    return resolveComparableUninstallPathInternal(value);
}
/** Check whether a managed uninstall target stays inside its owning root. */
export function isUninstallPathInsideOrEqual(parent, child) {
    return isUninstallPathInsideOrEqualInternal(parent, child);
}
/** Resolve channel config keys owned by a plugin during uninstall. */
export function resolveUninstallChannelConfigKeys(pluginId, opts) {
    return resolveUninstallChannelConfigKeysInternal(pluginId, opts);
}
function mergeUninstallActions(left, right) {
    return Object.fromEntries(Object.keys(left).map((key) => [
        key,
        left[key] ||
            right[key],
    ]));
}
/** Remove plugin references from config without loading uninstall process/runtime dependencies. */
export function removePluginFromConfig(cfg, pluginId, opts) {
    const hasInstallRecord = Object.hasOwn(cfg.plugins?.installs ?? {}, pluginId);
    const policy = removePluginRuntimePolicyFromConfig(cfg, pluginId, {
        ...(hasInstallRecord ? opts : { channelIds: [] }),
    });
    const owner = removePluginInstallOwnerFromConfig(policy.config, pluginId);
    return { config: owner.config, actions: mergeUninstallActions(policy.actions, owner.actions) };
}
