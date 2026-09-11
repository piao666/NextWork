function normalizePluginId(value) {
    return value?.trim() ?? "";
}
function normalizeOptionalSpec(value) {
    return value?.trim() ?? "";
}
export function getExternalizedBundledPluginPreferredSource(bridge) {
    if (bridge.preferredSource === "clawhub") {
        return "clawhub";
    }
    if (bridge.preferredSource === "npm") {
        return "npm";
    }
    return normalizeOptionalSpec(bridge.clawhubSpec) && !normalizeOptionalSpec(bridge.npmSpec)
        ? "clawhub"
        : "npm";
}
export function getExternalizedBundledPluginNpmSpec(bridge) {
    return normalizeOptionalSpec(bridge.npmSpec);
}
export function getExternalizedBundledPluginClawHubSpec(bridge) {
    return normalizeOptionalSpec(bridge.clawhubSpec);
}
export function getExternalizedBundledPluginTargetId(bridge) {
    return normalizePluginId(bridge.pluginId) || normalizePluginId(bridge.bundledPluginId);
}
export function getExternalizedBundledPluginLookupIds(bridge) {
    return Array.from(new Set([
        bridge.bundledPluginId,
        bridge.pluginId,
        ...(bridge.legacyPluginIds ?? []),
        ...(bridge.channelIds ?? []),
    ]
        .map(normalizePluginId)
        .filter(Boolean)));
}
export function getExternalizedBundledPluginLegacyPathSuffix(bridge) {
    const bundledDirName = bridge.bundledDirName ?? bridge.bundledPluginId;
    return ["extensions", bundledDirName].join("/");
}
