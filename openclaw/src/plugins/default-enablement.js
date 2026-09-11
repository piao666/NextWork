/** True when a plugin should be enabled by default for a platform. */
export function isPluginEnabledByDefaultForPlatform(plugin, platform = process.platform) {
    if (plugin.enabledByDefault === true) {
        return true;
    }
    return plugin.enabledByDefaultOnPlatforms?.includes(platform) === true;
}
