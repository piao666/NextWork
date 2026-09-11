import { collectConfiguredModelRefs, } from "@openclaw/model-catalog-core/configured-model-refs";
import { buildModelCatalogMergeKey, parseModelCatalogRef, } from "@openclaw/model-catalog-core/model-catalog-refs";
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { MODEL_APIS } from "../config/types.models.js";
import { normalizePluginDiscoveryResult, } from "../plugins/provider-discovery.js";
import { resolveAgentEntry } from "./agent-scope-config.js";
import { buildInlineProviderModels } from "./embedded-agent-runner/model.inline-provider.js";
import { resolveConfiguredModelHarnessRuntime } from "./harness-runtimes.js";
import { resolveEffectiveAgentRuntime } from "./thinking-runtime.js";
/** Collects defaults, global refs, and only the selected agent's overrides. */
export function collectPreparedModelRuntimeConfiguredRefs(config, agentId) {
    if (!agentId) {
        return collectConfiguredModelRefs(config);
    }
    const entry = resolveAgentEntry(config, agentId);
    return collectConfiguredModelRefs({
        ...config,
        agents: {
            ...(config.agents?.defaults ? { defaults: config.agents.defaults } : {}),
            list: entry ? [entry] : [],
        },
    });
}
function isCatalogModelApi(value) {
    return value !== undefined && MODEL_APIS.includes(value);
}
export function toStaticCatalogEntry(model) {
    return {
        id: model.id,
        name: model.name ?? model.id,
        provider: model.provider,
        ...(isCatalogModelApi(model.api) ? { api: model.api } : {}),
        ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}),
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        ...(model.contextWindows
            ? {
                contextWindows: model.contextWindows.map((option) => ({ ...option })),
            }
            : {}),
        ...(model.contextWindowDefault ? { contextWindowDefault: model.contextWindowDefault } : {}),
        ...(model.contextTokens ? { contextTokens: model.contextTokens } : {}),
        ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
        ...(model.thinkingLevelMap ? { thinkingLevelMap: model.thinkingLevelMap } : {}),
        ...(model.input ? { input: model.input } : {}),
        ...(model.params ? { params: model.params } : {}),
        ...(model.compat ? { compat: model.compat } : {}),
        ...(model.mediaInput ? { mediaInput: model.mediaInput } : {}),
    };
}
export function collectPreparedModelRuntimeProviderIds(config, credentials, includeCredentialProviders, configuredModelRefs = collectConfiguredModelRefs(config), agentId) {
    const providerIds = new Set();
    const addProviderId = (value) => {
        const providerId = normalizeProviderId(value);
        if (providerId) {
            providerIds.add(providerId);
        }
    };
    if (includeCredentialProviders) {
        for (const providerId of Object.keys(credentials)) {
            addProviderId(providerId);
        }
    }
    for (const ref of configuredModelRefs) {
        const separator = ref.value.indexOf("/");
        if (separator > 0) {
            addProviderId(ref.value.slice(0, separator));
        }
        addProviderId(resolveConfiguredModelHarnessRuntime({
            config,
            modelRef: ref.value,
            agentId,
            includeImplicitRuntimePreferences: false,
        }) ?? "");
    }
    return [...providerIds].toSorted((left, right) => left.localeCompare(right));
}
function hasConfiguredInlineProviderModel(config, provider, modelId, matchesStaticModelId) {
    return Object.entries(config.models?.providers ?? {}).some(([providerId, providerConfig]) => normalizeProviderId(providerId) === provider &&
        (providerConfig.models ?? []).some((model) => matchesStaticModelId({
            candidateId: model.id,
            rowProvider: providerId,
            provider,
            modelId,
        })));
}
export function collectConfiguredProviderIdsNeedingStaticCatalog(params) {
    const providerIds = new Set();
    for (const { value } of params.configuredModelRefs ?? collectConfiguredModelRefs(params.config)) {
        const parsed = parseModelCatalogRef(value);
        if (!parsed) {
            continue;
        }
        const { provider, modelId } = parsed;
        if (hasConfiguredInlineProviderModel(params.config, provider, modelId, params.matchesStaticModelId) ||
            params.resolveStaticCatalogModel({ provider, modelId })) {
            continue;
        }
        providerIds.add(provider);
    }
    return [...providerIds].toSorted((left, right) => left.localeCompare(right));
}
export function prepareConfiguredRuntimeModels(params) {
    const prepared = [];
    const seen = new Set();
    for (const { modelId, provider } of params.configuredModelRefs) {
        const key = buildModelCatalogMergeKey(provider, modelId);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        // Match request-time fallback precedence exactly: manifest/runtime-discovery rows win,
        // and the provider-static catalog fills only models absent from that surface.
        const model = params.resolveStaticCatalogModel({ provider, modelId }) ??
            findPreparedProviderStaticCatalogModel({
                prepared: params.preparedStaticProviderCatalog,
                metadataSnapshot: params.metadataSnapshot,
                provider,
                modelId,
                matchesStaticModelId: params.matchesStaticModelId,
            }) ??
            params.providerStaticModels.find((candidate) => params.matchesStaticModelId({
                candidateId: candidate.id,
                rowProvider: candidate.provider,
                provider,
                modelId,
            }));
        if (model) {
            prepared.push({ provider, modelId, model });
        }
    }
    return prepared;
}
/** Resolve concrete runtime capabilities once while materializing agent facts. */
export function prepareRuntimeCapabilityModels(params) {
    const prepared = [];
    const seen = new Set();
    for (const candidate of params.candidates) {
        const provider = normalizeProviderId(candidate.provider);
        const modelId = candidate.id.trim();
        if (!provider || !modelId) {
            continue;
        }
        const runtime = resolveEffectiveAgentRuntime({
            cfg: params.config,
            provider,
            modelId,
            modelApi: candidate.api,
            modelBaseUrl: candidate.baseUrl,
            agentId: params.agentId,
        });
        if (runtime === provider || runtime === "openclaw") {
            continue;
        }
        const key = buildModelCatalogMergeKey(provider, modelId);
        if (seen.has(key)) {
            continue;
        }
        const model = params.resolveRuntimeModel({ provider: runtime, modelId });
        if (!model) {
            continue;
        }
        seen.add(key);
        prepared.push({ provider, modelId, model });
    }
    return prepared;
}
function findPreparedProviderStaticCatalogModel(params) {
    if (!params.prepared) {
        return undefined;
    }
    for (const { provider, result } of params.prepared.entries) {
        for (const [providerId, providerConfig] of Object.entries(normalizePluginDiscoveryResult({ provider, result }))) {
            const model = (providerConfig.models ?? []).find((candidate) => params.matchesStaticModelId({
                candidateId: candidate.id,
                rowProvider: providerId,
                provider: params.provider,
                modelId: params.modelId,
            }));
            if (!model) {
                continue;
            }
            const [resolved] = buildInlineProviderModels({ [providerId]: { ...providerConfig, models: [model] } }, { providerMetadataOwners: params.metadataSnapshot.owners });
            if (resolved) {
                return resolved;
            }
        }
    }
    return undefined;
}
