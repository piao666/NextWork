import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { toStaticCatalogEntry, } from "./prepared-model-runtime.configured.js";
export function modelCatalogEntryKey(entry) {
    return `${normalizeProviderId(entry.provider)}\0${entry.id.trim().toLowerCase()}`;
}
function createConfiguredModelCatalogSnapshot(params) {
    const entries = new Map();
    const addEntry = (entry) => {
        const key = modelCatalogEntryKey(entry);
        if (!entries.has(key)) {
            entries.set(key, entry);
        }
    };
    for (const entry of params.workspaceFacts.configuredCatalogEntries) {
        addEntry(entry);
    }
    for (const configured of params.configuredRuntimeModels) {
        addEntry(toStaticCatalogEntry(configured.model));
    }
    for (const { provider, modelId } of params.agentFacts.configuredModelRefs) {
        const model = params.templateModelRegistry.find(provider, modelId);
        if (model) {
            addEntry(toStaticCatalogEntry(model));
        }
    }
    const configuredEntries = [...entries.values()];
    const materializedEntries = materializeRuntimeCapabilities(configuredEntries, params.agentFacts.runtimeCapabilityModels);
    const staticEntries = materializeRuntimeCapabilities(params.configuredRuntimeModels.map(({ model }) => toStaticCatalogEntry(model)), params.agentFacts.runtimeCapabilityModels);
    return {
        entries: materializedEntries,
        routeVariants: materializedEntries,
        ...(staticEntries.length > 0 ? { staticEntries } : {}),
    };
}
/**
 * Configured views omit runtime-only rows. Retain the concrete route's
 * capabilities on the logical row so downstream projections do not rediscover
 * or depend on an absent runtime sibling.
 */
export function materializeRuntimeCapabilities(entries, runtimeCapabilityModels) {
    const runtimeByKey = new Map(runtimeCapabilityModels.map(({ provider, modelId, model }) => [
        modelCatalogEntryKey({ provider, id: modelId }),
        toStaticCatalogEntry(model),
    ]));
    return entries.map((entry) => {
        const runtime = runtimeByKey.get(modelCatalogEntryKey(entry));
        if (!runtime) {
            return entry;
        }
        const thinkingPolicyProvider = runtime.provider;
        if (entry.configuredReasoning !== undefined) {
            return { ...entry, thinkingPolicyProvider };
        }
        const params = runtime.params || entry.params ? { ...runtime.params, ...entry.params } : undefined;
        const compat = runtime.compat || entry.compat ? { ...runtime.compat, ...entry.compat } : undefined;
        return {
            ...entry,
            thinkingPolicyProvider,
            ...(runtime.reasoning !== undefined ? { reasoning: runtime.reasoning } : {}),
            ...(params ? { params } : {}),
            ...(compat ? { compat } : {}),
        };
    });
}
export function prepareConfiguredRuntimeFacts(params) {
    return {
        templateModelRegistry: params.templateModelRegistry,
        modelCatalog: createConfiguredModelCatalogSnapshot(params),
        configuredRuntimeModels: params.configuredRuntimeModels,
        inlineProviderModels: params.workspaceFacts.inlineProviderModels,
    };
}
