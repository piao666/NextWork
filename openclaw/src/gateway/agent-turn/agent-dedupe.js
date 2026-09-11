import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { setGatewayDedupeEntry } from "./agent-job.js";
export function resolveAgentDedupeKeys(params) {
    const keys = [`agent:${params.idempotencyKey}`];
    const approvalId = params.execApprovalFollowupApprovalId?.trim();
    if (approvalId) {
        keys.push(`agent:exec-approval-followup:${approvalId}`);
    }
    return uniqueStrings(keys);
}
export function readGatewayDedupeEntry(params) {
    for (const key of params.keys) {
        const entry = params.dedupe.get(key);
        if (entry) {
            return entry;
        }
    }
    return undefined;
}
export function isAcceptedAgentDedupePayload(payload) {
    return (typeof payload === "object" &&
        payload !== null &&
        payload.status === "accepted");
}
function isPreRegistrationAbortedAgentDedupePayload(payload) {
    const stopReason = payload?.stopReason;
    return (typeof payload === "object" &&
        payload !== null &&
        payload.status === "timeout" &&
        (stopReason === "rpc" || stopReason === "stop"));
}
export function isPreRegistrationAbortedAgentDedupeEntryForSession(params) {
    if (!params.entry?.ok || !isPreRegistrationAbortedAgentDedupePayload(params.entry.payload)) {
        return false;
    }
    const payload = params.entry.payload;
    const payloadRunId = typeof payload.runId === "string" ? payload.runId.trim() : "";
    if (payloadRunId && payloadRunId !== params.runId) {
        return false;
    }
    const payloadSessionKey = typeof payload.sessionKey === "string" && payload.sessionKey.trim()
        ? payload.sessionKey.trim()
        : undefined;
    const payloadAgentId = typeof payload.agentId === "string" && payload.agentId.trim()
        ? payload.agentId.trim()
        : undefined;
    if (params.agentId && payloadAgentId !== params.agentId) {
        return false;
    }
    const expectedSessionKeys = new Set([params.sessionKey, ...(params.alternateSessionKeys ?? [])].filter((value) => Boolean(value?.trim())));
    return (!payloadSessionKey ||
        expectedSessionKeys.size === 0 ||
        expectedSessionKeys.has(payloadSessionKey));
}
export function setGatewayDedupeEntries(params) {
    for (const key of params.keys) {
        setGatewayDedupeEntry({
            dedupe: params.dedupe,
            key,
            entry: params.entry,
        });
    }
}
export function setAbortedAgentDedupeEntries(params) {
    setGatewayDedupeEntries({
        dedupe: params.dedupe,
        keys: params.keys,
        entry: {
            ts: Date.now(),
            ok: true,
            payload: {
                runId: params.runId,
                ...(params.agentId ? { agentId: params.agentId } : {}),
                ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
                status: "timeout",
                summary: "aborted",
                stopReason: params.stopReason,
                timeoutPhase: "queue",
                providerStarted: false,
            },
        },
    });
}
