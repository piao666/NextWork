import { isAbortError, racePromiseWithAbortSignal } from "../../infra/abort-signal.js";
export class DispatchReplyOperationAbortedError extends Error {
    constructor() {
        super("Dispatch reply operation aborted");
        this.name = "AbortError";
    }
}
export function isDispatchReplyOperationAbortedError(error) {
    return error instanceof DispatchReplyOperationAbortedError;
}
export function runWithDispatchAbortSignal(signal, run, onWorkStarted) {
    if (signal?.aborted) {
        return Promise.reject(new DispatchReplyOperationAbortedError());
    }
    const work = Promise.resolve().then(run);
    onWorkStarted?.(work);
    return racePromiseWithAbortSignal(work, signal).catch((error) => {
        if (signal?.aborted && isAbortError(error)) {
            throw new DispatchReplyOperationAbortedError();
        }
        throw error;
    });
}
export function createAbortAwareDispatcher(params) {
    const sendIfActive = (send) => (payload) => params.isAborted() ? false : send(payload);
    const getCancelledCounts = params.dispatcher.getCancelledCounts;
    const dispatcher = {
        sendToolResult: sendIfActive(params.dispatcher.sendToolResult),
        sendBlockReply: sendIfActive(params.dispatcher.sendBlockReply),
        sendFinalReply: sendIfActive(params.dispatcher.sendFinalReply),
        ...(params.dispatcher.supportsSettledReceipt ? { supportsSettledReceipt: true } : {}),
        waitForIdle: () => params.dispatcher.waitForIdle(),
        getQueuedCounts: () => params.dispatcher.getQueuedCounts(),
        ...(getCancelledCounts ? { getCancelledCounts: () => getCancelledCounts() } : {}),
        getFailedCounts: () => params.dispatcher.getFailedCounts(),
        markComplete: () => {
            if (!params.isAborted()) {
                params.dispatcher.markComplete();
            }
        },
    };
    return dispatcher;
}
