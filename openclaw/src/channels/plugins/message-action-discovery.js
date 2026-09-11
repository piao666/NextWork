/**
 * Channel message action discovery.
 *
 * Builds agent tool schema contributions from loaded or bundled channel action hooks.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { Type } from "typebox";
import { formatErrorMessage } from "../../infra/errors.js";
import { getPreparedMessageToolCatalog, } from "../../plugins/prepared-message-tool-catalog.js";
import { defaultRuntime } from "../../runtime.js";
import { normalizeAnyChannelId } from "../registry.js";
import { getChannelPlugin, getLoadedChannelPlugin, listChannelPlugins } from "./index.js";
import { resolveBundledChannelMessageToolDiscoveryAdapter, } from "./message-tool-api.js";
/** Lists message-action adapters from the caller's exact prepared registry. */
export const listMessageActionDiscoveryChannels = (preparedMessageToolCatalog) => (preparedMessageToolCatalog ?? getPreparedMessageToolCatalog())?.channels ?? listChannelPlugins();
const loggedMessageActionErrors = new Set();
/**
 * Normalizes a raw channel/provider id before consulting action discovery hooks.
 */
export function resolveMessageActionDiscoveryChannelId(raw) {
    return normalizeAnyChannelId(raw) ?? normalizeOptionalString(raw);
}
/**
 * Builds the context object passed to plugin message-tool discovery hooks.
 */
export function createMessageActionDiscoveryContext(params) {
    const currentChannelProvider = resolveMessageActionDiscoveryChannelId(params.channel ?? params.currentChannelProvider);
    return {
        cfg: params.cfg ?? {},
        currentChannelId: params.currentChannelId,
        currentChannelProvider,
        currentThreadTs: params.currentThreadTs,
        currentMessageId: params.currentMessageId,
        accountId: params.accountId,
        sessionKey: params.sessionKey,
        sessionId: params.sessionId,
        agentId: params.agentId,
        requesterSenderId: params.requesterSenderId,
        senderIsOwner: params.senderIsOwner,
    };
}
function logMessageActionError(params) {
    const message = formatErrorMessage(params.error);
    const key = `${params.pluginId}:${params.operation}:${message}`;
    // Discovery runs while building tool schemas, so log each plugin/error pair
    // once and let the agent continue with the remaining channel capabilities.
    if (loggedMessageActionErrors.has(key)) {
        return;
    }
    loggedMessageActionErrors.add(key);
    const stack = params.error instanceof Error && params.error.stack ? params.error.stack : null;
    defaultRuntime.error?.(`[message-action-discovery] ${params.pluginId}.actions.${params.operation} failed: ${stack ?? message}`);
}
function describeMessageToolSafely(params) {
    try {
        return params.describeMessageTool(params.context) ?? null;
    }
    catch (error) {
        logMessageActionError({
            pluginId: params.pluginId,
            operation: "describeMessageTool",
            error,
        });
        return null;
    }
}
/**
 * Normalizes plugin schema contributions into a list for merge callers.
 */
function normalizeToolSchemaContributions(value) {
    if (!value) {
        return [];
    }
    return Array.isArray(value) ? value : [value];
}
/**
 * Resolves media-source parameter names, optionally scoped to one action.
 */
function normalizeMessageToolMediaSourceParams(mediaSourceParams, action) {
    if (Array.isArray(mediaSourceParams)) {
        return mediaSourceParams;
    }
    if (!mediaSourceParams || typeof mediaSourceParams !== "object") {
        return [];
    }
    const scopedMediaSourceParams = mediaSourceParams;
    if (action) {
        const scoped = scopedMediaSourceParams[action];
        return Array.isArray(scoped) ? scoped : [];
    }
    return Object.values(scopedMediaSourceParams).flatMap((scoped) => Array.isArray(scoped) ? scoped : []);
}
/**
 * Finds the lightest available message-tool discovery adapter for one channel.
 */
