// Collects configured model, generation, voice, and memory provider ownership.
import { listModelRefsFromConfigValue } from "@openclaw/model-catalog-core/configured-model-refs";
import { buildModelCatalogMergeKey, parseModelCatalogRef, } from "@openclaw/model-catalog-core/model-catalog-refs";
import { findNormalizedProviderValue, normalizeProviderId, } from "@openclaw/model-catalog-core/provider-id";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { listAgentEntries } from "../agents/agent-scope-config.js";
import { resolveConfiguredTalkRealtimeProviderId } from "../config/talk.js";
import { planEffectiveModelCatalogRows } from "../model-catalog/index.js";
import { resolveConfiguredGenericEmbeddingProviderId } from "./embedding-provider-config.js";
import { listRegisteredEmbeddingProviders } from "./embedding-providers.js";
import { CORE_BUILT_IN_MODEL_APIS } from "./provider-config-owner.js";
export function manifestOwnsConfiguredSpeechProvider(params) {
    if (params.configuredSpeechProviderIds.size === 0) {
        return false;
    }
    return (params.manifest?.contracts?.speechProviders ?? []).some((providerId) => {
        const normalized = normalizeOptionalLowercaseString(providerId);
        return normalized ? params.configuredSpeechProviderIds.has(normalized) : false;
    });
}
export function collectConfiguredWebSearchProviderIds(config) {
    const search = config.tools?.web?.search;
    if (search?.enabled === false || typeof search?.provider !== "string") {
        return new Set();
    }
    const providerId = normalizeOptionalLowercaseString(search.provider);
    return providerId ? new Set([providerId]) : new Set();
}
export function manifestOwnsConfiguredWebSearchProvider(params) {
    if (params.configuredWebSearchProviderIds.size === 0) {
        return false;
    }
    return (params.manifest?.contracts?.webSearchProviders ?? []).some((providerId) => {
        const normalized = normalizeOptionalLowercaseString(providerId);
        return normalized ? params.configuredWebSearchProviderIds.has(normalized) : false;
    });
}
function listModelProviderRefParts(value) {
    return listModelRefsFromConfigValue(value)
        .map(parseModelCatalogRef)
        .filter((entry) => entry !== null)
        .map(({ provider, modelId }) => ({ providerId: provider, modelId }));
}
function collectModelProviderIds(value) {
    return new Set(listModelRefsFromConfigValue(value)
        .map((ref) => {
        const slashIndex = ref.indexOf("/");
        return slashIndex > 0 ? normalizeProviderId(ref.slice(0, slashIndex)) : "";
    })
        .filter((providerId) => Boolean(providerId)));
}
function buildManifestModelProviderLookup(manifestRegistry, config, modelIdsByProvider) {
    const providerFilters = [...modelIdsByProvider.keys()];
    const mergeKeyFilter = new Set([...modelIdsByProvider].flatMap(([providerId, modelIds]) => [...modelIds].map((modelId) => buildModelCatalogMergeKey(providerId, modelId))));
    const modelApis = new Map(planEffectiveModelCatalogRows({
        registry: manifestRegistry,
        config,
        providerFilters,
        mergeKeyFilter,
    }).rows.flatMap((row) => (row.api ? [[row.mergeKey, row.api]] : [])));
    return {
        modelApis,
        providerIds: new Set(manifestRegistry.plugins.flatMap((plugin) => plugin.providers.map(normalizeProviderId))),
    };
}
export function collectConfiguredAgentModelProviderIds(config, manifestRegistry) {
    const modelIdsByProvider = new Map();
    const addModelProviderRefs = (value) => {
        for (const { providerId, modelId } of listModelProviderRefParts(value)) {
            const modelIds = modelIdsByProvider.get(providerId) ?? new Set();
            modelIds.add(modelId);
            modelIdsByProvider.set(providerId, modelIds);
        }
    };
    const addModelMapProviderIds = (models) => {
        if (!isRecord(models)) {
            return;
        }
        for (const modelRef of Object.keys(models)) {
            addModelProviderRefs(modelRef);
        }
    };
    const defaults = config.agents?.defaults;
    addModelProviderRefs(defaults?.model);
    addModelProviderRefs(defaults?.utilityModel);
    addModelMapProviderIds(defaults?.models);
    for (const agent of listAgentEntries(config)) {
        if (!isRecord(agent)) {
            continue;
        }
        addModelProviderRefs(agent.model);
        addModelProviderRefs(agent.utilityModel);
        addModelMapProviderIds(agent.models);
    }
    if (modelIdsByProvider.size === 0) {
        return new Set();
    }
    const manifestModelProviders = buildManifestModelProviderLookup(manifestRegistry, config, modelIdsByProvider);
    return new Set([...modelIdsByProvider.entries()]
        .filter(([providerId, modelIds]) => {
        return [...modelIds].some((modelId) => configuredModelProviderNeedsRuntimePlugin({
            config,
            manifestModelProviders,
            providerId,
            modelId,
        }));
    })
        .map(([providerId]) => providerId));
}
function configuredModelProviderNeedsRuntimePlugin(params) {
    const providerConfig = params.config.models?.providers?.[params.providerId];
    const configuredModel = providerConfig?.models?.find((model) => model.id === params.modelId);
    const modelApi = configuredModel?.api ??
        providerConfig?.api ??
        params.manifestModelProviders.modelApis.get(buildModelCatalogMergeKey(params.providerId, params.modelId));
    if (typeof modelApi === "string") {
        return !CORE_BUILT_IN_MODEL_APIS.has(modelApi);
    }
    return params.manifestModelProviders.providerIds.has(params.providerId);
}
export function manifestOwnsConfiguredModelProvider(params) {
    if (params.configuredModelProviderIds.size === 0) {
        return false;
    }
    return (params.manifest?.providers ?? []).some((providerId) => {
        return params.configuredModelProviderIds.has(normalizeProviderId(providerId));
    });
}
export function collectConfiguredGenerationProviderIds(config) {
    const defaults = config.agents?.defaults;
    return {
        imageGenerationProviders: collectModelProviderIds(defaults?.mediaModels?.image),
        videoGenerationProviders: collectModelProviderIds(defaults?.mediaModels?.video),
        musicGenerationProviders: collectModelProviderIds(defaults?.mediaModels?.music),
    };
}
export function collectConfiguredVoiceProviderIds(config) {
    const providerIds = collectModelProviderIds(config.agents?.defaults?.voiceModel);
    const realtimeProviderIds = new Set(providerIds);
    const talkRealtimeProviderId = resolveConfiguredTalkRealtimeProviderId(config);
    if (talkRealtimeProviderId) {
        realtimeProviderIds.add(talkRealtimeProviderId.toLowerCase());
    }
    return {
        speechProviders: providerIds,
        realtimeTranscriptionProviders: providerIds,
        realtimeVoiceProviders: realtimeProviderIds,
    };
}
// Explicit memory provider startup pulls plugin-owned providers into Gateway
// boot. Missing/"auto" stays lazy, and "none" disables provider-backed embeddings.
const MEMORY_EMBEDDING_PROVIDER_STARTUP_SKIP_IDS = new Set(["auto", "none"]);
function normalizeMemoryEmbeddingProviderIdValue(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    const normalized = normalizeOptionalLowercaseString(value);
    return normalized || undefined;
}
function normalizeExplicitMemoryEmbeddingProviderId(value) {
    const normalized = normalizeMemoryEmbeddingProviderIdValue(value);
    return normalized && !MEMORY_EMBEDDING_PROVIDER_STARTUP_SKIP_IDS.has(normalized)
        ? normalized
        : undefined;
}
function readMemorySearchEnabled(memorySearch) {
    const enabled = memorySearch?.enabled;
    return typeof enabled === "boolean" ? enabled : undefined;
}
function isMemorySlotExplicitlyDisabled(config) {
    return normalizeOptionalLowercaseString(config.plugins?.slots?.memory) === "none";
}
/**
 * Resolve a configured memory embedding provider id to the adapter id(s) a
 * plugin manifest contract or runtime registry can own. Mirrors runtime
 * `getConfiguredMemoryEmbeddingProvider`: the raw id maps to a direct adapter,
 * and a custom `models.providers.<id>` entry additionally maps to its `api`
 * owner adapter (`provider: "ollama-5080"` with `api: "ollama"` -> "ollama").
 * Both candidates are returned so matching covers the direct adapter and the
 * API owner without the runtime adapter registry.
 */
