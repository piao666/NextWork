// Reads provider thinking policy from a prepared or active runtime registry.
import { matchesProviderPluginRef } from "./provider-registry-shared.js";
import { PLUGIN_REGISTRY_STATE } from "./runtime-state-key.js";
function resolveActiveThinkingProvider(providerId, registry) {
    const state = globalThis[PLUGIN_REGISTRY_STATE];
    return (registry ?? state?.activeRegistry)?.providers?.find((entry) => matchesProviderPluginRef(entry.provider, providerId))?.provider;
}
export function resolveActiveProviderThinkingProfile(params, registry) {
    return resolveActiveThinkingProvider(params.provider, registry)?.resolveThinkingProfile?.(params.context);
}
