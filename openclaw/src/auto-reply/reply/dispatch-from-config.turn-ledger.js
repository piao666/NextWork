// Per-dispatch settled-delivery ledger (#114768). Answers "did this turn produce
// a visible message" from transport settlement, not queue/route admission. Every
// dispatcher send in the dispatch pipeline goes through sendQueued and every
// routed transport result is recorded, so no delivery lane can bypass the
// no-visible-reply fallback gate with a fresh inference flag.
import { hasOutboundReplyContent } from "openclaw/plugin-sdk/reply-payload";
import { runWithDispatchAbortSignal } from "./dispatch-from-config.abort.js";
import { ReplyDispatchDeliveryError } from "./reply-dispatch-outcome.js";
import { captureReplyDispatchDeliveryOutcome, waitForReplyDispatcherIdle, } from "./reply-dispatcher.js";
// Failsafe for transports that never settle: the completion barrier bounds
// delivery waits at the operation layer, and finalization must not out-wait it.
const SETTLE_QUEUED_TIMEOUT_MS = 30000;
export async function requireQueuedReplyDelivery(params) {
    if (!params.delivery.queued) {
        throw new Error("queued reply delivery failed");
    }
    const outcome = params.delivery.outcome;
    if (!outcome) {
        const receipt = await waitForReplyDispatcherIdle(params.dispatcher, params.abortSignal);
        if (params.dispatcher.supportsSettledReceipt === true &&
            receipt?.anyVisibleDelivered !== true) {
            throw new Error("queued reply delivery failed");
        }
        return;
    }
    const settledOutcome = await runWithDispatchAbortSignal(params.abortSignal, () => outcome);
    if (settledOutcome !== "delivered") {
        throw new ReplyDispatchDeliveryError(settledOutcome);
    }
}
export function createReplyTurnLedger(dispatcher) {
    let visibleDeliveries = 0;
    const enqueue = (kind, payload) => {
        if (kind === "tool") {
            return dispatcher.sendToolResult(payload);
        }
        if (kind === "block") {
            return dispatcher.sendBlockReply(payload);
        }
        return dispatcher.sendFinalReply(payload);
    };
    return {
        sendQueued(kind, payload) {
            const capture = dispatcher.supportsSettledReceipt === true
                ? captureReplyDispatchDeliveryOutcome(payload)
                : undefined;
            const queued = enqueue(kind, payload);
            if (!queued) {
                return { queued: false };
            }
            if (!capture) {
                // Legacy dispatchers expose admission only. Treat an accepted send as
                // potentially visible so the fallback cannot duplicate its delivery.
                visibleDeliveries += 1;
                return { queued: true };
            }
            if (!capture.isTracked()) {
                return { queued: true };
            }
            return { queued: true, outcome: capture.promise };
        },
        recordRoutedDelivery(payload, delivered) {
            if (delivered && hasOutboundReplyContent(payload, { trimText: true })) {
                visibleDeliveries += 1;
            }
        },
        async settleQueued(abortSignal) {
            if (abortSignal?.aborted) {
                return "aborted";
            }
            let timedOut = false;
            let timer;
            const deadline = new Promise((resolve) => {
                timer = setTimeout(() => {
                    timedOut = true;
                    resolve();
                }, SETTLE_QUEUED_TIMEOUT_MS);
                timer.unref?.();
            });
            let removeAbortListener;
            const aborted = abortSignal
                ? new Promise((resolve) => {
                    const onAbort = () => resolve();
                    abortSignal.addEventListener("abort", onAbort, { once: true });
                    removeAbortListener = () => abortSignal.removeEventListener("abort", onAbort);
                })
                : undefined;
            try {
                const receipt = await Promise.race([
                    dispatcher.waitForIdle(),
                    deadline,
                    ...(aborted ? [aborted] : []),
                ]);
                if (abortSignal?.aborted) {
                    return "aborted";
                }
                if (timedOut) {
                    return "timed-out";
                }
                if (dispatcher.supportsSettledReceipt === true && receipt?.anyVisibleDelivered === true) {
                    visibleDeliveries += 1;
                }
                return "settled";
            }
            finally {
                if (timer) {
                    clearTimeout(timer);
                }
                removeAbortListener?.();
            }
        },
        hasVisibleDelivery: () => visibleDeliveries > 0,
    };
}
