import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { hasOutboundDeliveryEvidence } from "../delivery-evidence.js";
export function normalizeEmbeddedRunAttemptResult(attempt) {
    const raw = attempt;
    const runtimeContinuationReplayMetadata = raw.runtimeContinuationStarted === true
        ? { hadPotentialSideEffects: true, replaySafe: false }
        : undefined;
    return {
        ...attempt,
        assistantTexts: raw.assistantTexts ?? [],
        toolMetas: raw.toolMetas ?? [],
        acceptedSessionSpawns: raw.acceptedSessionSpawns ?? [],
        messagesSnapshot: raw.messagesSnapshot ?? [],
        messagingToolSentTexts: raw.messagingToolSentTexts ?? [],
        messagingToolSentMediaUrls: raw.messagingToolSentMediaUrls ?? [],
        messagingToolSentTargets: raw.messagingToolSentTargets ?? [],
        messagingToolSourceReplyPayloads: raw.messagingToolSourceReplyPayloads ?? [],
        didDeliverSourceReplyViaMessageTool: raw.didDeliverSourceReplyViaMessageTool === true,
        itemLifecycle: raw.itemLifecycle ?? {
            startedCount: 0,
            completedCount: 0,
            activeCount: 0,
        },
        replayMetadata: runtimeContinuationReplayMetadata ??
            raw.replayMetadata ?? { hadPotentialSideEffects: true, replaySafe: false },
        currentAttemptReplayMetadata: runtimeContinuationReplayMetadata ?? raw.currentAttemptReplayMetadata ?? undefined,
    };
}
export function hasCompletedModelProgressForIdleBreaker(attempt) {
    return (attempt.assistantTexts.some((text) => text.trim().length > 0) ||
        attempt.toolMetas.length > 0 ||
        (attempt.clientToolCalls?.length ?? 0) > 0 ||
        hasOutboundDeliveryEvidence(attempt) ||
        attempt.itemLifecycle.completedCount > 0);
}
export function buildTraceToolSummary(params) {
    if (!params.toolMetas?.length) {
        return undefined;
    }
    const tools = [];
    const seen = new Set();
    for (const entry of params.toolMetas) {
        const toolName = normalizeOptionalString(entry.toolName);
        if (!toolName || seen.has(toolName)) {
            continue;
        }
        seen.add(toolName);
        tools.push(toolName);
    }
    const failedToolCalls = params.toolMetas.filter((entry) => entry.isError === true).length;
    return {
        calls: params.toolMetas.length,
        tools,
        // Per-call error metadata is additive to the shipped harness result contract.
        // Keep the prior any-failure signal for external harnesses that do not emit it yet.
        failures: failedToolCalls || Number(params.fallbackHadFailure),
    };
}
