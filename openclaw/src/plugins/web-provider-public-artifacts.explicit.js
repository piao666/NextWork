// Extracts explicit public artifacts from web provider plugin manifests.
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { sortUniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { loadBundledPluginPublicArtifactModuleFromCandidatesSync } from "./public-surface-loader.js";
const WEB_SEARCH_ARTIFACT_CANDIDATES = [
    "web-search-contract-api.js",
    "web-search-provider.js",
    "web-search.js",
];
const WEB_FETCH_ARTIFACT_CANDIDATES = [
    "web-fetch-contract-api.js",
    "web-fetch-provider.js",
    "web-fetch.js",
];
const WEB_FETCH_RUNTIME_ARTIFACT_CANDIDATES = ["web-fetch-provider.js", "web-fetch.js"];
function isStringArray(value) {
    return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}
function isWebProviderPlugin(value) {
    return (isRecord(value) &&
        typeof value.id === "string" &&
        typeof value.label === "string" &&
        typeof value.hint === "string" &&
        isStringArray(value.envVars) &&
        typeof value.placeholder === "string" &&
        typeof value.signupUrl === "string" &&
        typeof value.credentialPath === "string" &&
        typeof value.getCredentialValue === "function" &&
        typeof value.setCredentialValue === "function" &&
        typeof value.createTool === "function");
}
function collectProviderFactories(params) {
    const providers = [];
    const errors = [];
    for (const [name, exported] of Object.entries(params.mod).toSorted(([left], [right]) => left.localeCompare(right))) {
        if (typeof exported !== "function" ||
            exported.length !== 0 ||
            !name.startsWith("create") ||
            !name.endsWith(params.suffix)) {
            continue;
        }
        let candidate;
        try {
            candidate = exported();
        }
        catch (error) {
            errors.push(error);
            continue;
        }
        if (params.isProvider(candidate)) {
            providers.push(candidate);
        }
    }
    return { providers, errors };
}
function unableToInitializeProviderError(params) {
    return new Error(`Unable to initialize web providers for plugin ${params.pluginId}`, {
        cause: params.errors.length === 1 ? params.errors[0] : new AggregateError(params.errors),
    });
}
function loadBundledProviderEntriesFromDir(params) {
    const mod = loadBundledPluginPublicArtifactModuleFromCandidatesSync({
        dirName: params.dirName,
        artifactCandidates: params.artifactCandidates,
    });
    if (!mod) {
        return null;
    }
    const { providers, errors } = collectProviderFactories({
        mod,
        suffix: params.suffix,
        isProvider: params.isProvider,
    });
    if (providers.length === 0) {
        if (errors.length > 0) {
            throw unableToInitializeProviderError({
                pluginId: params.pluginId,
                errors,
            });
        }
        return null;
    }
    return providers.map((provider) => Object.assign({}, provider, { pluginId: params.pluginId }));
}
function resolveBundledExplicitProviders(params) {
    const providers = [];
    // Sorted plugin IDs plus each module's sorted factories preserve stable
    // plugin and factory ordering across all three explicit resolution paths.
    for (const pluginId of sortUniqueStrings(params.onlyPluginIds)) {
        const loadedProviders = params.loadProviders(pluginId);
        if (!loadedProviders) {
            return null;
        }
        providers.push(...loadedProviders);
    }
    return providers;
}
export function loadBundledWebSearchProviderEntriesFromDir(params) {
    return loadBundledProviderEntriesFromDir({
        ...params,
        artifactCandidates: WEB_SEARCH_ARTIFACT_CANDIDATES,
        suffix: "WebSearchProvider",
        isProvider: (value) => isWebProviderPlugin(value),
    });
}
export function loadBundledWebFetchProviderEntriesFromDir(params) {
    return loadBundledProviderEntriesFromDir({
        ...params,
        artifactCandidates: WEB_FETCH_ARTIFACT_CANDIDATES,
        suffix: "WebFetchProvider",
        isProvider: (value) => isWebProviderPlugin(value),
    });
}
function loadBundledRuntimeWebFetchProviderEntriesFromDir(params) {
    return loadBundledProviderEntriesFromDir({
        ...params,
        artifactCandidates: WEB_FETCH_RUNTIME_ARTIFACT_CANDIDATES,
        suffix: "WebFetchProvider",
        isProvider: (value) => isWebProviderPlugin(value),
    });
}
export function resolveBundledExplicitWebSearchProvidersFromPublicArtifacts(params) {
    return resolveBundledExplicitProviders({
        ...params,
        loadProviders: (pluginId) => loadBundledWebSearchProviderEntriesFromDir({ dirName: pluginId, pluginId }),
    });
}
export function resolveBundledExplicitWebFetchProvidersFromPublicArtifacts(params) {
    return resolveBundledExplicitProviders({
        ...params,
        loadProviders: (pluginId) => loadBundledWebFetchProviderEntriesFromDir({ dirName: pluginId, pluginId }),
    });
}
export function resolveBundledExplicitRuntimeWebFetchProvidersFromPublicArtifacts(params) {
    return resolveBundledExplicitProviders({
        ...params,
        loadProviders: (pluginId) => loadBundledRuntimeWebFetchProviderEntriesFromDir({ dirName: pluginId, pluginId }),
    });
}