function resolveMemoryEmbeddingProviderOwnerIds(providerId, config) {
    const ownerIds = [providerId];
    const genericOwnerId = normalizeOptionalLowercaseString(resolveConfiguredGenericEmbeddingProviderId(providerId, config));
    if (genericOwnerId && genericOwnerId !== providerId) {
        ownerIds.push(genericOwnerId);
    }
    const ownerApi = normalizeOptionalLowercaseString(findNormalizedProviderValue(config.models?.providers, providerId)?.api);
    if (ownerApi && ownerApi !== providerId) {
        ownerIds.push(ownerApi);
    }
    return ownerIds;
}
function resolveEffectiveMemoryEmbeddingProviderEntries(defaults, override) {
    const enabled = readMemorySearchEnabled(override) ?? readMemorySearchEnabled(defaults) ?? true;
    if (!enabled) {
        return [];
    }
    const rawProvider = normalizeMemoryEmbeddingProviderIdValue(override?.provider ?? defaults?.provider);
    const effectiveProvider = rawProvider === "auto" || !rawProvider ? "openai" : rawProvider;
    if (effectiveProvider === "none") {
        return [];
    }
    const entries = [];
    const provider = rawProvider && !MEMORY_EMBEDDING_PROVIDER_STARTUP_SKIP_IDS.has(rawProvider)
        ? rawProvider
        : undefined;
    if (provider) {
        entries.push({ configuredId: provider, source: "provider" });
    }
    const fallback = normalizeExplicitMemoryEmbeddingProviderId(override?.fallback ?? defaults?.fallback ?? "none");
    if (fallback && fallback !== effectiveProvider) {
        entries.push({ configuredId: fallback, source: "fallback" });
    }
    return entries;
}
/**
 * Collect explicit memory embedding provider owners required by startup. The
 * resolver mirrors runtime memory-search inheritance for enablement, primary
 * provider, and fallback provider, then maps custom `models.providers` ids to
 * their API-owner adapter ids.
 */
