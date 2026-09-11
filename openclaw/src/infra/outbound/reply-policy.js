// Reply policy coordinates explicit and implicit reply-to ids across chunked or
// multi-payload outbound delivery.
import { isSingleUseReplyToMode } from "../../auto-reply/reply/reply-reference.js";
export function normalizeOutboundReplyFacts(params) {
    const reply = params.reply;
    if (reply?.source === "explicit") {
        return reply;
    }
    const replyToId = reply?.replyToId ?? params.replyToId ?? undefined;
    const mode = reply?.mode ?? params.replyToMode ?? "all";
    return replyToId && mode !== "off"
        ? { source: "implicit", replyToId, mode: mode === "all" ? "all" : "first" }
        : undefined;
}
/** Creates a reply-to supplier that consumes implicit single-use reply ids once. */
export function createReplyToFanout(params) {
    const replyToId = params.replyToId ?? undefined;
    if (!replyToId) {
        return () => undefined;
    }
    const singleUse = params.replyToIdSource !== "explicit" &&
        params.replyToMode !== undefined &&
        isSingleUseReplyToMode(params.replyToMode);
    if (!singleUse) {
        return () => replyToId;
    }
    let current = replyToId;
    return () => {
        const value = current;
        current = undefined;
        return value;
    };
}
/** Builds per-payload reply routing policy for outbound delivery batches. */
export function createReplyToDeliveryPolicy(params) {
    const reply = normalizeOutboundReplyFacts(params);
    const singleUseReplyTo = reply?.source === "implicit" && isSingleUseReplyToMode(reply.mode);
    let replyToConsumed = false;
    const resolveCurrentReplyTo = (payload) => {
        if (payload.replyToId != null) {
            return payload.replyToId ? { replyToId: payload.replyToId, source: "explicit" } : {};
        }
        if (!reply) {
            return {};
        }
        if (reply.source === "explicit" || !singleUseReplyTo) {
            return { replyToId: reply.replyToId, source: reply.source };
        }
        return replyToConsumed ? {} : { replyToId: reply.replyToId, source: "implicit" };
    };
    const applyReplyToConsumption = (overrides, options) => {
        if (!options?.consumeImplicitReply || !overrides.replyToId || !singleUseReplyTo) {
            return overrides;
        }
        if (replyToConsumed) {
            // Single-use implicit reply targets apply to the first delivered payload only;
            // later payloads must not accidentally thread into the same source message.
            return { ...overrides, replyToId: undefined };
        }
        replyToConsumed = true;
        return overrides;
    };
    return { resolveCurrentReplyTo, applyReplyToConsumption };
}
