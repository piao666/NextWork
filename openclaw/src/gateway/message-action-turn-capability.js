import { randomBytes } from "node:crypto";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { pruneMapToMaxSize } from "../infra/map-size.js";
import { normalizeAgentId } from "../routing/session-key.js";
import { isDeliverableMessageChannel, normalizeMessageChannel, } from "../utils/message-channel-normalize.js";
const DEFAULT_TTL_MS = 15 * 60000;
const MAX_TTL_MS = 24 * 60 * 60000;
const MAX_ACTIVE_CAPABILITIES = 4096;
const RUN_LIFETIME_EXPIRES_AT_MS = Number.MAX_SAFE_INTEGER;
const CAPABILITY_COMPLETION_GRACE_MS = 60000;
export function selectMessageActionRequesterIdentity(context) {
    return {
        requesterAccountId: context?.requesterAccountId,
        requesterSenderId: context?.requesterSenderId,
        requesterSenderName: context?.requesterSenderName,
        requesterSenderUsername: context?.requesterSenderUsername,
        requesterSenderE164: context?.requesterSenderE164,
    };
}
const capabilitiesByToken = new Map();
export function isTrustedMessageActionTurnIngress(provider) {
    const normalized = normalizeMessageChannel(provider);
    return normalized !== undefined && isDeliverableMessageChannel(normalized);
}
function resolveTtlMs(value) {
    if (!Number.isFinite(value) || value === undefined || value <= 0) {
        return DEFAULT_TTL_MS;
    }
    return Math.min(Math.trunc(value), MAX_TTL_MS);
}
/** Mirrors agent timeout semantics while leaving unlimited runs to explicit revocation. */
export function resolveMessageActionTurnCapabilityLifetime(timeoutMs) {
    return Number.isFinite(timeoutMs) && timeoutMs > 0
        ? { ttlMs: timeoutMs + CAPABILITY_COMPLETION_GRACE_MS }
        : { expiresWithRun: true };
}
function copyToolContext(context) {
    if (!context) {
        return undefined;
    }
    return {
        currentChannelId: normalizeOptionalString(context.currentChannelId),
        currentChatType: context.currentChatType,
        currentMessagingTarget: normalizeOptionalString(context.currentMessagingTarget),
        currentGraphChannelId: normalizeOptionalString(context.currentGraphChannelId),
        currentChannelProvider: context.currentChannelProvider,
        currentThreadTs: normalizeOptionalString(context.currentThreadTs),
        currentMessageId: context.currentMessageId,
        currentSourceTurnId: normalizeOptionalString(context.currentSourceTurnId),
        replyToMode: context.replyToMode,
        // Reply-to-first state is intentionally shared across actions in one turn.
        // Preserve only this trusted process-local mutable reference.
        hasRepliedRef: context.hasRepliedRef,
        sameChannelThreadRequired: context.sameChannelThreadRequired,
        skipCrossContextDecoration: context.skipCrossContextDecoration,
    };
}
function sweepExpiredMessageActionTurnCapabilities(nowMs = Date.now()) {
    let removed = 0;
    for (const [token, capability] of capabilitiesByToken) {
        if (nowMs >= capability.expiresAtMs) {
            capabilitiesByToken.delete(token);
            removed += 1;
        }
    }
    return removed;
}
/**
 * Mint an opaque current-turn capability from trusted channel ingress.
 * Public Gateway agent requests never receive this token.
 */
export function mintMessageActionTurnCapability(params) {
    const agentId = normalizeAgentId(params.agentId);
    const runId = params.runId.trim();
    const sessionKey = params.sessionKey.trim();
    if (!agentId || !runId || !sessionKey) {
        throw new Error("message action turn capability requires agent, run, and session identity");
    }
    const nowMs = params.nowMs ?? Date.now();
    sweepExpiredMessageActionTurnCapabilities(nowMs);
    // A bounded fail-closed store prevents abandoned long-running turns from
    // growing process memory without creating a second persistent state path.
    pruneMapToMaxSize(capabilitiesByToken, MAX_ACTIVE_CAPABILITIES - 1);
    const token = randomBytes(32).toString("base64url");
    capabilitiesByToken.set(token, {
        agentId,
        runId,
        sessionKey,
        expiresAtMs: params.expiresWithRun
            ? RUN_LIFETIME_EXPIRES_AT_MS
            : nowMs + resolveTtlMs(params.ttlMs),
        sessionId: normalizeOptionalString(params.sessionId),
        sourceReplySessionKey: normalizeOptionalString(params.sourceReplySessionKey),
        requesterAccountId: normalizeOptionalString(params.requesterAccountId),
        requesterSenderId: normalizeOptionalString(params.requesterSenderId),
        requesterSenderName: normalizeOptionalString(params.requesterSenderName),
        requesterSenderUsername: normalizeOptionalString(params.requesterSenderUsername),
        requesterSenderE164: normalizeOptionalString(params.requesterSenderE164),
        toolContext: copyToolContext(params.toolContext),
    });
    return token;
}
export function resolveMessageActionTurnCapability(params) {
    const token = params.token?.trim();
    if (!token) {
        return undefined;
    }
    const capability = capabilitiesByToken.get(token);
    if (!capability) {
        return undefined;
    }
    const nowMs = params.nowMs ?? Date.now();
    if (nowMs >= capability.expiresAtMs) {
        capabilitiesByToken.delete(token);
        return undefined;
    }
    if (capability.agentId !== normalizeAgentId(params.agentId) ||
        capability.runId !== params.runId?.trim() ||
        capability.sessionKey !== params.sessionKey.trim() ||
        (capability.sessionId && capability.sessionId !== normalizeOptionalString(params.sessionId))) {
        return undefined;
    }
    return {
        expiresAtMs: capability.expiresAtMs,
        sessionId: capability.sessionId,
        sourceReplySessionKey: capability.sourceReplySessionKey,
        requesterAccountId: capability.requesterAccountId,
        requesterSenderId: capability.requesterSenderId,
        requesterSenderName: capability.requesterSenderName,
        requesterSenderUsername: capability.requesterSenderUsername,
        requesterSenderE164: capability.requesterSenderE164,
        toolContext: copyToolContext(capability.toolContext),
    };
}
export function revokeMessageActionTurnCapability(token) {
    return token ? capabilitiesByToken.delete(token) : false;
}
