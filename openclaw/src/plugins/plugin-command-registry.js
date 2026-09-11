import { getPluginRegistryState } from "./runtime-state.js";
import { getPluginRuntimeGatewayRequestScope } from "./runtime/gateway-request-scope.js";
export function resolveSelectedPluginCommandRegistry() {
    const state = getPluginRegistryState();
    return (state?.registrationContext?.registry ??
        getPluginRuntimeGatewayRequestScope()?.pluginRegistry ??
        state?.activeRegistry ??
        null);
}
export function listRegisteredPluginCommands(registry) {
    return registry.commands.map((entry) => ({
        ...entry.command,
        pluginId: entry.pluginId,
        pluginName: entry.pluginName,
        pluginRoot: entry.rootDir,
        trustedOwnerStatusExposure: entry.trustedOwnerStatusExposure,
    }));
}
