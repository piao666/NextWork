import { resolveConfiguredCapabilityProvider } from "../plugin-sdk/provider-selection-runtime.js";
import { isInternalRealtimeVoiceBrowserSessionConfigured, isInternalRealtimeVoiceGatewayRelayConfigured, resolveInternalRealtimeVoiceBrowserSessionCapabilities, resolveInternalRealtimeVoiceGatewayRelayCapabilities, } from "./provider-internal.js";
import { getRealtimeVoiceProvider, listRealtimeVoiceProviders } from "./provider-registry.js";
export function resolveRealtimeVoiceProviderCapabilities(params) {
    if (params.surface === "browser-session") {
        const internalCapabilities = resolveInternalRealtimeVoiceBrowserSessionCapabilities(params);
        if (internalCapabilities) {
            return internalCapabilities;
        }
    }
    if (params.surface === "gateway-relay") {
        const internalCapabilities = resolveInternalRealtimeVoiceGatewayRelayCapabilities(params);
        if (internalCapabilities) {
            return internalCapabilities;
        }
    }
    return params.provider.capabilities;
}
export function isRealtimeVoiceProviderConfigured(params) {
    const internalConfigured = params.surface === "browser-session"
        ? isInternalRealtimeVoiceBrowserSessionConfigured(params)
        : params.surface === "gateway-relay"
            ? isInternalRealtimeVoiceGatewayRelayConfigured(params)
            : undefined;
    if (internalConfigured !== undefined) {
        return internalConfigured;
    }
    return params.provider.isConfigured({
        cfg: params.cfg,
        agentId: params.agentId,
        providerConfig: params.providerConfig,
    });
}
/** Resolve the configured realtime voice provider or auto-select the first configured one. */
export function resolveConfiguredRealtimeVoiceProvider(params) {
    const cfgForResolve = params.cfgForResolve ?? params.cfg ?? {};
    const providers = params.providers ?? listRealtimeVoiceProviders(params.cfg);
    const resolution = resolveConfiguredCapabilityProvider({
        configuredProviderId: params.configuredProviderId,
        providerConfigs: params.providerConfigs,
        cfg: params.cfg,
        cfgForResolve,
        getConfiguredProvider: (providerId) => params.providers?.find((entry) => entry.id === providerId) ??
            getRealtimeVoiceProvider(providerId, params.cfg),
        listProviders: () => providers,
        isProviderAvailable: params.isProviderAvailable
            ? ({ provider }) => params.isProviderAvailable?.(provider) === true
            : undefined,
        resolveProviderConfig: ({ provider, cfg, rawConfig }) => {
            // Provider config resolution should see the default model as if it came
            // from config, while explicit provider config still wins.
            const rawConfigWithModel = params.defaultModel && rawConfig.model === undefined
                ? { ...rawConfig, model: params.defaultModel }
                : rawConfig;
            const rawConfigWithOverrides = {
                ...rawConfigWithModel,
                ...params.providerConfigOverrides,
            };
            // Per-call overrides are applied before provider normalization so provider
            // implementations can validate and coerce them consistently.
            return (provider.resolveConfig?.({ cfg, rawConfig: rawConfigWithOverrides }) ??
                rawConfigWithOverrides);
        },
        isProviderConfigured: ({ provider, cfg, providerConfig }) => isRealtimeVoiceProviderConfigured({
            provider,
            cfg,
            providerConfig,
            agentId: params.agentId,
            surface: params.surface,
        }),
    });
    if (!resolution.ok && resolution.code === "missing-configured-provider") {
        throw new Error(`Realtime voice provider "${resolution.configuredProviderId}" is not registered`);
    }
    if (!resolution.ok && resolution.code === "no-registered-provider") {
        throw new Error(params.noRegisteredProviderMessage ?? "No realtime voice provider registered");
    }
    if (!resolution.ok && resolution.code === "provider-unavailable" && resolution.provider) {
        params.assertProviderAvailable?.(resolution.provider);
        throw new Error(`Realtime voice provider "${resolution.provider.id}" is unavailable`);
    }
    if (!resolution.ok) {
        throw new Error(`Realtime voice provider "${resolution.provider?.id}" is not configured`);
    }
    return {
        provider: resolution.provider,
        providerConfig: resolution.providerConfig,
    };
}
