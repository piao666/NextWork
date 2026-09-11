import { getActivePluginRegistry } from "../../plugins/runtime.js";
import { getPluginRuntimeGatewayRequestScope } from "../../plugins/runtime/gateway-request-scope.js";
/**
 * Creates a lazy loader that resolves one value from the authoritative channel registry.
 */
export function createChannelRegistryLoader(resolveValue) {
    return async (id) => {
        const resolveFromRegistry = (registry) => {
            const pluginEntry = registry?.channels.find((entry) => entry.plugin.id === id);
            return pluginEntry ? resolveValue(pluginEntry) : undefined;
        };
        return resolveFromRegistry(getPluginRuntimeGatewayRequestScope()?.pluginRegistry ?? getActivePluginRegistry());
    };
}
