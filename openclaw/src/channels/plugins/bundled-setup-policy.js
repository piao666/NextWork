import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { normalizePluginsConfig } from "../../plugins/config-state.js";
import { passesManifestOwnerBasePolicy } from "../../plugins/manifest-owner-policy.js";
export function shouldIncludeChannelSetupFeatureForConfig(params) {
    if (!params.config) {
        return true;
    }
    const pluginId = params.plugin.id;
    if (!passesManifestOwnerBasePolicy({
        plugin: { id: pluginId },
        normalizedConfig: normalizePluginsConfig(params.config.plugins),
        allowRestrictiveAllowlistBypass: true,
    })) {
        return false;
    }
    let hasExplicitChannelDisable = false;
    for (const channelId of params.plugin.channels ?? [pluginId]) {
        const normalizedChannelId = normalizeOptionalLowercaseString(channelId);
        if (!normalizedChannelId) {
            continue;
        }
        const channelConfig = params.config.channels?.[normalizedChannelId];
        if (!channelConfig || typeof channelConfig !== "object" || Array.isArray(channelConfig)) {
            continue;
        }
        if (channelConfig.enabled === false) {
            hasExplicitChannelDisable = true;
            continue;
        }
        return true;
    }
    return !hasExplicitChannelDisable;
}
