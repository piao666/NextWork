/**
 * Returns the configured binding provider exposed by a channel plugin, when present.
 */
export function resolveChannelConfiguredBindingProvider(plugin) {
    return plugin?.bindings;
}
