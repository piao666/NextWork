// Resolves persisted session model metadata without loading Gateway projections.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from "./defaults.js";
import { inferUniqueProviderFromConfiguredModels, normalizeStoredOverrideModel, parseModelRef, resolveConfiguredModelRef, resolveDefaultModelForAgent, resolvePersistedSelectedModelRef, } from "./model-selection.js";
export function resolveSessionModelRef(cfg, entry, agentId, options) {
    const normalizedOverride = normalizeStoredOverrideModel({
        providerOverride: entry?.providerOverride,
        modelOverride: entry?.modelOverride,
    });
    if (normalizedOverride.providerOverride && normalizedOverride.modelOverride) {
        // Resolved overrides were canonicalized by their producer. Re-running plugin hooks here
        // can cold-load provider runtime and transform the same persisted identity twice.
        const allowPluginNormalization = entry?.modelOverrideRouteResolution === "resolved"
            ? false
            : options?.allowPluginNormalization;
        return resolvePersistedSelectedModelRef({
            defaultProvider: normalizedOverride.providerOverride,
            overrideProvider: normalizedOverride.providerOverride,
            overrideModel: normalizedOverride.modelOverride,
            allowPluginNormalization,
        });
    }
    const runtimeProvider = normalizeOptionalString(entry?.modelProvider);
    const runtimeModel = normalizeOptionalString(entry?.model);
    const resolved = agentId
        ? resolveDefaultModelForAgent({
            cfg,
            agentId,
            allowPluginNormalization: options?.allowPluginNormalization,
        })
        : resolveConfiguredModelRef({
            cfg,
            defaultProvider: DEFAULT_PROVIDER,
            defaultModel: DEFAULT_MODEL,
            allowPluginNormalization: options?.allowPluginNormalization,
        });
    const persisted = resolvePersistedSelectedModelRef({
        defaultProvider: resolved.provider || DEFAULT_PROVIDER,
        // Runtime fields record the previous run. Agent-scoped selection must use
        // current config or an explicit override; legacy callers without an agent
        // still use the persisted pair as their fallback selection context.
        runtimeProvider: agentId ? undefined : runtimeProvider,
        runtimeModel: agentId ? undefined : runtimeModel,
        overrideProvider: normalizedOverride.providerOverride,
        overrideModel: normalizedOverride.modelOverride,
        allowPluginNormalization: options?.allowPluginNormalization,
    });
    return persisted ?? resolved;
}
export function resolveSessionModelIdentityRef(cfg, entry, agentId, fallbackModelRef, options) {
    const runtimeModel = entry?.model?.trim();
    const runtimeProvider = entry?.modelProvider?.trim();
    if (runtimeModel) {
        if (runtimeProvider) {
            return { provider: runtimeProvider, model: runtimeModel };
        }
        const inferredProvider = inferUniqueProviderFromConfiguredModels({
            cfg,
            model: runtimeModel,
            agentId,
        });
        if (inferredProvider) {
            return { provider: inferredProvider, model: runtimeModel };
        }
        if (runtimeModel.includes("/")) {
            const parsedRuntime = parseModelRef(runtimeModel, DEFAULT_PROVIDER, {
                allowPluginNormalization: options?.allowPluginNormalization,
            });
            if (parsedRuntime) {
                return { provider: parsedRuntime.provider, model: parsedRuntime.model };
            }
            return { model: runtimeModel };
        }
        return { model: runtimeModel };
    }
    const fallbackRef = fallbackModelRef?.trim();
    if (fallbackRef) {
        const parsedFallback = parseModelRef(fallbackRef, DEFAULT_PROVIDER, {
            allowPluginNormalization: options?.allowPluginNormalization,
        });
        if (parsedFallback) {
            return { provider: parsedFallback.provider, model: parsedFallback.model };
        }
        const inferredProvider = inferUniqueProviderFromConfiguredModels({
            cfg,
            model: fallbackRef,
            agentId,
        });
        if (inferredProvider) {
            return { provider: inferredProvider, model: fallbackRef };
        }
        return { model: fallbackRef };
    }
    const resolved = resolveSessionModelRef(cfg, entry, agentId, {
        allowPluginNormalization: options?.allowPluginNormalization,
    });
    return { provider: resolved.provider, model: resolved.model };
}
