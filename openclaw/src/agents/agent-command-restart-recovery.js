import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { collectDeliveredMediaUrls, collectMessagingToolDeliveredMediaUrls, hasCommittedOutboundDeliveryEvidence, hasExplicitlyVisibleAgentPayload, hasUnaccountedMessagingToolAggregateEvidence, hasVisibleAgentPayload, hasVisibleCommittedMessagingToolDeliveryEvidence, } from "./embedded-agent-runner/delivery-evidence.js";
import { mergeAttemptToolMediaPayloads } from "./embedded-agent-runner/run/tool-media-payloads.js";
function normalizeOptionalThreadId(value) {
    return (normalizeOptionalString(value) ??
        (typeof value === "number" && Number.isFinite(value) ? String(value) : undefined));
}
/** Replace model-selected media with the exact host-owned delivery set. */
export function constrainRestartRecoveryDeliveryPayloads(payloads, mediaUrls, suppressText = false) {
    const constrained = [];
    for (const payload of payloads ?? []) {
        const constrainedPayload = {};
        if (!suppressText && typeof payload.text === "string") {
            constrainedPayload.text = payload.text;
        }
        if (payload.isError === true) {
            constrainedPayload.isError = true;
        }
        if (payload.isReasoning === true) {
            constrainedPayload.isReasoning = true;
        }
        if (payload.isCommentary === true) {
            constrainedPayload.isCommentary = true;
        }
        if (payload.isReasoningSnapshot === true) {
            constrainedPayload.isReasoningSnapshot = true;
        }
        if (payload.isCompactionNotice === true) {
            constrainedPayload.isCompactionNotice = true;
        }
        if (payload.isFallbackNotice === true) {
            constrainedPayload.isFallbackNotice = true;
        }
        if (payload.isStatusNotice === true) {
            constrainedPayload.isStatusNotice = true;
        }
        if (Object.keys(constrainedPayload).length > 0) {
            constrained.push(constrainedPayload);
        }
    }
    const exactMediaUrls = Array.from(new Set(mediaUrls.map((url) => url.trim()).filter((url) => url.length > 0)));
    if (exactMediaUrls.length === 0) {
        return constrained;
    }
    if (!suppressText) {
        const visibleReplyIndex = constrained.findIndex((payload) => hasVisibleAgentPayload({ payloads: [payload] }, {
            includeErrorPayloads: false,
            includeSilentReplyPayloads: false,
            requireTerminalContent: true,
        }));
        if (visibleReplyIndex >= 0) {
            const visibleReply = constrained[visibleReplyIndex];
            if (visibleReply) {
                // Recovery owns the exact artifacts; merge them with the actual final
                // reply so automatic delivery cannot emit a caption before its media.
                const [mergedReply] = mergeAttemptToolMediaPayloads({
                    payloads: [visibleReply],
                    toolMediaUrls: exactMediaUrls,
                    hostOwnedToolMediaUrls: exactMediaUrls,
                    toolTrustedLocalMedia: true,
                    sourceReplyDeliveryMode: "automatic",
                }) ?? [];
                if (mergedReply) {
                    constrained[visibleReplyIndex] = mergedReply;
                    return constrained;
                }
            }
        }
    }
    constrained.push({ mediaUrls: exactMediaUrls, trustedLocalMedia: true });
    return constrained;
}
/** Reduce a terminal result to bounded, route-checkable delivery evidence. */
export function buildRestartRecoveryTerminalDeliveryEvidence(result) {
    const rawPayloads = Array.isArray(result.payloads) ? result.payloads : undefined;
    const payloads = Array.isArray(rawPayloads)
        ? rawPayloads.slice(0, 64).map((payload) => {
            const mediaUrls = collectDeliveredMediaUrls({ payloads: [payload] });
            const visible = hasExplicitlyVisibleAgentPayload(payload);
            const evidence = { visible };
            if (mediaUrls.length > 0) {
                evidence.mediaUrls = mediaUrls;
            }
            return evidence;
        })
        : undefined;
    const payloadsTruncated = rawPayloads && rawPayloads.length > 64 ? true : undefined;
    const rawDeliveryStatus = result.deliveryStatus;
    const status = rawDeliveryStatus?.status === "failed" ||
        rawDeliveryStatus?.status === "partial_failed" ||
        rawDeliveryStatus?.status === "sent" ||
        rawDeliveryStatus?.status === "suppressed"
        ? rawDeliveryStatus.status
        : undefined;
    const rawPayloadOutcomes = rawDeliveryStatus && typeof rawDeliveryStatus === "object"
        ? rawDeliveryStatus.payloadOutcomes
        : undefined;
    const payloadOutcomes = Array.isArray(rawPayloadOutcomes)
        ? rawPayloadOutcomes.flatMap((outcome) => {
            if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) {
                return [];
            }
            const record = outcome;
            const outcomeStatus = record.status === "failed" || record.status === "sent" || record.status === "suppressed"
                ? record.status
                : undefined;
            if (!outcomeStatus || typeof record.index !== "number" || !Number.isInteger(record.index)) {
                return [];
            }
            return [
                {
                    index: record.index,
                    status: outcomeStatus,
                    ...(typeof record.sentBeforeError === "boolean"
                        ? { sentBeforeError: record.sentBeforeError }
                        : {}),
                },
            ];
        })
        : undefined;
    const errorMessage = normalizeOptionalString(rawDeliveryStatus?.errorMessage);
    const deliveryStatus = status
        ? {
            status,
            ...(errorMessage ? { errorMessage } : {}),
            ...(payloadOutcomes?.length ? { payloadOutcomes } : {}),
        }
        : undefined;
    const rawMessagingToolSentTargets = Array.isArray(result.messagingToolSentTargets)
        ? result.messagingToolSentTargets
        : undefined;
    const messagingToolSentTargets = rawMessagingToolSentTargets
        ? rawMessagingToolSentTargets.slice(0, 64).flatMap((target) => {
            if (!target || typeof target !== "object" || Array.isArray(target)) {
                return [];
            }
            const record = target;
            const mediaUrls = collectMessagingToolDeliveredMediaUrls({
                messagingToolSentTargets: [record],
            });
            const visible = hasVisibleCommittedMessagingToolDeliveryEvidence({
                messagingToolSentTargets: [record],
            });
            const evidence = { visible };
            const provider = normalizeOptionalString(record.provider);
            const accountId = normalizeOptionalString(record.accountId);
            const to = normalizeOptionalString(record.to);
            const threadId = normalizeOptionalThreadId(record.threadId);
            if (provider) {
                evidence.provider = provider;
            }
            if (accountId) {
                evidence.accountId = accountId;
            }
            if (to) {
                evidence.to = to;
            }
            if (threadId) {
                evidence.threadId = threadId;
            }
            if (record.threadImplicit === true) {
                evidence.threadImplicit = true;
            }
            if (record.threadSuppressed === true) {
                evidence.threadSuppressed = true;
            }
            if (mediaUrls.length > 0) {
                evidence.mediaUrls = mediaUrls;
            }
            return [evidence];
        })
        : undefined;
    const messagingToolSentTargetsTruncated = rawMessagingToolSentTargets && rawMessagingToolSentTargets.length > 64
        ? true
        : undefined;
    const messagingToolAggregateEvidenceUnaccounted = hasUnaccountedMessagingToolAggregateEvidence(result)
        ? true
        : undefined;
    const restartUnsafeSideEffectsDetected = hasCommittedOutboundDeliveryEvidence(result) ||
        result.didSendDeterministicApprovalPrompt === true
        ? true
        : undefined;
    return {
        captured: true,
        ...(payloads?.length ? { payloads } : {}),
        ...(payloadsTruncated ? { payloadsTruncated } : {}),
        ...(deliveryStatus ? { deliveryStatus } : {}),
        ...(messagingToolSentTargets?.length ? { messagingToolSentTargets } : {}),
        ...(messagingToolSentTargetsTruncated ? { messagingToolSentTargetsTruncated } : {}),
        ...(messagingToolAggregateEvidenceUnaccounted
            ? { messagingToolAggregateEvidenceUnaccounted }
            : {}),
        ...(restartUnsafeSideEffectsDetected ? { restartUnsafeSideEffectsDetected } : {}),
    };
}
export function shouldPersistCurrentRunSessionCleanup(current, sessionId) {
    return (current !== undefined && current.sessionId === sessionId && current.abortedLastRun !== true);
}
export function shouldPersistRestartRecoveryContextClaim(current, sessionId, runId, allowCreate) {
    if (!current) {
        return allowCreate;
    }
    if (!shouldPersistCurrentRunSessionCleanup(current, sessionId)) {
        return false;
    }
    return (current.restartRecoveryDeliveryRunId === undefined ||
        current.restartRecoveryDeliveryRunId === runId);
}
export function shouldPersistRestartRecoveryCleanup(current, sessionId, runId) {
    return (shouldPersistCurrentRunSessionCleanup(current, sessionId) &&
        current?.restartRecoveryDeliveryRunId === runId);
}
export function buildCurrentRunRestartRecoveryClaim(params) {
    // Recovery can preclaim a run by id. Preserve its original source semantics
    // while the resumed RPC replaces only the active delivery run id.
    const adoptsExistingClaim = params.entry.restartRecoveryDeliveryRunId === params.runId;
    const createsTranscriptOnlySourceClaim = params.sourceRunId !== undefined && params.deliveryContext === undefined;
    const createsScopedDeliveryClaim = params.sourceRunId !== undefined;
    if (!adoptsExistingClaim && createsScopedDeliveryClaim && !params.sourceIngress) {
        throw new Error("restart recovery source ownership is required for a new claim");
    }
    return {
        restartRecoveryDeliveryContext: adoptsExistingClaim
            ? params.entry.restartRecoveryDeliveryContext
            : params.deliveryContext,
        restartRecoveryDeliveryMediaUrls: adoptsExistingClaim
            ? params.entry.restartRecoveryDeliveryMediaUrls
            : createsScopedDeliveryClaim && params.deliveryMediaUrls !== undefined
                ? [...params.deliveryMediaUrls]
                : undefined,
        restartRecoveryDisableMessageTool: adoptsExistingClaim
            ? params.entry.restartRecoveryDisableMessageTool
            : createsScopedDeliveryClaim && params.disableMessageTool === true
                ? true
                : undefined,
        restartRecoverySuppressTextDelivery: adoptsExistingClaim
            ? params.entry.restartRecoverySuppressTextDelivery
            : createsScopedDeliveryClaim && params.suppressTextDelivery === true
                ? true
                : undefined,
        restartRecoveryDeliveryRunId: params.deliveryContext || adoptsExistingClaim || createsTranscriptOnlySourceClaim
            ? params.runId
            : undefined,
        restartRecoveryDeliverySourceRunId: adoptsExistingClaim
            ? params.entry.restartRecoveryDeliverySourceRunId
            : params.sourceRunId,
        restartRecoverySourceIngress: adoptsExistingClaim
            ? params.entry.restartRecoverySourceIngress
            : createsScopedDeliveryClaim
                ? params.sourceIngress
                : undefined,
        restartRecoverySourceReplyDeliveryMode: adoptsExistingClaim
            ? params.entry.restartRecoverySourceReplyDeliveryMode
            : params.sourceRunId
                ? params.sourceReplyDeliveryMode
                : undefined,
        restartRecoveryForceSafeTools: adoptsExistingClaim
            ? params.entry.restartRecoveryForceSafeTools
            : createsScopedDeliveryClaim && params.forceRestartSafeTools === true
                ? true
                : undefined,
    };
}
