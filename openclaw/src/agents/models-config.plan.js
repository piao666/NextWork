import { isRecord } from "../utils.js";
import { modelKey, createConfiguredProviderCatalogModelIdNormalizer } from "./model-ref-shared.js";
import { mergeProviders, mergeWithExistingProviderSecrets, normalizeProviderMapKeys, } from "./models-config.merge.js";
import { enforceSourceManagedProviderSecrets, normalizeProviderCatalogModelsForConfig, normalizeProviders, resolveImplicitProviders, } from "./models-config.providers.js";
import { encodePluginModelCatalogRelativePath, PLUGIN_MODEL_CATALOG_GENERATED_BY, resolvePluginModelCatalogOwnerPluginId, } from "./plugin-model-catalog.js";
function splitProvidersByPluginOwner(params) {
    const rootProviders = {};
    const pluginProviders = {};
    for (const [providerId, provider] of Object.entries(params.providers)) {
        const pluginId = resolvePluginModelCatalogOwnerPluginId({
            providerId,
            pluginMetadataSnapshot: params.pluginMetadataSnapshot,
        });
        if (!pluginId) {
            rootProviders[providerId] = provider;
            continue;
        }
        const pluginCatalog = (pluginProviders[pluginId] ??= {});
        pluginCatalog[providerId] = provider;
    }
    return { rootProviders, pluginProviders };
}
function buildPluginCatalogWrites(pluginProviders) {
    return Object.fromEntries(Object.entries(pluginProviders).map(([pluginId, providers]) => [
        encodePluginModelCatalogRelativePath(pluginId),
        `${JSON.stringify({ generatedBy: PLUGIN_MODEL_CATALOG_GENERATED_BY, providers }, null, 2)}\n`,
    ]));
}
function buildSourceModelInputOmissions(sourceProviders, manifestPlugins) {
    const normalizeModelId = createConfiguredProviderCatalogModelIdNormalizer({ manifestPlugins });
    return new Set(Object.entries(normalizeProviderMapKeys(sourceProviders)).flatMap(([providerId, provider]) => (provider.models ?? [])
        .filter((model) => !Object.hasOwn(model, "input"))
        .map((model) => modelKey(providerId, normalizeModelId(providerId, model.id)))));
}
/** Resolves providers for models.json with injectable implicit-provider discovery. */
async function resolveProvidersForModelsJsonWithDeps(params, deps) {
    const { context } = params;
    const { agentDir, env } = context;
    const explicitProviders = stripBlankProviderBaseUrls(context.cfg.models?.providers ?? {});
    const cfg = context.cfg.models?.providers
        ? { ...context.cfg, models: { ...context.cfg.models, providers: explicitProviders } }
        : context.cfg;
    const manifestPlugins = context.pluginMetadataSnapshot?.manifestRegistry.plugins;
    const sourceModelInputOmissions = buildSourceModelInputOmissions(context.sourceConfigForSecrets.models?.providers, manifestPlugins);
    // When models.mode is "replace" the user opts out of provider discovery, so
    // skip the (potentially slow) implicit-provider resolver entirely and return
    // only the explicit providers. See openclaw#66957.
    if (cfg.models?.mode === "replace") {
        return mergeProviders({ implicit: {}, explicit: explicitProviders });
    }
    const resolveImplicitProvidersImpl = deps?.resolveImplicitProviders ?? resolveImplicitProviders;
    const implicitProviders = await resolveImplicitProvidersImpl({
        agentDir,
        ...(params.authStore ? { authStore: params.authStore } : {}),
        config: cfg,
        discoveryAuthConfig: context.discoveryAuthConfig,
        sourceConfigForSecrets: context.sourceConfigForSecrets,
        env,
        ...(context.workspaceDir ? { workspaceDir: context.workspaceDir } : {}),
        explicitProviders,
        sourceModelInputOmissions,
        ...(context.pluginMetadataSnapshot
            ? { pluginMetadataSnapshot: context.pluginMetadataSnapshot }
            : {}),
        ...(context.preparedStaticProviderCatalog
            ? { preparedStaticProviderCatalog: context.preparedStaticProviderCatalog }
            : {}),
        ...(context.providerDiscoveryProviderIds
            ? { providerDiscoveryProviderIds: context.providerDiscoveryProviderIds }
            : {}),
        ...(context.providerDiscoveryTimeoutMs !== undefined
            ? { providerDiscoveryTimeoutMs: context.providerDiscoveryTimeoutMs }
            : {}),
        ...(context.providerDiscoveryEntriesOnly === true
            ? { providerDiscoveryEntriesOnly: true }
            : {}),
        ...(context.onProviderCatalogOutcome
            ? { onProviderCatalogOutcome: context.onProviderCatalogOutcome }
            : {}),
    });
    return mergeProviders({
        implicit: implicitProviders,
        explicit: explicitProviders,
        sourceModelInputOmissions,
        manifestPlugins,
    });
}
function stripBlankProviderBaseUrls(providers) {
    let mutated = false;
    const next = {};
    for (const [key, provider] of Object.entries(providers)) {
        if (typeof provider?.baseUrl === "string" && provider.baseUrl.trim() === "") {
            const { baseUrl: _blank, ...rest } = provider;
            next[key] = rest;
            mutated = true;
            continue;
        }
        next[key] = provider;
    }
    return mutated ? next : providers;
}
function resolveProvidersForMode(params) {
    if (params.mode !== "merge") {
        return params.providers;
    }
    const existing = params.existingParsed;
    if (!isRecord(existing) || !isRecord(existing.providers)) {
        return params.providers;
    }
    const existingProviders = existing.providers;
    return mergeWithExistingProviderSecrets({
        nextProviders: params.providers,
        existingProviders: existingProviders,
        secretRefManagedProviders: params.secretRefManagedProviders,
    });
}
function isWritableProviderConfig(provider) {
    if (!Array.isArray(provider.models) || provider.models.length === 0) {
        return true;
    }
    return Boolean(provider.baseUrl?.trim() && provider.apiKey);
}
function filterWritableProviders(providers) {
    const next = Object.fromEntries(Object.entries(providers).filter(([, provider]) => isWritableProviderConfig(provider)));
    return Object.keys(next).length === Object.keys(providers).length ? providers : next;
}
/** Plans root and plugin-owned model catalog writes with injectable provider discovery. */
async function planOpenClawModelsJsonWithDeps(params, deps) {
    const { context } = params;
    const { cfg, agentDir, env } = context;
    const providers = await resolveProvidersForModelsJsonWithDeps({
        context,
        ...(params.authStore ? { authStore: params.authStore } : {}),
    }, deps);
    if (Object.keys(providers).length === 0) {
        if (cfg.models?.mode === "replace") {
            return {
                action: "write",
                contents: `${JSON.stringify({ providers: {} }, null, 2)}\n`,
                pluginCatalogWrites: {},
            };
        }
        return { action: "skip" };
    }
    const mode = cfg.models?.mode ?? "merge";
    const secretRefManagedProviders = new Set();
    const manifestPlugins = context.pluginMetadataSnapshot?.manifestRegistry.plugins;
    const providerPolicyManifestRegistry = context.pluginMetadataSnapshot?.pluginIds === undefined
        ? context.pluginMetadataSnapshot?.manifestRegistry
        : undefined;
    const normalizedProviders = normalizeProviders({
        providers,
        agentDir,
        env,
        secretDefaults: cfg.secrets?.defaults,
        sourceConfigForSecrets: context.sourceConfigForSecrets,
        secretRefManagedProviders,
        manifestPlugins,
        ...(providerPolicyManifestRegistry
            ? { manifestRegistry: providerPolicyManifestRegistry }
            : {}),
    }) ?? providers;
    const mergedProviders = resolveProvidersForMode({
        mode,
        existingParsed: params.existingParsed,
        providers: normalizedProviders,
        secretRefManagedProviders,
    });
    const normalizedMergedProviders = normalizeProviderCatalogModelsForConfig(mergedProviders, {
        manifestPlugins,
    }) ?? mergedProviders;
    const secretEnforcedProviders = enforceSourceManagedProviderSecrets({
        providers: normalizedMergedProviders,
        sourceConfigForSecrets: context.sourceConfigForSecrets,
        secretRefManagedProviders,
    }) ?? normalizedMergedProviders;
    const finalProviders = filterWritableProviders(secretEnforcedProviders);
    const splitProviders = splitProvidersByPluginOwner({
        providers: finalProviders,
        pluginMetadataSnapshot: context.pluginMetadataSnapshot,
    });
    const pluginCatalogWrites = buildPluginCatalogWrites(splitProviders.pluginProviders);
    const nextContents = `${JSON.stringify({
        providers: splitProviders.rootProviders,
    }, null, 2)}\n`;
    if (params.existingRaw === nextContents && Object.keys(pluginCatalogWrites).length === 0) {
        return { action: "noop", pluginCatalogWrites };
    }
    return {
        action: "write",
        contents: nextContents,
        pluginCatalogWrites,
    };
}
/** Plans root and plugin-owned model catalog writes for the current runtime. */
export async function planOpenClawModelsJson(params) {
    return planOpenClawModelsJsonWithDeps(params);
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.modelsConfigPlanTestApi")] = {
        planOpenClawModelsJsonWithDeps,
        resolveProvidersForModelsJsonWithDeps,
    };
}
