// Outbound session routing maps send targets back into route/session metadata
// so outbound-only messages can be mirrored into conversation state.
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { getChannelPlugin } from "../../channels/plugins/index.js";
import { resolveSessionStorePathCore, updateSessionLastRoute, } from "../../config/sessions/inbound.runtime.js";
import { loadSessionEntryReadOnly } from "../../config/sessions/session-accessor.js";
import { inheritSessionCreationPolicy } from "../../config/sessions/session-entry-provenance.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { resolveAgentRoute } from "../../routing/resolve-route.js";
import { normalizeAgentId, resolveAgentIdFromSessionKey } from "../../routing/session-key.js";
import { buildOutboundBaseSessionKey } from "./base-session-key.js";
function resolveOutboundChannelPlugin(channel) {
    return getChannelPlugin(channel);
}
function rebaseOutboundSessionRoute(route, baseSessionKey) {
    if (route.sessionKey !== route.baseSessionKey &&
        !route.sessionKey.startsWith(`${route.baseSessionKey}:`)) {
        return null;
    }
    return {
        ...route,
        sessionKey: `${baseSessionKey}${route.sessionKey.slice(route.baseSessionKey.length)}`,
        baseSessionKey,
    };
}
function stripProviderPrefix(raw, channel) {
    const trimmed = raw.trim();
    const lower = normalizeLowercaseStringOrEmpty(trimmed);
    const prefix = `${normalizeLowercaseStringOrEmpty(channel)}:`;
    if (lower.startsWith(prefix)) {
        return trimmed.slice(prefix.length).trim();
    }
    return trimmed;
}
function stripKindPrefix(raw) {
    return raw.replace(/^(user|channel|group|conversation|room|dm|thread):/i, "").trim();
}
const FALLBACK_TARGET_KIND_PREFIXES = [
    { kind: "direct", pattern: /^(user:|dm:)/i },
    { kind: "channel", pattern: /^(channel:|conversation:|thread:)/i },
    { kind: "group", pattern: /^(group:|room:)/i },
];
function normalizeInferredPeerKind(value) {
    return value === "direct" || value === "group" || value === "channel" ? value : undefined;
}
function inferPeerKindFromPlugin(params) {
    for (const target of params.targets) {
        const inferred = normalizeInferredPeerKind(params.plugin?.messaging?.inferTargetChatType?.({ to: target }));
        if (inferred) {
            return inferred;
        }
    }
    return undefined;
}
function inferPeerKindFromFallbackPrefixes(targets) {
    for (const target of targets) {
        for (const fallback of FALLBACK_TARGET_KIND_PREFIXES) {
            if (fallback.pattern.test(target)) {
                return fallback.kind;
            }
        }
    }
    return undefined;
}
function inferPeerKindFromCapabilities(plugin) {
    const chatTypes = [];
    for (const chatType of plugin?.capabilities?.chatTypes ?? []) {
        if ((chatType === "direct" || chatType === "group" || chatType === "channel") &&
            !chatTypes.includes(chatType)) {
            chatTypes.push(chatType);
        }
    }
    return chatTypes.length === 1 ? chatTypes[0] : undefined;
}
function inferPeerKind(params) {
    const resolvedKind = params.resolvedTarget?.kind;
    if (resolvedKind === "user") {
        return "direct";
    }
    if (resolvedKind === "channel") {
        return "channel";
    }
    if (resolvedKind === "group") {
        const plugin = params.plugin ?? resolveOutboundChannelPlugin(params.channel);
        const chatTypes = plugin?.capabilities?.chatTypes ?? [];
        const supportsChannel = chatTypes.includes("channel");
        const supportsGroup = chatTypes.includes("group");
        if (supportsChannel && !supportsGroup) {
            return "channel";
        }
        return "group";
    }
    const plugin = params.plugin ?? resolveOutboundChannelPlugin(params.channel);
    const strippedTarget = stripProviderPrefix(params.target, params.channel).trim();
    const targets = uniqueStrings([params.target, strippedTarget].filter(Boolean));
    return (inferPeerKindFromPlugin({ plugin, targets }) ??
        inferPeerKindFromFallbackPrefixes(targets) ??
        inferPeerKindFromCapabilities(plugin) ??
        "direct");
}
function resolveFallbackSession(params) {
    const trimmed = stripProviderPrefix(params.target, params.channel).trim();
    if (!trimmed) {
        return null;
    }
    const peerKind = inferPeerKind({
        channel: params.channel,
        plugin: params.plugin,
        target: params.target,
        resolvedTarget: params.resolvedTarget,
    });
    if (!peerKind) {
        return null;
    }
    const peerId = stripKindPrefix(trimmed);
    if (!peerId) {
        return null;
    }
    const peer = { kind: peerKind, id: peerId };
    const baseSessionKey = buildOutboundBaseSessionKey({
        cfg: params.cfg,
        agentId: params.agentId,
        channel: params.channel,
        accountId: params.accountId,
        peer,
    });
    const chatType = peerKind === "direct" ? "direct" : peerKind === "channel" ? "channel" : "group";
    const from = peerKind === "direct"
        ? `${params.channel}:${peerId}`
        : `${params.channel}:${peerKind}:${peerId}`;
    const toPrefix = peerKind === "direct" ? "user" : "channel";
    return {
        sessionKey: baseSessionKey,
        baseSessionKey,
        recipientSessionExact: false,
        peer,
        chatType,
        from,
        to: `${toPrefix}:${peerId}`,
    };
}
/** Resolves the session route used to mirror outbound delivery into conversation state. */
export async function resolveOutboundSessionRoute(params) {
    const target = params.target.trim();
    if (!target) {
        return null;
    }
    const nextParams = { ...params, target };
    const plugin = params.plugin ?? resolveOutboundChannelPlugin(params.channel);
    const resolver = plugin?.messaging?.resolveOutboundSessionRoute;
    const route = resolver ? await resolver(nextParams) : resolveFallbackSession(nextParams);
    if (!route || route.recipientSessionExact !== true) {
        return route;
    }
    const bindingRoute = resolveAgentRoute({
        cfg: params.cfg,
        channel: params.channel,
        defaultAgentId: params.agentId,
        accountId: params.accountId,
        peer: route.peer,
    });
    const isDirect = route.peer.kind === "direct";
    const globalScope = isDirect
        ? (params.cfg.session?.dmScope ?? "main")
        : (params.cfg.session?.groupScope ?? "per-group");
    const bindingScope = isDirect ? bindingRoute.dmScope : bindingRoute.groupScope;
    if (normalizeAgentId(bindingRoute.agentId) !== normalizeAgentId(params.agentId)) {
        // Another agent owns the canonical inbound session. Keep the transport
        // route, but never authorize this agent-local candidate as exact.
        return { ...route, recipientSessionExact: false };
    }
    return bindingScope !== globalScope
        ? rebaseOutboundSessionRoute(route, bindingRoute.sessionKey)
        : route;
}
function resolveOutboundSessionCreation(params) {
    if (params.creation || !params.sourceSessionKey) {
        return params.creation;
    }
    const source = loadSessionEntryReadOnly({
        sessionKey: params.sourceSessionKey,
        storePath: resolveSessionStorePathCore(params.cfg.session?.store, {
            agentId: resolveAgentIdFromSessionKey(params.sourceSessionKey),
        }),
    });
    return source?.sandbox === "required"
        ? { via: source.createdVia ?? "channel", ...inheritSessionCreationPolicy(source) }
        : undefined;
}
async function persistOutboundSessionEntry(params) {
    const storePath = resolveSessionStorePathCore(params.cfg.session?.store, {
        agentId: resolveAgentIdFromSessionKey(params.route.sessionKey),
    });
    const ctx = {
        From: params.route.from,
        To: params.route.to,
        SessionKey: params.route.sessionKey,
        AccountId: params.accountId ?? undefined,
        ChatType: params.route.chatType,
        Provider: params.channel,
        Surface: params.channel,
        MessageThreadId: params.route.threadId,
        OriginatingChannel: params.channel,
        OriginatingTo: params.route.to,
        NativeDirectUserId: params.route.peer.kind === "direct" ? params.route.peer.id : undefined,
        NativeChannelId: params.route.peer.kind === "direct" ? undefined : params.route.peer.id,
        SessionCreation: resolveOutboundSessionCreation(params),
    };
    // Shared-main context may still point at another channel. Commit route and
    // origin together so its conversation identity binds the exact destination.
    return await updateSessionLastRoute({
        storePath,
        sessionKey: params.route.sessionKey,
        // Creation is part of this helper's contract: directory-discovered peers
        // may not have a local session row until their first outbound turn.
        createIfMissing: true,
        channel: params.channel,
        to: params.route.to,
        accountId: params.accountId ?? undefined,
        threadId: params.route.threadId,
        ctx,
        ...(params.assertCommitAllowed ? { assertCommitAllowed: params.assertCommitAllowed } : {}),
    });
}
/** Persists best-effort session metadata for an outbound-only route. */
export async function ensureOutboundSessionEntry(params) {
    try {
        await persistOutboundSessionEntry(params);
    }
    catch (error) {
        if (params.creation?.sandbox === "required" || params.sourceSessionKey) {
            createSubsystemLogger("outbound/session").warn(`Failed to preserve outbound session creation policy for ${params.route.sessionKey}: ${String(error)}`);
        }
        // Do not block outbound sends on session meta writes.
    }
}
/** Persists the route required to bind an exact conversation address to local context. */
export async function bindOutboundSessionEntry(params) {
    const entry = await persistOutboundSessionEntry(params);
    if (!entry) {
        throw new Error(`Failed to bind outbound session ${params.route.sessionKey}`);
    }
}
