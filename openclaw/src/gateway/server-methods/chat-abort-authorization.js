// Authorization and pending-run state transitions for chat cancellation.
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { setGatewayDedupeEntry } from "../agent-turn/agent-job.js";
import { chatRunBelongsToAgent, resolveChatRunOwnerAgentId } from "../chat-run-owner.js";
import { ADMIN_SCOPE } from "../method-scopes.js";
import { createChatAbortMarker } from "../server-chat-state.js";
import { pendingChatSendDedupeKey } from "../server-shared.js";
import { normalizeOptionalChatText as normalizeOptionalText, normalizeUnknownChatText as normalizeUnknownText, } from "./chat-text-normalization.js";
export function buildAbortedChatSendPayload(params) {
    return {
        runId: params.runId,
        status: "timeout",
        summary: "aborted",
        ...(params.stopReason ? { stopReason: params.stopReason } : {}),
        endedAt: params.endedAt,
    };
}
export function resolveChatAbortRequester(client) {
    const scopes = Array.isArray(client?.connect?.scopes) ? client.connect.scopes : [];
    return {
        connId: normalizeOptionalText(client?.connId),
        deviceId: normalizeOptionalText(client?.connect?.device?.id),
        isAdmin: scopes.includes(ADMIN_SCOPE),
    };
}
export function canRequesterAbortChatRun(entry, requester, options = {}) {
    if (requester.isAdmin) {
        return true;
    }
    const ownerDeviceId = normalizeOptionalText(entry.ownerDeviceId);
    const ownerConnId = normalizeOptionalText(entry.ownerConnId);
    return Boolean((!options.requireOwnerMatch && !ownerDeviceId && !ownerConnId) ||
        (ownerDeviceId && requester.deviceId && ownerDeviceId === requester.deviceId) ||
        (ownerConnId && requester.connId && ownerConnId === requester.connId));
}
export function readPreRegisteredAgentDedupePayloadForSession(params) {
    if (!params.entry?.ok) {
        return undefined;
    }
    const payload = params.entry.payload;
    if (payload?.status !== "accepted") {
        return undefined;
    }
    if (!params.includeHidden && payload.controlUiVisible === false) {
        return undefined;
    }
    const payloadRunId = normalizeUnknownText(payload.runId);
    if (payloadRunId && payloadRunId !== params.runId) {
        return undefined;
    }
    const payloadSessionKeys = new Set([
        normalizeUnknownText(payload.sessionKey),
        ...(Array.isArray(payload.sessionKeyAliases)
            ? payload.sessionKeyAliases.map(normalizeUnknownText)
            : []),
    ]);
    const hasPayloadSessionKey = [...payloadSessionKeys].some(Boolean);
    if ((hasPayloadSessionKey && !payloadSessionKeys.has(params.sessionKey)) ||
        (!hasPayloadSessionKey && payloadRunId !== params.runId)) {
        return undefined;
    }
    const agentId = normalizeOptionalText(params.agentId)?.toLowerCase();
    if (agentId) {
        const sessionAgentId = resolveChatRunOwnerAgentId({
            agentId: normalizeUnknownText(payload.agentId),
            sessionKey: params.sessionKey,
            defaultAgentId: params.defaultAgentId,
        });
        if (sessionAgentId !== agentId) {
            return undefined;
        }
    }
    return payload;
}
export function readPreRegisteredRun(params) {
    if (!params.key.startsWith(params.keyPrefix) || !params.entry?.ok) {
        return undefined;
    }
    const payload = params.entry.payload;
    if (payload?.status !== "accepted") {
        return undefined;
    }
    if (!params.includeHidden && payload.controlUiVisible === false) {
        return undefined;
    }
    const runId = normalizeUnknownText(payload.runId) ??
        normalizeOptionalText(params.key.slice(params.keyPrefix.length));
    const sessionKey = normalizeUnknownText(payload.sessionKey);
    if (!runId || !sessionKey) {
        return undefined;
    }
    return { runId, sessionKey, payload };
}
export function canRequesterAbortPreRegisteredRun(payload, requester) {
    return canRequesterAbortChatRun({
        ownerConnId: normalizeUnknownText(payload.ownerConnId),
        ownerDeviceId: normalizeUnknownText(payload.ownerDeviceId),
    }, requester);
}
function resolvePreRegisteredAgentDedupeKeys(payload, runId) {
    const keys = [`agent:${runId}`];
    const payloadKeys = Array.isArray(payload.dedupeKeys) ? payload.dedupeKeys : [];
    for (const key of payloadKeys) {
        const normalized = normalizeUnknownText(key);
        if (normalized?.startsWith("agent:")) {
            keys.push(normalized);
        }
    }
    return uniqueStrings(keys);
}
export function writePreRegisteredAgentAbort(params) {
    const endedAt = params.endedAt ?? Date.now();
    const payloadAgentId = normalizeUnknownText(params.payload.agentId);
    for (const key of resolvePreRegisteredAgentDedupeKeys(params.payload, params.runId)) {
        setGatewayDedupeEntry({
            dedupe: params.context.dedupe,
            key,
            entry: {
                ts: endedAt,
                ok: true,
                payload: {
                    runId: params.runId,
                    ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
                    ...(payloadAgentId ? { agentId: payloadAgentId } : {}),
                    ...(params.payload.controlUiVisible === false ? { controlUiVisible: false } : {}),
                    status: "timeout",
                    summary: "aborted",
                    stopReason: params.stopReason,
                    endedAt,
                },
            },
        });
    }
}
export function writePreRegisteredChatAbort(params) {
    const endedAt = params.endedAt ?? Date.now();
    const payload = buildAbortedChatSendPayload({
        runId: params.runId,
        stopReason: params.stopReason,
        endedAt,
    });
    params.context.chatRunState.getOrCreate(params.runId).abortMarker =
        createChatAbortMarker(endedAt);
    const pendingKey = pendingChatSendDedupeKey(params.runId);
    const pendingAttemptId = normalizeUnknownText(params.context.dedupe.get(pendingKey)?.payload
        ?.attemptId);
    if (!params.attemptId || pendingAttemptId === params.attemptId) {
        params.context.dedupe.delete(pendingKey);
    }
    setGatewayDedupeEntry({
        dedupe: params.context.dedupe,
        key: `chat:${params.runId}`,
        entry: { ts: endedAt, ok: true, payload },
    });
}
export function resolveAuthorizedPreRegisteredRunsForSessionKeys(params) {
    const sessionKeys = new Set(Array.from(params.sessionKeys, (sessionKey) => normalizeOptionalText(sessionKey)).filter((sessionKey) => Boolean(sessionKey)));
    const authorizedByRunId = new Map();
    let hasUnauthorizedRuns = false;
    let hasUnauthorizedProtectedRuns = false;
    let hasProtectedRuns = false;
    for (const [key, entry] of params.context.dedupe) {
        const run = readPreRegisteredRun({
            key,
            entry,
            keyPrefix: params.keyPrefix,
            includeHidden: true,
        });
        if (!run) {
            continue;
        }
        if (params.excludeRunIds?.has(run.runId)) {
            continue;
        }
        const runSessionKeys = [
            run.sessionKey,
            ...(Array.isArray(run.payload.sessionKeyAliases)
                ? run.payload.sessionKeyAliases.map(normalizeUnknownText)
                : []),
        ];
        if (!runSessionKeys.some((sessionKey) => Boolean(sessionKey && sessionKeys.has(sessionKey)))) {
            continue;
        }
        if (params.context.chatAbortControllers.has(run.runId)) {
            continue;
        }
        const agentId = normalizeOptionalText(params.agentId)?.toLowerCase();
        if (agentId &&
            !chatRunBelongsToAgent({
                agentId: normalizeUnknownText(run.payload.agentId),
                sessionKey: run.sessionKey,
                defaultAgentId: params.defaultAgentId,
            }, agentId)) {
            continue;
        }
        const requesterCanAbort = canRequesterAbortPreRegisteredRun(run.payload, params.requester);
        const isProtected = params.includeProtectedRuns !== true &&
            (run.payload.controlUiVisible === false ||
                (params.preserveSideRuns && normalizeUnknownText(run.payload.turnKind) === "btw"));
        if (isProtected) {
            // Broad lifecycle cleanup still needs ownership, while ordinary chat.abort
            // must keep treating hidden or preserved work as a non-match.
            hasProtectedRuns = true;
            if (!requesterCanAbort) {
                hasUnauthorizedProtectedRuns = true;
            }
            continue;
        }
        if (requesterCanAbort) {
            authorizedByRunId.set(run.runId, run);
        }
        else {
            hasUnauthorizedRuns = true;
        }
    }
    return {
        authorizedRuns: [...authorizedByRunId.values()],
        hasUnauthorizedRuns,
        hasUnauthorizedProtectedRuns,
        hasProtectedRuns,
    };
}
export function resolveAuthorizedRunsForSessionKeys(params) {
    const sessionKeys = new Set(Array.from(params.sessionKeys, (sessionKey) => normalizeOptionalText(sessionKey)).filter((sessionKey) => Boolean(sessionKey)));
    const sessionIds = new Set(Array.from(params.sessionIds ?? [], (sessionId) => normalizeOptionalText(sessionId)).filter((sessionId) => Boolean(sessionId)));
    const agentId = normalizeOptionalText(params.agentId)?.toLowerCase();
    const authorizedRuns = [];
    const matchedRunIds = [];
    let hasUnauthorizedRuns = false;
    let hasUnauthorizedProtectedRuns = false;
    let hasProtectedRuns = false;
    for (const [runId, active] of params.chatAbortControllers) {
        if (params.excludeRunIds?.has(runId)) {
            continue;
        }
        if (!sessionKeys.has(active.sessionKey) && !sessionIds.has(active.sessionId)) {
            continue;
        }
        if (agentId &&
            !chatRunBelongsToAgent({
                agentId: active.agentId,
                sessionKey: active.sessionKey,
                defaultAgentId: params.defaultAgentId,
            }, agentId)) {
            continue;
        }
        matchedRunIds.push(runId);
        const requesterCanAbort = canRequesterAbortChatRun(active, params.requester);
        const isProtected = params.includeProtectedRuns !== true &&
            (active.controlUiVisible === false || (params.preserveSideRuns && active.turnKind === "btw"));
        if (isProtected) {
            // Broad lifecycle cleanup still needs ownership, while ordinary chat.abort
            // must keep treating hidden or preserved work as a non-match.
            hasProtectedRuns = true;
            if (!requesterCanAbort) {
                hasUnauthorizedProtectedRuns = true;
            }
            continue;
        }
        if (requesterCanAbort) {
            authorizedRuns.push({ runId, sessionKey: active.sessionKey, entry: active });
        }
        else {
            hasUnauthorizedRuns = true;
        }
    }
    return {
        authorizedRuns,
        matchedRunIds,
        hasUnauthorizedRuns,
        hasUnauthorizedProtectedRuns,
        hasProtectedRuns,
    };
}
