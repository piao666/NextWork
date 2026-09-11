import { copyAgentToolMetadata } from "../agent-tool-metadata.js";
import { logProviderToolSchemaDiagnostics, normalizeProviderToolSchemas, } from "../embedded-agent-runner/tool-schema-runtime.js";
import { filterProviderNormalizableTools, } from "../tool-schema-projection.js";
/** Builds the provider/runtime context passed into runtime-plan tool hooks. */
function runtimePlanToolContext(params) {
    return {
        workspaceDir: params.workspaceDir,
        modelApi: params.modelApi ?? undefined,
        model: params.model,
    };
}
// Normalizers may return cloned tool definitions. Preserve owner and private
// execution metadata so downstream dispatch keeps the same policy and result contract.
function copyRuntimeToolMetadata(source, target) {
    if (source === target) {
        return;
    }
    const catalogMode = source.catalogMode;
    if (catalogMode) {
        target.catalogMode = catalogMode;
    }
    if (source.outputSchema !== undefined) {
        target.outputSchema = source.outputSchema;
    }
    copyAgentToolMetadata(source, target);
}
// Duplicate names cannot be matched by map lookup alone, so same-index matches
// take precedence and unique-name fallback covers cloned arrays.
function preserveRuntimeToolMetadata(sourceTools, normalizedTools) {
    const sourcesByUniqueName = new Map();
    const duplicateNames = new Set();
    for (const source of sourceTools) {
        const name = source.name;
        if (sourcesByUniqueName.has(name)) {
            duplicateNames.add(name);
            sourcesByUniqueName.delete(name);
            continue;
        }
        if (!duplicateNames.has(name)) {
            sourcesByUniqueName.set(name, source);
        }
    }
    for (const [index, target] of normalizedTools.entries()) {
        const indexedSource = sourceTools[index];
        const source = indexedSource?.name === target.name ? indexedSource : sourcesByUniqueName.get(target.name);
        if (source) {
            copyRuntimeToolMetadata(source, target);
        }
    }
    return normalizedTools;
}
/** Normalizes tool schemas through a runtime plan or provider fallback policy. */
export function normalizeAgentRuntimeTools(params) {
    const planContext = runtimePlanToolContext(params);
    const normalizableToolProjection = filterProviderNormalizableTools(params.tools);
    params.onPreNormalizationSchemaDiagnostics?.(normalizableToolProjection.diagnostics, params.tools);
    // Projection owns this fresh array, so normalizers can mutate it without changing raw input.
    const normalizableTools = normalizableToolProjection.tools;
    const planNormalized = params.runtimePlan?.tools.normalize(normalizableTools, planContext);
    // Empty fallback input cannot gain provider-specific schema changes. Avoid loading a provider
    // runtime just to return the same empty list; runtime plans still receive their normal callback.
    const normalized = planNormalized ??
        (normalizableTools.length === 0
            ? normalizableTools
            : normalizeProviderToolSchemas({
                tools: normalizableTools,
                provider: params.provider,
                config: params.config,
                workspaceDir: params.workspaceDir,
                env: params.env ?? process.env,
                modelId: params.modelId,
                modelApi: params.modelApi,
                model: params.model,
                runtimeHandle: params.runtimeHandle,
                allowRuntimePluginLoad: params.allowProviderRuntimePluginLoad,
            }));
    const normalizedTools = Array.isArray(normalized) ? normalized : normalizableTools;
    return preserveRuntimeToolMetadata(normalizableTools, normalizedTools);
}
/** Emits runtime-plan or provider fallback diagnostics for normalized tools. */
export function logAgentRuntimeToolDiagnostics(params) {
    const planContext = runtimePlanToolContext(params);
    if (params.runtimePlan) {
        params.runtimePlan.tools.logDiagnostics(params.tools, planContext);
        return;
    }
    logProviderToolSchemaDiagnostics({
        tools: params.tools,
        provider: params.provider,
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env ?? process.env,
        modelId: params.modelId,
        modelApi: params.modelApi,
        model: params.model,
        runtimeHandle: params.runtimeHandle,
    });
}
