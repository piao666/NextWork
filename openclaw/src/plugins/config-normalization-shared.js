// Shares plugin config normalization helpers across control-plane paths.
import { normalizeArrayBackedTrimmedStringList } from "@openclaw/normalization-core/string-normalization";
import { normalizeChatChannelId } from "../channels/ids.js";
import { normalizeSlotValue, resolveSlotSelection } from "./slots.js";
/** Default plugin id normalizer for already-canonical ids. */
export const identityNormalizePluginId = (id) => id.trim();
function normalizeList(value, normalizePluginId) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value
        .map((entry) => (typeof entry === "string" ? normalizePluginId(entry) : ""))
        .filter(Boolean);
}
function normalizeHookTimeoutMs(value) {
    if (typeof value !== "number" ||
        !Number.isInteger(value) ||
        !Number.isFinite(value) ||
        value <= 0 ||
        value > 600000) {
        return undefined;
    }
    return value;
}
function normalizeHookTimeouts(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return undefined;
    }
    const normalized = {};
    for (const [hookName, timeoutMs] of Object.entries(value)) {
        const normalizedTimeoutMs = normalizeHookTimeoutMs(timeoutMs);
        if (normalizedTimeoutMs !== undefined) {
            normalized[hookName] = normalizedTimeoutMs;
        }
    }
    return Object.keys(normalized).length > 0 ? normalized : undefined;
}
function normalizePluginEntries(entries, normalizePluginId) {
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
        return {};
    }
    const normalized = {};
    for (const [key, value] of Object.entries(entries)) {
        const normalizedKey = normalizePluginId(key);
        if (!normalizedKey) {
            continue;
        }
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            normalized[normalizedKey] = {};
            continue;
        }
        const entry = value;
        const hooksRaw = entry.hooks;
        const hooks = hooksRaw && typeof hooksRaw === "object" && !Array.isArray(hooksRaw)
            ? {
                allowPromptInjection: hooksRaw
                    .allowPromptInjection,
                allowConversationAccess: hooksRaw
                    .allowConversationAccess,
                timeoutMs: normalizeHookTimeoutMs(hooksRaw.timeoutMs),
                timeouts: normalizeHookTimeouts(hooksRaw.timeouts),
            }
            : undefined;
        const normalizedHooks = hooks &&
            (typeof hooks.allowPromptInjection === "boolean" ||
                typeof hooks.allowConversationAccess === "boolean" ||
                hooks.timeoutMs !== undefined ||
                hooks.timeouts !== undefined)
            ? {
                ...(typeof hooks.allowPromptInjection === "boolean"
                    ? { allowPromptInjection: hooks.allowPromptInjection }
                    : {}),
                ...(typeof hooks.allowConversationAccess === "boolean"
                    ? { allowConversationAccess: hooks.allowConversationAccess }
                    : {}),
                ...(hooks.timeoutMs !== undefined ? { timeoutMs: hooks.timeoutMs } : {}),
                ...(hooks.timeouts !== undefined ? { timeouts: hooks.timeouts } : {}),
            }
            : undefined;
        const subagentRaw = entry.subagent;
        const subagent = subagentRaw && typeof subagentRaw === "object" && !Array.isArray(subagentRaw)
            ? {
                allowModelOverride: subagentRaw
                    .allowModelOverride,
                hasAllowedModelsConfig: Array.isArray(subagentRaw.allowedModels),
                allowedModels: Array.isArray(subagentRaw.allowedModels)
                    ? normalizeArrayBackedTrimmedStringList(subagentRaw.allowedModels)
                    : undefined,
            }
            : undefined;
        const normalizedSubagent = subagent &&
            (typeof subagent.allowModelOverride === "boolean" ||
                subagent.hasAllowedModelsConfig ||
                (Array.isArray(subagent.allowedModels) && subagent.allowedModels.length > 0))
            ? {
                ...(typeof subagent.allowModelOverride === "boolean"
                    ? { allowModelOverride: subagent.allowModelOverride }
                    : {}),
                ...(subagent.hasAllowedModelsConfig ? { hasAllowedModelsConfig: true } : {}),
                ...(Array.isArray(subagent.allowedModels) && subagent.allowedModels.length > 0
                    ? { allowedModels: subagent.allowedModels }
                    : {}),
            }
            : undefined;
        const llmRaw = entry.llm;
        const llm = llmRaw && typeof llmRaw === "object" && !Array.isArray(llmRaw)
            ? {
                allowModelOverride: llmRaw.allowModelOverride,
                hasAllowedModelsConfig: Array.isArray(llmRaw.allowedModels),
                allowedModels: Array.isArray(llmRaw.allowedModels)
                    ? normalizeArrayBackedTrimmedStringList(llmRaw.allowedModels)
                    : undefined,
                hasAllowedCompletionModelsConfig: Array.isArray(llmRaw.allowedCompletionModels),
                allowedCompletionModels: Array.isArray(llmRaw.allowedCompletionModels)
                    ? normalizeArrayBackedTrimmedStringList(llmRaw.allowedCompletionModels)
                    : undefined,
                allowAuthProfileOverride: llmRaw
                    .allowAuthProfileOverride,
                allowAgentIdOverride: llmRaw
                    .allowAgentIdOverride,
            }
            : undefined;
        const normalizedLlm = llm &&
            (typeof llm.allowModelOverride === "boolean" ||
                llm.hasAllowedModelsConfig ||
                (Array.isArray(llm.allowedModels) && llm.allowedModels.length > 0) ||
                llm.hasAllowedCompletionModelsConfig ||
                (Array.isArray(llm.allowedCompletionModels) && llm.allowedCompletionModels.length > 0) ||
                typeof llm.allowAuthProfileOverride === "boolean" ||
                typeof llm.allowAgentIdOverride === "boolean")
            ? {
                ...(typeof llm.allowModelOverride === "boolean"
                    ? { allowModelOverride: llm.allowModelOverride }
                    : {}),
                ...(llm.hasAllowedModelsConfig ? { hasAllowedModelsConfig: true } : {}),
                ...(Array.isArray(llm.allowedModels) && llm.allowedModels.length > 0
                    ? { allowedModels: llm.allowedModels }
                    : {}),
                ...(llm.hasAllowedCompletionModelsConfig
                    ? { hasAllowedCompletionModelsConfig: true }
                    : {}),
                ...(Array.isArray(llm.allowedCompletionModels) && llm.allowedCompletionModels.length > 0
                    ? { allowedCompletionModels: llm.allowedCompletionModels }
                    : {}),
                ...(typeof llm.allowAuthProfileOverride === "boolean"
                    ? { allowAuthProfileOverride: llm.allowAuthProfileOverride }
                    : {}),
                ...(typeof llm.allowAgentIdOverride === "boolean"
                    ? { allowAgentIdOverride: llm.allowAgentIdOverride }
                    : {}),
            }
            : undefined;
        normalized[normalizedKey] = {
            ...normalized[normalizedKey],
            enabled: typeof entry.enabled === "boolean" ? entry.enabled : normalized[normalizedKey]?.enabled,
            hooks: normalizedHooks ?? normalized[normalizedKey]?.hooks,
            subagent: normalizedSubagent ?? normalized[normalizedKey]?.subagent,
            llm: normalizedLlm ?? normalized[normalizedKey]?.llm,
            config: "config" in entry ? entry.config : normalized[normalizedKey]?.config,
        };
    }
    return normalized;
}
/** Normalizes plugin config while allowing callers to resolve aliases first. */
export function normalizePluginsConfigWithResolverCore(config, normalizePluginId = identityNormalizePluginId) {
    const memorySlot = resolveSlotSelection("memory", config?.slots?.memory);
    return {
        enabled: config?.enabled !== false,
        allow: normalizeList(config?.allow, normalizePluginId),
        deny: normalizeList(config?.deny, normalizePluginId),
        loadPaths: normalizeList(config?.load?.paths, identityNormalizePluginId),
        slots: {
            memory: memorySlot.kind === "off" ? null : memorySlot.pluginId,
            contextEngine: normalizeSlotValue(config?.slots?.contextEngine),
        },
        entries: normalizePluginEntries(config?.entries, normalizePluginId),
    };
}
export function isBundledChannelEnabledByChannelConfig(cfg, pluginId) {
    if (!cfg) {
        return false;
    }
    const channelId = normalizeChatChannelId(pluginId);
    if (!channelId) {
        return false;
    }
    const channels = cfg.channels;
    const entry = channels?.[channelId];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return false;
    }
    return entry.enabled === true;
}
