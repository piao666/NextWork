import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { isThinkingLevelSupported, resolveSupportedThinkingLevel, } from "../auto-reply/thinking.js";
import { resolveAvailableAgentHarnessPolicy } from "./harness/availability.js";
import { resolveAutoAgentHarnessId } from "./harness/support.js";
import { resolveSessionRuntimeOverrideForProvider } from "./session-runtime-compat.js";
export function hasResolvedThinkingCatalogEntry(params) {
    const modelId = normalizeOptionalString(params.model);
    if (!modelId) {
        return false;
    }
    const normalizedProvider = normalizeProviderId(params.provider);
    const entry = params.catalog?.find((candidate) => normalizeProviderId(candidate.provider) === normalizedProvider && candidate.id === modelId);
    return entry?.reasoning !== undefined;
}
/** Reuses prepared capability facts for plugin runtimes even when the manifest is partial. */
export function needsThinkHydration(catalog, provider, model, agentRuntime) {
    return (agentRuntime !== "openclaw" || !hasResolvedThinkingCatalogEntry({ catalog, provider, model }));
}
export function normalizeThinkingCatalogProviders(catalog) {
    return catalog.map((entry) => {
        const provider = normalizeProviderId(entry.provider);
        return provider === entry.provider ? entry : Object.assign({}, entry, { provider });
    });
}
/** Convert residual auto policy into the built-in fallback when no registry selection is needed. */
export function concretizeAgentRuntime(runtime) {
    return runtime === "auto" ? "openclaw" : runtime;
}
/** Resolves an explicit session override before configured model/provider policy. */
export function resolveEffectiveAgentRuntime(params) {
    const sessionRuntime = resolveSessionRuntimeOverrideForProvider({
        provider: params.provider,
        entry: params.sessionEntry,
        cfg: params.cfg,
    });
    const runtime = resolveAvailableAgentHarnessPolicy({
        ...params,
        mode: "projection",
        config: params.cfg,
        modelProvider: {
            api: params.modelApi ?? undefined,
            baseUrl: normalizeOptionalString(params.modelBaseUrl),
        },
        agentHarnessId: params.sessionEntry?.modelSelectionLocked ? sessionRuntime : undefined,
        agentHarnessRuntimeOverride: sessionRuntime,
    }).runtime;
    if (runtime === "auto") {
        // Reuse the loaded harness registry without triggering plugin discovery.
        // This keeps thinking policy aligned with the harness that would own the turn.
        return (resolveAutoAgentHarnessId({
            provider: params.provider,
            modelId: params.modelId,
            config: params.cfg,
        }) ?? "openclaw");
    }
    return concretizeAgentRuntime(runtime);
}
/** Revalidates a turn-local thinking level after fallback selects its actual model/runtime. */
export function resolveCandidateThinkingLevel(params) {
    if (!params.level) {
        return undefined;
    }
    const concreteRuntime = params.agentRuntime?.trim().toLowerCase();
    const agentRuntime = concreteRuntime && concreteRuntime !== "auto" && concreteRuntime !== "default"
        ? concreteRuntime
        : resolveEffectiveAgentRuntime({
            cfg: params.cfg ?? {},
            provider: params.provider,
            modelId: params.modelId,
            agentId: params.agentId,
            sessionKey: params.sessionKey,
            sessionEntry: params.sessionEntry,
        });
    const policy = {
        provider: params.provider,
        model: params.modelId,
        level: params.level,
        catalog: params.catalog,
        agentRuntime,
    };
    return isThinkingLevelSupported(policy) ? params.level : resolveSupportedThinkingLevel(policy);
}
