import { resolvePluginCapabilityProvider, resolvePluginCapabilityProviders, } from "../plugins/capability-provider-runtime.js";
import { buildCapabilityProviderMaps, normalizeCapabilityProviderId, } from "../plugins/provider-registry-shared.js";
/**
 * Normalizes realtime voice provider ids so direct ids and aliases compare through one registry key.
 */
export function normalizeRealtimeVoiceProviderId(providerId) {
    return normalizeCapabilityProviderId(providerId);
}
// Realtime voice providers are regular plugin capability providers; Talk keeps this small
// wrapper so gateway and SDK callers do not need to know the manifest capability key.
function resolveRealtimeVoiceProviderEntries(cfg) {
    return resolvePluginCapabilityProviders({
        key: "realtimeVoiceProviders",
        cfg,
    });
}
function buildProviderMaps(cfg) {
    return buildCapabilityProviderMaps(resolveRealtimeVoiceProviderEntries(cfg));
}
/**
 * Lists canonical realtime voice provider plugins in registry order.
 */
export function listRealtimeVoiceProviders(cfg) {
    return [...buildProviderMaps(cfg).canonical.values()];
}
/**
 * Resolves a realtime voice provider by canonical id or declared alias.
 */
export function getRealtimeVoiceProvider(providerId, cfg) {
    const normalized = normalizeRealtimeVoiceProviderId(providerId);
    if (!normalized) {
        return undefined;
    }
    return resolvePluginCapabilityProvider({
        key: "realtimeVoiceProviders",
        providerId: normalized,
        cfg,
    });
}
/**
 * Converts a realtime voice provider id or alias into the canonical provider id when known.
 */
export function canonicalizeRealtimeVoiceProviderId(providerId, cfg) {
    const normalized = normalizeRealtimeVoiceProviderId(providerId);
    if (!normalized) {
        return undefined;
    }
    // Unknown ids stay normalized so validation can report the same operator-facing value.
    return getRealtimeVoiceProvider(normalized, cfg)?.id ?? normalized;
}