export function resolveCurrentChannelMessageToolDiscoveryAdapter(channel, preparedMessageToolCatalog) {
    const channelId = resolveMessageActionDiscoveryChannelId(channel);
    if (!channelId) {
        return null;
    }
    const catalog = preparedMessageToolCatalog ?? getPreparedMessageToolCatalog();
    const prepared = catalog?.getChannel(channelId);
    if (prepared?.actions) {
        return { pluginId: prepared.id, actions: prepared.actions };
    }
    if (!catalog) {
        const loadedPlugin = getLoadedChannelPlugin(channelId);
        if (loadedPlugin?.actions) {
            return {
                pluginId: loadedPlugin.id,
                actions: loadedPlugin.actions,
            };
        }
    }
    // Prefer the bundled public artifact before full plugin materialization so
    // schema construction stays cheap on hot agent/tool paths.
    const bundledActions = resolveBundledChannelMessageToolDiscoveryAdapter(channelId);
    if (bundledActions) {
        return {
            pluginId: channelId,
            actions: bundledActions,
        };
    }
    const plugin = catalog
        ? undefined
        : getChannelPlugin(channelId);
    return plugin?.actions ? { pluginId: plugin.id, actions: plugin.actions } : null;
}
/**
 * Resolves one plugin's message action metadata with caller-selected fields.
 */
export function resolveMessageActionDiscoveryForPlugin(params) {
    const adapter = params.actions;
    if (!adapter) {
        return {
            actions: [],
            capabilities: [],
            schemaContributions: [],
            mediaSourceParams: [],
        };
    }
    const described = describeMessageToolSafely({
        pluginId: params.pluginId,
        context: params.context,
        describeMessageTool: adapter.describeMessageTool,
    });
    return {
        actions: params.includeActions && Array.isArray(described?.actions) ? [...described.actions] : [],
        capabilities: params.includeCapabilities && Array.isArray(described?.capabilities)
            ? described.capabilities
            : [],
        schemaContributions: params.includeSchema
            ? normalizeToolSchemaContributions(described?.schema)
            : [],
        mediaSourceParams: normalizeMessageToolMediaSourceParams(described?.mediaSourceParams, params.action),
    };
}
/**
 * Lists actions whose schemas do not block cross-channel tool usage.
 */
export function listCrossChannelSchemaSupportedMessageActions(params) {
    const channelId = resolveMessageActionDiscoveryChannelId(params.channel);
    if (!channelId) {
        return [];
    }
    const pluginActions = resolveCurrentChannelMessageToolDiscoveryAdapter(channelId, params.preparedMessageToolCatalog);
    if (!pluginActions?.actions) {
        return [];
    }
    const resolved = resolveMessageActionDiscoveryForPlugin({
        pluginId: pluginActions.pluginId,
        actions: pluginActions.actions,
        context: createMessageActionDiscoveryContext(params),
        includeActions: true,
        includeSchema: true,
    });
    const schemaBlockedActions = new Set();
    for (const contribution of resolved.schemaContributions) {
        // Current-channel-only schema params are not safe for cross-channel tool
        // calls unless the plugin explicitly leaves an action without that schema.
        if ((contribution.visibility ?? "current-channel") !== "current-channel") {
            continue;
        }
        if (!Object.hasOwn(contribution, "actions")) {
            return [];
        }
        const actions = contribution.actions;
        if (!Array.isArray(actions)) {
            return [];
        }
        if (actions.length === 0) {
            continue;
        }
        for (const action of actions) {
            schemaBlockedActions.add(action);
        }
    }
    return resolved.actions.filter((action) => !schemaBlockedActions.has(action));
}
/**
 * Merges schema properties while preserving the first plugin to define a key.
 */
function mergeToolSchemaProperties(target, source) {
    if (!source) {
        return;
    }
    for (const [name, schema] of Object.entries(source)) {
        if (name in target) {
            continue;
        }
        // Message-tool params dispatch on `action`; no contributed property may be
        // object-level required. Type.Object treats schemas missing typebox's
        // non-enumerable `~optional` marker (plain JSON or cloned/serialized plugin
        // schemas) as required, which fails validation for every message call.
        target[name] = Type.IsOptional(schema) ? schema : Type.Optional(schema);
    }
}
/**
 * Resolves extra message-tool schema properties from channel discovery hooks.
 */
