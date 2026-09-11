/**
 * Canonical conversation resolution for command and inbound channel flows.
 * This module turns channel targets, thread ids, aliases, and plugin hooks into stable binding ids.
 */
import { normalizeLowercaseStringOrEmpty, normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { resolveTargetPrefixedChannel, stripOutboundTargetKindPrefix, stripTargetProviderPrefix, stripTargetTopicSuffix, } from "../infra/outbound/channel-target-prefix.js";
import { resolveConversationIdFromTargets } from "../infra/outbound/conversation-id.js";
import { normalizeConversationTargetRef } from "../infra/outbound/session-binding-normalization.js";
import { stringifyRouteThreadId } from "../plugin-sdk/channel-route.js";
import { getActivePluginChannelRegistry } from "../plugins/runtime.js";
import { getLoadedChannelPlugin, normalizeChannelId } from "./plugins/index.js";
import { resolveBundledChannelThreadBindingDefaultPlacement, resolveBundledChannelThreadBindingInboundConversation, } from "./plugins/thread-binding-api.js";
import { normalizeAnyChannelId } from "./registry.js";
const CANONICAL_TARGET_PREFIXES = ["user:", "spaces/"];
function resolveChannelId(raw) {
    const normalizedRaw = normalizeOptionalString(raw);
    if (!normalizedRaw) {
        return null;
    }
    return (normalizeAnyChannelId(normalizedRaw) ??
        normalizeChannelId(normalizedRaw) ??
        normalizeOptionalLowercaseString(normalizedRaw) ??
        null);
}
function getActiveRegistryChannelPlugin(rawChannel) {
    const normalized = normalizeAnyChannelId(rawChannel) ?? normalizeOptionalString(rawChannel);
    if (!normalized) {
        return undefined;
    }
    return getActivePluginChannelRegistry()?.channels.find((entry) => entry.plugin.id === normalized)
        ?.plugin;
}
function getRuntimeChannelPluginCandidates(channel) {
    const candidates = [
        getActiveRegistryChannelPlugin(channel),
        getLoadedChannelPlugin(channel),
    ].filter((plugin) => Boolean(plugin));
    return [...new Map(candidates.map((plugin) => [plugin.id, plugin])).values()];
}
function resolveRuntimeChannelPlugin(channel) {
    return getRuntimeChannelPluginCandidates(channel)[0];
}
function shouldDefaultParentConversationToSelf(plugin) {
    return plugin?.bindings?.selfParentConversationByDefault === true;
}
function normalizeResolutionTarget(params) {
    const conversationId = normalizeOptionalString(params.conversation?.conversationId);
    if (!conversationId) {
        return null;
    }
    const parentConversationId = normalizeOptionalString(params.conversation?.parentConversationId);
    const defaultParentToSelf = shouldDefaultParentConversationToSelf(params.plugin) &&
        !params.threadId &&
        !parentConversationId;
    const normalized = normalizeConversationTargetRef({
        conversationId,
        parentConversationId: defaultParentToSelf ? conversationId : parentConversationId,
    });
    const normalizedParentConversationId = defaultParentToSelf
        ? normalized.conversationId
        : normalized.parentConversationId;
    const placementHint = params.includePlacementHint === false
        ? undefined
        : resolveChannelDefaultBindingPlacement(params.channel);
    return {
        canonical: {
            channel: params.channel,
            accountId: params.accountId,
            conversationId: normalized.conversationId,
            ...(normalizedParentConversationId
                ? { parentConversationId: normalizedParentConversationId }
                : {}),
        },
        ...(params.threadId ? { threadId: params.threadId } : {}),
        ...(placementHint ? { placementHint } : {}),
        source: params.source,
    };
}
function resolveBindingAccountId(params) {
    return (normalizeOptionalString(params.rawAccountId) ||
        normalizeOptionalString(params.plugin?.config.defaultAccountId?.(params.cfg)) ||
        "default");
}
function resolveFallbackConversationTargetId(params) {
    const { allowNumericTopicShorthand = false } = params;
    const target = normalizeOptionalString(params.rawTarget);
    if (!target) {
        return undefined;
    }
    const withoutKind = stripOutboundTargetKindPrefix(target);
    const withoutTopic = params.preserveExplicitTopicSuffix && /:topic:/iu.test(withoutKind)
        ? withoutKind
        : stripTargetTopicSuffix(withoutKind, {
            allowNumericShorthand: allowNumericTopicShorthand,
        });
    return (resolveConversationIdFromTargets({
        targets: [withoutTopic],
    }) ??
        (withoutTopic !== target ? withoutTopic : undefined) ??
        resolveConversationIdFromTargets({
            targets: [target],
        }));
}
function resolveChannelTargetId(params) {
    const target = normalizeOptionalString(params.target);
    if (!target) {
        return undefined;
    }
    const messaging = resolveRuntimeChannelPlugin(params.channel)?.messaging;
    const lower = normalizeLowercaseStringOrEmpty(target);
    const channelPrefix = `${params.channel}:`;
    if (lower.startsWith(channelPrefix)) {
        return resolveChannelTargetId({
            channel: params.channel,
            target: target.slice(channelPrefix.length),
            preserveExplicitTopicSuffix: params.preserveExplicitTopicSuffix,
        });
    }
    if (CANONICAL_TARGET_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
        return target;
    }
    const prefixedChannel = resolveTargetPrefixedChannel(target);
    if (!prefixedChannel || prefixedChannel !== params.channel) {
        const explicitConversationId = resolveFallbackConversationTargetId({
            rawTarget: target,
            allowNumericTopicShorthand: messaging?.numericTopicShorthand === true,
            preserveExplicitTopicSuffix: params.preserveExplicitTopicSuffix,
        });
        if (explicitConversationId) {
            return explicitConversationId;
        }
    }
    const normalizedTarget = normalizeOptionalString(messaging?.normalizeTarget?.(target));
    if (normalizedTarget) {
        const withoutProvider = stripTargetProviderPrefix(normalizedTarget, params.channel);
        const conversationId = resolveFallbackConversationTargetId({
            rawTarget: withoutProvider,
            allowNumericTopicShorthand: messaging?.numericTopicShorthand === true,
            preserveExplicitTopicSuffix: params.preserveExplicitTopicSuffix,
        });
        return conversationId || withoutProvider || normalizedTarget;
    }
    return target;
}
function buildThreadingContext(params) {
    const to = normalizeOptionalString(params.originatingTo) ?? normalizeOptionalString(params.fallbackTo);
    return {
        ...(to ? { To: to } : {}),
        ...(params.from ? { From: params.from } : {}),
        ...(params.chatType ? { ChatType: params.chatType } : {}),
        ...(params.threadId ? { MessageThreadId: params.threadId } : {}),
        ...(params.nativeChannelId ? { NativeChannelId: params.nativeChannelId } : {}),
    };
}
/**
 * Resolves whether top-level bindings default to the current conversation or a child thread.
 */
export function resolveChannelDefaultBindingPlacement(rawChannel) {
    const channel = resolveChannelId(rawChannel);
    if (!channel) {
        return undefined;
    }
    const pluginPlacement = resolveRuntimeChannelPlugin(channel)?.conversationBindings?.defaultTopLevelPlacement;
    return pluginPlacement ?? resolveBundledChannelThreadBindingDefaultPlacement(channel);
}
/**
 * Resolves command context into a canonical channel/account/conversation tuple.
 */
export function resolveCommandConversationResolution(params) {
    const channel = resolveChannelId(params.channel);
    if (!channel) {
        return null;
    }
    const plugin = resolveRuntimeChannelPlugin(channel);
    const accountId = resolveBindingAccountId({
        rawAccountId: params.accountId,
        plugin,
        cfg: params.cfg,
    });
    const threadId = stringifyRouteThreadId(params.threadId);
    const commandParams = {
        accountId,
        threadId,
        threadParentId: normalizeOptionalString(params.threadParentId),
        senderId: normalizeOptionalString(params.senderId),
        sessionKey: normalizeOptionalString(params.sessionKey),
        parentSessionKey: normalizeOptionalString(params.parentSessionKey),
        from: normalizeOptionalString(params.from),
        chatType: normalizeOptionalString(params.chatType),
        originatingTo: params.originatingTo ?? undefined,
        commandTo: params.commandTo ?? undefined,
        fallbackTo: params.fallbackTo ?? undefined,
    };
    const resolvedByProvider = plugin?.bindings?.resolveCommandConversation?.(commandParams);
    const providerResolution = normalizeResolutionTarget({
        channel,
        accountId,
        conversation: resolvedByProvider,
        source: "command-provider",
        threadId,
        plugin,
        includePlacementHint: params.includePlacementHint,
    });
    if (providerResolution) {
        return providerResolution;
    }
    const focusedBinding = plugin?.threading?.resolveFocusedBinding?.({
        cfg: params.cfg,
        accountId,
        context: buildThreadingContext({
            fallbackTo: params.fallbackTo ?? undefined,
            originatingTo: params.originatingTo ?? undefined,
            threadId,
            from: normalizeOptionalString(params.from),
            chatType: normalizeOptionalString(params.chatType),
            nativeChannelId: normalizeOptionalString(params.nativeChannelId),
        }),
    });
    const focusedResolution = normalizeResolutionTarget({
        channel,
        accountId,
        conversation: focusedBinding,
        source: "focused-binding",
        threadId,
        plugin,
        includePlacementHint: params.includePlacementHint,
    });
    if (focusedResolution) {
        return focusedResolution;
    }
    const baseConversationId = resolveChannelTargetId({
        channel,
        target: params.originatingTo,
    }) ??
        resolveChannelTargetId({
            channel,
            target: params.commandTo,
        }) ??
        resolveChannelTargetId({
            channel,
            target: params.fallbackTo,
        });
    const parentConversationId = resolveChannelTargetId({
        channel,
        target: params.threadParentId,
    }) ??
        (threadId && baseConversationId && baseConversationId !== threadId
            ? baseConversationId
            : undefined);
    const conversationId = threadId || baseConversationId;
    if (!conversationId) {
        return null;
    }
    return normalizeResolutionTarget({
        channel,
        accountId,
        conversation: {
            conversationId,
            parentConversationId,
        },
        source: "command-fallback",
        threadId,
        plugin,
        includePlacementHint: params.includePlacementHint,
    });
}
/**
 * Resolves inbound message context into the canonical binding conversation tuple.
 */
export function resolveInboundConversationResolution(params) {
    const channel = resolveChannelId(params.channel);
    if (!channel) {
        return null;
    }
    const plugin = resolveRuntimeChannelPlugin(channel);
    const accountId = resolveBindingAccountId({
        rawAccountId: params.accountId,
        plugin,
        cfg: params.cfg,
    });
    const threadId = stringifyRouteThreadId(params.threadId);
    const resolverParams = {
        from: normalizeOptionalString(params.from),
        to: normalizeOptionalString(params.to),
        conversationId: normalizeOptionalString(params.conversationId) ??
            normalizeOptionalString(params.groupId) ??
            normalizeOptionalString(params.to),
        threadId,
        threadParentId: stringifyRouteThreadId(params.threadParentId),
        isGroup: params.isGroup ?? true,
    };
    const providerConversation = plugin?.messaging?.resolveInboundConversation?.(resolverParams);
    const providerResolution = normalizeResolutionTarget({
        channel,
        accountId,
        conversation: providerConversation,
        source: "inbound-provider",
        threadId,
        plugin,
    });
    if (providerResolution || providerConversation === null) {
        // A null provider response is an explicit rejection, not a signal to try
        // bundled/fallback parsing for the same inbound target.
        return providerResolution;
    }
    const artifactConversation = resolveBundledChannelThreadBindingInboundConversation({
        channelId: channel,
        ...resolverParams,
    });
    const artifactResolution = normalizeResolutionTarget({
        channel,
        accountId,
        conversation: artifactConversation,
        source: "inbound-bundled-artifact",
        threadId,
        plugin,
    });
    if (artifactResolution || artifactConversation === null) {
        // Lightweight bundled artifacts can also reject targets before full plugin loading.
        return artifactResolution;
    }
    const parentConversationId = resolveChannelTargetId({
        channel,
        target: params.threadParentId == null ? undefined : String(params.threadParentId),
        preserveExplicitTopicSuffix: threadId == null,
    }) ??
        resolveChannelTargetId({
            channel,
            target: params.to,
            preserveExplicitTopicSuffix: threadId == null,
        }) ??
        resolveChannelTargetId({
            channel,
            target: params.conversationId,
            preserveExplicitTopicSuffix: threadId == null,
        }) ??
        resolveChannelTargetId({
            channel,
            target: params.groupId,
            preserveExplicitTopicSuffix: threadId == null,
        });
    const genericConversationId = threadId ??
        resolveChannelTargetId({
            channel,
            target: params.conversationId,
            preserveExplicitTopicSuffix: threadId == null,
        }) ??
        resolveChannelTargetId({
            channel,
            target: params.groupId,
            preserveExplicitTopicSuffix: threadId == null,
        }) ??
        parentConversationId;
    if (!genericConversationId) {
        return null;
    }
    return normalizeResolutionTarget({
        channel,
        accountId,
        conversation: {
            conversationId: genericConversationId,
            parentConversationId: threadId != null ? parentConversationId : undefined,
        },
        source: "inbound-fallback",
        threadId,
        plugin,
    });
}
