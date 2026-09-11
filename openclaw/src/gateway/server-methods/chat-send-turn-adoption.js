import { completeQueuedChatTurn, registerQueuedChatTurn, retireQueuedChatTurnCancellation, } from "../chat-queued-turns.js";
import { createChatSendLateFollowupDisposition } from "./chat-send-late-followup.js";
import { createChatSendLateReplyFinalizer } from "./chat-send-source-finalization.js";
import { normalizeOptionalChatText } from "./chat-text-normalization.js";
export function createChatSendTurnAdoptionLifecycle(params) {
    let enqueued = false;
    let releaseWorkAdmission;
    const lateFollowup = createChatSendLateFollowupDisposition({
        runId: params.runId,
        originatingChannel: params.originatingChannel,
        logGateway: params.context.logGateway,
        deliver: createChatSendLateReplyFinalizer({
            accountId: params.accountId,
            context: params.context,
            session: params.session,
        }),
    });
    const lifecycle = {
        // Gateway cancel identity only — share collect key via ownerKey.
        admission: "cancel-only",
        ...(params.originatingLeafEntryId !== undefined
            ? { originatingLeafEntryId: params.originatingLeafEntryId }
            : {}),
        ownerKey: params.ownerKey,
        onAdopted: async () => { },
        onDeferred: () => {
            if (params.hasCronCreatorAuthority) {
                lifecycle.cronCreatorAuthorityUnavailable = "queued-local-operator";
            }
            enqueued = registerQueuedChatTurn({
                chatQueuedTurns: params.chatQueuedTurns,
                runId: params.runId,
                controller: params.controller,
                sessionId: params.sessionId,
                sessionKey: params.sessionKey,
                agentId: params.agentId,
                ownerConnId: normalizeOptionalChatText(params.ownerConnId),
                ownerDeviceId: normalizeOptionalChatText(params.ownerDeviceId),
            });
            if (enqueued && !releaseWorkAdmission) {
                // Retain the session fence until this detached queued turn is adopted.
                releaseWorkAdmission = params.retainWorkAdmission();
            }
            if (enqueued) {
                lateFollowup.recordQueued();
            }
            return enqueued;
        },
        onCancellationRetired: () => {
            retireQueuedChatTurnCancellation(params.chatQueuedTurns, params.runId, params.controller);
        },
        onSettled: () => {
            completeQueuedChatTurn(params.chatQueuedTurns, params.runId, params.controller);
            releaseWorkAdmission?.();
            releaseWorkAdmission = undefined;
        },
    };
    return {
        lifecycle,
        isEnqueued: () => enqueued,
        onQueueDisposition: (reason) => {
            params.context.logGateway.info("chat queue turn intentionally skipped", {
                runId: params.runId,
                sessionKey: params.sessionKey,
                outcome: "skipped",
                reason,
            });
        },
        onQueuedFollowupReplyBatch: lateFollowup.deliver,
    };
}