export function resolveChannelMessageToolSchemaProperties(params) {
    const properties = {};
    const currentChannel = resolveMessageActionDiscoveryChannelId(params.channel);
    const discoveryBase = createMessageActionDiscoveryContext(params);
    // Account IDs belong to the current provider. Other plugins must discover
    // schemas from their configured-account union, not a foreign account name.
    const contextForPlugin = (pluginId) => ({
        ...discoveryBase,
        accountId: !currentChannel || resolveMessageActionDiscoveryChannelId(pluginId) === currentChannel
            ? params.accountId
            : undefined,
    });
    const seenPluginIds = new Set();
    const channels = listMessageActionDiscoveryChannels(params.preparedMessageToolCatalog);
    for (const plugin of channels) {
        if (!plugin.actions) {
            continue;
        }
        seenPluginIds.add(plugin.id);
        for (const contribution of resolveMessageActionDiscoveryForPlugin({
            pluginId: plugin.id,
            actions: plugin.actions,
            context: contextForPlugin(plugin.id),
            includeSchema: true,
        }).schemaContributions) {
            const visibility = contribution.visibility ?? "current-channel";
            if (currentChannel) {
                if (visibility === "all-configured" || plugin.id === currentChannel) {
                    mergeToolSchemaProperties(properties, contribution.properties);
                }
                continue;
            }
            mergeToolSchemaProperties(properties, contribution.properties);
        }
    }
    if (currentChannel && !seenPluginIds.has(currentChannel)) {
        // The active channel may be bundled but not configured/registered yet; use
        // its lightweight discovery artifact so current-channel schemas still work.
        const currentActions = resolveCurrentChannelMessageToolDiscoveryAdapter(currentChannel, params.preparedMessageToolCatalog);
        if (currentActions?.actions) {
            for (const contribution of resolveMessageActionDiscoveryForPlugin({
                pluginId: currentActions.pluginId,
                actions: currentActions.actions,
                context: contextForPlugin(currentActions.pluginId),
                includeSchema: true,
            }).schemaContributions) {
                const visibility = contribution.visibility ?? "current-channel";
                if (visibility === "all-configured" || currentActions.pluginId === currentChannel) {
                    mergeToolSchemaProperties(properties, contribution.properties);
                }
            }
        }
    }
    return properties;
}
/**
 * Resolves tool parameter names that should be treated as media source selectors.
 */
export function resolveChannelMessageToolMediaSourceParamKeys(params) {
    const pluginActions = resolveCurrentChannelMessageToolDiscoveryAdapter(params.channel, params.preparedMessageToolCatalog);
    if (!pluginActions) {
        return [];
    }
    const described = resolveMessageActionDiscoveryForPlugin({
        pluginId: pluginActions.pluginId,
        actions: pluginActions.actions,
        context: createMessageActionDiscoveryContext(params),
        action: params.action,
        includeSchema: false,
    });
    return uniqueStrings(described.mediaSourceParams);
}
/**
 * Returns whether any registered channel advertises a message capability.
 */
export function channelSupportsMessageCapability(cfg, capability, preparedMessageToolCatalog) {
    const discoveredCapabilities = listMessageActionDiscoveryChannels(preparedMessageToolCatalog).map((plugin) => resolveMessageActionDiscoveryForPlugin({
        pluginId: plugin.id,
        actions: plugin.actions,
        context: { cfg },
        includeCapabilities: true,
    }).capabilities);
    return discoveredCapabilities.some((pluginCapabilities) => pluginCapabilities.includes(capability));
}
/**
 * Returns whether the current channel advertises a message capability.
 */
export function channelSupportsMessageCapabilityForChannel(params, capability) {
    const pluginActions = resolveCurrentChannelMessageToolDiscoveryAdapter(params.channel, params.preparedMessageToolCatalog);
    if (!pluginActions) {
        return false;
    }
    return resolveMessageActionDiscoveryForPlugin({
        pluginId: pluginActions.pluginId,
        actions: pluginActions.actions,
        context: createMessageActionDiscoveryContext(params),
        includeCapabilities: true,
    }).capabilities.includes(capability);
}
