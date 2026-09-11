/**
 * Session conversation key helpers.
 *
 * Resolves threaded channel session keys through plugin hooks and generic parsing.
 */
import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { normalizeUniqueSingleOrTrimmedStringList } from "@openclaw/normalization-core/string-normalization";
import { getRuntimeConfigSnapshot } from "../../config/runtime-snapshot.js";
import { tryLoadActivatedBundledPluginPublicSurfaceModuleSync } from "../../plugin-sdk/facade-runtime.js";
import { parseRawSessionConversationRef, parseThreadSessionSuffix, } from "../../sessions/session-key-utils.js";
import { normalizeChatChannelId } from "../registry.js";
import { getLoadedChannelPlugin, normalizeChannelId as normalizeAnyChannelId } from "./registry.js";
const SESSION_KEY_API_ARTIFACT_BASENAME = "session-key-api.js";
function normalizeResolvedChannel(channel) {
    return (normalizeAnyChannelId(channel) ??
        normalizeChatChannelId(channel) ??
        normalizeOptionalLowercaseString(channel) ??
        "");
}
function getMessagingAdapter(channel) {
    const normalizedChannel = normalizeResolvedChannel(channel);
    try {
        return getLoadedChannelPlugin(normalizedChannel)?.messaging;
    }
    catch {
        return undefined;
    }
}
function buildGenericConversationResolution(rawId) {
    const trimmed = rawId.trim();
    if (!trimmed) {
        return null;
    }
    const parsed = parseThreadSessionSuffix(trimmed);
    // Generic parsing treats `:thread:*` suffixes as child thread metadata while
    // preserving the base conversation id for parent lookups.
    const id = (parsed.baseSessionKey ?? trimmed).trim();
    if (!id) {
        return null;
    }
    return {
        id,
        threadId: parsed.threadId,
        baseConversationId: id,
        parentConversationCandidates: normalizeUniqueSingleOrTrimmedStringList(parsed.threadId ? [parsed.baseSessionKey] : []),
    };
}
function normalizeSessionConversationResolution(resolved) {
    if (!resolved?.id?.trim()) {
        return null;
    }
    return {
        id: resolved.id.trim(),
        threadId: normalizeOptionalString(resolved.threadId),
        // When plugins omit an explicit base id, prefer the last declared parent
        // candidate so nested topic/thread routes still collapse to their parent.
        baseConversationId: normalizeOptionalString(resolved.baseConversationId) ??
            normalizeUniqueSingleOrTrimmedStringList(resolved.parentConversationCandidates ?? []).at(-1) ??
            resolved.id.trim(),
        parentConversationCandidates: normalizeUniqueSingleOrTrimmedStringList(resolved.parentConversationCandidates ?? []),
        hasExplicitParentConversationCandidates: Object.hasOwn(resolved, "parentConversationCandidates"),
    };
}
function resolveBundledSessionConversationFallback(params) {
    if (isBundledSessionConversationFallbackDisabled(params.channel)) {
        return null;
    }
    const dirName = normalizeResolvedChannel(params.channel);
    let loaded;
    try {
        loaded = tryLoadActivatedBundledPluginPublicSurfaceModuleSync({
            dirName,
            artifactBasename: SESSION_KEY_API_ARTIFACT_BASENAME,
        });
    }
    catch {
        // Missing or inactive bundled artifacts are optional; callers still have
        // plugin hooks and generic `:thread:` parsing as fallbacks.
        return null;
    }
    const resolveSessionConversationLocal = loaded?.resolveSessionConversation;
    if (typeof resolveSessionConversationLocal !== "function") {
        return null;
    }
    return normalizeSessionConversationResolution(resolveSessionConversationLocal({
        kind: params.kind,
        rawId: params.rawId,
    }));
}
function isBundledSessionConversationFallbackDisabled(channel) {
    const snapshot = getRuntimeConfigSnapshot();
    if (!snapshot?.plugins) {
        return false;
    }
    if (snapshot.plugins.enabled === false) {
        return true;
    }
    const entry = snapshot.plugins.entries?.[normalizeResolvedChannel(channel)];
    return Boolean(entry) && typeof entry === "object" && entry.enabled === false;
}
function shouldProbeBundledSessionConversationFallback(rawId) {
    return rawId.includes(":");
}
function resolveSessionConversationResolution(params) {
    const rawId = params.rawId.trim();
    if (!rawId) {
        return null;
    }
    const messaging = getMessagingAdapter(params.channel);
    const pluginResolved = normalizeSessionConversationResolution(messaging?.resolveSessionConversation?.({
        kind: params.kind,
        rawId,
    }));
    const shouldTryBundledFallback = params.bundledFallback !== false &&
        !messaging &&
        shouldProbeBundledSessionConversationFallback(rawId);
    // Prefer loaded plugin messaging hooks. Bundled public artifacts are only a
    // lightweight fallback before registry bootstrap; generic parsing is last.
    const resolved = pluginResolved ??
        (shouldTryBundledFallback
            ? resolveBundledSessionConversationFallback({
                channel: params.channel,
                kind: params.kind,
                rawId,
            })
            : null) ??
        buildGenericConversationResolution(rawId);
    if (!resolved) {
        return null;
    }
    const parentConversationCandidates = normalizeUniqueSingleOrTrimmedStringList(pluginResolved?.hasExplicitParentConversationCandidates
        ? resolved.parentConversationCandidates
        : (messaging?.resolveParentConversationCandidates?.({
            kind: params.kind,
            rawId,
        }) ?? resolved.parentConversationCandidates));
    const baseConversationId = parentConversationCandidates.at(-1) ?? resolved.baseConversationId ?? resolved.id;
    return {
        ...resolved,
        baseConversationId,
        parentConversationCandidates,
    };
}
/**
 * Resolves one raw channel conversation id into base/thread conversation metadata.
 */
export function resolveSessionConversation(params) {
    return resolveSessionConversationResolution(params);
}
function buildBaseSessionKey(raw, id) {
    return `${raw.prefix}:${id}`;
}
export function resolveSessionConversationRef(sessionKey, opts = {}) {
    const raw = parseRawSessionConversationRef(sessionKey);
    if (!raw) {
        return null;
    }
    const resolved = resolveSessionConversation({
        ...raw,
        bundledFallback: opts.bundledFallback,
    });
    if (!resolved) {
        return null;
    }
    return {
        channel: normalizeResolvedChannel(raw.channel),
        kind: raw.kind,
        rawId: raw.rawId,
        id: resolved.id,
        threadId: resolved.threadId,
        baseSessionKey: buildBaseSessionKey(raw, resolved.id),
        baseConversationId: resolved.baseConversationId,
        parentConversationCandidates: resolved.parentConversationCandidates,
    };
}
/**
 * Resolves thread suffix metadata from a session key, using channel hooks when available.
 */
export function resolveSessionThreadInfo(sessionKey, opts = {}) {
    const resolved = resolveSessionConversationRef(sessionKey, opts);
    if (!resolved) {
        return parseThreadSessionSuffix(sessionKey);
    }
    return {
        baseSessionKey: resolved.threadId
            ? resolved.baseSessionKey
            : normalizeOptionalString(sessionKey),
        threadId: resolved.threadId,
    };
}
/**
 * Resolves the parent session key for a threaded child session.
 */
export function resolveSessionParentSessionKey(sessionKey) {
    const { baseSessionKey, threadId } = resolveSessionThreadInfo(sessionKey);
    if (!threadId) {
        return null;
    }
    return baseSessionKey ?? null;
}
