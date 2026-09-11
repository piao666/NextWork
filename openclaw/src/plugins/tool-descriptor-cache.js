import { resolveRuntimeConfigCacheKey } from "../config/runtime-snapshot.js";
import { pruneMapToMaxSize } from "../infra/map-size.js";
import { registerPluginMetadataProcessMemoLifecycleClear } from "./plugin-metadata-lifecycle.js";
const PLUGIN_TOOL_DESCRIPTOR_CACHE_VERSION = 3;
const PLUGIN_TOOL_DESCRIPTOR_CACHE_LIMIT = 256;
export const pluginToolDescriptorCacheState = {
    descriptors: new Map(),
    objectIds: new WeakMap(),
    nextObjectId: 1,
    runtimeRegistries: new WeakMap(),
};
function clearPluginToolDescriptorCache() {
    pluginToolDescriptorCacheState.descriptors.clear();
    pluginToolDescriptorCacheState.objectIds = new WeakMap();
    pluginToolDescriptorCacheState.nextObjectId = 1;
    pluginToolDescriptorCacheState.runtimeRegistries = new WeakMap();
}
// Plugin source and retained registries stay stable until their metadata lifecycle is retired.
registerPluginMetadataProcessMemoLifecycleClear(clearPluginToolDescriptorCache);
/** Creates a memo table for config cache keys reused across descriptor cache calls. */
export function createPluginToolDescriptorConfigCacheKeyMemo() {
    return new WeakMap();
}
function getDescriptorCacheObjectId(value) {
    if (!value) {
        return null;
    }
    const existing = pluginToolDescriptorCacheState.objectIds.get(value);
    if (existing !== undefined) {
        return existing;
    }
    const next = pluginToolDescriptorCacheState.nextObjectId++;
    pluginToolDescriptorCacheState.objectIds.set(value, next);
    return next;
}
function stripDescriptorVolatileConfigFields(value) {
    if (typeof value !== "object") {
        return value;
    }
    if (!("meta" in value) && !("wizard" in value)) {
        return value;
    }
    const { meta: _meta, wizard: _wizard, ...stableConfig } = value;
    return stableConfig;
}
function getDescriptorConfigCacheKey(value, memo) {
    if (!value) {
        return null;
    }
    const cached = memo?.get(value);
    if (cached !== undefined) {
        return cached;
    }
    let resolved;
    try {
        resolved = resolveRuntimeConfigCacheKey(stripDescriptorVolatileConfigFields(value));
    }
    catch {
        resolved = getDescriptorCacheObjectId(value);
    }
    memo?.set(value, resolved);
    return resolved;
}
function buildDescriptorContextCacheKey(params) {
    const { ctx } = params;
    return JSON.stringify({
        config: getDescriptorConfigCacheKey(ctx.config, params.configCacheKeyMemo),
        runtimeConfig: getDescriptorConfigCacheKey(ctx.runtimeConfig, params.configCacheKeyMemo),
        currentRuntimeConfig: getDescriptorConfigCacheKey(params.currentRuntimeConfig, params.configCacheKeyMemo),
        fsPolicy: ctx.fsPolicy ?? null,
        workspaceDir: ctx.workspaceDir ?? null,
        agentDir: ctx.agentDir ?? null,
        agentId: ctx.agentId ?? null,
        activeModel: ctx.activeModel ?? null,
        browser: ctx.browser ?? null,
        messageChannel: ctx.messageChannel ?? null,
        agentAccountId: ctx.agentAccountId ?? null,
        nativeChannelId: ctx.nativeChannelId ?? null,
        deliveryContext: ctx.deliveryContext ?? null,
        deliveryAvailable: ctx.delivery !== undefined,
        requesterSenderId: ctx.requesterSenderId ?? null,
        senderIsOwner: ctx.senderIsOwner ?? null,
        sandboxed: ctx.sandboxed ?? null,
    });
}
export function buildPluginToolDescriptorCacheKey(params) {
    return JSON.stringify({
        version: PLUGIN_TOOL_DESCRIPTOR_CACHE_VERSION,
        pluginId: params.pluginId,
        source: params.source,
        rootDir: params.rootDir ?? null,
        contractToolNames: [...params.contractToolNames].toSorted(),
        clientCaps: [...(params.clientCaps ?? [])].toSorted(),
        context: buildDescriptorContextCacheKey({
            ctx: params.ctx,
            currentRuntimeConfig: params.currentRuntimeConfig,
            configCacheKeyMemo: params.configCacheKeyMemo,
        }),
    });
}
function asJsonObject(value) {
    return value;
}
export function capturePluginToolDescriptor(params) {
    const label = params.tool.label;
    const title = typeof label === "string" && label.trim() ? label.trim() : undefined;
    return {
        ...(params.tool.displaySummary ? { displaySummary: params.tool.displaySummary } : {}),
        ...(params.tool.requiredClientCaps
            ? { requiredClientCaps: [...params.tool.requiredClientCaps] }
            : {}),
        ...(params.tool.resultContentSource
            ? { resultContentSource: params.tool.resultContentSource }
            : {}),
        optional: params.optional,
        descriptor: {
            name: params.tool.name,
            ...(title ? { title } : {}),
            description: params.tool.description,
            inputSchema: asJsonObject(params.tool.parameters),
            ...(params.tool.outputSchema ? { outputSchema: asJsonObject(params.tool.outputSchema) } : {}),
            owner: { kind: "plugin", pluginId: params.pluginId },
            executor: { kind: "plugin", pluginId: params.pluginId, toolName: params.tool.name },
        },
    };
}
export function readCachedPluginToolDescriptors(cacheKey) {
    return pluginToolDescriptorCacheState.descriptors.get(cacheKey);
}
export function writeCachedPluginToolDescriptors(params) {
    if (!pluginToolDescriptorCacheState.descriptors.has(params.cacheKey) &&
        pluginToolDescriptorCacheState.descriptors.size >= PLUGIN_TOOL_DESCRIPTOR_CACHE_LIMIT) {
        pruneMapToMaxSize(pluginToolDescriptorCacheState.descriptors, PLUGIN_TOOL_DESCRIPTOR_CACHE_LIMIT - 1);
    }
    pluginToolDescriptorCacheState.descriptors.set(params.cacheKey, [...params.descriptors]);
}
