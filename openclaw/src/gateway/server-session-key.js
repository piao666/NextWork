// Gateway run-id to session-key resolver.
// Bridges live agent run context with persisted session stores.
import { asDateTimestampMs, resolveExpiresAtMsFromDurationMs, } from "@openclaw/normalization-core/number-coercion";
import { resolveDefaultAgentId } from "../agents/agent-scope.js";
import { getRuntimeConfig } from "../config/io.js";
import { getAgentRunContext } from "../infra/agent-run-registry.js";
import { pruneMapToMaxSize } from "../infra/map-size.js";
import { normalizeAgentId, parseAgentSessionKey, toAgentRequestSessionKey, } from "../routing/session-key.js";
import { resolvePreferredSessionKeyForSessionIdMatches } from "../sessions/session-id-resolution.js";
import { resolveSessionStoreAgentId, resolveSessionStoreKey } from "./session-store-key.js";
import { loadCombinedSessionStoreForGatewayCore } from "./session-utils.js";
const RUN_LOOKUP_CACHE_LIMIT = 256;
const RUN_LOOKUP_MISS_TTL_MS = 1000;
const resolvedSessionKeyByRunId = new Map();
function runLookupCacheKey(runId, agentId) {
    return `${agentId}\0${runId}`;
}
function setResolvedSessionKeyCache(runId, agentId, sessionKey) {
    if (!runId) {
        return;
    }
    const cacheKey = runLookupCacheKey(runId, agentId);
    if (!resolvedSessionKeyByRunId.has(cacheKey) &&
        resolvedSessionKeyByRunId.size >= RUN_LOOKUP_CACHE_LIMIT) {
        pruneMapToMaxSize(resolvedSessionKeyByRunId, RUN_LOOKUP_CACHE_LIMIT - 1);
    }
    let expiresAt = null;
    if (sessionKey === null) {
        // Negative caching avoids repeated full-store scans while still allowing
        // a just-created run/session pair to appear shortly after the first lookup.
        const missExpiresAt = resolveExpiresAtMsFromDurationMs(RUN_LOOKUP_MISS_TTL_MS);
        if (missExpiresAt === undefined) {
            return;
        }
        expiresAt = missExpiresAt;
    }
    resolvedSessionKeyByRunId.set(cacheKey, {
        sessionKey,
        expiresAt,
    });
}
// Agent scoping accepts global sessions only when global scope is configured,
// and rejects malformed agent-prefixed keys before store normalization.
function sessionKeyMatchesAgent(sessionKey, agentId, cfg) {
    if (cfg.session?.scope === "global" && sessionKey.trim().toLowerCase() === "global") {
        return true;
    }
    const normalizedAgentId = normalizeAgentId(agentId);
    const parsed = parseAgentSessionKey(sessionKey);
    if (!parsed && sessionKey.trim().toLowerCase().startsWith("agent:")) {
        return false;
    }
    const canonicalKey = resolveSessionStoreKey({ cfg, sessionKey, storeAgentId: agentId });
    return resolveSessionStoreAgentId(cfg, canonicalKey) === normalizedAgentId;
}
function resolveRunSessionKeyForCaller(storeKey) {
    return toAgentRequestSessionKey(storeKey) ?? storeKey;
}
/** Resolves the caller-facing session key for an active or recently persisted run id. */
export function resolveSessionKeyForRun(runId, opts = {}) {
    const cfg = getRuntimeConfig();
    const explicitAgentId = typeof opts.agentId === "string" && opts.agentId.trim()
        ? normalizeAgentId(opts.agentId)
        : undefined;
    const cached = getAgentRunContext(runId)?.sessionKey;
    if (!explicitAgentId && cached) {
        return cached;
    }
    const requestedAgentId = explicitAgentId ?? normalizeAgentId(resolveDefaultAgentId(cfg));
    const cacheAgentId = requestedAgentId;
    if (cached && sessionKeyMatchesAgent(cached, requestedAgentId, cfg)) {
        const sessionKey = resolveRunSessionKeyForCaller(cached);
        setResolvedSessionKeyCache(runId, cacheAgentId, sessionKey);
        return sessionKey;
    }
    const cacheKey = runLookupCacheKey(runId, cacheAgentId);
    const cachedLookup = resolvedSessionKeyByRunId.get(cacheKey);
    if (cachedLookup !== undefined) {
        if (cachedLookup.sessionKey !== null) {
            return cachedLookup.sessionKey;
        }
        const expiresAt = asDateTimestampMs(cachedLookup.expiresAt);
        const now = asDateTimestampMs(Date.now());
        if (expiresAt !== undefined && now !== undefined && expiresAt > now) {
            return undefined;
        }
        resolvedSessionKeyByRunId.delete(cacheKey);
    }
    const { store } = loadCombinedSessionStoreForGatewayCore(cfg, { agentId: requestedAgentId });
    const matches = Object.entries(store).filter((entry) => entry[1]?.sessionId === runId && sessionKeyMatchesAgent(entry[0], requestedAgentId, cfg));
    const storeKey = resolvePreferredSessionKeyForSessionIdMatches(matches, runId);
    if (storeKey) {
        // Return caller-facing agent request keys, not raw store keys, because
        // HTTP/RPC clients reuse this value in later session operations.
        const sessionKey = resolveRunSessionKeyForCaller(storeKey);
        setResolvedSessionKeyCache(runId, cacheAgentId, sessionKey);
        return sessionKey;
    }
    setResolvedSessionKeyCache(runId, cacheAgentId, null);
    return undefined;
}
/** Clears the run lookup cache for tests that mutate session stores. */
export function resetResolvedSessionKeyForRunCacheForTest() {
    resolvedSessionKeyByRunId.clear();
}
