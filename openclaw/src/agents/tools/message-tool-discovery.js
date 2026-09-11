import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { sortUniqueStrings, uniqueValues } from "@openclaw/normalization-core/string-normalization";
import { getChannelPlugin, getLoadedChannelPlugin, listChannelPlugins, } from "../../channels/plugins/index.js";
import { channelSupportsMessageCapability, channelSupportsMessageCapabilityForChannel, listCrossChannelSchemaSupportedMessageActions, resolveChannelMessageToolSchemaProperties, } from "../../channels/plugins/message-action-discovery.js";
import { resolveAllowedMessageActions } from "../../infra/outbound/outbound-policy.js";
import { normalizeAccountId, parseSessionDeliveryRoute } from "../../routing/session-key.js";
import { INTERNAL_MESSAGE_CHANNEL, normalizeMessageChannel } from "../../utils/message-channel.js";
import { listAllChannelSupportedActions, listChannelSupportedActions } from "../channel-tools.js";
import { appendMessageToolReadHint, appendMessageToolVisibleReplyHint, } from "./message-tool-description.js";
import { buildMessageToolSchemaFromActions } from "./message-tool-schema-scoping.js";
import { MESSAGE_TOOL_SCHEMA_BUILDERS } from "./message-tool-schema.js";
function formatSessionDeliveryTarget(channel, peerKind, to) {
    return (peerKind === "direct" || peerKind === "dm") &&
        getChannelPlugin(channel)?.messaging?.directTargetStyle === "user-prefixed"
        ? `user:${to}`
        : to;
}
function resolveSessionDeliveryChatType(peerKind) {
    if (peerKind === "direct" || peerKind === "dm") {
        return "direct";
    }
    if (peerKind === "group" || peerKind === "channel") {
        return peerKind;
    }
    return undefined;
}
function inferDeliveryFromSessionKey(sessionKey) {
    const route = parseSessionDeliveryRoute(sessionKey);
    if (!route) {
        return null;
    }
    const channel = normalizeMessageChannel(route.channel);
    if (!channel || channel === INTERNAL_MESSAGE_CHANNEL) {
        return null;
    }
    const accountId = route.accountId ? resolveAgentAccountId(route.accountId) : undefined;
    return {
        accountId,
        channel,
        chatType: resolveSessionDeliveryChatType(route.peerKind),
        threadId: route.threadId,
        to: formatSessionDeliveryTarget(channel, route.peerKind, route.peerId),
    };
}
export function resolveEffectiveCurrentChannelContext(options) {
    const currentChannelProvider = options?.currentChannelProvider;
    const currentChannelId = options?.currentChannelId;
    const sessionDelivery = normalizeMessageChannel(currentChannelProvider) === INTERNAL_MESSAGE_CHANNEL
        ? inferDeliveryFromSessionKey(options?.agentSessionKey)
        : null;
    if (!sessionDelivery?.to) {
        return {
            currentChannelProvider,
            currentChannelId,
            currentChatType: options?.currentChatType,
            currentMessagingTarget: options?.currentMessagingTarget,
        };
    }
    return {
        accountId: sessionDelivery.accountId,
        currentChannelProvider: sessionDelivery.channel,
        currentChannelId: sessionDelivery.to,
        currentChatType: sessionDelivery.chatType,
        currentMessagingTarget: sessionDelivery.to,
        currentThreadTs: sessionDelivery.threadId,
    };
}
function buildMessageActionDiscoveryInput(params, channel) {
    return {
        cfg: params.cfg,
        ...(channel ? { channel } : {}),
        currentChannelId: params.currentChannelId,
        currentThreadTs: params.currentThreadTs,
        currentMessageId: params.currentMessageId,
        accountId: params.currentAccountId,
        sessionKey: params.sessionKey,
        sessionId: params.sessionId,
        agentId: params.agentId,
        requesterSenderId: params.requesterSenderId,
        senderIsOwner: params.senderIsOwner,
        preparedMessageToolCatalog: params.preparedMessageToolCatalog,
    };
}
function resolveMessageToolSchemaActions(params) {
    const currentChannel = normalizeMessageChannel(params.currentChannelProvider);
    if (currentChannel) {
        const scopedActions = listChannelSupportedActions(buildMessageActionDiscoveryInput(params, currentChannel));
        const allActions = new Set(["send", ...scopedActions]);
        // Include actions from other configured channels so isolated/cron agents
        // can invoke cross-channel actions without validation errors.
        const channels = params.preparedMessageToolCatalog?.channels ?? listChannelPlugins();
        for (const plugin of channels) {
            if (plugin.id === currentChannel) {
                continue;
            }
            for (const action of listCrossChannelSchemaSupportedMessageActions(buildMessageActionDiscoveryInput(params, plugin.id))) {
                allActions.add(action);
            }
        }
        return Array.from(allActions);
    }
    return listAllMessageToolActions(params);
}
export function resolveMessageToolActionSchemaActions(params) {
    const discoveredActions = resolveMessageToolSchemaActions(params);
    const allowedActions = resolveAllowedMessageActions({
        cfg: params.cfg,
        agentId: params.agentId,
    });
    if (!allowedActions) {
        return discoveredActions;
    }
    const allow = new Set(allowedActions);
    const filtered = discoveredActions.filter((action) => allow.has(action));
    return filtered.length > 0 ? filtered : allowedActions;
}
function listAllMessageToolActions(params) {
    const pluginActions = listAllChannelSupportedActions(buildMessageActionDiscoveryInput(params));
    return uniqueValues(["send", "broadcast", ...pluginActions]);
}
function resolveIncludeCapability(params, capability) {
    const currentChannel = normalizeMessageChannel(params.currentChannelProvider);
    if (currentChannel) {
        return channelSupportsMessageCapabilityForChannel(buildMessageActionDiscoveryInput(params, currentChannel), capability);
    }
    return channelSupportsMessageCapability(params.cfg, capability, params.preparedMessageToolCatalog);
}
function resolveIncludePresentation(params) {
    return resolveIncludeCapability(params, "presentation");
}
function resolveIncludeDeliveryPin(params) {
    return resolveIncludeCapability(params, "delivery-pin");
}
function resolveIncludeBestEffort(params) {
    const currentChannel = normalizeMessageChannel(params.currentChannelProvider);
    if (!currentChannel) {
        return false;
    }
    const prepared = params.preparedMessageToolCatalog?.getChannel(currentChannel);
    if (params.preparedMessageToolCatalog) {
        // The prepared catalog is the exact runtime-registry generation for this
        // turn. A missing channel is an authoritative absence, not permission to
        // rediscover bundled plugins on the request path.
        return prepared?.reconcilesUnknownSend ?? false;
    }
    const adapter = getLoadedChannelPlugin(currentChannel)
        ?.message ??
        getChannelPlugin(currentChannel)?.message;
    return (adapter?.durableFinal?.capabilities?.reconcileUnknownSend === true &&
        typeof adapter.durableFinal.reconcileUnknownSend === "function");
}
export function buildMessageToolSchema(params, actions) {
    const includePresentation = resolveIncludePresentation(params);
    const includeDeliveryPin = resolveIncludeDeliveryPin(params);
    const includeBestEffort = resolveIncludeBestEffort(params);
    const extraProperties = resolveChannelMessageToolSchemaProperties(buildMessageActionDiscoveryInput(params, normalizeMessageChannel(params.currentChannelProvider) ?? undefined));
    return buildMessageToolSchemaFromActions(actions.length > 0 ? actions : ["send"], {
        includePresentation,
        includeDeliveryPin,
        includeBestEffort,
        scopeToActions: normalizeMessageChannel(params.currentChannelProvider) !== undefined,
        extraProperties,
    }, MESSAGE_TOOL_SCHEMA_BUILDERS);
}
export function resolveAgentAccountId(value) {
    const trimmed = normalizeOptionalString(value);
    if (!trimmed) {
        return undefined;
    }
    return normalizeAccountId(trimmed);
}
export function buildMessageToolDescription(actions, sourceReplyDeliveryMode, requireExplicitTarget) {
    const baseDescription = "Send/manage channel messages.";
    if (actions && actions.length > 0) {
        const sortedActions = sortUniqueStrings(actions);
        return appendMessageToolReadHint(appendMessageToolVisibleReplyHint(`${baseDescription} Supports actions: ${sortedActions.join(", ")}.`, sourceReplyDeliveryMode, requireExplicitTarget), sortedActions);
    }
    return appendMessageToolVisibleReplyHint(`${baseDescription} Action families (availability depends on the channel): sending/editing/unsend, reactions, polls, pins, threads, file upload/download, moderation (timeout/kick/ban), roles, channel + category management, profile/presence.`, sourceReplyDeliveryMode, requireExplicitTarget);
}