export function collectConfiguredMemoryEmbeddingStartupProviderOwners(config) {
    if (isMemorySlotExplicitlyDisabled(config)) {
        return [];
    }
    const byConfiguredIdAndSource = new Map();
    const defaultsBlock = config.memory?.search;
    const defaults = isRecord(defaultsBlock) ? defaultsBlock : undefined;
    const addEffectiveProviders = (override) => {
        for (const { configuredId, source } of resolveEffectiveMemoryEmbeddingProviderEntries(defaults, override)) {
            const key = `${source}\0${configuredId}`;
            if (byConfiguredIdAndSource.has(key)) {
                continue;
            }
            byConfiguredIdAndSource.set(key, {
                configuredId,
                ownerIds: new Set(resolveMemoryEmbeddingProviderOwnerIds(configuredId, config)),
                source,
            });
        }
    };
    addEffectiveProviders(undefined);
    const agentEntries = listAgentEntries(config);
    if (agentEntries.length === 0) {
        return [...byConfiguredIdAndSource.values()];
    }
    for (const agent of agentEntries) {
        const memory = isRecord(agent.memory) ? agent.memory : undefined;
        addEffectiveProviders(isRecord(memory?.search) ? memory.search : undefined);
    }
    return [...byConfiguredIdAndSource.values()];
}
/**
 * Collect configured memory embedding provider ids that map to a plugin-owned
 * memory embedding provider contract, including the resolved `api` owner for
 * custom `models.providers` ids so the owning plugin loads at startup.
 */
export function collectConfiguredMemoryEmbeddingProviderIds(config) {
    const providerIds = new Set();
    for (const provider of collectConfiguredMemoryEmbeddingStartupProviderOwners(config)) {
        for (const ownerId of provider.ownerIds) {
            providerIds.add(ownerId);
        }
    }
    return providerIds;
}
/**
 * Report configured memory embedding providers that no loaded plugin can serve.
 * A provider is unregistered only when none of its resolved adapter ids (the
 * configured id and its `models.providers.<id>.api` owner) was registered, so
 * custom providers warn when their API-owner plugin is missing but stay quiet
 * once that plugin loads.
 */
export function collectUnregisteredConfiguredMemoryEmbeddingProviders(params) {
    const configured = collectConfiguredMemoryEmbeddingStartupProviderOwners(params.config);
    if (configured.length === 0) {
        return [];
    }
    const registered = new Set([...params.registeredProviderIds]
        .map((id) => normalizeOptionalLowercaseString(id))
        .filter((id) => Boolean(id)));
    return configured
        .filter((provider) => ![...provider.ownerIds].some((ownerId) => registered.has(ownerId)))
        .map((provider) => ({ configuredId: provider.configuredId, source: provider.source }))
        .toSorted((left, right) => left.configuredId.localeCompare(right.configuredId) ||
        left.source.localeCompare(right.source));
}
// Registered embedding provider ids the loaded runtime can actually serve: the live
// registry's embedding providers plus the global/core embedding registry. Shared by
// gateway boot and `/status plugins` so both agree on what counts as registered.
export function collectRegisteredEmbeddingProviderIds(registry) {
    return new Set([
        ...(registry.embeddingProviders ?? []),
        ...listRegisteredEmbeddingProviders().map((entry) => ({ provider: entry.adapter })),
    ].map((entry) => entry.provider.id));
}
