import { isValidAgentId, normalizeAgentId, normalizeAgentIdStrict, } from "@openclaw/normalization-core/agent-id";
// Routing session key helpers build stable session keys from route targets.
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { isCronRunSessionKey, normalizeSessionPeerId, normalizeSessionKeyPreservingOpaquePeerIds, parseAgentSessionKey, } from "../sessions/session-key-utils.js";
import { isIncognitoSessionKey } from "../shared/incognito-session-key.js";
import { normalizeAccountId } from "./account-id.js";
export { isCronSessionKey, isAcpSessionKey, isSubagentSessionKey, parseAgentSessionKey, parseSessionDeliveryRoute, parseThreadSessionSuffix, } from "../sessions/session-key-utils.js";
export { isIncognitoSessionKey };
export { DEFAULT_ACCOUNT_ID, normalizeAccountId, normalizeOptionalAccountId, } from "./account-id.js";
export { isValidAgentId, normalizeAgentId, normalizeAgentIdStrict };
/** Legacy on-disk identity used only by doctor/migration and their fixtures. */
export const LEGACY_IMPLICIT_AGENT_ID = "main";
/** @deprecated legacy implicit agent id; use roster default resolution. Removal: next major SDK cut. */
export const DEFAULT_AGENT_ID = LEGACY_IMPLICIT_AGENT_ID;
export const DEFAULT_MAIN_KEY = "main";
function normalizeToken(value) {
    return normalizeLowercaseStringOrEmpty(value);
}
export function scopedHeartbeatWakeOptions(sessionKey, wakeOptions, mainKey, scope) {
    const parsed = parseAgentSessionKey(sessionKey);
    if (!parsed) {
        return wakeOptions;
    }
    if (isCronRunSessionKey(sessionKey)) {
        // Global-scope agents drain the literal "global" queue, not agent-main;
        // a targeted wake on agent:<id>:main would be unresolvable. Drop the
        // sessionKey but carry the agent target so multi-agent global-scope
        // setups still wake the originating agent's heartbeat.
        if (scope === "global") {
            return { ...wakeOptions, agentId: parsed.agentId };
        }
        return {
            ...wakeOptions,
            sessionKey: buildAgentMainSessionKey({ agentId: parsed.agentId, mainKey }),
        };
    }
    return { ...wakeOptions, sessionKey };
}
export function resolveEventSessionKey(sessionKey, mainKey, scope) {
    const parsed = parseAgentSessionKey(sessionKey);
    if (!parsed || !isCronRunSessionKey(sessionKey)) {
        return sessionKey;
    }
    // Global-scope agents enqueue/drain via the literal "global" queue; agent-main
    // would strand the event in a queue the heartbeat never peeks.
    if (scope === "global") {
        return "global";
    }
    return buildAgentMainSessionKey({ agentId: parsed.agentId, mainKey });
}
export function normalizeMainKey(value) {
    return normalizeLowercaseStringOrEmpty(value) || DEFAULT_MAIN_KEY;
}
export function toAgentRequestSessionKey(storeKey) {
    const raw = (storeKey ?? "").trim();
    if (!raw) {
        return undefined;
    }
    return parseAgentSessionKey(raw)?.rest ?? raw;
}
export function agentSessionKeysMatchByRequestKey(left, right) {
    const leftRaw = (left ?? "").trim();
    const rightRaw = (right ?? "").trim();
    if (!leftRaw || !rightRaw) {
        return false;
    }
    return (leftRaw === rightRaw || toAgentRequestSessionKey(leftRaw) === toAgentRequestSessionKey(rightRaw));
}
export function toAgentStoreSessionKey(params) {
    const raw = (params.requestKey ?? "").trim();
    const lowered = normalizeLowercaseStringOrEmpty(raw);
    if (!raw || lowered === DEFAULT_MAIN_KEY) {
        return buildAgentMainSessionKey({ agentId: params.agentId, mainKey: params.mainKey });
    }
    const parsed = parseAgentSessionKey(raw);
    if (parsed) {
        return `agent:${parsed.agentId}:${parsed.rest}`;
    }
    const normalized = normalizeSessionKeyPreservingOpaquePeerIds(raw);
    if (lowered.startsWith("agent:")) {
        return normalized;
    }
    return `agent:${normalizeAgentId(params.agentId)}:${normalized}`;
}
export function resolveAgentIdFromSessionKey(sessionKey, configuredDefaultAgentId) {
    const parsed = parseAgentSessionKey(sessionKey);
    if (parsed?.agentId) {
        return normalizeAgentId(parsed.agentId);
    }
    if (classifySessionKeyShape(sessionKey) === "malformed_agent") {
        throw new Error("Malformed agent session key; refusing default-agent resolution.");
    }
    const configuredDefault = configuredDefaultAgentId?.trim();
    if (configuredDefault) {
        return normalizeAgentId(configuredDefault);
    }
    throw new Error("Session key does not contain an agent id; resolve it with the configured default agent.");
}
export function classifySessionKeyShape(sessionKey) {
    const raw = (sessionKey ?? "").trim();
    if (!raw) {
        return "missing";
    }
    if (parseAgentSessionKey(raw)) {
        return "agent";
    }
    return normalizeLowercaseStringOrEmpty(raw).startsWith("agent:")
        ? "malformed_agent"
        : "legacy_or_alias";
}
export function isUnscopedSessionKeySentinel(sessionKey) {
    const lowered = normalizeLowercaseStringOrEmpty(sessionKey);
    return lowered === "global" || lowered === "unknown";
}
export function scopeLegacySessionKeyToAgent(params) {
    const raw = (params.sessionKey ?? "").trim();
    if (!raw) {
        return undefined;
    }
    const agentId = params.agentId?.trim();
    if (!agentId || classifySessionKeyShape(raw) !== "legacy_or_alias") {
        return raw;
    }
    return toAgentStoreSessionKey({
        agentId,
        requestKey: raw,
        mainKey: params.mainKey,
    });
}
export function normalizeOptionalAgentId(value) {
    const trimmed = normalizeOptionalString(value);
    return trimmed ? normalizeAgentId(trimmed) : undefined;
}
export function sanitizeAgentId(value) {
    return normalizeAgentId(value);
}
export function buildAgentMainSessionKey(params) {
    const agentId = normalizeAgentId(params.agentId);
    const mainKey = normalizeMainKey(params.mainKey);
    return `agent:${agentId}:${mainKey}`;
}
export function buildAgentPeerSessionKey(params) {
    const peerKind = params.peerKind ?? "direct";
    if (peerKind === "direct") {
        const dmScope = params.dmScope ?? "main";
        let peerId = (params.peerId ?? "").trim();
        const linkedPeerId = dmScope === "main"
            ? null
            : resolveLinkedDirectPeerId({
                identityLinks: params.identityLinks,
                channel: params.channel,
                peerId,
            });
        if (linkedPeerId) {
            peerId = linkedPeerId;
        }
        peerId = normalizeLowercaseStringOrEmpty(peerId);
        if (dmScope === "per-account-channel-peer" && peerId) {
            const channel = normalizeLowercaseStringOrEmpty(params.channel) || "unknown";
            const accountId = normalizeAccountId(params.accountId);
            return `agent:${normalizeAgentId(params.agentId)}:${channel}:${accountId}:direct:${peerId}`;
        }
        if (dmScope === "per-channel-peer" && peerId) {
            const channel = normalizeLowercaseStringOrEmpty(params.channel) || "unknown";
            return `agent:${normalizeAgentId(params.agentId)}:${channel}:direct:${peerId}`;
        }
        if (dmScope === "per-peer" && peerId) {
            return `agent:${normalizeAgentId(params.agentId)}:direct:${peerId}`;
        }
        return buildAgentMainSessionKey({
            agentId: params.agentId,
            mainKey: params.mainKey,
        });
    }
    if (params.groupScope === "main") {
        return buildAgentMainSessionKey({ agentId: params.agentId, mainKey: params.mainKey });
    }
    const channel = normalizeLowercaseStringOrEmpty(params.channel) || "unknown";
    const peerId = normalizeSessionPeerId({
        channel: params.channel,
        peerKind,
        peerId: params.peerId,
    }) || "unknown";
    return `agent:${normalizeAgentId(params.agentId)}:${channel}:${peerKind}:${peerId}`;
}
/** @internal Resolves a declared cross-channel identity for one direct peer. */
export function resolveLinkedDirectPeerId(params) {
    const identityLinks = params.identityLinks;
    if (!identityLinks) {
        return null;
    }
    const peerId = params.peerId.trim();
    if (!peerId) {
        return null;
    }
    const candidates = new Set();
    const rawCandidate = normalizeToken(peerId);
    if (rawCandidate) {
        candidates.add(rawCandidate);
    }
    const channel = normalizeToken(params.channel);
    if (channel) {
        const scopedCandidate = normalizeToken(`${channel}:${peerId}`);
        if (scopedCandidate) {
            candidates.add(scopedCandidate);
        }
    }
    if (candidates.size === 0) {
        return null;
    }
    for (const [canonical, ids] of Object.entries(identityLinks)) {
        const canonicalName = canonical.trim();
        if (!canonicalName) {
            continue;
        }
        if (!Array.isArray(ids)) {
            continue;
        }
        for (const id of ids) {
            const normalized = normalizeToken(id);
            if (normalized && candidates.has(normalized)) {
                return canonicalName;
            }
        }
    }
    return null;
}
export function buildGroupHistoryKey(params) {
    const channel = normalizeToken(params.channel) || "unknown";
    const accountId = normalizeAccountId(params.accountId);
    const peerId = normalizeSessionPeerId({
        channel,
        peerKind: params.peerKind,
        peerId: params.peerId,
    }) || "unknown";
    return `${channel}:${accountId}:${params.peerKind}:${peerId}`;
}
export function resolveThreadSessionKeys(params) {
    const threadId = (params.threadId ?? "").trim();
    if (!threadId) {
        return { sessionKey: params.baseSessionKey, parentSessionKey: undefined };
    }
    const normalizedThread = params.normalizeThreadId?.(threadId) ?? normalizeLowercaseStringOrEmpty(threadId);
    const useSuffix = params.useSuffix ?? true;
    const sessionKey = useSuffix
        ? `${params.baseSessionKey}:thread:${normalizedThread}`
        : params.baseSessionKey;
    return { sessionKey, parentSessionKey: params.parentSessionKey };
}
