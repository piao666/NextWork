import { finiteSecondsToTimerSafeMilliseconds } from "@openclaw/normalization-core/number-coercion";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { applyProviderResolvedTransportWithPlugin, buildProviderUnknownModelHintWithPlugin, normalizeProviderResolvedModelWithPlugin, normalizeProviderTransportWithPlugin, prepareProviderDynamicModel, runProviderDynamicModel, shouldPreferProviderRuntimeResolvedModel, } from "../../plugins/provider-runtime.js";
import { canonicalizeOpenAIModelId } from "../openai-routing.js";
import { inheritModelProviderRequestRouteFacts } from "../provider-request-config.js";
import { normalizeResolvedTransportApi, resolveProviderModelInput, } from "./model.inline-provider.js";
import { normalizeResolvedProviderModel } from "./model.provider-normalization.js";
const TARGET_PROVIDER_RUNTIME_HOOKS = {
    buildProviderUnknownModelHintWithPlugin,
    prepareProviderDynamicModel,
    runProviderDynamicModel,
    shouldPreferProviderRuntimeResolvedModel,
    normalizeProviderResolvedModelWithPlugin,
    // Target-provider resolution keeps owner hooks, but avoids broad
    // cross-provider hooks that can load unrelated bundled provider runtimes.
    applyProviderResolvedTransportWithPlugin: () => undefined,
    normalizeProviderTransportWithPlugin: () => undefined,
};
export const DEFAULT_PROVIDER_RUNTIME_HOOKS = {
    ...TARGET_PROVIDER_RUNTIME_HOOKS,
    applyProviderResolvedTransportWithPlugin,
    normalizeProviderTransportWithPlugin,
};
const STATIC_PROVIDER_RUNTIME_HOOKS = {
    applyProviderResolvedTransportWithPlugin: () => undefined,
    buildProviderUnknownModelHintWithPlugin: () => undefined,
    prepareProviderDynamicModel: async () => { },
    runProviderDynamicModel: () => undefined,
    normalizeProviderResolvedModelWithPlugin: () => undefined,
    normalizeProviderTransportWithPlugin: () => undefined,
};
const SKIP_AGENT_DISCOVERY_PROVIDER_RUNTIME_HOOKS = {
    // skipAgentDiscovery is the lean path used before agent discovery/models.json has run.
    ...TARGET_PROVIDER_RUNTIME_HOOKS,
};
export function resolveRuntimeHooks(params) {
    if (params?.skipProviderRuntimeHooks) {
        return STATIC_PROVIDER_RUNTIME_HOOKS;
    }
    if (params?.runtimeHooks) {
        return params.runtimeHooks;
    }
    if (params?.skipAgentDiscovery) {
        return SKIP_AGENT_DISCOVERY_PROVIDER_RUNTIME_HOOKS;
    }
    return DEFAULT_PROVIDER_RUNTIME_HOOKS;
}
function canonicalizeLegacyResolvedModel(params) {
    const canonicalModelId = canonicalizeOpenAIModelId(params.provider, params.model.id);
    if (canonicalModelId === params.model.id) {
        return params.model;
    }
    return {
        ...params.model,
        id: canonicalModelId,
        name: canonicalizeOpenAIModelId(params.provider, params.model.name) === canonicalModelId
            ? canonicalModelId
            : params.model.name,
    };
}
function applyResolvedTransportFallback(params) {
    const normalized = params.runtimeHooks.normalizeProviderTransportWithPlugin({
        provider: params.provider,
        config: params.cfg,
        workspaceDir: params.workspaceDir,
        modelId: params.model.id,
        context: {
            config: params.cfg,
            workspaceDir: params.workspaceDir,
            provider: params.provider,
            modelId: params.model.id,
            api: params.model.api,
            baseUrl: params.model.baseUrl,
        },
    });
    if (!normalized) {
        return undefined;
    }
    const nextApi = normalizeResolvedTransportApi(normalized.api) ?? params.model.api;
    const nextBaseUrl = normalized.baseUrl ?? params.model.baseUrl;
    if (nextApi === params.model.api && nextBaseUrl === params.model.baseUrl) {
        return undefined;
    }
    return {
        ...params.model,
        api: nextApi,
        baseUrl: nextBaseUrl,
    };
}
export function normalizeResolvedModel(params) {
    const normalizeModelCost = (cost) => {
        if (!cost || typeof cost !== "object" || Array.isArray(cost)) {
            return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        }
        const record = cost;
        const input = typeof record.input === "number" && Number.isFinite(record.input) ? record.input : 0;
        const output = typeof record.output === "number" && Number.isFinite(record.output) ? record.output : 0;
        const cacheRead = typeof record.cacheRead === "number" && Number.isFinite(record.cacheRead)
            ? record.cacheRead
            : 0;
        const cacheWrite = typeof record.cacheWrite === "number" && Number.isFinite(record.cacheWrite)
            ? record.cacheWrite
            : 0;
        if (input === record.input &&
            output === record.output &&
            cacheRead === record.cacheRead &&
            cacheWrite === record.cacheWrite) {
            return record;
        }
        return { ...cost, input, output, cacheRead, cacheWrite };
    };
    const normalizedInputModel = {
        ...params.model,
        input: resolveProviderModelInput({
            provider: params.provider,
            modelId: params.model.id,
            modelName: params.model.name,
            input: params.model.input,
        }),
        cost: normalizeModelCost(params.model.cost),
    };
    const runtimeHooks = params.runtimeHooks ?? DEFAULT_PROVIDER_RUNTIME_HOOKS;
    const pluginNormalized = runtimeHooks.normalizeProviderResolvedModelWithPlugin({
        provider: params.provider,
        config: params.cfg,
        workspaceDir: params.workspaceDir,
        context: {
            config: params.cfg,
            agentDir: params.agentDir,
            workspaceDir: params.workspaceDir,
            provider: params.provider,
            modelId: normalizedInputModel.id,
            model: normalizedInputModel,
        },
    });
    const transportNormalized = runtimeHooks.applyProviderResolvedTransportWithPlugin?.({
        provider: params.provider,
        config: params.cfg,
        workspaceDir: params.workspaceDir,
        context: {
            config: params.cfg,
            agentDir: params.agentDir,
            workspaceDir: params.workspaceDir,
            provider: params.provider,
            modelId: normalizedInputModel.id,
            model: (pluginNormalized ?? normalizedInputModel),
        },
    });
    const fallbackTransportNormalized = transportNormalized ??
        applyResolvedTransportFallback({
            provider: params.provider,
            cfg: params.cfg,
            workspaceDir: params.workspaceDir,
            runtimeHooks,
            model: pluginNormalized ?? normalizedInputModel,
        });
    const normalizedModel = normalizeResolvedProviderModel({
        provider: params.provider,
        model: fallbackTransportNormalized ?? pluginNormalized ?? normalizedInputModel,
    });
    // Rebuilding provider hooks may drop the host-prepared timeout. Restore it
    // only when the final model does not declare a provider-owned override.
    const modelWithProviderTimeout = normalizedModel.requestTimeoutMs === undefined &&
        normalizedInputModel.requestTimeoutMs !== undefined
        ? { ...normalizedModel, requestTimeoutMs: normalizedInputModel.requestTimeoutMs }
        : normalizedModel;
    return inheritModelProviderRequestRouteFacts(params.model, canonicalizeLegacyResolvedModel({
        provider: params.provider,
        model: modelWithProviderTimeout,
    }));
}
export function resolveProviderTransport(params) {
    const runtimeHooks = params.runtimeHooks ?? DEFAULT_PROVIDER_RUNTIME_HOOKS;
    const normalized = runtimeHooks.normalizeProviderTransportWithPlugin({
        provider: params.provider,
        ...(params.modelId ? { modelId: params.modelId } : {}),
        config: params.cfg,
        workspaceDir: params.workspaceDir,
        context: {
            config: params.cfg,
            workspaceDir: params.workspaceDir,
            provider: params.provider,
            ...(params.modelId ? { modelId: params.modelId } : {}),
            api: params.api,
            baseUrl: params.baseUrl,
        },
    });
    return {
        api: normalizeResolvedTransportApi(normalized?.api ?? params.api),
        baseUrl: normalized?.baseUrl ?? params.baseUrl,
    };
}
export function normalizeTransportBaseUrl(baseUrl) {
    return normalizeOptionalString(baseUrl);
}
export function resolveProviderRequestTimeoutMs(timeoutSeconds) {
    return finiteSecondsToTimerSafeMilliseconds(timeoutSeconds, { floorSeconds: true });
}
