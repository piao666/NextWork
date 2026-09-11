import { buildConfiguredModelCatalog } from "./model-selection-shared.js";
import { resolveConfiguredThinkingDefaultCore, resolveThinkingDefaultCore, } from "./model-thinking-default-core.js";
/** Resolves configured thinking without consulting model capability metadata. */
export function resolveConfiguredThinkingDefault(params) {
    return resolveConfiguredThinkingDefaultCore(params);
}
/** Resolves the default thinking level for a provider/model pair. */
export function resolveThinkingDefault(params) {
    return resolveThinkingDefaultCore(params);
}
/** Resolves thinking default after loading runtime catalog only when needed. */
export async function resolveThinkingDefaultWithRuntimeCatalogCore(params) {
    const configuredCatalog = buildConfiguredModelCatalog({ cfg: params.cfg });
    const configuredSelectedEntry = configuredCatalog.find((entry) => entry.provider === params.provider && entry.id === params.model);
    const needsRuntimeCatalog = configuredCatalog.length === 0 ||
        !configuredSelectedEntry ||
        configuredSelectedEntry.reasoning === undefined;
    const runtimeCatalog = needsRuntimeCatalog ? await params.loadRuntimeCatalog() : undefined;
    const runtimeSelectedEntry = runtimeCatalog?.find((entry) => entry.provider === params.provider && entry.id === params.model);
    const catalog = runtimeSelectedEntry || configuredCatalog.length === 0
        ? (runtimeCatalog ?? configuredCatalog)
        : configuredCatalog;
    return resolveThinkingDefault({
        cfg: params.cfg,
        provider: params.provider,
        model: params.model,
        catalog,
        agentRuntime: params.agentRuntime,
    });
}
