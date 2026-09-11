import crypto from "node:crypto";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
// Gateway RPC execution and inbound dispatch can live in different bundled chunks.
// Keep one process-wide registry so either chunk observes the same pending turn.
const pendingTurns = resolveGlobalSingleton(Symbol.for("openclaw.pendingConversationTurns"), () => new Map(), (turns) => {
    for (const pending of turns.values()) {
        pending.settle(undefined);
    }
});
function pendingTurnKey(agentId, id) {
    return JSON.stringify([agentId, id]);
}
/** Registers one process-local waiter; transcript correlation remains durable after completion. */
export function registerPendingConversationTurn(params) {
    const agentId = normalizeOptionalString(params.agentId);
    if (!agentId) {
        throw new Error("conversation turn requires an agent id");
    }
    const id = normalizeOptionalString(params.id) ?? crypto.randomUUID();
    const key = pendingTurnKey(agentId, id);
    if (pendingTurns.has(key)) {
        throw new Error(`conversation turn already pending for ${agentId}: ${id}`);
    }
    const createdAt = Date.now();
    const timeoutMs = Math.max(0, params.timeoutMs);
    let settled = false;
    let resolvePromise = () => undefined;
    const promise = new Promise((resolve) => {
        resolvePromise = resolve;
    });
    let resolveCorrelationReady = () => undefined;
    const correlationReady = new Promise((resolve) => {
        resolveCorrelationReady = resolve;
    });
    let correlationReadySettled = false;
    const markCorrelationReady = () => {
        if (correlationReadySettled) {
            return;
        }
        correlationReadySettled = true;
        resolveCorrelationReady();
    };
    let timer;
    const stopTimeout = () => {
        if (timer) {
            clearTimeout(timer);
            timer = undefined;
        }
    };
    const settle = (reply) => {
        if (settled) {
            return;
        }
        settled = true;
        markCorrelationReady();
        if (pendingTurns.get(key) === pending) {
            pendingTurns.delete(key);
        }
        stopTimeout();
        params.signal?.removeEventListener("abort", cancel);
        resolvePromise(reply);
    };
    const cancel = () => settle(undefined);
    const pending = {
        key,
        agentId,
        id,
        conversationRef: params.conversationRef,
        sessionId: params.sessionId,
        threadId: normalizeOptionalString(params.threadId),
        createdAt,
        correlationReady,
        markCorrelationReady,
        stopTimeout,
        claimed: false,
        settle,
    };
    pendingTurns.set(key, pending);
    timer = setTimeout(cancel, timeoutMs);
    timer.unref?.();
    params.signal?.addEventListener("abort", cancel, { once: true });
    if (params.signal?.aborted) {
        cancel();
    }
    return {
        id,
        setOutboundMessageId: (messageId) => {
            if (pendingTurns.get(key) !== pending) {
                return;
            }
            pending.outboundMessageId = normalizeOptionalString(messageId);
            if (!pending.outboundMessageId) {
                pending.settle(undefined);
            }
        },
        markReady: () => {
            if (pendingTurns.get(key) !== pending) {
                return;
            }
            if (pending.outboundMessageId) {
                pending.markCorrelationReady();
            }
            else {
                pending.settle(undefined);
            }
        },
        wait: async () => await promise,
        cancel,
    };
}
/** Cancels one Gateway-owned turn so a late reply follows ordinary inbound dispatch. */
export function cancelPendingConversationTurn(params) {
    const agentId = normalizeOptionalString(params.agentId);
    const id = normalizeOptionalString(params.id);
    const pending = agentId && id ? pendingTurns.get(pendingTurnKey(agentId, id)) : undefined;
    if (!pending) {
        return false;
    }
    pending.settle(undefined);
    return true;
}
/** Claims a correlated inbound reply so the waiting turn can consume it without a second agent run. */
export async function claimPendingConversationTurnReply(params) {
    const replyToId = normalizeOptionalString(params.replyToId);
    if (!replyToId) {
        return undefined;
    }
    const threadId = normalizeOptionalString(params.threadId);
    const parentConversationRef = normalizeOptionalString(params.parentConversationRef);
    const agentId = normalizeOptionalString(params.agentId);
    if (!agentId) {
        return undefined;
    }
    const pending = [...pendingTurns.values()]
        .filter((candidate) => !candidate.claimed &&
        candidate.agentId === agentId &&
        (candidate.conversationRef === params.conversationRef ||
            // Some transports promote an unthreaded message into a thread whose
            // id is that message id. Require the attested parent conversation too;
            // shared-main sessions can contain unrelated peers.
            (!candidate.threadId &&
                threadId === replyToId &&
                parentConversationRef === candidate.conversationRef)) &&
        candidate.sessionId === params.sessionId &&
        (!candidate.threadId || !threadId || candidate.threadId === threadId))
        .toSorted((left, right) => left.createdAt - right.createdAt)
        .find((candidate) => candidate.outboundMessageId === replyToId);
    if (!pending) {
        return undefined;
    }
    pending.claimed = true;
    // Only an exact transport match can wait for outbound transcript durability.
    // Cancellation/deadline also releases this gate, so inbound dispatch stays bounded.
    await pending.correlationReady;
    if (pendingTurns.get(pending.key) !== pending) {
        return undefined;
    }
    // Keep the timer armed until complete(). The capture owner performs only a
    // synchronous guarded commit here; any accidental await yields so timeout wins.
    const reply = {
        conversationRef: params.conversationRef,
        messageId: params.messageId,
        ...(replyToId ? { replyToId } : {}),
        ...(threadId ? { threadId } : {}),
        text: params.text,
        timestamp: params.timestamp ?? Date.now(),
    };
    return {
        turnId: pending.id,
        sessionId: pending.sessionId,
        complete: (completion = {}) => {
            pending.settle({
                ...reply,
                ...(completion.transcriptArtifactId
                    ? { transcriptArtifactId: completion.transcriptArtifactId }
                    : {}),
                ...(completion.transcriptMessageId
                    ? { transcriptMessageId: completion.transcriptMessageId }
                    : {}),
            });
        },
        release: () => {
            // Persistence can fail after a transport reply was claimed. Keep the
            // waiter alive so a transport retry can claim it before the deadline.
            if (pendingTurns.get(pending.key) === pending) {
                pending.claimed = false;
            }
        },
    };
}
