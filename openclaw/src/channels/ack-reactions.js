/** Channel-level policy for which inbound messages should receive an ack reaction. */
import { toErrorObject } from "../infra/errors.js";
/** Resolves the generic ack reaction gate without sending or removing reactions. */
export function shouldAckReaction(params) {
    const scope = params.scope ?? "group-mentions";
    if (scope === "off" || scope === "none") {
        return false;
    }
    // Ambient room events stay silent unless the operator explicitly chose the
    // unconditional scope. This keeps every channel on the same `all` contract.
    if (params.inboundEventKind === "room_event" && scope !== "all") {
        return false;
    }
    if (scope === "all") {
        return true;
    }
    if (scope === "direct") {
        return params.isDirect;
    }
    if (scope === "group-all") {
        return params.isGroup;
    }
    if (scope === "group-mentions") {
        if (!params.isMentionableGroup) {
            return false;
        }
        if (!params.canDetectMention) {
            return false;
        }
        // Whether the group *requires* a mention is a separate policy: a group that
        // answers everything still acks the messages that address the agent.
        // Group activation can stand in for a literal mention when another gate already established
        // that this inbound message belongs to the active conversation.
        return params.effectiveWasMentioned || params.shouldBypassMention === true;
    }
    return false;
}
/** Starts sending an ack reaction and returns the success-tracking cleanup handle. */
export function createAckReactionHandle(params) {
    const ackReactionValue = params.ackReactionValue.trim();
    if (!ackReactionValue) {
        return null;
    }
    let sendPromise;
    try {
        // Send starts eagerly so callers can keep processing while the channel API resolves.
        sendPromise = params.send();
    }
    catch (err) {
        // Convert sync throws into the same Promise<boolean> flow used for async send failures.
        sendPromise = Promise.reject(toErrorObject(err, "Non-Error rejection"));
    }
    return {
        ackReactionPromise: sendPromise.then(() => true, (err) => {
            params.onSendError?.(err);
            return false;
        }),
        ackReactionValue,
        remove: params.remove,
    };
}
/** Schedules removal of a previously sent ack reaction after reply delivery. */
export function removeAckReactionAfterReply(params) {
    if (!params.removeAfterReply) {
        return;
    }
    if (!params.ackReactionPromise) {
        return;
    }
    if (!params.ackReactionValue) {
        return;
    }
    // Only remove if the send actually succeeded; failed sends are already reported by the handle.
    void params.ackReactionPromise.then((didAck) => {
        if (!didAck) {
            return;
        }
        params.remove().catch((err) => params.onError?.(err));
    });
}
/** Convenience wrapper that removes an ack reaction handle after reply delivery. */
export function removeAckReactionHandleAfterReply(params) {
    removeAckReactionAfterReply({
        removeAfterReply: params.removeAfterReply,
        ackReactionPromise: params.ackReaction?.ackReactionPromise ?? null,
        ackReactionValue: params.ackReaction?.ackReactionValue ?? null,
        remove: params.ackReaction?.remove ?? (async () => { }),
        onError: params.onError,
    });
}
