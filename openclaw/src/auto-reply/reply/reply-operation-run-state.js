// Carries this invocation's admission decision through reply option spreads so
// heartbeat cleanup never infers it from whichever operation is active later.
export const REPLY_OPERATION_RUN_STATE = Symbol("openclaw.replyOperationRunState");
export function resolveReplyOperationRunState(options) {
    return options?.[REPLY_OPERATION_RUN_STATE];
}
export function bindQueueDispositionToRunState(run, state) {
    const observe = run.onQueueDisposition;
    run.onQueueDisposition = (disposition) => {
        observe?.(disposition);
        if (state && disposition !== "queue-cap-old") {
            state.admission = { status: "skipped", reason: "queue-cap" };
        }
    };
}
