// Provider selection runtime helpers resolve plugin/provider choices from config and CLI input.
import { normalizeOptionalString } from "../../packages/normalization-core/src/string-coerce.js";
/** Select an explicit provider when configured, otherwise the lowest-order auto provider. */
export function selectConfiguredOrAutoProvider(params) {
    const configuredProviderId = normalizeOptionalString(params.configuredProviderId);
    const configuredProvider = configuredProviderId
        ? params.getConfiguredProvider(configuredProviderId)
        : undefined;
    if (configuredProviderId && !configuredProvider) {
        return {
            configuredProviderId,
            missingConfiguredProvider: true,
            provider: undefined,
        };
    }
    return {
        configuredProviderId,
        missingConfiguredProvider: false,
        provider: configuredProvider ?? selectFirstAutoProvider(params.listProviders()),
    };
}
/** Merge canonical provider config with selected-provider override config. */
export function resolveProviderRawConfig(params) {
    const canonicalProviderConfig = readProviderConfig(params.providerConfigs, params.providerId);
    const selectedProviderConfig = readProviderConfig(params.providerConfigs, params.configuredProviderId);
    return {
        ...canonicalProviderConfig,
        ...selectedProviderConfig,
    };
}
/** Resolve a configured or auto-selected provider that passes capability config checks. */
export function resolveConfiguredCapabilityProvider(params) {
    const configuredProviderId = normalizeOptionalString(params.configuredProviderId);
    if (configuredProviderId) {
        const provider = params.getConfiguredProvider(configuredProviderId);
        if (!provider) {
            return {
                ok: false,
                code: "missing-configured-provider",
                configuredProviderId,
            };
        }
        return resolveProviderCandidate({
            ...params,
            configuredProviderId,
            provider,
        });
    }
    const providers = [...params.listProviders()].toSorted(compareProviderAutoSelectOrder);
    if (providers.length === 0) {
        return {
            ok: false,
            code: "no-registered-provider",
        };
    }
    let firstUnavailable;
    let firstUnconfigured;
    for (const provider of providers) {
        if (params.isProviderAvailable && !params.isProviderAvailable({ provider })) {
            firstUnavailable ??= provider;
            continue;
        }
        const resolution = resolveProviderCandidate({
            ...params,
            provider,
        });
        if (resolution.ok) {
            return resolution;
        }
        firstUnconfigured ??= provider;
    }
    if (!firstUnconfigured && firstUnavailable) {
        return {
            ok: false,
            code: "provider-unavailable",
            provider: firstUnavailable,
        };
    }
    return {
        ok: false,
        code: "provider-not-configured",
        provider: firstUnconfigured,
    };
}
function compareProviderAutoSelectOrder(left, right) {
    return ((left.autoSelectOrder ?? Number.MAX_SAFE_INTEGER) -
        (right.autoSelectOrder ?? Number.MAX_SAFE_INTEGER));
}
function selectFirstAutoProvider(providers) {
    let selected;
    for (const provider of providers) {
        if (!selected || compareProviderAutoSelectOrder(provider, selected) < 0) {
            selected = provider;
        }
    }
    return selected;
}
function readProviderConfig(providerConfigs, providerId) {
    if (!providerId) {
        return undefined;
    }
    const providerConfig = providerConfigs?.[providerId];
    return providerConfig && typeof providerConfig === "object" ? providerConfig : undefined;
}
function resolveProviderCandidate(params) {
    const rawProviderConfig = resolveProviderRawConfig({
        providerId: params.provider.id,
        configuredProviderId: params.configuredProviderId,
        providerConfigs: params.providerConfigs,
    });
    const providerConfig = params.resolveProviderConfig({
        provider: params.provider,
        cfg: params.cfgForResolve,
        rawConfig: rawProviderConfig,
    });
    if (!params.isProviderConfigured({ provider: params.provider, cfg: params.cfg, providerConfig })) {
        return {
            ok: false,
            code: "provider-not-configured",
            configuredProviderId: params.configuredProviderId,
            provider: params.provider,
        };
    }
    return {
        ok: true,
        configuredProviderId: params.configuredProviderId,
        provider: params.provider,
        providerConfig,
    };
}
