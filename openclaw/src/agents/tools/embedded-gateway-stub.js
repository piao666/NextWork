/**
 * Embedded-mode Gateway method stub.
 *
 * Implements only the Gateway calls needed by session tools and rejects unsupported methods.
 */
import { normalizeFastMode } from "@openclaw/normalization-core/string-coerce";
import { parseAgentSessionKey } from "../../routing/session-key.js";
import { readNonNegativeIntegerParam, readPositiveIntegerParam } from "./common.js";
const SESSIONS_SEARCH_MAX_QUERY_CHARS = 4096;
let runtimeMod;
async function getRuntime() {
    if (!runtimeMod) {
        // Lazy import keeps embedded tools cheap and gives tests a single mock boundary.
        runtimeMod = (await import("./embedded-gateway-stub.runtime.js"));
    }
    return runtimeMod;
}
function readOffsetParam(params) {
    const offset = readNonNegativeIntegerParam(params, "offset");
    if (params.offset !== undefined && offset === undefined) {
        throw new Error("offset must be a non-negative integer");
    }
    return offset;
}
async function handleSessionsList(params) {
    const rt = await getRuntime();
    const cfg = rt.getRuntimeConfig();
    const opts = params;
    const { storePath, store } = rt.loadCombinedSessionStoreForGatewayCore(cfg, {
        agentId: opts.agentId,
        projection: "list",
    });
    return rt.listSessionsFromStoreAsync({
        cfg,
        storePath,
        store,
        opts,
    });
}
async function handleSessionsResolve(params) {
    const rt = await getRuntime();
    const cfg = rt.getRuntimeConfig();
    const resolved = await rt.resolveSessionKeyFromResolveParams({
        cfg,
        client: null,
        p: params,
    });
    if (!resolved.ok) {
        throw new Error(resolved.error.message);
    }
    if ("missing" in resolved) {
        return { ok: false };
    }
    if ("ambiguous" in resolved) {
        return { ok: false, candidates: resolved.candidates };
    }
    return { ok: true, key: resolved.key, agentId: resolved.agentId };
}
async function handleSessionsSearch(params) {
    const rt = await getRuntime();
    const cfg = rt.getRuntimeConfig();
    const query = typeof params.query === "string" ? params.query.trim() : "";
    if (!query) {
        throw new Error("query must not be empty");
    }
    if (query.length > SESSIONS_SEARCH_MAX_QUERY_CHARS) {
        throw new Error(`query must not exceed ${SESSIONS_SEARCH_MAX_QUERY_CHARS} characters`);
    }
    if (params.agentId !== undefined && params.sessionKeys === undefined) {
        throw new Error("agentId requires sessionKeys");
    }
    const requestedSessionKeys = Array.isArray(params.sessionKeys)
        ? params.sessionKeys.filter((sessionKey) => typeof sessionKey === "string")
        : undefined;
    // Mirror the gateway protocol validator: an explicit sessionKeys filter must
    // stay non-empty, or an empty array would silently widen to an unfiltered
    // agent-wide search.
    if (params.sessionKeys !== undefined && (requestedSessionKeys?.length ?? 0) === 0) {
        throw new Error("sessionKeys must be a non-empty array of session keys");
    }
    const requestedAgentId = typeof params.agentId === "string" ? params.agentId.trim() : undefined;
    const sessionKeys = requestedSessionKeys?.map((sessionKey) => requestedAgentId
        ? rt.resolveStoredSessionKeyForAgentStore({ cfg, agentId: requestedAgentId, sessionKey })
        : rt.resolveSessionStoreKey({ cfg, sessionKey }));
    const agentIds = new Set(sessionKeys?.map((sessionKey) => rt.resolveSessionAgentId({
        sessionKey,
        config: cfg,
        ...(requestedAgentId ? { agentId: requestedAgentId } : {}),
    })));
    if (agentIds.size > 1 ||
        (requestedAgentId && [...agentIds].some((agentId) => agentId !== requestedAgentId))) {
        throw new Error("sessions.search supports one agent per call");
    }
    const agentId = requestedAgentId ??
        agentIds.values().next().value ??
        rt.resolveSessionAgentId({ sessionKey: "main", config: cfg });
    const result = rt.searchSessionTranscripts({
        agentId,
        storePath: rt.resolveSessionStorePathCore(cfg.session?.store, { agentId }),
        query,
        limit: readPositiveIntegerParam(params, "limit"),
        sessionKeys,
    });
    return {
        results: result.hits,
        ...(result.indexing ? { indexing: true } : {}),
        ...(result.truncated ? { truncated: true } : {}),
    };
}
async function handleChatHistory(params) {
    const rt = await getRuntime();
    const sessionKey = typeof params.sessionKey === "string" ? params.sessionKey : "";
    const agentId = typeof params.agentId === "string" ? params.agentId : undefined;
    const parsedAgentId = parseAgentSessionKey(sessionKey)?.agentId;
    const requestedAgentId = agentId ?? parsedAgentId;
    const limit = readPositiveIntegerParam(params, "limit");
    const offset = readOffsetParam(params) ?? 0;
    const sessionLoadOptions = requestedAgentId ? { agentId: requestedAgentId } : undefined;
    const { cfg, storePath, entry, canonicalKey } = rt.loadSessionEntry(sessionKey, sessionLoadOptions);
    const sessionId = entry?.sessionId;
    const sessionAgentId = rt.resolveSessionAgentId({
        sessionKey,
        config: cfg,
        agentId: requestedAgentId,
    });
    const resolvedSessionModel = rt.resolveSessionModelRef(cfg, entry, sessionAgentId);
    const hardMax = 1000;
    const defaultLimit = 200;
    const requested = typeof limit === "number" ? limit : defaultLimit;
    const max = Math.min(hardMax, requested);
    const maxHistoryBytes = rt.getMaxChatHistoryMessagesBytes();
    const effectiveMaxChars = rt.resolveEffectiveChatHistoryMaxChars(cfg);
    const page = await rt.readChatHistoryPage({
        entry,
        provider: resolvedSessionModel.provider,
        sessionId,
        storePath,
        sessionAgentId,
        canonicalKey,
        max,
        maxHistoryBytes,
        effectiveMaxChars,
        offset: params.offset === undefined ? undefined : offset,
        messageId: undefined,
    });
    // Keep transport-level byte limits identical after the shared reader projects the page.
    const perMessageHardCap = Math.min(rt.CHAT_HISTORY_MAX_SINGLE_MESSAGE_BYTES, maxHistoryBytes);
    const replaced = rt.replaceOversizedChatHistoryMessages({
        messages: page.messages,
        maxSingleMessageBytes: perMessageHardCap,
    });
    const capped = rt.capArrayByJsonBytes(replaced.messages, maxHistoryBytes).items;
    const pagination = params.offset === undefined ? undefined : page.pagination;
    const nextOffset = pagination !== undefined
        ? rt.resolveChatHistoryNextOffset({
            messages: capped,
            totalMessages: pagination.totalMessages,
            offset: pagination.offset,
            rawPageMessages: pagination.rawPageMessages,
            replayOldestRecord: rt.shouldReplayOldestChatHistoryRecord({
                projected: page.messages,
                bounded: capped,
            }),
        })
        : 0;
    const hasMore = pagination !== undefined &&
        pagination.exhausted !== true &&
        nextOffset < pagination.totalMessages;
    return {
        sessionKey,
        sessionId,
        messages: capped,
        ...(params.offset !== undefined
            ? { offset, hasMore, totalMessages: pagination?.totalMessages ?? page.messages.length }
            : {}),
        ...(hasMore ? { nextOffset } : {}),
        thinkingLevel: entry?.thinkingLevel,
        fastMode: normalizeFastMode(entry?.fastMode),
        verboseLevel: entry?.verboseLevel,
    };
}
/** Creates a local callGateway replacement for supported session methods. */
export function createEmbeddedCallGateway() {
    return async (opts) => {
        const method = opts.method?.trim();
        const params = (opts.params ?? {});
        switch (method) {
            case "sessions.list":
                return (await handleSessionsList(params));
            case "sessions.resolve":
                return (await handleSessionsResolve(params));
            case "sessions.search":
                return (await handleSessionsSearch(params));
            case "chat.history":
                return (await handleChatHistory(params));
            default:
                throw new Error(`Method "${method}" requires a running gateway (unavailable in local embedded mode).`);
        }
    };
}
