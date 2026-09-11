/** Discovers agent models and auth storage with provider/plugin normalization hooks. */
import path from "node:path";
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { normalizeModelCompat } from "../plugins/provider-model-compat.js";
import { applyProviderResolvedTransportWithPlugin, normalizeProviderResolvedModelWithPlugin, } from "../plugins/provider-runtime.js";
import { isRecord } from "../utils.js";
import { resolveAgentDiscoveryAuthFacts, } from "./agent-auth-discovery.js";
import { resolveModelPluginMetadataSnapshot } from "./model-discovery-context.js";
import { AuthStorage, ModelRegistry, } from "./sessions/index.js";
const CAPTURED_MODELS_JSON_SOURCE_PATH = "captured:models.json";
/** Applies plugin model normalization and transport hooks to discovered agent models. */
export function normalizeDiscoveredAgentModel(value, agentDir, options) {
    if (!isRecord(value)) {
        return value;
    }
    if (typeof value.id !== "string" ||
        typeof value.name !== "string" ||
        typeof value.provider !== "string") {
        return value;
    }
    const model = value;
    const runtimeContext = {
        ...(options?.config !== undefined ? { config: options.config } : {}),
        ...(options?.workspaceDir !== undefined ? { workspaceDir: options.workspaceDir } : {}),
    };
    const pluginNormalized = normalizeProviderResolvedModelWithPlugin({
        provider: model.provider,
        modelId: model.id,
        ...runtimeContext,
        context: {
            provider: model.provider,
            modelId: model.id,
            model: model,
            agentDir,
        },
    }) ?? model;
    const transportNormalized = applyProviderResolvedTransportWithPlugin({
        provider: model.provider,
        modelId: model.id,
        ...runtimeContext,
        context: {
            provider: model.provider,
            modelId: model.id,
            model: pluginNormalized,
            agentDir,
        },
    }) ?? pluginNormalized;
    if (!isRecord(transportNormalized) ||
        typeof transportNormalized.id !== "string" ||
        typeof transportNormalized.name !== "string" ||
        typeof transportNormalized.provider !== "string" ||
        typeof transportNormalized.api !== "string") {
        return value;
    }
    return normalizeModelCompat(transportNormalized, options?.providerMetadataOwners);
}
function createOpenClawModelRegistry(authStorage, modelsJsonPath, agentDir, options) {
    const pluginMetadataSnapshot = resolveModelPluginMetadataSnapshot({
        ...(options?.config ? { config: options.config } : {}),
        ...(options?.pluginMetadataSnapshot
            ? { pluginMetadataSnapshot: options.pluginMetadataSnapshot }
            : {}),
        ...(options?.workspaceDir ? { workspaceDir: options.workspaceDir } : {}),
        allowWorkspaceScopedCurrent: options?.workspaceDir === undefined,
        useRuntimeConfig: options?.config === undefined,
    });
    const registryOptions = {
        ...(pluginMetadataSnapshot ? { pluginMetadataSnapshot } : {}),
        ...(options?.includePluginCatalogs !== undefined
            ? { includePluginCatalogs: options.includePluginCatalogs }
            : {}),
        ...(options?.modelsJsonContents !== undefined
            ? { modelsJsonContents: options.modelsJsonContents }
            : {}),
        ...(options?.pluginCatalogs !== undefined ? { pluginCatalogs: options.pluginCatalogs } : {}),
    };
    const registry = ModelRegistry.create(authStorage, modelsJsonPath, registryOptions);
    const getAll = registry.getAll.bind(registry);
    const getAvailable = registry.getAvailable.bind(registry);
    const find = registry.find.bind(registry);
    const refresh = registry.refresh.bind(registry);
    const providerFilter = options?.providerFilter ? normalizeProviderId(options.providerFilter) : "";
    const matchesProviderFilter = (entry) => !providerFilter || normalizeProviderId(entry.provider) === providerFilter;
    const shouldNormalize = options?.normalizeModels !== false;
    const findCache = new Map();
    const normalizeEntry = (entry) => {
        if (!shouldNormalize) {
            return entry;
        }
        if (!agentDir) {
            throw new Error("agent directory is required for model normalization");
        }
        return normalizeDiscoveredAgentModel(entry, agentDir, {
            ...options,
            ...(pluginMetadataSnapshot?.owners
                ? { providerMetadataOwners: pluginMetadataSnapshot.owners }
                : {}),
        });
    };
    registry.getAll = () => {
        const entries = getAll().filter((entry) => matchesProviderFilter(entry));
        return shouldNormalize ? entries.map(normalizeEntry) : entries;
    };
    registry.getAvailable = () => {
        const entries = getAvailable().filter((entry) => matchesProviderFilter(entry));
        return shouldNormalize ? entries.map(normalizeEntry) : entries;
    };
    registry.find = (provider, modelId) => {
        const normalizedProvider = normalizeProviderId(provider);
        const key = `${normalizedProvider}\0${modelId}`;
        if (findCache.has(key)) {
            return findCache.get(key);
        }
        const fallbackEntry = find(provider, modelId);
        const resolved = fallbackEntry ? normalizeEntry(fallbackEntry) : undefined;
        findCache.set(key, resolved);
        return resolved;
    };
    registry.refresh = () => {
        findCache.clear();
        return refresh();
    };
    return registry;
}
/** Builds auth storage for model discovery without prompting for secrets. */
export function discoverAuthStorage(agentDir, options) {
    return discoverAuthStorageFacts(agentDir, options).authStorage;
}
/** Captures the effective profile store and its AuthStorage projection as one generation. */
export function discoverAuthStorageFacts(agentDir, options) {
    const facts = options?.skipCredentials === true
        ? { store: { version: 1, profiles: {} }, credentials: {} }
        : resolveAgentDiscoveryAuthFacts(agentDir, options);
    return { ...facts, authStorage: AuthStorage.inMemory(facts.credentials) };
}
/** Creates the model registry used by agent model discovery. */
/** Creates a model registry for one agent directory, optionally filtered and plugin-normalized. */
export function discoverModels(authStorage, agentDir, options) {
    return createOpenClawModelRegistry(authStorage, path.join(agentDir, "models.json"), agentDir, options);
}
/**
 * Parses complete lifecycle-captured sources without retaining an agent-directory dependency.
 * Callers may share the resulting immutable catalog snapshot across exact source generations.
 */
export function discoverModelsFromCapturedSources(authStorage, options) {
    return createOpenClawModelRegistry(authStorage, CAPTURED_MODELS_JSON_SOURCE_PATH, undefined, {
        ...options,
        normalizeModels: false,
    });
}
